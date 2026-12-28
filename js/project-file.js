// Reading and writing schema files and share links, with no DOM access.
// Loaded as a plain script in the browser and with require() in the tests.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('./schema.js'));
    } else {
        root.ProjectFile = factory(root.Schema);
    }
})(typeof self !== 'undefined' ? self : this, function (Schema) {
    const DEFAULT_NAME = 'Untitled project';
    const MAX_NAME_LENGTH = 100;
    const LINK_PREFIX = '#schema=';
    // A small link can unpack to something huge, so stop reading at this size
    const MAX_LINK_BYTES = 10 * 1024 * 1024;

    function cleanName(name) {
        return typeof name === 'string' ? name.trim().slice(0, MAX_NAME_LENGTH) : '';
    }

    function toDocument(schema, name) {
        return { formatVersion: Schema.FORMAT_VERSION, name, ...schema };
    }

    // Read a schema file. Throws if it can't be used.
    function parse(text) {
        const file = JSON.parse(text.replace(/^\uFEFF/, ''));
        return { name: cleanName(file && file.name), schema: Schema.normalizeSchema(file) };
    }

    // `name`, or `name 2`, `name 3`... if it is taken. Compared without case, like MySQL.
    function uniqueName(name, taken, separator = ' ') {
        const used = new Set([...taken].map(other => other.toLowerCase()));
        let result = name;
        for (let i = 2; used.has(result.toLowerCase()); i++) {
            result = `${name}${separator}${i}`;
        }
        return result;
    }

    // Put the tables of `added` to the right of the ones in `current`
    function merge(current, added) {
        const tables = {};
        const relationships = [];
        const renamed = [];
        const names = Object.values(current.tables).map(table => table.name);
        const right = Math.max(...Object.values(current.tables).map(table => table.x + 300));
        const left = Math.min(...Object.values(added.tables).map(table => table.x));

        // Prefixes keep the two sets of ids apart. normalizeSchema numbers them again.
        const copy = (schema, prefix, changeTable) => {
            Object.entries(schema.tables).forEach(([id, table]) => {
                tables[prefix + id] = changeTable({
                    ...table,
                    columns: table.columns.map(column => column.references
                        ? { ...column, references: { ...column.references, table: prefix + column.references.table } }
                        : column)
                });
            });
            schema.relationships.forEach(rel => relationships.push({
                ...rel,
                sourceTable: prefix + rel.sourceTable,
                targetTable: prefix + rel.targetTable
            }));
        };

        copy(current, 'current_', table => table);
        copy(added, 'added_', table => {
            const name = uniqueName(table.name, names, '_');
            names.push(name);
            if (name !== table.name) renamed.push(`${table.name} was renamed to ${name}.`);
            return { ...table, name, x: table.x - left + right };
        });

        const schema = Schema.normalizeSchema({ ...current, tables, relationships });
        schema.warnings = [...(added.warnings || []), ...renamed];
        return schema;
    }

    // For example shop-mysql-2026-12-24.sql
    function fileName(projectName, format, date = new Date()) {
        const databases = { json: '', dbml: '', sql: 'postgresql', sqlMysql: 'mysql', sqlSqlite: 'sqlite' };
        const slug = projectName.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
        const day = [
            date.getFullYear(),
            String(date.getMonth() + 1).padStart(2, '0'),
            String(date.getDate()).padStart(2, '0')
        ].join('-');
        const parts = [slug || 'schema', databases[format] ?? format, day].filter(Boolean);
        return `${parts.join('-')}.${format.startsWith('sql') ? 'sql' : 'json'}`;
    }

    async function readAll(stream, limit) {
        const reader = stream.getReader();
        const chunks = [];
        let size = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > limit) {
                await reader.cancel();
                throw new Error('The schema in this link is too large.');
            }
            chunks.push(value);
        }
        return new Uint8Array(await new Blob(chunks).arrayBuffer());
    }

    // The part of a share link after the page address. Browsers don't send it to the server.
    async function toLinkHash(document) {
        const packed = new Blob([JSON.stringify(document)]).stream()
            .pipeThrough(new CompressionStream('deflate-raw'));
        const bytes = await readAll(packed, Infinity);
        let binary = '';
        bytes.forEach(byte => { binary += String.fromCharCode(byte); });
        return LINK_PREFIX + btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    function isLinkHash(hash) {
        return hash.startsWith(LINK_PREFIX);
    }

    async function fromLinkHash(hash) {
        const binary = atob(hash.slice(LINK_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/'));
        const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
        const unpacked = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return parse(new TextDecoder().decode(await readAll(unpacked, MAX_LINK_BYTES)));
    }

    return {
        DEFAULT_NAME,
        MAX_NAME_LENGTH,
        cleanName,
        toDocument,
        parse,
        uniqueName,
        merge,
        fileName,
        toLinkHash,
        isLinkHash,
        fromLinkHash
    };
});
