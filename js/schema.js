// Schema logic with no DOM access: validating saved schemas and generating SQL.
// Loaded as a plain script in the browser and with require() in the tests.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.Schema = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    // Increase this when files gain something older versions of the app can't read
    const FORMAT_VERSION = 1;
    const DEFAULT_COLOR = '#3498db';
    const DEFAULT_VARCHAR_LENGTH = 255;
    // The most characters MySQL can store in a utf8mb4 varchar
    const MAX_VARCHAR_LENGTH = 16383;

    // Types whose name differs from the one shown in the designer
    const SQL_TYPES = {
        postgres: { datetime: 'timestamp', double: 'double precision', blob: 'bytea' },
        mysql: {}
    };

    // Types are written into the SQL unquoted, so only accept things shaped like a type
    const TYPE_PATTERN = /^[a-z][a-z0-9_ ]*(\(\s*\d+\s*(,\s*\d+\s*)?\))?$/i;

    function isObject(value) {
        return value !== null && typeof value === 'object';
    }

    function isValidLength(length) {
        return Number.isInteger(length) && length >= 1 && length <= MAX_VARCHAR_LENGTH;
    }

    // Type as shown in the designer, e.g. varchar(255)
    function displayType(column) {
        return column.type === 'varchar'
            ? `varchar(${column.length || DEFAULT_VARCHAR_LENGTH})`
            : column.type;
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

        const result = {
            name: column.name,
            type: column.type,
            isPrimaryKey: Boolean(column.isPrimaryKey),
            isNotNull: Boolean(column.isNotNull),
            isForeignKey: false,
            references: null
        };
        if (column.type === 'varchar') {
            result.length = isValidLength(column.length) ? column.length : DEFAULT_VARCHAR_LENGTH;
        }
        // Which column of an imported file this came from
        if (Number.isInteger(column.importField)) result.importField = column.importField;
        return result;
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
                warnIgnored(`${table.name}.${normalized.name}`, column, { ...normalized, length: true });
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
            // Links the table to the rows it was imported with
            if (typeof table.importId === 'string') tables[id].importId = table.importId;
            warnIgnored(table.name, table, tables[id]);
        });

        const findColumn = (tableId, name) =>
            tableId && tables[tableId].columns.find(column => column.name === name);

        function link(sourceTable, sourceColumn, targetTable, targetColumn) {
            const column = findColumn(sourceTable, sourceColumn);
            if (!column || !findColumn(targetTable, targetColumn)) return false;
            if (column.isForeignKey) return true;

            column.isForeignKey = true;
            column.references = { table: targetTable, column: targetColumn };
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
                if (!link(id, column.name, target, column.references.column)) {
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

    function quoteIdentifier(name, dialect) {
        return dialect === 'mysql'
            ? '`' + name.replace(/`/g, '``') + '`'
            : '"' + name.replace(/"/g, '""') + '"';
    }

    // Generate CREATE TABLE statements for 'postgres' or 'mysql'. SQL in `beforeForeignKeys` runs
    // once the tables exist, while rows can still be added in any order.
    function toSql(schema, dialect, { beforeForeignKeys = '' } = {}) {
        const quote = name => quoteIdentifier(name, dialect);
        const sqlType = column => SQL_TYPES[dialect][column.type] || displayType(column);

        let output = `-- Database schema for ${dialect === 'mysql' ? 'MySQL' : 'PostgreSQL'}\n\n`;

        Object.values(schema.tables).forEach(table => {
            if (dialect === 'mysql' && table.columns.length === 0) {
                output += `-- Skipped ${quote(table.name).replace(/\s+/g, ' ')}: MySQL tables need at least one column\n\n`;
                return;
            }

            const lines = table.columns.map(column =>
                `  ${quote(column.name)} ${sqlType(column)}${column.isNotNull ? ' NOT NULL' : ''}`);

            const primaryKey = table.columns.filter(column => column.isPrimaryKey);
            if (primaryKey.length > 0) {
                lines.push(`  PRIMARY KEY (${primaryKey.map(column => quote(column.name)).join(', ')})`);
            }

            output += `CREATE TABLE ${quote(table.name)} (\n${lines.join(',\n')}\n);\n\n`;
        });

        output += beforeForeignKeys;

        // Foreign keys come last so the order of the tables doesn't matter
        schema.relationships.forEach(rel => {
            const source = schema.tables[rel.sourceTable];
            const target = schema.tables[rel.targetTable];
            if (!source || !target) return;

            const constraint = dialect === 'postgres'
                ? `CONSTRAINT ${quote(`fk_${source.name}_${rel.sourceColumn}`)} `
                : '';
            output += `ALTER TABLE ${quote(source.name)} ADD ${constraint}` +
                `FOREIGN KEY (${quote(rel.sourceColumn)}) ` +
                `REFERENCES ${quote(target.name)} (${quote(rel.targetColumn)});\n`;
        });

        return output;
    }

    return {
        FORMAT_VERSION,
        DEFAULT_VARCHAR_LENGTH,
        MAX_VARCHAR_LENGTH,
        isValidLength,
        displayType,
        hasColumn,
        normalizeSchema,
        toSql
    };
});
