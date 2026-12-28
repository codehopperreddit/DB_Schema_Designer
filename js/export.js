// The export dialog: format and options, the problems found, and the generated code.
(function (root) {
    const PREFERENCES_KEY = 'db-schema-designer.export';

    const FORMATS = {
        json: { fileName: 'schema.json' },
        sql: { fileName: 'schema-postgresql.sql', dialect: 'postgres' },
        sqlMysql: { fileName: 'schema-mysql.sql', dialect: 'mysql' },
        sqlSqlite: { fileName: 'schema-sqlite.sql', dialect: 'sqlite' }
    };

    const element = id => document.getElementById(id);
    const fields = {
        format: 'export-format',
        existing: 'export-existing',
        transaction: 'export-transaction',
        indexForeignKeys: 'export-index-foreign-keys',
        plainNames: 'export-plain-names'
    };

    let app;
    let schemaToJson;

    function readPreferences() {
        const values = {};
        Object.entries(fields).forEach(([name, id]) => {
            const field = element(id);
            values[name] = field.type === 'checkbox' ? field.checked : field.value;
        });
        return values;
    }

    // Use the choices from the last visit
    function restorePreferences() {
        let saved;
        try {
            saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY)) || {};
        } catch {
            return;
        }
        Object.entries(fields).forEach(([name, id]) => {
            const field = element(id);
            if (field.type === 'checkbox') {
                if (typeof saved[name] === 'boolean') field.checked = saved[name];
            } else if ([...field.options].some(option => option.value === saved[name])) {
                field.value = saved[name];
            }
        });
        // Never start with the choice that deletes data
        if (element('export-existing').value === 'drop') element('export-existing').value = 'error';
    }

    function savePreferences() {
        try {
            localStorage.setItem(PREFERENCES_KEY, JSON.stringify(readPreferences()));
        } catch {
            // The export still works without them
        }
    }

    // SQL and JSON tokens to color. Anything else is left as it is.
    const TOKENS = new RegExp([
        /(?<comment>--.*)/,
        /(?<text>'(?:[^'\\]|''|\\.)*')/,
        /(?<name>"(?:[^"\\]|""|\\.)*"|`(?:[^`]|``)*`)/,
        /(?<keyword>\b(?:[A-Z][A-Z_]+|true|false|null)\b)/,
        /(?<number>\b\d+(?:\.\d+)?\b)/
    ].map(token => token.source).join('|'), 'g');

    function highlight(code) {
        const parts = [];
        let end = 0;
        for (const match of code.matchAll(TOKENS)) {
            const [kind] = Object.entries(match.groups).find(([, text]) => text !== undefined);
            const token = document.createElement('span');
            token.className = `code-${kind}`;
            token.textContent = match[0];
            parts.push(code.slice(end, match.index), token);
            end = match.index + match[0].length;
        }
        element('export-highlight').replaceChildren(...parts, code.slice(end));
    }

    function showProblems(dialect) {
        const container = element('export-problems');
        container.replaceChildren();
        if (!dialect) return;

        const problems = SchemaCheck.check(app, dialect);
        if (problems.length === 0) return;

        const heading = document.createElement('strong');
        const { label } = Schema.DIALECTS[dialect];
        heading.textContent = problems.length === 1
            ? `1 problem to fix for ${label}`
            : `${problems.length} problems to fix for ${label}`;

        const list = document.createElement('ul');
        problems.forEach(({ table, column, message }) => {
            const item = document.createElement('li');
            const place = document.createElement('b');
            place.textContent = column === null ? table : `${table}.${column}`;
            item.append(place, `: ${message}`);
            list.append(item);
        });
        container.append(heading, list);
    }

    function render() {
        const { format, ...options } = readPreferences();
        const { dialect } = FORMATS[format];
        const isEmpty = Object.keys(app.tables).length === 0;

        element('export-sql-options').style.display = dialect ? '' : 'none';
        // MySQL can't undo table creation, and always indexes foreign keys
        element('export-transaction-row').style.display = dialect === 'mysql' ? 'none' : '';
        element('export-index-foreign-keys-row').style.display = dialect === 'mysql' ? 'none' : '';

        const output = dialect ? Schema.toSql(app, dialect, options) : schemaToJson();
        element('export-output').value = output;
        highlight(output);
        showProblems(dialect);
        element('export-status').textContent = isEmpty ? 'There are no tables to export yet.' : '';
    }

    function open() {
        render();
        element('export-modal').style.display = 'flex';
    }

    function close() {
        element('export-modal').style.display = 'none';
    }

    async function copy() {
        const output = element('export-output');
        let isCopied;
        try {
            await navigator.clipboard.writeText(output.value);
            isCopied = true;
        } catch {
            // Older browsers and pages without HTTPS
            output.select();
            isCopied = document.execCommand('copy');
        }
        if (!isCopied) output.select();
        element('export-status').textContent = isCopied
            ? 'Copied to clipboard.'
            : 'Copying failed. The text is selected, so you can copy it with your keyboard.';
    }

    function download() {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([element('export-output').value], { type: 'text/plain' }));
        link.download = FORMATS[element('export-format').value].fileName;
        link.click();
        URL.revokeObjectURL(link.href);
    }

    // `appState` holds the tables, and `toJson` returns them as JSON
    function init(appState, toJson) {
        app = appState;
        schemaToJson = toJson;
        restorePreferences();

        Object.values(fields).forEach(id => element(id).addEventListener('change', () => {
            savePreferences();
            render();
        }));
        element('export-modal-close').addEventListener('click', close);
        element('export-modal-close-btn').addEventListener('click', close);
        element('export-copy').addEventListener('click', copy);
        element('export-download').addEventListener('click', download);

        // The colored code sits behind the text box, so they scroll together
        const output = element('export-output');
        output.addEventListener('scroll', () => {
            const code = element('export-highlight');
            code.scrollTop = output.scrollTop;
            code.scrollLeft = output.scrollLeft;
        });
    }

    root.ExportScreen = { init, open };
})(self);
