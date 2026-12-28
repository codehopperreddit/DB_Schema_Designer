const test = require('node:test');
const assert = require('node:assert/strict');
const { displayType, normalizeSchema, toSql } = require('../js/schema.js');
const sampleSchema = require('./sample-schema.js');

const table = (name, columns) => ({ name, columns });

test('PostgreSQL export maps types and quotes names', () => {
    const sql = toSql(sampleSchema(), 'postgres');
    assert.match(sql, /"c_datetime" timestamp,/);
    assert.match(sql, /"c_double" double precision,/);
    assert.match(sql, /"c_blob" bytea\n/);
    assert.match(sql, /CREATE TABLE "order" \(/);
    assert.match(sql, /"odd""`name" text/);
    assert.match(sql, /"first name" varchar\(80\)/);
});

test('MySQL export keeps its own types and gives varchar a length', () => {
    const sql = toSql(sampleSchema(), 'mysql');
    assert.match(sql, /`c_datetime` datetime,/);
    assert.match(sql, /`c_varchar` varchar\(255\),/);
    assert.match(sql, /`odd"``name` text/);
});

test('a composite key becomes one PRIMARY KEY clause', () => {
    const sql = toSql(sampleSchema(), 'postgres');
    assert.match(sql, /PRIMARY KEY \("order_id", "line"\)/);
});

test('MySQL export skips tables without columns', () => {
    const sql = toSql(normalizeSchema({ tables: { a: table('empty', []) } }), 'mysql');
    assert.doesNotMatch(sql, /CREATE TABLE/);
    assert.match(sql, /-- Skipped `empty`/);
});

test('import rejects files it cannot use', () => {
    const bad = [
        null,
        {},
        { tables: { a: null } },
        { tables: { a: table('', []) } },
        { tables: { a: table('a', 'id') } },
        { tables: { a: table('a', [{ name: 'id' }]) } },
        { tables: { a: table('a', [{ name: 'id', type: 'int); DROP TABLE x; --' }]) } },
        { tables: { a: table('a', [{ name: 'id', type: 'int' }, { name: 'ID', type: 'int' }]) } }
    ];
    bad.forEach(schema => assert.throws(() => normalizeSchema(schema), Error, JSON.stringify(schema)));
});

test('import repairs a relationship that still uses a renamed column', () => {
    // Older versions left the previous name in the relationship list
    const { relationships, warnings } = normalizeSchema({
        tables: {
            table_1: table('users', [{ name: 'id', type: 'int' }]),
            table_2: table('orders', [{
                name: 'customer_id', type: 'int', isForeignKey: true, references: { table: 'table_1', column: 'id' }
            }])
        },
        relationships: [{
            id: 'relationship_-Infinity', sourceTable: 'table_2', sourceColumn: 'user_id',
            targetTable: 'table_1', targetColumn: 'id'
        }]
    });
    assert.deepEqual(relationships, [{
        id: 'relationship_1', sourceTable: 'table_2', sourceColumn: 'customer_id',
        targetTable: 'table_1', targetColumn: 'id'
    }]);
    assert.deepEqual(warnings, []);
});

test('import reports a foreign key whose target is gone', () => {
    const { tables, relationships, warnings } = normalizeSchema({
        tables: {
            table_1: table('users', [{ name: 'user_pk', type: 'int' }]),
            table_2: table('orders', [{
                name: 'user_id', type: 'int', isForeignKey: true, references: { table: 'table_1', column: 'id' }
            }])
        },
        relationships: [{
            id: 'relationship_1', sourceTable: 'table_2', sourceColumn: 'user_id',
            targetTable: 'table_1', targetColumn: 'id'
        }]
    });
    assert.equal(relationships.length, 0);
    assert.equal(tables.table_2.columns[0].isForeignKey, false);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /orders\.user_id/);
});

test('an exported schema imports unchanged', () => {
    const { tables, relationships } = sampleSchema();
    const again = normalizeSchema(JSON.parse(JSON.stringify({ tables, relationships })));
    assert.deepEqual(again.tables, tables);
    assert.deepEqual(again.relationships, relationships);
});

test('other spellings of a type become the designer\'s own', () => {
    const { tables } = normalizeSchema({
        tables: {
            a: table('a', [
                { name: 'a', type: 'INTEGER' }, { name: 'b', type: 'int(11) unsigned' }, { name: 'c', type: 'bigserial' },
                { name: 'd', type: 'character varying(50)' }, { name: 'e', type: 'numeric(12, 4)' }, { name: 'f', type: 'numeric(8)' },
                { name: 'g', type: 'tinyint(1)' }, { name: 'h', type: 'timestamp(6) with time zone' }, { name: 'i', type: 'varchar(60000)' },
                { name: 'j', type: 'constructor' }
            ])
        }
    });
    assert.deepEqual(tables.table_1.columns.map(displayType), [
        'int', 'int unsigned', 'bigint', 'varchar(50)', 'decimal(12,4)', 'decimal(8,0)',
        'boolean', 'timestamptz(6)', 'text', 'constructor'
    ]);
    assert.equal(tables.table_1.columns[2].isAutoIncrement, true);
    assert.match(toSql({ tables }, 'postgres'), /"b" bigint,/);
});

test('import leaves out settings that don\'t fit and says so', () => {
    const { tables, warnings } = normalizeSchema({
        tables: {
            a: {
                name: 'a',
                columns: [{ name: 'id', type: 'text', isAutoIncrement: true, default: { sql: '1' }, comment: ' ' }],
                indexes: [{ columns: ['gone'] }, null, { columns: ['id'], isUnique: 1 }]
            }
        }
    });
    assert.deepEqual(Object.keys(tables.table_1.columns[0]),
        ['name', 'type', 'isPrimaryKey', 'isNotNull', 'isForeignKey', 'references']);
    assert.deepEqual(tables.table_1.indexes, [{ name: '', columns: ['id'], isUnique: true }]);
    assert.match(warnings.join(), /isAutoIncrement, default.*index/);
});

test('names are only quoted when needed if asked', () => {
    const sql = toSql(sampleSchema(), 'mysql', { plainNames: true });
    assert.match(sql, /CREATE TABLE users \(\n {2}id int,\n {2}`first name`/);
    assert.match(sql, /CREATE TABLE `order`/);
});

test('extra SQL goes between the tables and the foreign keys', () => {
    const sql = toSql(sampleSchema(), 'postgres', { beforeForeignKeys: 'INSERT INTO "users" VALUES (1);' });
    assert.match(sql, /CREATE TABLE "all_types"[^]*INSERT INTO[^]*ALTER TABLE/);
});
