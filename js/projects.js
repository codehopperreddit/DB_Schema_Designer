// Projects, backups, imports and share links: everything about keeping a schema and passing it on.
(function (root) {
    const AUTOMATIC_BACKUP_INTERVAL = 10 * 60 * 1000;
    const NOTICE_TIME = 10000;
    // Some chat and mail apps cut links that are longer than this
    const LONG_LINK = 8000;

    function element(tag, properties = {}, ...children) {
        const el = Object.assign(document.createElement(tag), properties);
        el.append(...children);
        return el;
    }

    function button(label, onClick, className = 'btn') {
        const el = element('button', { type: 'button', className, textContent: label });
        el.addEventListener('click', onClick);
        return el;
    }

    const countTables = count => `${count} ${count === 1 ? 'table' : 'tables'}`;

    function download(text, fileName) {
        const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
        element('a', { href: url, download: fileName }).click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    }

    // Returns whether the text really was copied
    async function copyFrom(field) {
        try {
            await navigator.clipboard.writeText(field.value);
            return true;
        } catch (err) {
            // Not available on pages opened from disk or without permission
            field.select();
            return document.execCommand('copy');
        }
    }

    let closeOpenDialog = null;

    function openDialog(title, body, actions) {
        if (closeOpenDialog) closeOpenDialog();
        const previousFocus = document.activeElement;

        const close = () => {
            window.removeEventListener('keydown', onKeydown, true);
            backdrop.remove();
            closeOpenDialog = null;
            if (previousFocus) previousFocus.focus();
        };
        const onKeydown = event => {
            if (event.key !== 'Escape') return;
            // Leave a dialog underneath open
            event.stopPropagation();
            close();
        };

        const closeButton = button('×', close, 'modal-close');
        closeButton.setAttribute('aria-label', 'Close');
        const dialog = element('div', { className: 'modal', tabIndex: -1 },
            element('div', { className: 'modal-header' }, element('h2', { textContent: title }), closeButton),
            element('div', { className: 'modal-body' }, ...body),
            element('div', { className: 'modal-footer' }, ...actions(close)));
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', title);
        const backdrop = element('div', { className: 'modal-backdrop project-dialog' }, dialog);

        window.addEventListener('keydown', onKeydown, true);
        document.body.append(backdrop);
        closeOpenDialog = close;
        dialog.focus();
        return close;
    }

    // `host` is how this reaches the canvas:
    //   getSchema()        the schema on the canvas
    //   parseImport(text)  read an import: { name, schema }. Throws if it can't be used
    //   loadSchema(schema) replace the canvas with a schema from Schema.normalizeSchema
    //   showSchema(schema) the same for a different project, which starts without undo steps
    //   isBusy()           whether a dialog is open or a table is being dragged
    function create(host) {
        const store = ProjectStore;
        const nameInput = document.getElementById('project-name');
        const status = document.getElementById('save-status');
        const notices = document.getElementById('notices');

        const state = {
            // null until the first change of a new project is saved
            id: null,
            name: ProjectFile.DEFAULT_NAME,
            // The stored text this tab last read or wrote, to notice changes from other tabs
            text: null,
            // Showing a shared schema that isn't saved here
            preview: false,
            saveFailed: false,
            changedElsewhere: false,
            lastBackupCheck: 0
        };

        const currentDocument = () => ProjectFile.toDocument(host.getSchema(), state.name);
        const tableCount = () => Object.keys(host.getSchema().tables).length;
        const freeName = name => ProjectFile.uniqueName(name, store.list().map(project => project.name));

        function showNotice(text, actions = []) {
            const notice = element('div', { className: 'notice' }, element('span', { textContent: text }));
            const close = () => notice.remove();
            actions.forEach(([label, onClick]) =>
                notice.append(button(label, () => { close(); onClick(); })));
            const dismiss = button('×', close, 'notice-close');
            dismiss.setAttribute('aria-label', 'Dismiss');
            notice.append(dismiss);
            notices.replaceChildren(notice);
            if (actions.length === 0) setTimeout(close, NOTICE_TIME);
        }

        function showState() {
            nameInput.value = state.name;
            document.title = `${state.name} - DB Schema Designer`;
            status.textContent = state.preview ? 'Shared, not saved here'
                : state.saveFailed ? 'Not saved'
                    : state.id ? 'Saved' : '';
            status.classList.toggle('failed', state.saveFailed);
        }

        function setSaved(id, text) {
            state.id = id;
            state.text = text;
            state.saveFailed = false;
            state.changedElsewhere = false;
            store.setLastProject(id);
        }

        // Backups

        async function backUp(reason, text) {
            try {
                await store.addBackup(state.id, 'manual', reason, text);
                return true;
            } catch (err) {
                console.error('Backup failed:', err);
                return false;
            }
        }

        // Keep what is on the canvas before something replaces it
        async function backUpCanvas(reason) {
            if (!state.id || state.preview || tableCount() === 0) return true;
            return backUp(reason, JSON.stringify(currentDocument()));
        }

        async function backUpNowAndThen(id, previousText) {
            const isRecent = time => Date.now() - time < AUTOMATIC_BACKUP_INTERVAL;
            if (isRecent(state.lastBackupCheck)) return;
            state.lastBackupCheck = Date.now();
            try {
                // Also look at backups from before a refresh, so refreshing often doesn't use up the limit
                const backups = await store.listBackups(id);
                if (backups.some(backup => backup.kind === 'automatic' && isRecent(backup.time))) return;
                await store.addBackup(id, 'automatic', 'Automatic', previousText);
            } catch (err) {
                console.error('Backup failed:', err);
            }
        }

        // Saving

        // Called after every change
        function save() {
            if (state.preview) {
                saveCopy();
                return;
            }

            const id = state.id || store.newId();
            const stored = state.id ? store.read(id) : null;
            if (state.id && stored !== state.text) {
                saveConflict(stored === null);
                return;
            }

            const text = store.write(id, currentDocument());
            if (text === null) {
                reportFailure();
                return;
            }
            if (stored) backUpNowAndThen(id, stored);
            setSaved(id, text);
            showState();
            keepStorage();
        }

        function reportFailure() {
            const firstFailure = !state.saveFailed;
            state.saveFailed = true;
            showState();
            // Only warn once, not on every change
            if (firstFailure) {
                alert('Your changes could not be saved in this browser. Export the schema to keep your work.');
            }
        }

        // Save the canvas as a new project. Returns whether it worked.
        function saveAsNew(name) {
            const id = store.newId();
            const newName = freeName(name);
            const text = store.write(id, ProjectFile.toDocument(host.getSchema(), newName));
            if (text === null) {
                reportFailure();
                return false;
            }
            state.name = newName;
            state.preview = false;
            state.lastBackupCheck = 0;
            setSaved(id, text);
            showState();
            return true;
        }

        // Another tab changed this project while it was being edited here, so keep both versions
        function saveConflict(deleted) {
            if (saveAsNew(`${state.name} (copy)`)) {
                showNotice(`This project was ${deleted ? 'deleted' : 'changed'} in another tab, ` +
                    `so your version was saved as "${state.name}".`);
            }
        }

        // Ask the browser not to delete saved work when it needs space or after a quiet week
        let askedToKeepStorage = false;
        async function keepStorage() {
            if (askedToKeepStorage || !navigator.storage || !navigator.storage.persist) return;
            askedToKeepStorage = true;
            try {
                if (!await navigator.storage.persisted()) await navigator.storage.persist();
            } catch (err) {
                console.error('Could not ask for persistent storage:', err);
            }
        }

        // Opening

        // Whether it is fine to replace what is on the canvas
        function canLeave() {
            return !state.saveFailed ||
                confirm('Your latest changes are not saved. Leave this project anyway?');
        }

        // Put a different project on the canvas, as opposed to changing the current one
        function showSchema(schema) {
            host.showSchema(schema);
        }

        function showEmpty() {
            Object.assign(state, {
                id: null, name: ProjectFile.DEFAULT_NAME, text: null,
                preview: false, saveFailed: false, changedElsewhere: false, lastBackupCheck: 0
            });
            showSchema({ tables: {}, relationships: [] });
            showState();
        }

        // Show a stored project. One that can't be read is left as it is and never saved over.
        function open(id) {
            const text = store.read(id);
            if (text === null) {
                showEmpty();
                return;
            }
            let file;
            try {
                file = ProjectFile.parse(text);
            } catch (err) {
                console.error('Could not open the project:', err);
                showEmpty();
                showNotice('Your saved project could not be opened. The saved copy has been kept.', [
                    ['Download it', () => download(text, 'unreadable-project.json')],
                    ['See backups', () => showBackups(id)]
                ]);
                return;
            }

            state.name = file.name || ProjectFile.DEFAULT_NAME;
            state.preview = false;
            state.lastBackupCheck = 0;
            setSaved(id, text);
            showSchema(file.schema);
            showState();
            // The next save would drop what this version can't read
            if (file.schema.warnings.length > 0) {
                backUp('Before opening with changes', text);
            }
        }

        // Follow changes made to this project in another tab
        function followOtherTab() {
            if (!state.changedElsewhere || state.preview || host.isBusy()) return;
            state.changedElsewhere = false;
            const text = store.read(state.id);
            if (text === state.text || state.saveFailed) return;
            if (text === null) {
                showNotice('This project was deleted in another tab. Your next change here saves it again as a copy.');
                return;
            }
            open(state.id);
            if (state.id) showNotice('Updated with changes from another tab.');
        }

        // Importing

        function importText(text, onDone) {
            if (!text.trim()) {
                alert('Please choose a file or paste a schema to import.');
                return;
            }

            let file;
            try {
                // Check the whole file before replacing what's on the canvas
                file = host.parseImport(text);
            } catch (err) {
                alert('Error importing schema: ' + err.message);
                return;
            }
            const added = Object.keys(file.schema.tables).length;
            if (added === 0) {
                alert('Error importing schema: There are no tables in it.');
                return;
            }

            const finish = schema => {
                onDone();
                if (schema.warnings.length > 0) {
                    // A large SQL file can have more changes than fit in a message
                    const more = schema.warnings.length - 15;
                    alert('The schema was imported with these changes:\n\n' +
                        schema.warnings.slice(0, 15).join('\n') + (more > 0 ? `\nAnd ${more} more.` : ''));
                }
            };
            const show = schema => {
                host.loadSchema(schema);
                if (file.name && state.name === ProjectFile.DEFAULT_NAME) state.name = freeName(file.name);
                save();
                finish(schema);
            };

            if (tableCount() === 0) {
                show(file.schema);
                return;
            }

            const choice = (label, className, action) => close => button(label, async () => {
                close();
                await action();
            }, className);
            const choices = [
                choice('Replace', 'btn btn-danger', async () => {
                    if (!await backUpCanvas('Before import') &&
                        !confirm('A backup could not be saved. Replace the tables anyway?')) return;
                    show(file.schema);
                }),
                choice('Add to this project', 'btn', () => {
                    const merged = ProjectFile.merge(host.getSchema(), file.schema);
                    host.loadSchema(merged);
                    save();
                    finish(merged);
                }),
                choice('Open as new project', 'btn btn-success', () => {
                    if (!canLeave()) return;
                    const id = createProject(file.name || 'Imported project', file.schema);
                    if (!id) return;
                    open(id);
                    finish(file.schema);
                })
            ];
            openDialog('Import Schema', [
                element('p', { textContent: `"${state.name}" has ${countTables(tableCount())}. The import has ${countTables(added)}.` }),
                element('p', {
                    textContent: state.preview
                        ? 'Your choice is saved as a new project. The shared schema itself does not change.'
                        : 'Replacing keeps a backup of the current tables, which you can restore from Backups.'
                })
            ], close => [button('Cancel', close), ...choices.map(make => make(close))]);
        }

        // Projects dialog

        // Store a new project without showing it. Returns its id, or null if there is no room.
        function createProject(name, schema) {
            const id = store.newId();
            const { warnings, ...contents } = schema;
            if (store.write(id, ProjectFile.toDocument(contents, freeName(name))) === null) {
                alert('There is no room to save another project in this browser. Export and delete one first.');
                return null;
            }
            return id;
        }

        function showProjects() {
            const items = element('ul', { className: 'project-list' });
            let close;

            const renderItems = () => {
                const projects = store.list();
                items.replaceChildren(...projects.map(project => {
                    const isOpen = project.id === state.id && !state.preview;
                    const name = project.name || (project.readable ? ProjectFile.DEFAULT_NAME : 'Unreadable project');
                    const changed = project.updatedAt ? `, changed ${new Date(project.updatedAt).toLocaleString()}` : '';
                    const details = !project.readable ? 'Can\'t be opened'
                        : `${isOpen ? 'Open now, ' : ''}${countTables(project.tableCount)}${changed}`;

                    const actions = element('div', { className: 'project-actions' });
                    if (project.readable) {
                        if (!isOpen) {
                            actions.append(button('Open', () => {
                                if (!canLeave()) return;
                                close();
                                clearLink();
                                open(project.id);
                            }));
                        }
                        actions.append(button('Duplicate', () => {
                            const text = store.read(project.id);
                            if (text === null) return;
                            createProject(`${name} (copy)`, ProjectFile.parse(text).schema);
                            renderItems();
                        }));
                    } else {
                        actions.append(
                            button('Download', () => download(store.read(project.id), 'unreadable-project.json')),
                            button('Backups', () => showBackups(project.id)));
                    }
                    actions.append(button('Delete', () => {
                        if (!confirm(`Delete "${name}" and its backups? This can't be undone.`)) return;
                        store.remove(project.id);
                        store.removeBackups(project.id).catch(err => console.error('Could not delete backups:', err));
                        if (project.id === state.id) {
                            if (state.preview) {
                                state.id = null;
                            } else {
                                showEmpty();
                            }
                        }
                        renderItems();
                    }, 'btn btn-danger'));

                    return element('li', {},
                        element('div', { className: 'project-details' },
                            element('strong', { textContent: name }),
                            element('small', { textContent: details })),
                        actions);
                }));
                if (projects.length === 0) {
                    items.append(element('li', { textContent: 'No saved projects yet. Your first change is saved automatically.' }));
                }
            };

            renderItems();
            close = openDialog('Projects', [
                items,
                element('p', { className: 'hint', textContent: 'Projects are kept in this browser only. Export one as JSON to keep a copy elsewhere.' })
            ], closeDialog => [
                button('Close', closeDialog),
                button('New Project', () => {
                    if (!canLeave()) return;
                    const id = createProject(ProjectFile.DEFAULT_NAME, { tables: {}, relationships: [] });
                    if (!id) return;
                    closeDialog();
                    clearLink();
                    open(id);
                    nameInput.focus();
                    nameInput.select();
                }, 'btn btn-success')
            ]);
        }

        // Backups dialog

        async function showBackups(projectId) {
            let backups = [];
            let message = 'No backups yet. One is made every 10 minutes while you edit, and before an import, clear or restore.';
            if (projectId) {
                try {
                    backups = await store.listBackups(projectId);
                } catch (err) {
                    console.error('Could not read the backups:', err);
                    message = 'Backups are not available in this browser.';
                }
            }

            let close;
            const items = backups.flatMap(backup => {
                let file;
                try {
                    file = ProjectFile.parse(backup.text);
                } catch (err) {
                    return [];
                }
                const time = new Date(backup.time).toLocaleString();
                return element('li', {},
                    element('div', { className: 'project-details' },
                        element('strong', { textContent: time }),
                        element('small', { textContent: `${backup.reason}, ${countTables(Object.keys(file.schema.tables).length)}` })),
                    element('div', { className: 'project-actions' },
                        button('Download', () => download(backup.text, ProjectFile.fileName(file.name, 'json', new Date(backup.time)))),
                        button('Restore', () => {
                            close();
                            restore(projectId, file);
                        }, 'btn btn-success')));
            });
            close = openDialog('Backups', [
                items.length > 0
                    ? element('ul', { className: 'project-list' }, ...items)
                    : element('p', { textContent: message }),
                element('p', { className: 'hint', textContent: 'Backups are kept in this browser only. Download one to keep it elsewhere.' })
            ], closeDialog => [button('Close', closeDialog)]);
        }

        async function restore(projectId, file) {
            // The project itself can't be read, so leave it alone
            if (projectId !== state.id || state.preview) {
                if (!canLeave()) return;
                const id = createProject(`${file.name || ProjectFile.DEFAULT_NAME} (restored)`, file.schema);
                if (id) open(id);
                return;
            }
            if (!await backUpCanvas('Before restore') &&
                !confirm('The current version could not be backed up. Restore anyway?')) return;
            host.loadSchema(file.schema);
            save();
            showNotice('Backup restored. The version you had before is in Backups.');
        }

        // Share links

        async function showShare() {
            if (tableCount() === 0) {
                alert('Add a table before sharing.');
                return;
            }
            let link;
            try {
                const hash = await ProjectFile.toLinkHash(currentDocument());
                link = location.href.split('#')[0] + hash;
            } catch (err) {
                console.error('Could not make a link:', err);
                alert('This browser can\'t make share links. Export the schema as JSON and send the file instead.');
                return;
            }

            const field = element('input', { type: 'text', readOnly: true, value: link, id: 'share-link' });
            field.setAttribute('aria-label', 'Share link');
            const hint = text => element('p', { className: 'hint', textContent: text });
            const body = [
                element('p', { textContent: 'Anyone with this link can see the schema as it is now. Later changes are not included.' }),
                field,
                hint('The schema is inside the link itself and is not uploaded anywhere.')
            ];
            if (link.length > LONG_LINK) {
                body.push(element('p', { className: 'warning', textContent: `This link is ${link.length.toLocaleString()} characters long, and some apps cut long links. Sending the file is safer.` }));
            }
            if (location.protocol === 'file:') {
                body.push(element('p', { className: 'warning', textContent: 'This page was opened from your computer, so the link only works here.' }));
            }

            openDialog('Share Schema', body, close => {
                const copyButton = button('Copy Link', async () => {
                    copyButton.textContent = await copyFrom(field) ? 'Copied' : 'Press Ctrl+C or Cmd+C to copy';
                }, 'btn btn-success');
                return [
                    button('Close', close),
                    button('Download File', () => download(JSON.stringify(currentDocument(), null, 2), ProjectFile.fileName(state.name, 'json'))),
                    copyButton
                ];
            });
        }

        function clearLink() {
            if (ProjectFile.isLinkHash(location.hash)) {
                history.replaceState(null, '', location.pathname + location.search);
            }
        }

        // Show a shared schema without touching the reader's own projects
        async function openLink() {
            if (!ProjectFile.isLinkHash(location.hash)) return;
            let file;
            try {
                file = await ProjectFile.fromLinkHash(location.hash);
            } catch (err) {
                console.error('Could not read the link:', err);
                clearLink();
                showNotice('This share link is incomplete or damaged. Ask for it again, or for the JSON file.');
                return;
            }
            if (!canLeave()) {
                clearLink();
                return;
            }
            state.preview = true;
            state.saveFailed = false;
            state.name = file.name || 'Shared schema';
            showSchema(file.schema);
            showState();
            showNotice(`You are viewing "${state.name}", which was shared with you. Editing it saves a copy.`, [
                ['Save a copy', saveCopy],
                ['Close', closePreview]
            ]);
        }

        function saveCopy() {
            if (!state.preview || !saveAsNew(state.name)) return;
            clearLink();
            showNotice(`Saved to your projects as "${state.name}".`);
        }

        function closePreview() {
            clearLink();
            if (state.id && store.read(state.id) !== null) {
                open(state.id);
            } else {
                showEmpty();
            }
        }

        // Start

        function start() {
            nameInput.maxLength = ProjectFile.MAX_NAME_LENGTH;
            nameInput.addEventListener('change', () => {
                const name = ProjectFile.cleanName(nameInput.value);
                if (name && name !== state.name) {
                    state.name = name;
                    save();
                }
                showState();
            });
            nameInput.addEventListener('keydown', event => {
                if (event.key === 'Enter') nameInput.blur();
            });
            document.getElementById('projects-btn').addEventListener('click', showProjects);
            document.getElementById('backups-btn').addEventListener('click', () => showBackups(state.preview ? null : state.id));
            document.getElementById('share-btn').addEventListener('click', showShare);

            window.addEventListener('storage', event => {
                // The key is null when all storage was cleared
                if (state.id && (event.key === null || event.key === store.projectKey(state.id))) {
                    state.changedElsewhere = true;
                    followOtherTab();
                }
            });
            // Catch up once the dialog or drag that was in the way has ended
            ['click', 'keyup', 'mouseup'].forEach(type =>
                document.addEventListener(type, () => setTimeout(followOtherTab)));
            window.addEventListener('beforeunload', event => {
                if (state.saveFailed) event.preventDefault();
            });
            window.addEventListener('hashchange', openLink);

            store.moveOldSchema();
            const id = store.lastProject();
            if (id) {
                open(id);
            } else {
                showState();
            }
            openLink();
        }

        return {
            start,
            save,
            importText,
            backUpCanvas,
            currentDocument,
            get name() { return state.name; }
        };
    }

    root.Projects = { create, download, copyFrom };
})(self);
