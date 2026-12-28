const test = require('node:test');
const assert = require('node:assert/strict');
const ProjectFile = require('../js/project-file.js');
const { normalizeSchema } = require('../js/schema.js');
const { schema } = (() => {
    const file = {
        tables: {
            a: { name: 'users', x: 100, columns: [{ name: 'id', type: 'int', isPrimaryKey: true }] },
            b: { name: 'orders', x: 400, columns: [{ name: 'user_id', type: 'int', isForeignKey: true, references: { table: 'a', column: 'id' } }] }
        }
    };
    const { warnings, ...schema } = normalizeSchema(file);
    return { schema };
})();

test('a share link holds the whole project, including names in any script', async () => {
    const hash = await ProjectFile.toLinkHash(ProjectFile.toDocument(schema, 'दुकान ✓'));
    assert.match(hash, /^#schema=[\w-]+$/);
    const file = await ProjectFile.fromLinkHash(hash);
    assert.equal(file.name, 'दुकान ✓');
    assert.deepEqual(file.schema, { ...schema, warnings: [] });
});

test('a damaged or oversized share link is refused', async () => {
    const hash = await ProjectFile.toLinkHash(ProjectFile.toDocument(schema, 'Shop'));
    await assert.rejects(ProjectFile.fromLinkHash(hash.slice(0, -20)));
    await assert.rejects(ProjectFile.fromLinkHash('#schema=!!'));
    const huge = await ProjectFile.toLinkHash({ name: 'x'.repeat(11 * 1024 * 1024), tables: {} });
    assert.ok(huge.length < 20000);
    await assert.rejects(ProjectFile.fromLinkHash(huge), /too large/);
});

test('adding a schema keeps both sets of tables and their foreign keys', () => {
    const merged = ProjectFile.merge(schema, { ...schema, warnings: ['note'] });
    const tables = Object.values(merged.tables);
    assert.deepEqual(tables.map(table => table.name), ['users', 'orders', 'users_2', 'orders_2']);
    assert.equal(merged.relationships.length, 2);
    assert.equal(merged.tables[tables[3].columns[0].references.table].name, 'users_2');
    assert.ok(tables[2].x > tables[1].x);
    assert.equal(merged.warnings.length, 3);
});

test('downloads are named after the project, database and date', () => {
    const date = new Date(2026, 0, 5);
    assert.equal(ProjectFile.fileName('My Shop!', 'sqlMysql', date), 'my-shop-mysql-2026-01-05.sql');
    assert.equal(ProjectFile.fileName('My Shop!', 'json', date), 'my-shop-2026-01-05.json');
    assert.equal(ProjectFile.fileName('???', 'sql', date), 'schema-postgresql-2026-01-05.sql');
});

test('files say which settings or versions could not be read', () => {
    const { warnings } = normalizeSchema({
        formatVersion: 99,
        tables: { a: { name: 'users', comment: 'People', columns: [{ name: 'id', type: 'int', madeUp: true, alsoUnknown: false }] } }
    });
    assert.equal(warnings.length, 3);
    assert.match(warnings.join(), /newer version.*users\.id .*madeUp\..*users .*comment/);
});
