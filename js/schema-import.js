// Turns pasted JSON, SQL or DBML into a schema for the canvas.
//
// The SQL and DBML parsers return a draft:
//   tables:      [{ name, schema, color, columns, indexes }]
//   columns:     [{ name, type: { words, args, isArray }, isPrimaryKey, isNotNull, ... }]
//   foreignKeys: [{ table, columns, target, targetColumns, onDelete, onUpdate, name }]
//                where table is one of the tables and target is a name such as ['public', 'users']
//   enums:       a Set with the lowercase names of custom list types
//   warnings:    [text]
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('./schema.js'), require('./project-file.js'), require('./sql-parser.js'), require('./dbml.js'));
    } else {
        root.SchemaImport = factory(root.Schema, root.ProjectFile, root.SqlParser, root.Dbml);
    }
})(typeof self !== 'undefined' ? self : this, function (Schema, ProjectFile, SqlParser, Dbml) {
    // Types that only one database has, and the closest one in the designer
    const TYPE_ALIASES = {
        tinytext: 'text', mediumtext: 'text', longtext: 'text', ntext: 'text', clob: 'text',
        tinyblob: 'blob', mediumblob: 'blob', longblob: 'blob', image: 'blob', varbinary: 'blob', binary: 'blob',
        mediumint: 'int', number: 'decimal', bit: 'boolean',
        datetime2: 'datetime', smalldatetime: 'datetime', uniqueidentifier: 'uuid'
    };
    const TEXT_WITH_LENGTH = /^(varchar|character varying|nvarchar|varchar2|nvarchar2)$/;
    const TYPE_NAME = /^[a-z][a-z0-9_ ]*$/;

    // Returns { type, length } and reports anything that is lost through `warn`
    function readType({ words, args, isArray }, enums, warn) {
        const isUnsigned = words.some(word => /^unsigned$/i.test(word));
        const name = words.filter(word => !/^(unsigned|signed|zerofill)$/i.test(word)).join(' ').toLowerCase();
        if (isUnsigned) warn('unsigned was left out');

        if (isArray) {
            warn('list type was changed to text');
            return { type: 'text' };
        }
        if (name === 'enum' || name === 'set' || enums.has(name)) {
            warn('list of allowed values was changed to varchar');
            return { type: 'varchar', length: Schema.DEFAULT_VARCHAR_LENGTH };
        }
        if (!name) {
            warn('no type was given, so it is text');
            return { type: 'text' };
        }
        if (TEXT_WITH_LENGTH.test(name)) {
            const length = args.length ? Number(args[0]) : Schema.DEFAULT_VARCHAR_LENGTH;
            // varchar(max) and lengths that MySQL can't store
            return Schema.isValidLength(length) ? { type: 'varchar', length } : { type: 'text' };
        }
        if (name === 'tinyint' && args[0] === '1') return { type: 'boolean' };

        const type = Object.hasOwn(TYPE_ALIASES, name) ? TYPE_ALIASES[name] : name;
        if (!TYPE_NAME.test(type)) {
            warn('unknown type was changed to text');
            return { type: 'text' };
        }
        // Other types with a number in brackets only change how values are shown, as in int(11)
        const keepsArgs = /^(decimal|numeric|char|character|nchar)$/.test(type) && args.length > 0 &&
            args.length <= 2 && args.every(arg => /^\d+$/.test(arg));
        return { type: keepsArgs ? `${type}(${args.join(',')})` : type };
    }

    // Place tables so that foreign keys point from left to right. Tables that are already on
    // the canvas keep their place and color.
    function arrange(tables, foreignKeys, existing) {
        const GAP = 100, MAX_HEIGHT = 1100;
        const previous = new Map(Object.values(existing).map(table => [table.name.toLowerCase(), table]));
        const level = new Map(tables.map(table => [table, 0]));

        // Move each target to the right of its sources. The limit stops circular links.
        for (let pass = 0, moved = true; moved && pass < Math.min(tables.length, 8); pass++) {
            moved = false;
            foreignKeys.forEach(({ table, targetTable }) => {
                if (table !== targetTable && level.get(targetTable) <= level.get(table)) {
                    level.set(targetTable, level.get(table) + 1);
                    moved = true;
                }
            });
        }

        const placed = tables.map(table => previous.get(table.name.toLowerCase())).filter(Boolean);
        let x = placed.length ? Math.max(...placed.map(table => table.x)) + 350 : 50;
        [...new Set(level.values())].sort((a, b) => a - b).forEach(current => {
            let y = 50;
            let width = 0;
            tables.filter(table => level.get(table) === current).forEach(table => {
                const old = previous.get(table.name.toLowerCase());
                if (old) {
                    table.x = old.x;
                    table.y = old.y;
                    table.color = table.color || old.color;
                    return;
                }
                const height = 110 + table.columns.length * 36;
                if (y > 50 && y + height > MAX_HEIGHT) {
                    x += width + GAP;
                    y = 50;
                    width = 0;
                }
                table.x = x;
                table.y = y;
                y += height + 40;
                const longest = Math.max(0, ...table.columns.map(column =>
                    column.name.length + Schema.displayType(column).length));
                width = Math.max(width, 200, 80 + longest * 9);
            });
            if (width) x += width + GAP;
        });
    }

    function fromDraft(draft, existing = {}) {
        const warnings = [...draft.warnings];
        if (draft.tables.length === 0) throw new Error('No tables were found.');

        const nameCounts = new Map();
        draft.tables.forEach(({ name }) => {
            nameCounts.set(name.toLowerCase(), (nameCounts.get(name.toLowerCase()) || 0) + 1);
        });

        const tables = draft.tables.map(table => {
            const columns = [];
            table.columns.forEach(({ type, ...column }) => {
                const label = `${table.name}.${column.name}`;
                if (Schema.hasColumn(columns, column.name)) {
                    warnings.push(`${label} is defined twice. The first one was kept.`);
                    return;
                }
                columns.push({
                    ...column,
                    ...readType(type, draft.enums, message => warnings.push(`${label}: ${message}.`))
                });
            });
            // Tables in different database schemas can share a name
            const isShared = nameCounts.get(table.name.toLowerCase()) > 1 && table.schema;
            return {
                name: isShared ? `${table.schema}_${table.name}` : table.name,
                color: table.color,
                columns,
                indexes: table.indexes
            };
        });

        const findColumn = (table, name) =>
            table.columns.find(column => column.name.toLowerCase() === name.toLowerCase());

        function findTarget(path) {
            const [name, schema] = [...path].reverse().map(part => part.toLowerCase());
            const matches = draft.tables.filter(table => table.name.toLowerCase() === name);
            const match = matches.find(table => (table.schema?.toLowerCase() || undefined) === schema) || matches[0];
            return match && tables[draft.tables.indexOf(match)];
        }

        const foreignKeys = [];
        draft.foreignKeys.forEach(key => {
            const table = tables[draft.tables.indexOf(key.table)];
            const label = `${table.name}.${key.columns.join(', ')}`;
            const targetTable = findTarget(key.target);
            if (!targetTable) {
                warnings.push(`${label} points to ${key.target.join('.')}, which isn't in the text.`);
                return;
            }
            const sources = key.columns.map(name => findColumn(table, name));
            const targets = key.targetColumns
                ? key.targetColumns.map(name => findColumn(targetTable, name))
                : targetTable.columns.filter(column => column.isPrimaryKey);
            if (sources.length !== targets.length || ![...sources, ...targets].every(Boolean)) {
                warnings.push(`${label} is not a complete foreign key.`);
                return;
            }
            if (sources.some(column => column.isForeignKey)) {
                warnings.push(`${label} already has a foreign key, so the one to ${targetTable.name} was left out.`);
                return;
            }

            // Columns that share a name form one foreign key
            const name = key.name || (sources.length > 1 ? `fk_${table.name}_${key.columns.join('_')}` : undefined);
            sources.forEach((column, i) => {
                column.isForeignKey = true;
                column.references = { table: `t${tables.indexOf(targetTable)}`, column: targets[i].name };
                if (key.onDelete) column.references.onDelete = key.onDelete;
                if (key.onUpdate) column.references.onUpdate = key.onUpdate;
                if (name) column.references.name = name;
            });
            foreignKeys.push({ table, targetTable });
        });

        // Use the names as they are written in the columns
        tables.forEach(table => {
            if (table.indexes.length === 0) {
                delete table.indexes;
                return;
            }
            table.indexes = table.indexes
                .map(item => ({ ...item, columns: item.columns.map(name => findColumn(table, name)?.name) }))
                .filter(item => item.columns.every(Boolean));
        });

        arrange(tables, foreignKeys, existing);
        const schema = Schema.normalizeSchema({
            tables: Object.fromEntries(tables.map((table, i) => [`t${i}`, table]))
        });
        return { ...schema, warnings: [...warnings, ...schema.warnings] };
    }

    // Answers from an AI often have text around the code
    function extractCode(text) {
        const blocks = [...text.matchAll(/^[ \t]*```[^\n]*\n([\s\S]*?)^[ \t]*```/gm)].map(match => match[1]);
        return (blocks.length ? blocks.join('\n') : text.replace(/^\uFEFF/, '')).trim();
    }

    // Read a schema in any supported format. `existing` holds the tables on the canvas.
    // Returns the same as Schema.normalizeSchema and throws if the text can't be used.
    function parse(text, existing) {
        const code = extractCode(text);
        if (/^[{[]/.test(code)) return Schema.normalizeSchema(JSON.parse(code));
        if (/^\s*Table\s+[^;(]+\{/im.test(code)) return fromDraft(Dbml.parse(code), existing);
        if (/\bcreate\s+(\w+\s+)*table\b/i.test(code)) return fromDraft(SqlParser.parse(code), existing);
        throw new Error('This is not a JSON schema, SQL with CREATE TABLE statements, or DBML.');
    }

    // The same, with the project name when the text has one. This is what the page uses.
    function parseFile(text, existing) {
        const code = extractCode(text);
        return /^[{[]/.test(code) ? ProjectFile.parse(code) : { name: '', schema: parse(text, existing) };
    }

    return { parse, parseFile };
});
