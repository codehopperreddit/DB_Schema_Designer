// Page security, speed with large schemas, and gaps between the feature tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const playwright = require('playwright');
const XLSX = require('@e965/xlsx');

const ROOT = path.join(__dirname, '..');
const CONTENT_TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const HAS_REFERENCE = { isForeignKey: true, references: { table: 'users', column: 'id' } };

let server, origin, browser, page, problems, requests;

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
    origin = `http://127.0.0.1:${server.address().port}`;
    browser = await playwright[process.env.BROWSER || 'chromium'].launch();
});

test.after(async () => {
    await browser?.close();
    server?.close();
});

test.beforeEach(async () => {
    const context = await browser.newContext({ viewport: { width: 1300, height: 800 } });
    page = await context.newPage();
    problems = [];
    requests = [];
    page.on('dialog', dialog => dialog.accept());
    page.on('pageerror', error => problems.push(error.message));
    page.on('request', request => requests.push(request.url()));
    await page.addInitScript(() => {
        window.blocked = [];
        document.addEventListener('securitypolicyviolation', event => window.blocked.push(event.violatedDirective));
        // Counts only writes that hold the schema from the wide file test
        window.saves = 0;
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (...args) {
            if (args[1].includes('col_0')) window.saves++;
            return setItem.apply(this, args);
        };
    });
    await page.goto(`${origin}/`);
});

test.afterEach(() => page.context().close());

async function importJson(schema) {
    await page.click('#import-btn');
    await page.fill('#import-data', JSON.stringify(schema));
    await page.click('#import-modal-import');
}

async function importFile(name, buffer) {
    await page.click('#import-file-btn');
    await page.setInputFiles('#import-file', { name, mimeType: 'application/octet-stream', buffer });
    await page.waitForSelector('#data-preview tbody tr');
    await page.click('#import-file-modal-create');
    await page.waitForSelector('.table-card');
}

function excelFile(rows) {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows));
    return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

test('the page only loads its own files, and its security policy blocks nothing it needs', async () => {
    await importFile('people.xlsx', excelFile([['id', 'name'], [1, 'Ann']]));
    await page.click('#export-btn');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export-download')]);
    const { tables } = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
    assert.deepEqual(Object.values(tables)[0].columns.map(column => column.name), ['id', 'name']);

    assert.deepEqual(problems, []);
    assert.deepEqual(await page.evaluate(() => window.blocked), []);
    assert.deepEqual(requests.filter(url => !url.startsWith(origin) && !url.startsWith('blob:')), []);
});

test('the security policy blocks scripts added to the page', async () => {
    await page.evaluate(() => {
        const holder = document.createElement('div');
        holder.innerHTML = '<img src="missing.png" onerror="window.injected = true">';
        document.body.append(holder);
        const script = document.createElement('script');
        script.textContent = 'window.injected = true';
        document.body.append(script);
    });
    await page.waitForFunction(() => window.blocked.length >= 2);
    assert.equal(await page.evaluate(() => window.injected), undefined);
});

test('the page works when index.html is opened as a file', async () => {
    await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
    await importFile('people.xlsx', excelFile([['id'], [1]]));
    assert.equal(await page.locator('.column-item').count(), 1);
    assert.deepEqual(problems, []);
});

test('importing a wide file saves the schema once', async () => {
    const headers = Array.from({ length: 100 }, (_, i) => `col_${i}`).join(',');
    await importFile('wide.csv', Buffer.from(`${headers}\n${headers}\n`));
    assert.equal(await page.locator('.column-item').count(), 100);
    assert.equal(await page.evaluate(() => window.saves), 1);
    await page.reload();
    assert.equal(await page.locator('.column-item').count(), 100);
});

test('unticking Foreign Key removes the relationship', async () => {
    await importJson({
        tables: {
            users: { name: 'users', x: 500, columns: [{ name: 'id', type: 'int' }] },
            orders: { name: 'orders', columns: [{ name: 'user_id', type: 'int', ...HAS_REFERENCE }] }
        }
    });
    assert.equal(await page.locator('.relationship-line').count(), 1);
    await page.click('#table_2 .column-item');
    await page.uncheck('#column-foreign-key');
    await page.click('#column-modal-save');
    assert.equal(await page.locator('.relationship-line').count(), 0);
    await page.reload();
    assert.equal(await page.locator('.relationship-line').count(), 0);
});

test('a schema with 200 linked tables stays usable', async () => {
    const tables = { users: { name: 'users', x: 50, y: 50, columns: [{ name: 'id', type: 'int' }] } };
    for (let i = 1; i < 200; i++) {
        tables[`t${i}`] = {
            name: `t${i}`,
            x: 50 + (i % 15) * 260,
            y: 50 + Math.floor(i / 15) * 200,
            columns: [{ name: 'user_id', type: 'int', ...HAS_REFERENCE }]
        };
    }
    // The limit is loose, because test machines vary: this catches freezes, not small slowdowns
    const start = Date.now();
    await importJson({ tables });
    const header = await page.locator('#table_1 .table-card-header span').boundingBox();
    await page.mouse.move(header.x + 5, header.y + 5);
    await page.mouse.down();
    await page.mouse.move(header.x + 105, header.y + 55, { steps: 10 });
    await page.mouse.up();
    assert.equal(await page.locator('.table-card').count(), 200);
    assert.ok(Date.now() - start < 15000, `took ${Date.now() - start} ms`);
});
