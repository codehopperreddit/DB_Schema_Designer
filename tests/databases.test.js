// Runs the exported SQL on real databases. Each test needs an empty database, given as
// POSTGRES_URL or MYSQL_URL, and is skipped when its variable is not set.
const test = require('node:test');
const assert = require('node:assert/strict');
const { toSql } = require('../js/schema.js');
const SchemaImport = require('../js/schema-import.js');
const Templates = require('../js/templates.js');
const sampleSchema = require('./sample-schema.js');

const FOREIGN_KEYS = `SELECT COUNT(*) AS total FROM information_schema.table_constraints
    WHERE constraint_type = 'FOREIGN KEY' AND table_schema = `;

test('PostgreSQL accepts the exported schema', { skip: !process.env.POSTGRES_URL }, async () => {
    const { Client } = require('pg');
    const client = new Client({ connectionString: process.env.POSTGRES_URL });
    await client.connect();
    try {
        await client.query('BEGIN');
        await client.query(toSql(sampleSchema(), 'postgres'));
        const { rows } = await client.query(`${FOREIGN_KEYS} current_schema()`);
        assert.equal(Number(rows[0].total), 2);
        await client.query('ROLLBACK');

        for (const template of Templates) {
            await client.query('BEGIN');
            await client.query(toSql(SchemaImport.parse(template.dbml), 'postgres'));
            await client.query('ROLLBACK');
        }
    } finally {
        await client.end();
    }
});

test('MySQL accepts the exported schema', { skip: !process.env.MYSQL_URL }, async () => {
    const mysql = require('mysql2/promise');
    const connection = await mysql.createConnection({ uri: process.env.MYSQL_URL, multipleStatements: true });

    // MySQL can't roll back CREATE TABLE, so drop the tables again
    async function withTables(schema, check) {
        const names = Object.values(schema.tables).map(table => `\`${table.name}\``);
        try {
            await connection.query(toSql(schema, 'mysql'));
            await check?.();
        } finally {
            await connection.query(
                `SET FOREIGN_KEY_CHECKS = 0; DROP TABLE IF EXISTS ${names.join(', ')}; SET FOREIGN_KEY_CHECKS = 1;`);
        }
    }

    try {
        await withTables(sampleSchema(), async () => {
            const [rows] = await connection.query(`${FOREIGN_KEYS} DATABASE()`);
            assert.equal(Number(rows[0].total), 2);
        });
        for (const template of Templates) {
            await withTables(SchemaImport.parse(template.dbml));
        }
    } finally {
        await connection.end();
    }
});
