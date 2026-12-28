// Keeps projects and their backups in this browser.
//
// Projects are in localStorage, one key each: writes finish at once, so a refresh right after
// a change is safe, and other tabs are told about them. Backups are in IndexedDB, which has
// far more room.
(function (root) {
    const PREFIX = 'db-schema-designer.';
    const PROJECT_PREFIX = `${PREFIX}project.`;
    const LAST_PROJECT_KEY = `${PREFIX}last-project`;
    const VIEW_KEY = `${PREFIX}view`;
    // Where the only schema was kept before there were projects
    const OLD_KEY = `${PREFIX}schema`;
    const BACKUPS_PER_KIND = 10;

    // Reading storage throws when the browser blocks it
    function attempt(action, fallback = null) {
        try {
            return action();
        } catch (err) {
            console.error('Browser storage failed:', err);
            return fallback;
        }
    }

    const projectKey = id => PROJECT_PREFIX + id;
    const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const read = id => attempt(() => localStorage.getItem(projectKey(id)));

    // Returns the stored text, or null if it could not be saved
    function write(id, document) {
        return attempt(() => {
            const text = JSON.stringify({ ...document, updatedAt: Date.now() });
            localStorage.setItem(projectKey(id), text);
            return text;
        });
    }

    function remove(id) {
        attempt(() => localStorage.removeItem(projectKey(id)));
    }

    // Every project, most recently changed first. Ones that can't be read are included.
    function list() {
        const keys = attempt(() => Object.keys(localStorage), []);
        return keys.filter(key => key.startsWith(PROJECT_PREFIX)).map(key => {
            const project = { id: key.slice(PROJECT_PREFIX.length), name: '', updatedAt: 0, tableCount: 0, readable: false };
            try {
                const document = JSON.parse(localStorage.getItem(key));
                project.name = ProjectFile.cleanName(document.name);
                project.updatedAt = Number(document.updatedAt) || 0;
                project.tableCount = Object.keys(Schema.normalizeSchema(document).tables).length;
                project.readable = true;
            } catch (err) {
                // Listed as unreadable
            }
            return project;
        }).sort((a, b) => b.updatedAt - a.updatedAt);
    }

    // Each tab keeps its own project across a refresh. A new tab opens the last one used.
    function lastProject() {
        const id = attempt(() => sessionStorage.getItem(LAST_PROJECT_KEY)) ||
            attempt(() => localStorage.getItem(LAST_PROJECT_KEY));
        return id && read(id) !== null ? id : null;
    }

    function setLastProject(id) {
        attempt(() => {
            sessionStorage.setItem(LAST_PROJECT_KEY, id);
            localStorage.setItem(LAST_PROJECT_KEY, id);
        });
    }

    // Turn the schema saved by an earlier version into a project, even if it can't be read
    function moveOldSchema() {
        attempt(() => {
            const text = localStorage.getItem(OLD_KEY);
            if (text === null) return;
            const id = newId();
            // Both copies may not fit, so make room first and put the old one back on failure
            localStorage.removeItem(OLD_KEY);
            try {
                localStorage.setItem(projectKey(id), text);
            } catch (err) {
                localStorage.setItem(OLD_KEY, text);
                throw err;
            }
            setLastProject(id);
        });
    }

    // The zoom level and scroll position: { zoom, left, top }
    const readView = () => attempt(() => JSON.parse(localStorage.getItem(VIEW_KEY)));
    const writeView = view => attempt(() => localStorage.setItem(VIEW_KEY, JSON.stringify(view)));

    // Backups

    const request = req => new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });

    const database = new Promise((resolve, reject) => {
        const open = indexedDB.open('db-schema-designer', 1);
        open.onupgradeneeded = () => {
            open.result.createObjectStore('backups', { keyPath: 'id', autoIncrement: true })
                .createIndex('projectId', 'projectId');
        };
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
    });
    // Handled where it is used
    database.catch(() => {});

    async function backupStore(mode) {
        return (await database).transaction('backups', mode).objectStore('backups');
    }

    // Newest first
    async function listBackups(projectId) {
        const store = await backupStore('readonly');
        return (await request(store.index('projectId').getAll(projectId))).reverse();
    }

    // kind is 'automatic' or 'manual'. They are limited separately, so that a long editing
    // session doesn't push out the copy made before an import.
    async function addBackup(projectId, kind, reason, text) {
        const store = await backupStore('readwrite');
        const saved = new Promise((resolve, reject) => {
            store.transaction.oncomplete = resolve;
            store.transaction.onabort = () => reject(store.transaction.error);
        });
        store.add({ projectId, kind, reason, text, time: Date.now() });
        store.index('projectId').getAll(projectId).onsuccess = event => {
            const sameKind = event.target.result.filter(backup => backup.kind === kind);
            const newest = sameKind.at(-1);
            sameKind.filter((backup, index) =>
                index < sameKind.length - BACKUPS_PER_KIND || (backup !== newest && backup.text === text))
                .forEach(backup => store.delete(backup.id));
        };
        await saved;
    }

    async function removeBackups(projectId) {
        const store = await backupStore('readwrite');
        const ids = await request(store.index('projectId').getAllKeys(projectId));
        ids.forEach(id => store.delete(id));
    }

    root.ProjectStore = {
        projectKey, newId, read, write, remove, list, lastProject, setLastProject, moveOldSchema,
        readView, writeView, listBackups, addBackup, removeBackups
    };
})(self);
