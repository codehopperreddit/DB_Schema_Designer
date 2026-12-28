const test = require('node:test');
const assert = require('node:assert/strict');
const LinkRules = require('../js/link-rules.js');

const column = (name, type = 'int', settings = {}) => ({ name, type, references: null, ...settings });
const link = (name, table, target, type = 'int') => column(name, type, { references: { table, column: target } });
const makeTables = tables => Object.fromEntries(Object.entries(tables).map(([id, columns]) => [id, { id, name: id, columns }]));

test('a foreign key can point at a whole primary key or a unique column', () => {
    const composite = { columns: [column('a', 'int', { isPrimaryKey: true }), column('b', 'int', { isPrimaryKey: true })] };
    assert.equal(LinkRules.isKey(composite, 'a'), false);

    const table = {
        columns: [column('id', 'int', { isPrimaryKey: true }), column('email', 'text', { isUnique: true }), column('code'), column('name')],
        indexes: [{ columns: ['code'], isUnique: true }, { columns: ['name'], isUnique: false }]
    };
    assert.deepEqual(['id', 'email', 'code', 'name'].map(name => LinkRules.isKey(table, name)), [true, true, true, false]);
});

test('types match by family, not by size or alias', () => {
    const same = (a, b) => LinkRules.sameType({ type: a }, { type: b });
    assert.ok(same('int', 'INTEGER'));
    assert.ok(same('serial', 'int'));
    assert.ok(same('varchar', 'character varying(40)'));
    assert.ok(!same('int', 'bigint'));
    assert.ok(!same('int', 'text'));
});

test('taking a type also takes its size, and keeps the other settings', () => {
    const result = LinkRules.withTypeOf({ name: 'a', type: 'decimal', precision: 8, scale: 2, comment: 'x' }, { type: 'varchar', length: 40 });
    assert.deepEqual(result, { name: 'a', type: 'varchar', length: 40, comment: 'x' });
});

test('a type change is followed through a chain of links, even a circular one', () => {
    const tables = makeTables({
        a: [column('id', 'int', { isPrimaryKey: true, references: { table: 'c', column: 'id' } })],
        b: [link('id', 'a', 'id')],
        c: [link('id', 'b', 'id'), link('other', 'a', 'id', 'text')]
    });
    const { otherTypes, noLongerKeys } = LinkRules.brokenLinks(tables, 'a', [{ ...tables.a.columns[0], type: 'bigint' }]);
    assert.deepEqual(otherTypes.map(found => found.label), ['b.id', 'c.id']);
    assert.deepEqual(noLongerKeys, []);
});

test('adding a second key column breaks links to the first, and renaming it does not', () => {
    const tables = makeTables({ users: [column('id', 'int', { isPrimaryKey: true })], orders: [link('user_id', 'users', 'id')] });
    const id = tables.users.columns[0];
    const broken = columns => LinkRules.brokenLinks(tables, 'users', columns).noLongerKeys.map(found => found.label);
    assert.deepEqual(broken([id, column('tenant', 'int', { isPrimaryKey: true })]), ['orders.user_id']);
    assert.deepEqual(broken([{ ...id, isPrimaryKey: false }]), ['orders.user_id']);
    assert.deepEqual(broken([{ ...id, name: 'user_pk' }]), []);
});

test('names for copies and lists', () => {
    assert.equal(LinkRules.copyName('users', ['users']), 'users_copy');
    assert.equal(LinkRules.copyName('users', ['Users_Copy']), 'users_copy2');
    assert.equal(LinkRules.listNames(['a']), 'a');
    assert.equal(LinkRules.listNames(['a', 'b', 'c', 'd']), 'a, b, c and d');
    assert.equal(LinkRules.listNames(['a', 'b', 'c', 'd', 'e']), 'a, b, c and 2 more');
});

test('a named foreign key can point at part of a longer key', () => {
    const line = { columns: [column('order_id', 'int', { isPrimaryKey: true }), column('line', 'int', { isPrimaryKey: true }), column('note')] };
    assert.equal(LinkRules.canLinkTo(line, { column: 'line' }), false);
    assert.equal(LinkRules.canLinkTo(line, { column: 'line', name: 'fk_line' }), true);
    assert.equal(LinkRules.canLinkTo(line, { column: 'note', name: 'fk_line' }), false);
});

test('changing the type drops settings the new type cannot have', () => {
    const id = { name: 'id', type: 'int', isAutoIncrement: true, isUnique: true };
    assert.deepEqual(LinkRules.withTypeOf(id, { type: 'text' }), { name: 'id', type: 'text', isUnique: true });
    const count = { name: 'count', type: 'int', default: '0' };
    assert.equal(LinkRules.withTypeOf(count, { type: 'bigint' }).default, '0');
    assert.equal('default' in LinkRules.withTypeOf(count, { type: 'date' }), false);
});
