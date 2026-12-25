// Finds the parts of a schema that a database would reject, before the SQL is run.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('./schema.js'));
    } else {
        root.SchemaCheck = factory(root.Schema);
    }
})(typeof self !== 'undefined' ? self : this, function (Schema) {
    const KNOWN_TYPES = {
        postgres: ['smallint', 'int', 'bigint', 'decimal', 'float', 'real', 'double precision', 'boolean',
            'char', 'varchar', 'text', 'date', 'time', 'timetz', 'timestamp', 'timestamptz', 'json', 'jsonb',
            'uuid', 'bytea', 'interval', 'inet', 'cidr', 'macaddr', 'money', 'bit', 'bit varying', 'xml',
            'tsvector', 'tsquery', 'point', 'line', 'box', 'path', 'polygon', 'circle', 'name', 'oid',
            'int4range', 'int8range', 'numrange', 'tsrange', 'tstzrange', 'daterange'],
        mysql: ['tinyint', 'smallint', 'mediumint', 'int', 'bigint', 'tinyint unsigned', 'smallint unsigned',
            'mediumint unsigned', 'int unsigned', 'bigint unsigned', 'decimal', 'decimal unsigned', 'float',
            'float unsigned', 'double', 'double unsigned', 'bit', 'boolean', 'char', 'varchar', 'tinytext',
            'text', 'mediumtext', 'longtext', 'date', 'time', 'datetime', 'timestamp', 'year', 'json', 'binary',
            'varbinary', 'tinyblob', 'blob', 'mediumblob', 'longblob', 'geometry', 'point', 'linestring', 'polygon']
    };

    // MySQL's limits in bytes. A utf8mb4 character takes up to 4.
    const MAX_KEY_BYTES = 3072;
    const MAX_ROW_BYTES = 65535;

    const baseType = (column, dialect) => Schema.sqlType(column, dialect).replace(/\(.*\)/, '');
    const quoted = names => names.map(name => `"${name}"`).join(', ');

    // Bytes a column can take in a MySQL row or key
    function mysqlBytes(column) {
        const { type, length } = Schema.resolveType(column);
        if (type === 'varchar') return length * 4 + 2;
        if (type === 'char') return length * 4;
        if (type === 'uuid') return 36 * 4;
        const sized = /^(?:var)?binary\((\d+)\)$/.exec(Schema.sqlType(column, 'mysql'));
        return sized ? Number(sized[1]) + 2 : 8;
    }

    // Whether a foreign key column can point at a column of another type
    function canReference(source, target, dialect) {
        if (dialect === 'sqlite') return true;

        const from = baseType(source, dialect);
        const to = baseType(target, dialect);
        if (from === to) return true;

        const bothIn = group => group.includes(from) && group.includes(to);
        if (dialect === 'mysql') {
            return bothIn(['char', 'varchar']) || bothIn(['tinyint', 'boolean']) || bothIn(['datetime', 'timestamp']);
        }

        // PostgreSQL converts numbers only towards the wider kind
        const numberKind = type => [['smallint', 'int', 'bigint'], ['decimal'], ['float', 'real', 'double precision']]
            .findIndex(kind => kind.includes(type));
        if (numberKind(from) >= 0 && numberKind(to) >= 0) return numberKind(from) <= numberKind(to);

        return bothIn(['char', 'varchar', 'text']) || bothIn(['date', 'timestamp', 'timestamptz']) ||
            (from === 'time' && to === 'timetz');
    }

    // Why a column can't be part of a key or index, or null if it can
    function keyProblem(column, dialect) {
        const type = baseType(column, dialect);
        if (dialect === 'postgres' && type === 'json') return 'json';
        if (dialect === 'mysql' && /(text|blob|json)$/.test(type)) return type;
        return null;
    }

    // Returns a list of { table, column, message }. `column` is null for a problem with the
    // whole table. An empty list means nothing was found.
    function check(schema, dialect) {
        const { label, maxNameLength } = Schema.DIALECTS[dialect];
        const problems = [];
        const tables = Object.values(schema.tables);

        tables.forEach((table, tableIndex) => {
            const report = (message, column = null) =>
                problems.push({ table: table.name, column: column && column.name, message });
            const findColumn = name => table.columns.find(column => column.name === name);

            function checkName(name, column = null) {
                if (Schema.nameLength(name, dialect) > maxNameLength) {
                    report(`The name is too long. ${label} allows ${maxNameLength} ${dialect === 'postgres' ? 'bytes' : 'characters'}.`, column);
                }
                if (name.includes('\0') || (dialect === 'mysql' && name.endsWith(' '))) {
                    report('The name contains a character that isn\'t allowed, or ends with a space.', column);
                }
            }

            // PostgreSQL is the only one that always tells Users and users apart
            const sameName = other => (dialect === 'postgres'
                ? other.name === table.name
                : other.name.toLowerCase() === table.name.toLowerCase());
            if (tables.slice(0, tableIndex).some(sameName)) report('Another table already has this name.');

            checkName(table.name);
            if (table.columns.length === 0) {
                report(dialect === 'postgres'
                    ? 'The table has no columns.'
                    : `The table has no columns, so it is left out. ${label} needs at least one.`);
            }

            const keys = Schema.uniqueKeys(table);
            const primaryKey = table.columns.filter(column => column.isPrimaryKey).map(column => column.name);
            const indexes = (table.indexes || []).map(index => index.columns);

            table.columns.forEach(column => {
                checkName(column.name, column);

                const type = baseType(column, dialect);
                if (KNOWN_TYPES[dialect] && !KNOWN_TYPES[dialect].includes(type)) {
                    report(`${label} has no built-in type "${type}".`, column);
                }

                if (column.isAutoIncrement) {
                    if (!Schema.canAutoIncrement(column)) {
                        report('Only whole number columns can auto-increment.', column);
                    } else if (dialect === 'sqlite' && !(column.isPrimaryKey && primaryKey.length === 1)) {
                        report('SQLite can only auto-increment a column that is the whole primary key.', column);
                    } else if (dialect === 'mysql' && ![...keys, ...indexes].some(key => key[0] === column.name)) {
                        report('MySQL needs an auto-increment column to come first in a key or index.', column);
                    }
                } else if (column.default !== undefined) {
                    const { error } = Schema.defaultSql(column, dialect);
                    if (error) report(`The default value ${error}.`, column);
                }
            });

            if (dialect === 'mysql') {
                if (table.columns.filter(column => column.isAutoIncrement).length > 1) {
                    report('MySQL allows only one auto-increment column in a table.');
                }
                if (table.columns.reduce((total, column) => total + mysqlBytes(column), 0) > MAX_ROW_BYTES) {
                    report('The columns are too long together for one MySQL row. Shorten them or use text.');
                }
            }

            const foreignKeys = Schema.foreignKeys(schema, table);
            const blocked = new Set();
            [...keys, ...indexes, ...foreignKeys.map(key => key.columns)].forEach(names => {
                const columns = names.map(findColumn);
                columns.forEach(column => {
                    const type = keyProblem(column, dialect);
                    if (type && !blocked.has(column)) {
                        blocked.add(column);
                        report(`${label} can't use a ${type} column in a key or index.`, column);
                    }
                });
                if (dialect === 'mysql' && !columns.some(column => blocked.has(column)) &&
                    columns.reduce((total, column) => total + mysqlBytes(column), 0) > MAX_KEY_BYTES) {
                    columns.forEach(column => blocked.add(column));
                    report(`The key on ${quoted(names)} is too long for MySQL. Shorten the columns to ${Math.floor(MAX_KEY_BYTES / 4)} characters in total.`);
                }
            });

            foreignKeys.forEach(key => {
                const column = findColumn(key.columns[0]);
                const targetName = `${key.target.name}.${key.targetColumns.join(', ')}`;

                if (!Schema.uniqueKeys(key.target).some(unique => Schema.hasSameItems(unique, key.targetColumns)) ||
                    new Set(key.targetColumns).size !== key.targetColumns.length) {
                    const targetKey = key.target.columns.filter(other => other.isPrimaryKey);
                    const isPartOfKey = targetKey.length > key.targetColumns.length &&
                        key.targetColumns.every(name => targetKey.some(other => other.name === name));
                    report(isPartOfKey
                        ? `The foreign key covers only part of the primary key of "${key.target.name}". Add a column for each of ${quoted(targetKey.map(other => other.name))} and give them the same constraint name.`
                        : `The foreign key points to ${targetName}, which isn't a primary key or unique.`, column);
                }

                key.columns.forEach((name, index) => {
                    const source = findColumn(name);
                    const target = key.target.columns.find(other => other.name === key.targetColumns[index]);
                    if (!target) return;
                    if (!canReference(source, target, dialect)) {
                        report(`The type ${Schema.displayType(source)} doesn't match ${key.target.name}.${target.name}, which is ${Schema.displayType(target)}.`, source);
                    }
                    if ([key.onDelete, key.onUpdate].includes('SET NULL') && (source.isNotNull || source.isPrimaryKey)) {
                        report('The foreign key sets this column to NULL, but the column doesn\'t allow NULL.', source);
                    }
                });
            });
        });

        return problems;
    }

    return { check, canReference };
});
