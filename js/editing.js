// Editing directly on the canvas: renaming in place, reordering columns, the right-click
// menu and keyboard shortcuts. Listens on the canvas, so redrawing a table needs no setup.
(function (root, factory) {
    root.Editing = factory();
})(self, function () {
    const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
    const COPY_KEYS = isMac ? '⌘D' : 'Ctrl+D';

    // `actions` are the functions in app.js that change the schema
    function create({ app, canvas, container, tableList, typeSelect, isBlocked, actions }) {
        let inlineControl = null;
        let menu = null;
        let menuOpener = null;
        let drag = null;

        const columnAt = row => ({
            tableId: row.dataset.tableId,
            index: Number(row.dataset.columnIndex)
        });
        const rowOf = (tableId, index) =>
            document.querySelector(`#${tableId} .column-item[data-column-index="${index}"]`);
        const focusColumn = (tableId, index) =>
            rowOf(tableId, index)?.querySelector('.column-menu-btn').focus({ preventScroll: true });

        // Swap `element` for a text box or list until the change is saved or cancelled.
        // `save` gets the new value and returns false when it can't be used.
        function editInPlace(element, control, { label, save, redraw, refocus }) {
            let isDone = false;
            let isSaving = false;

            function finish(shouldSave, keepOpenOnError) {
                // Showing a message moves the focus, which would end the edit a second time
                if (isDone || isSaving) return;
                isSaving = true;
                const isSaved = !shouldSave || control.value === original || save(control.value) !== false;
                isSaving = false;
                if (!isSaved && keepOpenOnError) {
                    control.focus();
                    return;
                }
                isDone = true;
                inlineControl = null;
                redraw();
                if (keepOpenOnError) refocus();
            }

            control.classList.add('inline-edit');
            control.setAttribute('aria-label', label);
            // Without this, a press in the box would start dragging the table
            ['mousedown', 'pointerdown', 'click', 'dblclick'].forEach(type =>
                control.addEventListener(type, event => event.stopPropagation()));
            control.addEventListener('keydown', event => {
                if (event.isComposing) return;
                if (event.key === 'Enter') {
                    event.preventDefault();
                    finish(true, true);
                } else if (event.key === 'Escape') {
                    event.preventDefault();
                    finish(false, true);
                }
                event.stopPropagation();
            });
            control.addEventListener('blur', () => finish(true, false));

            element.replaceWith(control);
            const original = control.value;
            inlineControl = control;
            control.focus();
            return finish;
        }

        function textBox(value) {
            const input = document.createElement('input');
            input.type = 'text';
            input.value = value;
            return input;
        }

        function renameColumn(tableId, index) {
            const column = app.tables[tableId].columns[index];
            const input = textBox(column.name);
            editInPlace(rowOf(tableId, index).querySelector('.column-name'), input, {
                label: `New name for column ${column.name}`,
                save: name => actions.changeColumn(tableId, index, { ...column, name: name.trim() }),
                redraw: () => actions.renderTable(tableId),
                refocus: () => focusColumn(tableId, index)
            });
            input.select();
        }

        function changeType(tableId, index) {
            const column = app.tables[tableId].columns[index];
            const select = document.createElement('select');
            const types = [...typeSelect.options].map(option => option.value);
            if (!types.includes(column.type)) types.push(column.type);
            types.forEach(type => select.add(new Option(type, type)));
            select.value = column.type;

            const finish = editInPlace(rowOf(tableId, index).querySelector('.column-type'), select, {
                label: `Type of column ${column.name}`,
                save: type => actions.changeColumn(tableId, index, actions.withType(column, type)),
                redraw: () => actions.renderTable(tableId),
                refocus: () => focusColumn(tableId, index)
            });
            // With a mouse, choosing is enough. Arrow keys also send "change", so they wait for Enter.
            let usesKeyboard = false;
            select.addEventListener('keydown', () => { usesKeyboard = true; });
            select.addEventListener('change', () => { if (!usesKeyboard) finish(true, true); });
            try {
                select.showPicker();
            } catch {
                // Not supported, or not started by a click. The list can still be opened by hand.
            }
        }

        function renameTable(tableId) {
            const { name } = app.tables[tableId];
            const input = textBox(name);
            const title = document.querySelector(`#${tableId} .table-card-header span`);
            editInPlace(title, input, {
                label: `New name for table ${name}`,
                save: newName => actions.renameTable(tableId, newName.trim()),
                redraw: () => actions.renderTable(tableId),
                refocus: () => {}
            });
            input.select();
        }

        // Right-click menu

        function closeMenu(returnFocus) {
            if (!menu) return;
            menu.remove();
            menu = null;
            if (returnFocus && menuOpener?.isConnected) menuOpener.focus({ preventScroll: true });
        }

        function openMenu(items, x, y, label) {
            closeMenu(false);
            menuOpener = document.activeElement;
            menu = document.createElement('div');
            menu.className = 'context-menu';
            menu.setAttribute('role', 'menu');
            menu.setAttribute('aria-label', label);
            items.forEach(({ text, keys, isDanger, isDisabled, run }) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.setAttribute('role', 'menuitem');
                button.tabIndex = -1;
                button.disabled = Boolean(isDisabled);
                button.classList.toggle('danger', Boolean(isDanger));
                button.append(text);
                if (keys) {
                    const hint = document.createElement('kbd');
                    hint.textContent = keys;
                    button.append(hint);
                }
                button.addEventListener('click', () => {
                    closeMenu(true);
                    run();
                });
                menu.append(button);
            });
            document.body.append(menu);

            // Keep the whole menu on screen
            const { width, height } = menu.getBoundingClientRect();
            menu.style.left = `${Math.max(4, Math.min(x, innerWidth - width - 4))}px`;
            menu.style.top = `${Math.max(4, Math.min(y, innerHeight - height - 4))}px`;
            menu.querySelector('button:enabled').focus();
        }

        function columnMenu(tableId, index) {
            const { columns } = app.tables[tableId];
            return [
                { text: 'Edit settings…', run: () => actions.openColumn(tableId, index) },
                { text: 'Rename', keys: 'F2', run: () => renameColumn(tableId, index) },
                { text: 'Duplicate', keys: COPY_KEYS, run: () => actions.duplicateColumn(tableId, index) },
                { text: 'Move up', keys: 'Alt+↑', isDisabled: index === 0, run: () => moveColumn(tableId, index, index - 1) },
                { text: 'Move down', keys: 'Alt+↓', isDisabled: index === columns.length - 1, run: () => moveColumn(tableId, index, index + 1) },
                { text: 'Delete column', keys: 'Del', isDanger: true, run: () => actions.deleteColumn(tableId, index) }
            ];
        }

        function tableMenu(tableId) {
            return [
                { text: 'Add column', keys: 'C', run: () => actions.openAddColumn(tableId) },
                { text: 'Rename', keys: 'F2', run: () => renameTable(tableId) },
                { text: 'Name and color…', run: () => actions.openTable(tableId) },
                { text: 'Duplicate', keys: COPY_KEYS, run: () => actions.duplicateTable(tableId) },
                { text: 'Delete table', keys: 'Del', isDanger: true, run: () => actions.deleteTable(tableId) }
            ];
        }

        function relationshipMenu(id) {
            const rel = app.relationships.find(relationship => relationship.id === id);
            const index = app.tables[rel.sourceTable].columns.findIndex(column => column.name === rel.sourceColumn);
            return [
                { text: 'Edit foreign key…', run: () => actions.openColumn(rel.sourceTable, index) },
                { text: 'Remove link', keys: 'Del', isDanger: true, run: () => actions.deleteRelationship(id) }
            ];
        }

        function handleContextMenu(event) {
            // Text boxes keep the browser's own menu, for pasting
            if (event.target.closest('input, textarea, select')) return;
            const row = event.target.closest('.column-item');
            const line = event.target.closest('.relationship-line');
            const card = event.target.closest('.table-card');
            const listItem = event.target.closest('.table-list-item');

            let items, label;
            if (row) {
                const { tableId, index } = columnAt(row);
                items = columnMenu(tableId, index);
                label = 'Column';
            } else if (card || listItem) {
                const tableId = card ? card.id : listItem.querySelector('[data-id]').dataset.id;
                actions.selectTable(tableId);
                items = tableMenu(tableId);
                label = 'Table';
            } else if (line) {
                items = relationshipMenu(line.dataset.id);
                label = 'Relationship';
            } else if (container.contains(event.target)) {
                items = [{ text: 'New table', keys: 'N', run: actions.newTable }];
                label = 'Canvas';
            } else {
                return;
            }
            event.preventDefault();
            openMenu(items, event.clientX, event.clientY, label);
        }

        function handleMenuKey(event) {
            const buttons = [...menu.querySelectorAll('button:enabled')];
            const position = buttons.indexOf(document.activeElement);
            const targets = {
                ArrowDown: (position + 1) % buttons.length,
                ArrowUp: (position - 1 + buttons.length) % buttons.length,
                Home: 0,
                End: buttons.length - 1
            };
            if (event.key in targets) {
                buttons[targets[event.key]].focus();
            } else if (event.key === 'Escape' || event.key === 'Tab') {
                closeMenu(true);
            } else if (event.key === 'Enter' || event.key === ' ') {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
        }

        // Reordering columns

        function moveColumn(tableId, from, to) {
            actions.moveColumn(tableId, from, to);
            focusColumn(tableId, to);
        }

        function startDrag(event, grip) {
            const row = grip.closest('.column-item');
            event.preventDefault();
            event.stopPropagation();
            drag = { ...columnAt(row), row, to: null };
            row.classList.add('moving');
        }

        function markDropPlace(event) {
            const rows = [...drag.row.parentElement.children];
            rows.forEach(row => row.classList.remove('drop-before', 'drop-after'));
            // The gap the column would go in: 0 is above the first row. A collapsed table hides some rows.
            const next = rows.findIndex(row => {
                const box = row.getBoundingClientRect();
                return box.height > 0 && event.clientY <= box.top + box.height / 2;
            });
            const gap = next < 0 ? rows.length : next;
            drag.to = gap > drag.index ? gap - 1 : gap;
            if (drag.to === drag.index) return;
            if (gap < rows.length) rows[gap].classList.add('drop-before');
            else rows.findLast(row => row.offsetHeight > 0).classList.add('drop-after');
        }

        function endDrag(shouldMove) {
            const { tableId, index, to } = drag;
            drag = null;
            if (shouldMove && to !== null && to !== index) moveColumn(tableId, index, to);
            else actions.renderTable(tableId);
        }

        // Clicks on a name or type edit it in place. Clicks elsewhere in the row still open the dialog.
        function handleClick(event) {
            const row = event.target.closest('.column-item');
            if (!row || inlineControl) return;
            // Enter on a name opens the dialog, which has every setting. F2 renames in place.
            const isMouse = event.detail > 0;
            // These clicks add a table to the selection. See canvas.js.
            if (event.shiftKey || event.ctrlKey || event.metaKey) {
                event.stopPropagation();
                return;
            }
            const { tableId, index } = columnAt(row);
            const menuButton = event.target.closest('.column-menu-btn');

            if (menuButton) {
                const box = menuButton.getBoundingClientRect();
                menuButton.focus({ preventScroll: true });
                openMenu(columnMenu(tableId, index), box.left, box.bottom, 'Column');
            } else if (isMouse && event.target.closest('.column-name')) {
                renameColumn(tableId, index);
            } else if (isMouse && event.target.closest('.column-type')) {
                changeType(tableId, index);
            } else if (!event.target.closest('.column-grip')) {
                return;
            }
            event.stopPropagation();
        }

        function handleShortcut(event) {
            const target = event.target;
            if (event.isComposing || isBlocked() || target.closest?.('input, textarea, select, [contenteditable]')) return;

            const row = target.closest?.('.column-item');
            const column = row && columnAt(row);
            const tableId = app.selectedTable;
            const hasModifier = event.ctrlKey || event.metaKey || event.altKey;
            const key = event.key.toLowerCase();
            let run = null;

            if (key === 'd' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
                if (column) run = () => actions.duplicateColumn(column.tableId, column.index);
                else if (app.selectedTables.size > 0) run = () => [...app.selectedTables].forEach(actions.duplicateTable);
            } else if (column && event.altKey && (key === 'arrowup' || key === 'arrowdown')) {
                const to = column.index + (key === 'arrowup' ? -1 : 1);
                const isPossible = to >= 0 && to < app.tables[column.tableId].columns.length;
                run = () => { if (isPossible) moveColumn(column.tableId, column.index, to); };
            } else if (hasModifier) {
                return;
            } else if (key === 'n') {
                run = actions.newTable;
            } else if (key === 'c' && (column || tableId)) {
                run = () => actions.openAddColumn(column ? column.tableId : tableId);
            } else if (key === 'f2') {
                if (column) run = () => renameColumn(column.tableId, column.index);
                else if (tableId) run = () => renameTable(tableId);
            } else if (column && (key === 'delete' || key === 'backspace')) {
                run = () => actions.deleteColumn(column.tableId, column.index);
            }

            if (!run) return;
            // Also stops the letter from being typed into the dialog that opens
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat || event.altKey) run();
        }

        // Enter in a text or number box presses the dialog's main button
        function saveOnEnter(dialog, saveButton) {
            dialog.addEventListener('keydown', event => {
                if (event.key !== 'Enter' || event.isComposing || event.defaultPrevented || event.repeat) return;
                if (!event.target.matches('input')) return;
                event.preventDefault();
                saveButton.click();
            });
        }

        canvas.addEventListener('click', handleClick, true);
        canvas.addEventListener('dblclick', event => {
            const header = event.target.closest('.table-card-header');
            if (header && !event.target.closest('button, input')) renameTable(header.closest('.table-card').id);
        });
        canvas.addEventListener('pointerdown', event => {
            const grip = event.target.closest('.column-grip');
            if (grip && event.button === 0 && event.isPrimary) startDrag(event, grip);
        }, true);
        document.addEventListener('pointermove', event => { if (drag) markDropPlace(event); });
        document.addEventListener('pointerup', () => { if (drag) endDrag(true); });
        document.addEventListener('pointercancel', () => { if (drag) endDrag(false); });

        container.addEventListener('contextmenu', handleContextMenu);
        tableList.addEventListener('contextmenu', handleContextMenu);
        document.addEventListener('pointerdown', event => {
            if (menu && !menu.contains(event.target)) closeMenu(false);
        }, true);
        window.addEventListener('blur', () => closeMenu(false));
        container.addEventListener('scroll', () => closeMenu(false));

        // Before the listeners in app.js, which would otherwise delete the whole table
        document.addEventListener('keydown', event => {
            if (menu) handleMenuKey(event);
            else if (drag && event.key === 'Escape') endDrag(false);
            else if (!drag) handleShortcut(event);
        }, true);

        return {
            saveOnEnter,
            // True while redrawing the canvas would interrupt someone
            isBusy: () => Boolean(inlineControl || menu || drag)
        };
    }

    return { create };
});
