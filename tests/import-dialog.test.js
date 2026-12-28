// Imports files through the real page in a browser (Chromium, or the one named in BROWSER), and runs the exported rows on real databases
// when POSTGRES_URL or MYSQL_URL is set.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const playwright = require('playwright');
const XLSX = require('@e965/xlsx');

const ROOT = path.join(__dirname, '..');
const CONTENT_TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

let server, browser, page, errors;

test.before(async () => {
    server = http.createServer((req, res) => {
        const file = path.join(ROOT, req.url === '/' ? 'index.html' : req.url);
        if (!fs.existsSync(file)) {
            res.writeHead(404).end();
            return;
        }
        res.writeHead(200, { 'Content-Type': CONTENT_TYPES[path.extname(file)] || 'text/plain' });
        res.end(fs.readFileSync(file));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await playwright[process.env.BROWSER || 'chromium'].launch();
});

test.after(async () => {
    await browser?.close();
    server?.close();
});

async function openPage({ url = `http://127.0.0.1:${server.address().port}/`, locale = 'en-GB', blockExcel = false } = {}) {
    const context = await browser.newContext({ viewport: { width: 1300, height: 800 }, locale, timezoneId: 'America/New_York' });
    page = await context.newPage();
    errors = [];
    page.on('pageerror', error => errors.push(error.message));
    if (blockExcel) await context.route('**/vendor/xlsx-*', route => route.abort());
    await page.goto(url);
    await page.click('#import-file-btn');
}

test.beforeEach(() => openPage());
test.afterEach(async () => {
    await page.context().close();
    assert.deepEqual(errors, []);
});

const asFile = ([name, content]) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(content) });

function workbook(sheets) {
    const book = XLSX.utils.book_new();
    Object.entries(sheets).forEach(([name, rows]) =>
        XLSX.utils.book_append_sheet(book, Array.isArray(rows) ? XLSX.utils.aoa_to_sheet(rows) : rows, name));
    return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

async function choose(files) {
    await page.setInputFiles('#import-file', Object.entries(files).map(asFile));
    await page.waitForSelector('#import-progress', { state: 'hidden' });
}

const columns = () => page.locator('.column-setting-item').evaluateAll(items => items.map(item => {
    const [include, name, , primaryKey, notNull] = item.querySelectorAll('input');
    const type = item.querySelector('select').value;
    return [include.checked ? '' : 'excluded ', name.value, ' ', type, primaryKey.checked ? ' pk' : '', notNull.checked ? ' notnull' : ''].join('');
}));
async function create() {
    await page.click('#import-file-modal-create');
    await page.waitForSelector('#import-file-modal', { state: 'hidden' });
}
const tableNames = () => page.locator('#canvas .table-card-header > span').allTextContents();

async function exportAs(format, { rows = false } = {}) {
    await page.click('#export-btn');
    await page.selectOption('#export-format', format);
    if (rows) await page.check('#export-rows');
    const output = await page.inputValue('#export-output');
    await page.click('#export-modal-close-btn');
    return output;
}

test('a CSV file becomes a table with fitting columns', async () => {
    await choose({ 'People List.csv': 'id,Full Name,zip,joined\n1,Ann,01234,2024-01-05\n2,Bob,,2024-02-01\n' });
    assert.deepEqual(await columns(), ['id int pk notnull', 'full_name varchar notnull', 'zip varchar', 'joined date notnull']);
    // Values are shown as they are in the file
    assert.deepEqual(await page.locator('#data-preview tbody tr').first().locator('td').allTextContents(),
        ['1', 'Ann', '01234', '2024-01-05']);
    await create();
    assert.deepEqual(await tableNames(), ['people_list']);
    assert.match(await exportAs('sql'), /"zip" varchar\(255\),/);
});

test('Excel cells keep their dates, times and leading zeros in any time zone', async () => {
    const sheet = XLSX.utils.aoa_to_sheet([['day', 'at', 'zip', 2024], [45296, 45296.4375, 1234, 0.1 + 0.2]]);
    sheet.A2.z = 'dd/mm/yyyy';
    sheet.B2.z = 'yyyy-mm-dd hh:mm';
    sheet.C2.z = '00000';
    await choose({ 'x.xlsx': workbook({ Sheet1: sheet }) });
    assert.deepEqual(await page.locator('#data-preview td').allTextContents(), ['2024-01-05', '2024-01-05 10:30:00', '01234', '0.3']);
    assert.deepEqual(await columns(), ['day date notnull', 'at datetime notnull', 'zip varchar notnull', '2024 decimal(11,1) notnull']);
    assert.equal(await page.inputValue('#table-name-from-file'), 'x');
});

test('every sheet can become a table, and notes are left out', async () => {
    await choose({
        'shop.xlsx': workbook({
            Notes: [['Read me first']],
            Customers: [['id', 'name'], [1, 'Ann'], [2, 'Bob']],
            Orders: [['id', 'customer_id'], [10, 1], [11, 2]]
        })
    });
    assert.deepEqual(await page.locator('#import-tables input').evaluateAll(boxes => boxes.map(box => box.checked)), [false, true, true]);
    assert.match(await page.textContent('#import-relationship-list'), /orders\.customer_id → customers\.id.*All 2 different values/);
    await create();
    assert.deepEqual(await tableNames(), ['customers', 'orders']);
    assert.match(await exportAs('sql'), /FOREIGN KEY \("customer_id"\) REFERENCES "customers" \("id"\)/);

    const boxes = await page.locator('.table-card').evaluateAll(cards => cards.map(card => card.getBoundingClientRect().toJSON()));
    assert.ok(boxes[1].left > boxes[0].right || boxes[1].top > boxes[0].bottom, 'tables do not cover each other');
});

test('several CSV files are linked to each other and to tables on the canvas', async () => {
    await choose({ 'customers.csv': 'id,name\n1,Ann\n9876543210,Bob\n' });
    await create();
    await page.click('#import-file-btn');
    await choose({ 'products.csv': 'id,price\n1,9.99\n2,5.00\n' });
    await choose({ 'orders.csv': 'id,customer_id,product_id\n1,1,1\n2,1,7\n3,1,2\n' });
    const suggestions = page.locator('#import-relationship-list li');
    assert.match(await suggestions.nth(0).textContent(), /orders\.customer_id → customers\.id.*name only/);
    assert.match(await suggestions.nth(1).textContent(), /orders\.product_id → products\.id.*1 of 3 different values not found/);
    // Neither is certain, so the person decides
    assert.equal(await page.locator('#import-relationship-list input:checked').count(), 0);
    await suggestions.nth(0).locator('input').check();
    await create();

    const { tables, relationships } = JSON.parse(await exportAs('json'));
    assert.equal(relationships.length, 1);
    assert.equal(tables.table_3.columns[1].type, 'bigint', 'takes the type of the key it points at');
    assert.equal(await page.locator('.relationship-line').count(), 1);
});

test('a file that fails is listed and never mixed up with another', async () => {
    await choose({ 'good.csv': 'id,name\n1,A\n', 'broken.xlsx': '%PDF-1.4', 'empty.csv': '' });
    const failed = await page.locator('.import-failed').allTextContents();
    assert.match(failed[0], /broken\.xlsx.*not a CSV or Excel file/);
    assert.match(failed[1], /empty\.csv.*empty/);
    await create();
    assert.deepEqual(await tableNames(), ['good']);
});

test('a large file followed by a small one gives two correct tables', async () => {
    const rows = Array.from({ length: 200000 }, (_, i) => `${i},Customer ${i}`);
    await page.setInputFiles('#import-file', asFile(['large.csv', `big_id,big_name\n${rows.join('\n')}`]));
    await page.setInputFiles('#import-file', asFile(['small.csv', 'only\nx\n']));
    await page.waitForFunction(() => document.querySelectorAll('#import-tables li').length === 2);
    await page.waitForSelector('#import-progress', { state: 'hidden' });
    assert.match(await page.textContent('#import-warnings'), /up to 50,000 rows/);
    await create();
    const { tables } = JSON.parse(await exportAs('json'));
    assert.deepEqual(Object.values(tables).map(table => [table.name, ...table.columns.map(column => column.name)]),
        [['large', 'big_id', 'big_name'], ['small', 'only']]);
});

test('reading can be stopped', async () => {
    const rows = Array.from({ length: 300000 }, (_, i) => `${i},Customer ${i}`);
    await page.setInputFiles('#import-file', asFile(['large.csv', `id,name\n${rows.join('\n')}`]));
    await page.click('#import-stop');
    assert.equal(await page.isVisible('#import-progress'), false);
    await choose({ 'small.csv': 'only\nx\n' });
    assert.equal(await page.locator('#import-tables li').count(), 1);
});

test('the header row and encoding can be changed', async () => {
    await choose({ 'x.csv': Buffer.from('Report 2024\nid,città\n1,Forlì\n', 'latin1') });
    assert.deepEqual(await columns(), ['id int pk notnull', 'citta varchar notnull']);
    assert.equal(await page.inputValue('#import-encoding'), 'windows-1252');

    await page.selectOption('#import-encoding', 'windows-1251');
    await page.waitForFunction(() => document.querySelector('#data-preview tbody').textContent.includes('Forlм'));
    await page.selectOption('#import-header-row', '-1');
    await page.waitForFunction(() => document.getElementById('column-name-0').value === 'column_1');
    assert.equal(await page.locator('#data-preview tbody tr').count(), 3);
});

test('a short file with a title still splits on its own separator', async () => {
    await choose({ 'x.csv': 'Prices, all shops\nshop;price\nA;1,50\nB;2,75\n' });
    assert.deepEqual(await columns(), ['shop varchar notnull', 'price decimal(12,2) notnull']);
});

test('damaged rows are pointed out', async () => {
    await choose({ 'x.csv': 'a,b\n1,2,3\n4,"oops\n5,6\n' });
    const warnings = await page.textContent('#import-warnings');
    assert.match(warnings, /quotes around row 3/);
    assert.match(warnings, /1 row had more cells/);
});

test('names are checked before anything is created', async () => {
    await choose({ 'a.csv': 'x,y\n1,2\n' });
    await create();
    await page.click('#import-file-btn');
    await choose({ 'a.csv': 'x,y\n1,2\n' });
    assert.equal(await page.inputValue('#table-name-from-file'), 'a_2');

    const attempt = async () => {
        await page.click('#import-file-modal-create');
        return page.textContent('#import-file-modal .field-error');
    };
    await page.fill('#table-name-from-file', 'A');
    assert.match(await attempt(), /already a table named "A"/);
    await page.fill('#table-name-from-file', 'b');
    await page.fill('#column-name-1', 'X');
    assert.match(await attempt(), /Two columns are named "X"/);
    await page.uncheck('#import-all-columns');
    assert.match(await attempt(), /at least one column/);
    assert.deepEqual(await tableNames(), ['a']);
});

test('Escape asks before work is lost', async () => {
    await choose({ 'a.csv': 'x,y\n1,2\n' });
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible('#import-file-modal'), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible('#import-file-modal'), false);

    await page.click('#import-file-btn');
    assert.equal(await page.locator('#import-tables li').count(), 0);
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible('#import-file-modal'), false);
});

test('copied cells can be pasted', async () => {
    // Real keystrokes, because browsers differ in what a made-up paste event may hold
    await page.evaluate(() => {
        const source = document.createElement('textarea');
        source.value = 'id\tname\n1\tAnn\n';
        document.querySelector('#import-file-modal .modal-body').append(source);
        source.select();
    });
    await page.keyboard.press('ControlOrMeta+C');
    await page.evaluate(() => document.querySelector('#import-file-modal textarea').remove());
    await page.keyboard.press('ControlOrMeta+V');
    await page.waitForSelector('#import-tables li');
    assert.deepEqual(await columns(), ['id int pk notnull', 'name varchar notnull']);
    assert.equal(await page.inputValue('#table-name-from-file'), 'pasted_table');
});

test('files can be dropped', async () => {
    await page.evaluate(() => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File(['x;y\n1,5;2\n'], 'dropped.csv'));
        document.getElementById('import-file-modal').dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
    });
    await page.waitForSelector('#import-tables li');
    assert.deepEqual(await columns(), ['x decimal(11,1) notnull', 'y int notnull']);
});

test('file contents are shown as text, not run as HTML', async () => {
    const html = '<img src=x onerror="window.injected = true">';
    const quoted = `"${html.replace(/"/g, '""')}"`;
    await choose({ [`${html.replace(/[/"]/g, '')}.csv`]: `${quoted},b\n${quoted},2\n` });
    assert.equal(await page.locator('#import-file-modal img').count(), 0);
    assert.equal(await page.evaluate(() => window.injected), undefined);
});

test('a blocked Excel library is explained and CSV still works', async () => {
    await page.context().close();
    await openPage({ blockExcel: true });
    await choose({ 'a.xlsx': workbook({ S: [['id'], [1]] }), 'b.csv': 'id\n1\n' });
    assert.match(await page.textContent('.import-failed'), /Excel support could not be loaded/);
    await create();
    assert.deepEqual(await tableNames(), ['b']);
});

test('import works when index.html is opened from disk', async () => {
    await page.context().close();
    await openPage({ url: `file://${path.join(ROOT, 'index.html')}` });
    await choose({ 'a.csv': 'id,name\n1,Ann\n', 'b.xlsx': workbook({ Sheet1: [['id', 'x'], [1, 2]] }) });
    await create();
    assert.deepEqual(await tableNames(), ['a', 'b']);
});

// Imports two linked files with awkward values and returns the SQL
async function exportShop(format) {
    await choose({
        'orders.csv': 'id,customer_id,total,placed_at,paid,note\n' +
            '1,2,"$1,200.50",05/01/2024 10:30,yes,"it\'s \\ ""quoted""\nsecond line"\n' +
            '2,1,12.75,31/12/2024 23:59,no,\n',
        'customers.csv': 'id,name\n1,Ann\n2,名前\n'
    });
    await create();
    // Rows follow a column when it is renamed or removed later
    await page.locator('#table_1 .column-item').nth(2).dispatchEvent('click');
    await page.fill('#column-name', 'grand total');
    await page.click('#column-modal-save');
    assert.doesNotMatch(await exportAs(format), /INSERT/);
    return exportAs(format, { rows: true });
}

const QUERY = quote => `SELECT o.${quote}grand total${quote} AS total, o.paid, o.note, c.name
    FROM orders o JOIN customers c ON c.id = o.customer_id ORDER BY o.id`;
const NOTE = 'it\'s \\ "quoted"\nsecond line';

test('SQLite accepts the imported rows', async () => {
    const sql = await exportShop('sqlSqlite');
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(':memory:');
    db.exec(sql);
    assert.deepEqual(db.prepare(QUERY('"')).all().map(row => ({ ...row })), [
        { total: 1200.5, paid: 1, note: NOTE, name: '名前' },
        { total: 12.75, paid: 0, note: null, name: 'Ann' }
    ]);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    db.close();
});

test('PostgreSQL accepts the imported rows', { skip: !process.env.POSTGRES_URL }, async () => {
    const sql = await exportShop('sql');
    const { Client } = require('pg');
    const client = new Client({ connectionString: process.env.POSTGRES_URL });
    await client.connect();
    try {
        await client.query('BEGIN');
        await client.query(sql);
        assert.deepEqual((await client.query(QUERY('"'))).rows, [
            { total: '1200.50', paid: true, note: NOTE, name: '名前' },
            { total: '12.75', paid: false, note: null, name: 'Ann' }
        ]);
        const { rows } = await client.query('SELECT placed_at::text AS at FROM orders ORDER BY id');
        assert.deepEqual(rows.map(row => row.at), ['2024-01-05 10:30:00', '2024-12-31 23:59:00']);
        await client.query('ROLLBACK');
    } finally {
        await client.end();
    }
});

test('MySQL accepts the imported rows', { skip: !process.env.MYSQL_URL }, async () => {
    const sql = await exportShop('sqlMysql');
    // databases.test.js uses the same tables at the same time, so work in a separate database
    const mysql = require('mysql2/promise');
    const connection = await mysql.createConnection({ uri: process.env.MYSQL_URL, multipleStatements: true });
    try {
        await connection.query('CREATE DATABASE import_test; USE import_test');
        await connection.query(sql);
        const [rows] = await connection.query(QUERY('`'));
        assert.deepEqual(rows.map(row => ({ ...row })), [
            { total: '1200.50', paid: 1, note: NOTE, name: '名前' },
            { total: '12.75', paid: 0, note: null, name: 'Ann' }
        ]);
    } finally {
        await connection.query('DROP DATABASE IF EXISTS import_test');
        await connection.end();
    }
});
