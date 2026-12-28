// Runs the exported SQL on real databases. PostgreSQL and MySQL each need an empty database,
// given as POSTGRES_URL or MYSQL_URL, and are skipped when their variable is not set.
// SQLite comes with Node.
const test = require('node:test');
const assert = require('node:assert/strict');
const { toSql } = require('../js/schema.js');
const { toInserts } = require('../js/import-core.js');
const { check } = require('../js/schema-check.js');
const SchemaImport = require('../js/schema-import.js');
const Templates = require('../js/templates.js');
const sampleSchema = require('./sample-schema.js');
const fullSchema = require('./full-schema.js');
const exportCases = require('./export-cases.js');

const FOREIGN_KEYS = `SELECT COUNT(*) AS total FROM information_schema.table_constraints
    WHERE constraint_type = 'FOREIGN KEY' AND table_schema = `;

// Each database can run SQL, start again with no tables, and count its foreign keys
const databases = {
    async postgres() {
        const { Client } = require('pg');
        const client = new Client({ connectionString: process.env.POSTGRES_URL });
        await client.connect();
        const clear = () => client.query('ROLLBACK; DROP SCHEMA IF EXISTS export_test CASCADE;' +
            'CREATE SCHEMA export_test; SET search_path = export_test;');
        return {
            clear,
            query: async sql => (await client.query(sql)).rows,
            countForeignKeys: async () => Number((await client.query(`${FOREIGN_KEYS} current_schema()`)).rows[0].total),
            close: async () => {
                await client.query('ROLLBACK; DROP SCHEMA IF EXISTS export_test CASCADE');
                await client.end();
            }
        };
    },

    async mysql() {
        const mysql = require('mysql2/promise');
        const connection = await mysql.createConnection({ uri: process.env.MYSQL_URL, multipleStatements: true });
        const clear = async () => {
            const [tables] = await connection.query(
                'SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()');
            const drops = tables.map(({ name }) => `DROP TABLE ${mysql.escapeId(name, true)};`).join('');
            await connection.query(`SET FOREIGN_KEY_CHECKS = 0; ${drops} SET FOREIGN_KEY_CHECKS = 1;`);
        };
        return {
            clear,
            query: async sql => (await connection.query(sql))[0],
            countForeignKeys: async () => Number((await connection.query(`${FOREIGN_KEYS} DATABASE()`))[0][0].total),
            close: async () => {
                await clear();
                await connection.end();
            }
        };
    },

    async sqlite() {
        const { DatabaseSync } = require('node:sqlite');
        let db = new DatabaseSync(':memory:');
        const tables = () => db.prepare('SELECT name FROM sqlite_master WHERE type = \'table\' AND name NOT LIKE \'sqlite_%\'').all();
        return {
            clear: async () => {
                db.close();
                db = new DatabaseSync(':memory:');
            },
            query: async sql => {
                if (/^SELECT/.test(sql)) return db.prepare(sql).all();
                db.exec(sql);
                // SQLite only checks a foreign key when a table's rows change
                tables().forEach(({ name }) => db.exec(`DELETE FROM "${name.replace(/"/g, '""')}" WHERE 0`));
                return db.prepare('PRAGMA foreign_key_check').all();
            },
            countForeignKeys: async () => tables().reduce((total, { name }) => total +
                new Set(db.prepare(`PRAGMA foreign_key_list("${name}")`).all().map(key => key.id)).size, 0),
            close: async () => db.close()
        };
    }
};

const isMissing = { postgres: !process.env.POSTGRES_URL, mysql: !process.env.MYSQL_URL, sqlite: false };

for (const [dialect, connect] of Object.entries(databases)) {
    test(`${dialect} export`, { skip: isMissing[dialect] }, async t => {
        const database = await connect();
        t.after(() => database.close());
        t.beforeEach(() => database.clear());

        await t.test('the sample schema is accepted', async () => {
            await database.query(toSql(sampleSchema(), dialect));
            assert.equal(await database.countForeignKeys(), 2);
        });

        await t.test('every setting is accepted, and defaults and auto-increment work', async () => {
            assert.deepEqual(check(fullSchema(), dialect), []);
            await database.query(toSql(fullSchema(), dialect, { transaction: true, indexForeignKeys: true, plainNames: true }));
            assert.equal(await database.countForeignKeys(), 3);

            await database.query('INSERT INTO users (email) VALUES (\'a@example.com\')');
            await database.query('INSERT INTO orders (user_id) VALUES (1)');
            const [order] = await database.query('SELECT * FROM orders');
            assert.equal(Number(order.id), 1);
            assert.equal(Number(order.price), 12.75);
            assert.equal(order.status, 'it\'s \\ new');
            assert.equal(order.note, '');

            await database.query('DELETE FROM users');
            assert.deepEqual(await database.query('SELECT * FROM orders'), []);
        });

        await t.test('imported rows fit every type, and new rows continue the numbering', async () => {
            const values = [
                ['id', 'int', '7', { isPrimaryKey: true, isAutoIncrement: true }],
                ['small', 'smallint', '-5'], ['big', 'bigint', '9007199254740993'],
                ['price', 'decimal', '$1,200.50', { precision: 10, scale: 2 }], ['ratio', 'double', '1.5e3'],
                ['ok', 'boolean', 'yes'], ['code', 'char', 'ab', { length: 2 }], ['note', 'text', 'it\'s \\ here'],
                ['day', 'date', '31/12/2024'], ['at', 'timestamptz', '2024-01-05 10:30'], ['start', 'time', '09:30'],
                ['key', 'uuid', '3f2504e0-4f89-11d3-9a0c-0305e82c3301'], ['data', 'json', '{"a":1}'], ['raw', 'blob', 'é']
            ];
            const table = {
                id: 'table_1', name: 'Imported Rows', x: 0, y: 0,
                columns: values.map(([name, type, , settings], importField) => ({ name, type, ...settings, importField }))
            };
            const schema = { tables: { table_1: table }, relationships: [] };
            const getRows = () => ({ rows: [values.map(([, , text]) => text)], formats: { 8: { dayFirst: true } } });
            const inserts = toInserts([table], getRows, dialect);
            assert.doesNotMatch(inserts, /-- Check/);
            await database.query(toSql(schema, dialect, { transaction: true, plainNames: true, beforeForeignKeys: inserts }));

            const name = dialect === 'mysql' ? '`Imported Rows`' : '"Imported Rows"';
            await database.query(`INSERT INTO ${name} (note) VALUES ('new')`);
            const rows = await database.query(`SELECT id, price, note FROM ${name} ORDER BY id`);
            assert.deepEqual(rows.map(row => [Number(row.id), Number(row.price), row.note]),
                [[7, 1200.5, 'it\'s \\ here'], [8, 0, 'new']]);
        });

        await t.test('the SQL can be run again when existing tables are skipped or dropped', async () => {
            const skip = toSql(fullSchema(), dialect, { existing: 'skip', indexForeignKeys: true });
            const drop = toSql(fullSchema(), dialect, { existing: 'drop' });
            for (const sql of [skip, skip, drop, drop]) {
                await database.query(sql);
                assert.equal(await database.countForeignKeys(), 3);
            }
            await database.query('INSERT INTO users (email) VALUES (\'a@example.com\')');
            await database.query(skip);
            assert.equal((await database.query('SELECT * FROM users')).length, 1);
        });

        for (const template of Templates) {
            await t.test(`the ${template.name} template is accepted`, async () => {
                const schema = SchemaImport.parse(template.dbml);
                assert.deepEqual(check(schema, dialect), []);
                await database.query(toSql(schema, dialect));
                assert.equal(await database.countForeignKeys(), schema.relationships.length);
            });
        }

        await t.test('the exported SQL can be imported again', async () => {
            const { tables, relationships } = fullSchema();
            const again = SchemaImport.parse(toSql({ tables, relationships }, dialect));
            assert.deepEqual(again.warnings, []);
            assert.equal(again.relationships.length, relationships.length);
            await database.query(toSql(again, dialect));
            assert.equal(await database.countForeignKeys(), 3);
        });

        for (const { name, rejectedBy, changedBy, schema } of exportCases) {
            const isRejected = rejectedBy.includes(dialect);
            const isReported = isRejected || changedBy.includes(dialect);

            await t.test(`${name} is ${isReported ? 'reported' : 'accepted'}`, async () => {
                const problems = check(schema(), dialect);
                if (isReported) assert.ok(problems.length > 0);
                else assert.deepEqual(problems, []);

                const run = () => database.query(toSql(schema(), dialect));
                if (isRejected) await assert.rejects(run());
                else await run();
            });
        }
    });
}
