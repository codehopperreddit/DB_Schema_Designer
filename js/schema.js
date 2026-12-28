// Schema logic with no DOM access: validating saved schemas and generating SQL.
// Loaded as a plain script in the browser and with require() in the tests.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('./reserved-words.js'));
    } else {
        root.Schema = factory(root.ReservedWords);
    }
})(typeof self !== 'undefined' ? self : this, function (ReservedWords) {
    // Increase this when files gain something older versions of the app can't read
    const FORMAT_VERSION = 2;
    const DEFAULT_COLOR = '#3498db';
    const DEFAULT_VARCHAR_LENGTH = 255;
    // The most characters MySQL can store in a utf8mb4 varchar
    const MAX_VARCHAR_LENGTH = 16383;
    const MAX_CHAR_LENGTH = 255;
    const DEFAULT_PRECISION = 10;
    const DEFAULT_SCALE = 2;
    // MySQL's limits. PostgreSQL allows more.
    const MAX_PRECISION = 65;
    const MAX_SCALE = 30;

    const REFERENCE_RULES = ['CASCADE', 'SET NULL', 'RESTRICT'];

    const INTEGER_TYPES = ['tinyint', 'smallint', 'mediumint', 'int', 'bigint'];

    // Other spellings of the designer's types, found in imported schemas
    const TYPE_ALIASES = {
        integer: 'int', int4: 'int', int2: 'smallint', int8: 'bigint',
        bool: 'boolean',
        'character varying': 'varchar', character: 'char', bpchar: 'char',
        numeric: 'decimal', dec: 'decimal',
        'double precision': 'double', float8: 'double', float4: 'real',
        bytea: 'blob',
        'timestamp without time zone': 'timestamp', 'timestamp with time zone': 'timestamptz',
        'time without time zone': 'time', 'time with time zone': 'timetz'
    };

    const SERIAL_TYPES = { smallserial: 'smallint', serial: 'int', bigserial: 'bigint' };

    // Types whose name differs from the one shown in the designer
    const DIALECTS = {
        postgres: {
            label: 'PostgreSQL',
            maxNameLength: 63,
            types: {
                tinyint: 'smallint', mediumint: 'int',
                'tinyint unsigned': 'smallint', 'smallint unsigned': 'int',
                'mediumint unsigned': 'int', 'int unsigned': 'bigint', 'bigint unsigned': 'bigint',
                datetime: 'timestamp', double: 'double precision', year: 'smallint',
                tinytext: 'text', mediumtext: 'text', longtext: 'text',
                blob: 'bytea', tinyblob: 'bytea', mediumblob: 'bytea', longblob: 'bytea',
                binary: 'bytea', varbinary: 'bytea'
            }
        },
        mysql: {
            label: 'MySQL',
            maxNameLength: 64,
            types: { uuid: 'char(36)', jsonb: 'json', timestamptz: 'timestamp', timetz: 'time', real: 'float' }
        },
        sqlite: {
            label: 'SQLite',
            maxNameLength: Infinity,
            types: {
                tinyint: 'integer', smallint: 'integer', mediumint: 'integer', int: 'integer', bigint: 'integer',
                'tinyint unsigned': 'integer', 'smallint unsigned': 'integer', 'mediumint unsigned': 'integer',
                'int unsigned': 'integer', 'bigint unsigned': 'integer',
                float: 'real', double: 'real',
                // SQLite has no date, JSON or UUID types
                date: 'text', datetime: 'text', timestamp: 'text', timestamptz: 'text', time: 'text', timetz: 'text',
                json: 'text', jsonb: 'text', uuid: 'text'
            }
        }
    };

    // Types are written into the SQL unquoted, so only accept things shaped like a type
    const TYPE_PATTERN = /^[a-z][a-z0-9_ ]*(\(\s*\d+\s*(,\s*\d+\s*)?\)[a-z ]*)?$/i;

    function isObject(value) {
        return value !== null && typeof value === 'object';
    }

    function isValidLength(length) {
        return Number.isInteger(length) && length >= 1 && length <= MAX_VARCHAR_LENGTH;
    }

    function isIntegerBetween(value, min, max) {
        return Number.isInteger(value) && value >= min && value <= max;
    }

    // Look up a word from a file without matching built-in properties such as 'constructor'
    function lookUp(map, key) {
        return Object.hasOwn(map, key) ? map[key] : undefined;
    }

    // Split a column's type into its name and size, using one spelling for each type.
    // The size can be part of the type text, as in varchar(50), or in the column's own fields.
    function resolveType(column) {
        const text = column.type.toLowerCase().replace(/\s+/g, ' ').trim();
        const match = /^([^(]+?) ?(?:\( ?(\d+) ?(?:, ?(\d+) ?)?\) ?(.*))?$/.exec(text);
        if (!match) return { type: text };

        const spelled = match[4] ? `${match[1]} ${match[4]}` : match[1];
        const size = match[2] === undefined ? [] : [match[2], match[3]].filter(Boolean).map(Number);
        const isUnsigned = / unsigned$/.test(spelled);
        const bare = spelled.replace(/ unsigned$/, '');
        const type = lookUp(TYPE_ALIASES, bare) || bare;

        const serialType = lookUp(SERIAL_TYPES, type);
        if (serialType) {
            return { type: serialType, isAutoIncrement: true };
        }
        if (type === 'tinyint' && size[0] === 1) {
            // How MySQL stores a boolean
            return { type: 'boolean' };
        }
        if (INTEGER_TYPES.includes(type)) {
            // The number in int(11) is only a display width
            return { type: isUnsigned ? `${type} unsigned` : type };
        }
        if (type === 'varchar') {
            const length = column.length || size[0] || DEFAULT_VARCHAR_LENGTH;
            return length > MAX_VARCHAR_LENGTH ? { type: 'text' } : { type, length };
        }
        if (type === 'char') {
            return { type, length: column.length || size[0] || 1 };
        }
        if (type === 'decimal') {
            const hasSize = size.length > 0;
            const precision = Math.min(column.precision || size[0] || DEFAULT_PRECISION, MAX_PRECISION);
            const scale = column.scale ?? (hasSize ? size[1] || 0 : DEFAULT_SCALE);
            return { type, precision, scale: Math.min(scale, precision, MAX_SCALE) };
        }
        return { type: isUnsigned ? spelled : type, size };
    }

    function formatType({ type, length, precision, scale, size }) {
        if (length) return `${type}(${length})`;
        if (precision) return `${type}(${precision},${scale})`;
        return size && size.length > 0 ? `${type}(${size.join(',')})` : type;
    }

    // Type as shown in the designer, e.g. varchar(255)
    function displayType(column) {
        return formatType(resolveType(column));
    }

    // Type as written in the SQL for one database
    function sqlType(column, dialect) {
        const resolved = resolveType(column);
        const translated = lookUp(DIALECTS[dialect].types, resolved.type);
        if (!translated) return formatType(resolved);

        const keepsSize = /^(datetime|time|timestamp)/.test(resolved.type) && dialect !== 'sqlite';
        return keepsSize ? formatType({ type: translated, size: resolved.size }) : translated;
    }

    function canAutoIncrement(column) {
        return INTEGER_TYPES.includes(resolveType(column).type.replace(/ unsigned$/, ''));
    }

    // Databases compare table names without case on some systems, so treat them as equal
    function hasTable(tables, name, ignoreId = null) {
        return Object.values(tables).some(table =>
            table.id !== ignoreId && table.name.toLowerCase() === name.toLowerCase());
    }

    // Column names must be unique within a table. MySQL compares them without case.
    function hasColumn(columns, name, ignoreIndex = -1) {
        return columns.some((column, index) =>
            index !== ignoreIndex && column.name.toLowerCase() === name.toLowerCase());
    }

    function normalizeColumn(column, tableName) {
        if (!isObject(column) || typeof column.name !== 'string' || !column.name.trim()) {
            throw new Error(`Table "${tableName}" has a column without a name.`);
        }
        if (typeof column.type !== 'string' || !TYPE_PATTERN.test(column.type)) {
            throw new Error(`Column "${tableName}.${column.name}" has an invalid type.`);
        }

        const { type, isAutoIncrement, size, ...sizes } = resolveType({
            type: column.type,
            length: isIntegerBetween(column.length, 1, MAX_VARCHAR_LENGTH) ? column.length : undefined,
            precision: isIntegerBetween(column.precision, 1, MAX_PRECISION) ? column.precision : undefined,
            scale: isIntegerBetween(column.scale, 0, MAX_SCALE) ? column.scale : undefined
        });
        const result = {
            name: column.name,
            type: formatType({ type, size }),
            isPrimaryKey: Boolean(column.isPrimaryKey),
            isNotNull: Boolean(column.isNotNull),
            isForeignKey: false,
            references: null,
            ...sizes
        };
        // Optional settings are only stored when they are used
        if (column.isUnique) result.isUnique = true;
        if ((column.isAutoIncrement || isAutoIncrement) && canAutoIncrement(result)) {
            result.isAutoIncrement = true;
        }
        if (['string', 'number', 'boolean'].includes(typeof column.default) && column.default !== '') {
            result.default = String(column.default);
        }
        if (typeof column.comment === 'string' && column.comment.trim()) {
            result.comment = column.comment.trim();
        }
        // Which column of an imported file this came from
        if (Number.isInteger(column.importField)) result.importField = column.importField;
        return result;
    }

    // Keep the indexes whose columns all exist
    function normalizeIndexes(indexes, columns) {
        if (!Array.isArray(indexes)) return [];
        return indexes.filter(index =>
            isObject(index) && Array.isArray(index.columns) && index.columns.length > 0 &&
            new Set(index.columns).size === index.columns.length &&
            index.columns.every(name => columns.some(column => column.name === name))
        ).map(index => ({
            name: typeof index.name === 'string' ? index.name.trim() : '',
            columns: [...index.columns],
            isUnique: Boolean(index.isUnique)
        }));
    }

    // The optional parts of a foreign key: its rules and its constraint name
    function referenceSettings(reference) {
        const settings = {};
        ['onDelete', 'onUpdate'].forEach(key => {
            const rule = typeof reference[key] === 'string' ? reference[key].toUpperCase() : '';
            if (REFERENCE_RULES.includes(rule)) settings[key] = rule;
        });
        if (typeof reference.name === 'string' && reference.name.trim()) {
            settings.name = reference.name.trim();
        }
        return settings;
    }

    // Settings in a file that this version doesn't know, so would be lost
    function ignoredSettings(original, result) {
        return Object.keys(original).filter(key => original[key] && !(key in result));
    }

    // Check a parsed schema file and return a clean copy, without touching the original.
    // Throws if the file can't be used. Foreign keys that point at something missing and
    // settings this version doesn't know are left out and described in `warnings`.
    function normalizeSchema(schema) {
        if (!isObject(schema) || !isObject(schema.tables)) {
            throw new Error('Invalid schema format.');
        }

        const tables = {};
        const relationships = [];
        const warnings = [];
        if (schema.formatVersion > FORMAT_VERSION) {
            warnings.push('This file was made by a newer version of the designer, so parts of it may be missing.');
        }
        const warnIgnored = (name, original, result) => {
            const ignored = ignoredSettings(original, result);
            if (ignored.length > 0) warnings.push(`${name} has settings that were left out: ${ignored.join(', ')}.`);
        };
        // Sizes that don't apply to a column's type have no effect, so they aren't reported
        const sizeFields = { length: true, precision: true, scale: true };
        const newIds = new Map();
        const sources = [];

        // Ids are also used as element ids, so number them again instead of trusting the file
        Object.entries(schema.tables).forEach(([oldId, table], index) => {
            if (!isObject(table) || typeof table.name !== 'string' || !table.name.trim()) {
                throw new Error(`Table "${oldId}" has no name.`);
            }
            if (table.columns !== undefined && !Array.isArray(table.columns)) {
                throw new Error(`Table "${table.name}" has an invalid column list.`);
            }

            const id = `table_${index + 1}`;
            const columns = [];
            (table.columns || []).forEach(column => {
                const normalized = normalizeColumn(column, table.name);
                if (hasColumn(columns, normalized.name)) {
                    throw new Error(`Table "${table.name}" has two columns named "${normalized.name}".`);
                }
                warnIgnored(`${table.name}.${normalized.name}`, column, { ...sizeFields, ...normalized });
                columns.push(normalized);
            });

            newIds.set(oldId, id);
            sources.push({ id, columns: table.columns || [] });
            tables[id] = {
                id,
                name: table.name,
                x: Number.isFinite(table.x) ? table.x : 50,
                y: Number.isFinite(table.y) ? table.y : 50,
                color: /^#[0-9a-f]{3,8}$/i.test(table.color) ? table.color : DEFAULT_COLOR,
                columns
            };
            if (table.collapsed) tables[id].collapsed = true;

            const indexes = normalizeIndexes(table.indexes, columns);
            if (indexes.length > 0) tables[id].indexes = indexes;
            if (Array.isArray(table.indexes) && indexes.length < table.indexes.length) {
                warnings.push(`${table.name} had an index on a column that doesn't exist.`);
            }
            // Links the table to the rows it was imported with
            if (typeof table.importId === 'string') tables[id].importId = table.importId;
            // A dropped index has its own warning
            warnIgnored(table.name, table, { ...tables[id], indexes: true });
        });

        const findColumn = (tableId, name) =>
            tableId && tables[tableId].columns.find(column => column.name === name);

        function link(sourceTable, sourceColumn, targetTable, targetColumn, settings = {}) {
            const column = findColumn(sourceTable, sourceColumn);
            if (!column || !findColumn(targetTable, targetColumn)) return false;
            if (column.isForeignKey) return true;

            column.isForeignKey = true;
            column.references = { table: targetTable, column: targetColumn, ...settings };
            relationships.push({
                id: `relationship_${relationships.length + 1}`,
                sourceTable,
                sourceColumn,
                targetTable,
                targetColumn
            });
            return true;
        }

        // The column's own reference comes first: files saved by older versions can hold
        // relationships that still use a column's previous name.
        sources.forEach(({ id, columns }) => {
            columns.forEach(column => {
                if (!column.isForeignKey || !isObject(column.references)) return;
                const target = newIds.get(column.references.table);
                const settings = referenceSettings(column.references);
                if (!link(id, column.name, target, column.references.column, settings)) {
                    warnings.push(`${tables[id].name}.${column.name} pointed to a column that no longer exists.`);
                }
            });
        });

        // Then any relationship that only appears in the relationship list
        (Array.isArray(schema.relationships) ? schema.relationships : []).forEach(rel => {
            if (!isObject(rel)) return;
            const source = newIds.get(rel.sourceTable);
            const target = newIds.get(rel.targetTable);
            if (link(source, rel.sourceColumn, target, rel.targetColumn)) return;

            const name = `${source ? tables[source].name : rel.sourceTable}.${rel.sourceColumn}`;
            const alreadyReported = warnings.some(warning => warning.startsWith(`${name} `));
            const renamed = source && target && !findColumn(source, rel.sourceColumn) &&
                tables[source].columns.some(column =>
                    column.isForeignKey && column.references.table === target);
            if (!alreadyReported && !renamed) {
                warnings.push(`${name} is not a complete foreign key.`);
            }
        });

        return { tables, relationships, warnings };
    }

    // Point a table's indexes at a column's new name, or drop the column from them
    function renameIndexColumn(table, oldName, newName) {
        (table.indexes || []).forEach(index => {
            index.columns = index.columns.map(name => (name === oldName ? newName : name));
        });
    }

    function removeIndexColumn(table, name) {
        if (!table.indexes) return;
        // An index on the remaining columns could mean something else, so remove all of it
        table.indexes = table.indexes.filter(index => !index.columns.includes(name));
        if (table.indexes.length === 0) delete table.indexes;
    }

    function quoteIdentifier(name, dialect) {
        return dialect === 'mysql'
            ? '`' + name.replace(/`/g, '``') + '`'
            : '"' + name.replace(/"/g, '""') + '"';
    }

    function quoteText(text, dialect) {
        const escaped = dialect === 'mysql' ? text.replace(/\\/g, '\\\\') : text;
        return `'${escaped.replace(/'/g, "''")}'`;
    }

    function primaryKeyColumns(table) {
        return table.columns.filter(column => column.isPrimaryKey).map(column => column.name);
    }

    // Every set of columns that is unique in a table, starting with the primary key
    function uniqueKeys(table) {
        const primaryKey = primaryKeyColumns(table);
        return [
            ...(primaryKey.length > 0 ? [primaryKey] : []),
            ...table.columns.filter(column => column.isUnique).map(column => [column.name]),
            ...(table.indexes || []).filter(index => index.isUnique).map(index => index.columns)
        ];
    }

    const hasSameItems = (a, b) => a.length === b.length && a.every(item => b.includes(item));

    // The foreign keys of a table. Columns that share a constraint name and a target table
    // form one key.
    function foreignKeys(schema, table) {
        const keys = [];
        table.columns.forEach(column => {
            const reference = column.isForeignKey && column.references;
            const target = reference && schema.tables[reference.table];
            if (!target) return;

            let key = reference.name &&
                keys.find(other => other.name === reference.name && other.target === target);
            if (!key) {
                key = { name: reference.name || '', target, columns: [], targetColumns: [] };
                keys.push(key);
            }
            key.columns.push(column.name);
            key.targetColumns.push(reference.column);
            key.onDelete = key.onDelete || reference.onDelete;
            key.onUpdate = key.onUpdate || reference.onUpdate;
        });

        // MySQL needs the columns in the same order as the key they point to
        keys.forEach(key => {
            const targetKey = uniqueKeys(key.target).find(columns => hasSameItems(columns, key.targetColumns));
            if (!targetKey) return;
            key.columns = targetKey.map(name => key.columns[key.targetColumns.indexOf(name)]);
            key.targetColumns = targetKey;
        });
        return keys;
    }

    function isRealDate(text) {
        const date = new Date(`${text}T00:00:00Z`);
        return !isNaN(date) && date.toISOString().startsWith(text);
    }

    const isTime = text => /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,6})?)?$/.test(text);

    // A column's default value as SQL. Returns { sql } or, if it doesn't fit the type, { error }.
    function defaultSql(column, dialect) {
        const { type, length, size } = resolveType(column);
        const value = column.default;
        const text = value.trim();
        const isMysql = dialect === 'mysql';
        // MySQL only accepts these as an expression, which has brackets
        const expression = sql => ({ sql: isMysql ? `(${sql})` : sql });

        if (canAutoIncrement(column)) {
            return /^[+-]?\d+$/.test(text) ? { sql: text } : { error: 'must be a whole number' };
        }
        if (['decimal', 'float', 'double', 'real'].includes(type)) {
            return /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(text) ? { sql: text } : { error: 'must be a number' };
        }
        if (type === 'boolean') {
            if (/^(true|1)$/i.test(text)) return { sql: 'TRUE' };
            if (/^(false|0)$/i.test(text)) return { sql: 'FALSE' };
            return { error: 'must be true or false' };
        }

        const isNow = /^(now|current_timestamp|current_date|current_time)(\(\))?$/i.test(text);
        if (type === 'date') {
            if (isNow) return expression('CURRENT_DATE');
            return isRealDate(text) ? { sql: quoteText(text, dialect) } : { error: 'must be a date like 2025-01-31, or CURRENT_DATE' };
        }
        if (type === 'time' || type === 'timetz') {
            if (isNow) return expression('CURRENT_TIME');
            return isTime(text) ? { sql: quoteText(text, dialect) } : { error: 'must be a time like 09:30, or CURRENT_TIME' };
        }
        if (['datetime', 'timestamp', 'timestamptz'].includes(type)) {
            // MySQL needs the same number of decimals here as in the type
            const decimals = isMysql && size && size.length > 0 ? `(${size[0]})` : '';
            if (isNow) return { sql: `CURRENT_TIMESTAMP${decimals}` };
            const [date, time, ...rest] = text.split(/[ T]/);
            return isRealDate(date) && (time === undefined || isTime(time)) && rest.length === 0
                ? { sql: quoteText(text, dialect) }
                : { error: 'must be a date and time like 2025-01-31 09:30, or CURRENT_TIMESTAMP' };
        }
        if (type === 'uuid') {
            if (/^(gen_random_uuid|uuid|uuid_generate_v4)\(\)$/i.test(text)) {
                if (dialect === 'sqlite') return { error: 'can\'t be generated, because SQLite has no UUID function' };
                return expression(isMysql ? 'UUID()' : 'gen_random_uuid()');
            }
            return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text)
                ? { sql: quoteText(text, dialect) }
                : { error: 'must be a UUID or gen_random_uuid()' };
        }
        if (type === 'json' || type === 'jsonb') {
            try {
                JSON.parse(text);
            } catch {
                return { error: 'must be valid JSON' };
            }
            return expression(quoteText(text, dialect));
        }
        if (type.endsWith('blob') || type.endsWith('binary')) {
            return { error: 'isn\'t supported for binary columns' };
        }

        // Text. Two quotes stand for an empty text, because an empty field means no default.
        const content = value === "''" ? '' : value;
        if (length && [...content].length > length) return { error: `is longer than ${length} characters` };
        return type.endsWith('text') ? expression(quoteText(content, dialect)) : { sql: quoteText(content, dialect) };
    }

    // Databases count and cut names in their own way: PostgreSQL by bytes, MySQL by characters
    function nameLength(name, dialect) {
        return dialect === 'postgres' ? new TextEncoder().encode(name).length : name.length;
    }

    function hash(text) {
        let value = 2166136261;
        for (const char of text) {
            value = Math.imul(value ^ char.codePointAt(0), 16777619) >>> 0;
        }
        return value.toString(16).padStart(8, '0');
    }

    // Returns a function that makes names for constraints and indexes that are short enough
    // and not used yet
    function nameMaker(dialect, usedNames) {
        const used = new Set(usedNames.map(name => name.toLowerCase()));
        const max = DIALECTS[dialect].maxNameLength;

        const shorten = name => {
            if (nameLength(name, dialect) <= max) return name;
            const characters = [...name];
            while (nameLength(characters.join(''), dialect) > max - 9) characters.pop();
            return `${characters.join('')}_${hash(name)}`;
        };

        return wanted => {
            let name = shorten(wanted);
            for (let i = 2; used.has(name.toLowerCase()); i++) {
                name = shorten(`${wanted}_${i}`);
            }
            used.add(name.toLowerCase());
            return name;
        };
    }

    // Generate the SQL that creates the schema in 'postgres', 'mysql' or 'sqlite'. Options:
    //   existing: what to do with tables that already exist: 'error' (default), 'drop' or 'skip'
    //   transaction: undo everything if one statement fails. MySQL can't do this.
    //   indexForeignKeys: add an index for each foreign key. MySQL always has one.
    //   plainNames: only quote names that need it
    //   beforeForeignKeys: SQL to add between the tables and the foreign keys
    function toSql(schema, dialect, options = {}) {
        const { existing = 'error', transaction = false, indexForeignKeys = false, plainNames = false,
            beforeForeignKeys = '' } = options;
        const isMysql = dialect === 'mysql';
        const isSqlite = dialect === 'sqlite';
        const isPostgres = dialect === 'postgres';
        const skipExisting = existing === 'skip';

        const quote = name => (plainNames && /^[a-z_][a-z0-9_]*$/.test(name) && !ReservedWords.has(name)
            ? name
            : quoteIdentifier(name, dialect));
        const quoteAll = names => names.map(quote).join(', ');
        const singleLine = text => text.replace(/\s+/g, ' ');

        const allTables = Object.values(schema.tables);
        // Only PostgreSQL allows a table without columns
        const tables = allTables.filter(table => isPostgres || table.columns.length > 0);
        const makeName = nameMaker(dialect, allTables.map(table => table.name));

        // MySQL can't add a foreign key only if it's missing, and SQLite can't add one at all,
        // so there they go inside CREATE TABLE
        const inlineForeignKeys = isSqlite || (isMysql && skipExisting);

        const keysByTable = new Map(tables.map(table => [table, foreignKeys(schema, table).map(key => {
            // MySQL names them itself, without clashes between tables
            const name = key.name || (isPostgres ? `fk_${table.name}_${key.columns.join('_')}` : '');
            return {
                columns: key.columns,
                sql: (name ? `CONSTRAINT ${quote(makeName(name))} ` : '') +
                    `FOREIGN KEY (${quoteAll(key.columns)}) ` +
                    `REFERENCES ${quote(key.target.name)} (${quoteAll(key.targetColumns)})` +
                    (key.onDelete ? ` ON DELETE ${key.onDelete}` : '') +
                    (key.onUpdate ? ` ON UPDATE ${key.onUpdate}` : '')
            };
        })]));

        const indexesByTable = new Map(tables.map(table => {
            const indexes = [...(table.indexes || [])];
            if (indexForeignKeys && !isMysql) {
                keysByTable.get(table).forEach(({ columns }) => {
                    // An index that starts with the same columns already does the job
                    const isCovered = [...uniqueKeys(table), ...indexes.map(index => index.columns)]
                        .some(covered => hasSameItems(covered.slice(0, columns.length), columns));
                    if (!isCovered) indexes.push({ name: '', columns, isUnique: false });
                });
            }
            return [table, indexes.map(index => ({
                ...index,
                name: makeName(index.name || `${index.isUnique ? 'uq' : 'idx'}_${table.name}_${index.columns.join('_')}`)
            }))];
        }));

        function columnSql(column, table) {
            const primaryKey = primaryKeyColumns(table);
            const isOnlyKey = column.isPrimaryKey && primaryKey.length === 1;
            const isAutoIncrement = column.isAutoIncrement && canAutoIncrement(column);
            if (isSqlite && isAutoIncrement && isOnlyKey) {
                return `${quote(column.name)} integer PRIMARY KEY AUTOINCREMENT`;
            }

            const parts = [quote(column.name), sqlType(column, dialect)];
            // SQLite allows NULL in a primary key unless told otherwise
            if (column.isNotNull || (isSqlite && column.isPrimaryKey)) parts.push('NOT NULL');
            if (isAutoIncrement && isPostgres) parts.push('GENERATED BY DEFAULT AS IDENTITY');
            if (isAutoIncrement && isMysql) parts.push('AUTO_INCREMENT');
            if (column.default !== undefined && !isAutoIncrement) {
                const { sql } = defaultSql(column, dialect);
                if (sql) parts.push(`DEFAULT ${sql}`);
            }
            if (column.isUnique && !isOnlyKey) parts.push('UNIQUE');
            if (column.comment && isMysql) parts.push(`COMMENT ${quoteText(column.comment, dialect)}`);
            return parts.join(' ');
        }

        const sections = [`-- Database schema for ${DIALECTS[dialect].label}`];
        const useTransaction = transaction && !isMysql;
        // Off while tables are replaced or point at tables that don't exist yet
        const pauseChecks = isSqlite || (isMysql && (skipExisting || existing === 'drop'));

        if (pauseChecks) {
            sections.push(isMysql ? 'SET FOREIGN_KEY_CHECKS = 0;' : 'PRAGMA foreign_keys = OFF;');
        }
        if (useTransaction) sections.push('BEGIN;');
        if (existing === 'drop' && tables.length > 0) {
            sections.push(tables.map(table =>
                `DROP TABLE IF EXISTS ${quote(table.name)}${isPostgres ? ' CASCADE' : ''};`).join('\n'));
        }

        allTables.forEach(table => {
            if (!tables.includes(table)) {
                sections.push(`-- Skipped ${singleLine(quoteIdentifier(table.name, dialect))}: ` +
                    `${DIALECTS[dialect].label} tables need at least one column`);
                return;
            }

            const lines = table.columns.map(column => {
                // SQLite can't store comments
                const note = column.comment && isSqlite ? `  -- ${singleLine(column.comment)}\n` : '';
                return `${note}  ${columnSql(column, table)}`;
            });

            const primaryKey = primaryKeyColumns(table);
            if (primaryKey.length > 0 && !lines.some(line => line.endsWith(' PRIMARY KEY AUTOINCREMENT'))) {
                lines.push(`  PRIMARY KEY (${quoteAll(primaryKey)})`);
            }
            if (isMysql) {
                indexesByTable.get(table).forEach(index => lines.push(
                    `  ${index.isUnique ? 'UNIQUE ' : ''}KEY ${quote(index.name)} (${quoteAll(index.columns)})`));
            }
            if (inlineForeignKeys) {
                keysByTable.get(table).forEach(key => lines.push(`  ${key.sql}`));
            }

            sections.push(`CREATE TABLE ${skipExisting ? 'IF NOT EXISTS ' : ''}${quote(table.name)} (\n` +
                `${lines.join(',\n')}\n);`);
        });

        if (!isMysql) {
            const indexes = tables.flatMap(table => indexesByTable.get(table).map(index =>
                `CREATE ${index.isUnique ? 'UNIQUE ' : ''}INDEX ${skipExisting ? 'IF NOT EXISTS ' : ''}` +
                `${quote(index.name)} ON ${quote(table.name)} (${quoteAll(index.columns)});`));
            if (indexes.length > 0) sections.push(indexes.join('\n'));
        }

        if (isPostgres) {
            const comments = tables.flatMap(table => table.columns.filter(column => column.comment).map(column =>
                `COMMENT ON COLUMN ${quote(table.name)}.${quote(column.name)} IS ${quoteText(column.comment, dialect)};`));
            if (comments.length > 0) sections.push(comments.join('\n'));
        }

        if (beforeForeignKeys.trim()) sections.push(beforeForeignKeys.trim());

        if (!inlineForeignKeys) {
            // Foreign keys come last so the order of the tables doesn't matter
            const statements = tables.flatMap(table => keysByTable.get(table).map(key =>
                `ALTER TABLE ${quote(table.name)} ADD ${key.sql};`));
            if (statements.length > 0) {
                sections.push(isPostgres && skipExisting
                    ? statements.map(ignoreDuplicate).join('\n')
                    : statements.join('\n'));
            }
        }

        if (useTransaction) sections.push('COMMIT;');
        if (pauseChecks) {
            sections.push(isMysql ? 'SET FOREIGN_KEY_CHECKS = 1;' : 'PRAGMA foreign_keys = ON;');
        }
        return `${sections.join('\n\n')}\n`;
    }

    // PostgreSQL has no ADD CONSTRAINT IF NOT EXISTS
    function ignoreDuplicate(statement) {
        let tag = '$fk$';
        while (statement.includes(tag)) tag = tag.replace(/\$$/, '_$');
        return `DO ${tag} BEGIN\n  ${statement}\nEXCEPTION WHEN duplicate_object THEN NULL;\nEND ${tag};`;
    }

    return {
        FORMAT_VERSION,
        DEFAULT_VARCHAR_LENGTH,
        MAX_VARCHAR_LENGTH,
        MAX_CHAR_LENGTH,
        DEFAULT_PRECISION,
        DEFAULT_SCALE,
        MAX_PRECISION,
        MAX_SCALE,
        DIALECTS,
        isValidLength,
        isIntegerBetween,
        resolveType,
        displayType,
        sqlType,
        canAutoIncrement,
        defaultSql,
        hasColumn,
        hasTable,
        hasSameItems,
        uniqueKeys,
        foreignKeys,
        nameLength,
        renameIndexColumn,
        removeIndexColumn,
        normalizeSchema,
        toSql
    };
});
