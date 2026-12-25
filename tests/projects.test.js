// Saving, projects, backups and sharing, in the real page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const CONTENT_TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const OLD_KEY = 'db-schema-designer.schema';

let server, browser, context, page, dialogs, url;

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
    url = `http://127.0.0.1:${server.address().port}/`;
    browser = await chromium.launch();
});

test.after(async () => {
    await browser?.close();
    server?.close();
});

async function newPage(address = url) {
    const opened = await context.newPage();
    opened.setDefaultTimeout(10000);
    opened.on('dialog', dialog => {
        dialogs.push(dialog.message());
        dialog.accept();
    });
    await opened.goto(address);
    return opened;
}

test.beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1300, height: 800 } });
    // Spreadsheets aren't used here
    await context.route('https://cdn.sheetjs.com/**', route => route.fulfill({ body: '' }));
    dialogs = [];
    page = await newPage();
});

test.afterEach(() => context.close());

async function addTable(name, tab = page) {
    await tab.click('#new-table-btn');
    await tab.fill('#table-name', name);
    await tab.click('#table-modal-save');
}

const file = (...names) => ({
    tables: Object.fromEntries(names.map((name, i) => [`t${i}`, { name, x: 100 + i * 300, columns: [{ name: 'id', type: 'int' }] }]))
});

async function importJson(schema, choice) {
    await page.click('#import-btn');
    await page.fill('#import-data', JSON.stringify(schema));
    await page.click('#import-modal-import');
    if (choice) await dialogButton(choice).click();
}

const dialogButton = (name, tab = page) => tab.locator('.project-dialog').getByRole('button', { name, exact: true });
const tableNames = (tab = page) => tab.locator('#table-list .table-list-item > span').allTextContents();
const projectName = (tab = page) => tab.inputValue('#project-name');
const waitForTables = (names, tab = page) => tab.waitForFunction(expected =>
    [...document.querySelectorAll('#table-list .table-list-item > span')].map(el => el.textContent).join() === expected, names.join());

async function rename(name, tab = page) {
    await tab.fill('#project-name', name);
    await tab.press('#project-name', 'Enter');
}

async function storedNames() {
    await page.click('#projects-btn');
    const names = await page.locator('.project-list strong').allTextContents();
    await dialogButton('Close').last().click();
    return names.sort();
}

test('an import over existing tables asks first, and replacing can be undone from Backups', async () => {
    await importJson(file('mine'));
    assert.equal(await page.locator('.project-dialog').count(), 0);

    await importJson(file('a', 'b'));
    assert.match(await page.textContent('.project-dialog'), /has 1 table\. The import has 2 tables/);
    await dialogButton('Cancel').click();
    assert.deepEqual(await tableNames(), ['mine']);
    // The import dialog is still open, so the choice can be made again
    await page.click('#import-modal-import');
    await dialogButton('Replace').click();
    await waitForTables(['a', 'b']);

    await page.click('#backups-btn');
    await page.locator('.project-list li', { hasText: 'Before import, 1 table' }).getByRole('button', { name: 'Restore' }).click();
    await waitForTables(['mine']);
    await page.reload();
    assert.deepEqual(await tableNames(), ['mine']);
});

test('an import can be added to the project or opened as a new one', async () => {
    await importJson(file('users'));
    await importJson(file('users', 'orders'), 'Add to this project');
    await waitForTables(['users', 'users_2', 'orders']);
    assert.match(dialogs.at(-1), /users was renamed to users_2/);

    await importJson({ ...file('other'), name: 'Shop' }, 'Open as new project');
    await waitForTables(['other']);
    assert.equal(await projectName(), 'Shop');
    assert.deepEqual(await storedNames(), ['Shop', 'Untitled project']);
});

test('a file without tables is refused', async () => {
    await addTable('mine');
    await importJson({ tables: {} });
    assert.match(dialogs.at(-1), /no tables/);
    assert.deepEqual(await tableNames(), ['mine']);
});

test('a schema file can be chosen or dropped', async () => {
    await page.click('#import-btn');
    await page.setInputFiles('#import-schema-file', {
        name: 'shop.json', mimeType: 'application/json', buffer: Buffer.from('\uFEFF' + JSON.stringify(file('chosen')))
    });
    await page.waitForFunction(() => document.getElementById('import-data').value !== '');
    await page.click('#import-modal-import');
    assert.deepEqual(await tableNames(), ['chosen']);

    await page.click('#import-btn');
    await page.evaluate(text => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([text], 'dropped.json'));
        document.getElementById('import-modal').dispatchEvent(new DragEvent('drop', { dataTransfer, cancelable: true }));
    }, JSON.stringify(file('dropped')));
    await page.waitForFunction(() => document.getElementById('import-data').value.includes('dropped'));
});

test('a saved schema that can\'t be opened is kept', async () => {
    const damaged = '{"tables":{"a":{"name":"precious"},"b":{"name":""}}}';
    await page.evaluate(([key, text]) => localStorage.setItem(key, text), [OLD_KEY, damaged]);
    await page.reload();
    assert.match(await page.textContent('.notice'), /could not be opened/);
    await addTable('new');

    const [download] = await Promise.all([page.waitForEvent('download'), page.click('.notice .btn')]);
    assert.equal(fs.readFileSync(await download.path(), 'utf8'), damaged);
    await page.reload();
    assert.deepEqual(await tableNames(), ['new']);
    assert.deepEqual(await storedNames(), ['Unreadable project', 'Untitled project']);
});

test('the schema saved by the previous version becomes a project', async () => {
    await page.evaluate(([key, text]) => localStorage.setItem(key, text), [OLD_KEY, JSON.stringify(file('old'))]);
    await page.reload();
    assert.deepEqual(await tableNames(), ['old']);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), OLD_KEY), null);
});

test('two tabs on one project stay in step', async () => {
    await addTable('first');
    const other = await newPage();
    await addTable('second');
    await waitForTables(['first', 'second'], other);
    await addTable('third', other);
    await waitForTables(['first', 'second', 'third']);
});

test('changes made in two tabs at the same time are both kept', async () => {
    await addTable('first');
    const other = await newPage();
    await other.click('#new-table-btn');
    await other.fill('#table-name', 'from other');
    await addTable('from here');
    await other.click('#table-modal-save');

    assert.match(await other.textContent('.notice'), /changed in another tab/);
    assert.deepEqual(await tableNames(other), ['first', 'from other']);
    assert.deepEqual(await tableNames(), ['first', 'from here']);
    assert.deepEqual(await storedNames(), ['Untitled project', 'Untitled project (copy)']);
});

test('projects can be created, renamed, switched and deleted', async () => {
    await addTable('users');
    await rename('Shop');
    await page.click('#projects-btn');
    await dialogButton('New Project').click();
    assert.deepEqual(await tableNames(), []);
    await rename('Blog');
    await addTable('posts');

    await page.click('#projects-btn');
    await page.locator('.project-list li', { hasText: 'Shop' }).getByRole('button', { name: 'Open' }).click();
    assert.deepEqual(await tableNames(), ['users']);
    await page.reload();
    assert.equal(await projectName(), 'Shop');

    await page.click('#projects-btn');
    await page.locator('.project-list li', { hasText: 'Shop' }).getByRole('button', { name: 'Delete' }).click();
    assert.equal(await page.locator('.project-list li').count(), 1);
    await page.keyboard.press('Escape');
    assert.deepEqual(await tableNames(), []);
    assert.deepEqual(await storedNames(), ['Blog']);
});

test('clearing the canvas leaves a backup', async () => {
    await addTable('users');
    await page.click('#clear-btn');
    await page.click('#backups-btn');
    await page.locator('.project-list li', { hasText: 'Before clear, 1 table' }).waitFor();
});

test('a share link opens as a preview and only editing it saves a copy', async () => {
    await addTable('mine');
    await rename('Shop');
    await page.click('#share-btn');
    const link = await page.inputValue('#share-link');
    await dialogButton('Close').last().click();
    await addTable('later');

    const reader = await newPage(link);
    await waitForTables(['mine'], reader);
    assert.equal(await reader.textContent('#save-status'), 'Shared, not saved here');
    assert.deepEqual(await storedNames(), ['Shop']);

    await reader.locator('.notice').getByRole('button', { name: 'Close', exact: true }).click();
    assert.deepEqual(await tableNames(reader), ['mine', 'later']);
    assert.equal(reader.url(), url);

    await reader.goto(link);
    await waitForTables(['mine'], reader);
    await addTable('edited', reader);
    assert.equal(await projectName(reader), 'Shop 2');
    assert.equal(reader.url(), url);
    assert.deepEqual(await tableNames(), ['mine', 'later']);
    assert.deepEqual(await storedNames(), ['Shop', 'Shop 2']);
});

test('a damaged share link leaves the current project open', async () => {
    await addTable('mine');
    const reader = await newPage(`${url}#schema=abc`);
    await reader.waitForSelector('.notice');
    assert.match(await reader.textContent('.notice'), /damaged/);
    assert.deepEqual(await tableNames(reader), ['mine']);
});

test('a failed save is shown until saving works again', async () => {
    await page.evaluate(() => {
        window.realSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
    });
    await addTable('a');
    await addTable('b');
    assert.equal(dialogs.length, 1);
    assert.equal(await page.textContent('#save-status'), 'Not saved');

    await page.evaluate(() => { Storage.prototype.setItem = window.realSetItem; });
    await addTable('c');
    assert.equal(await page.textContent('#save-status'), 'Saved');
    await page.reload();
    assert.deepEqual(await tableNames(), ['a', 'b', 'c']);
});

test('downloads are named after the project, and Copy says when it failed', async () => {
    await addTable('users');
    await rename('My Shop');
    await page.click('#export-btn');
    await page.selectOption('#export-format', 'sqlMysql');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export-download')]);
    assert.match(download.suggestedFilename(), /^my-shop-mysql-\d{4}-\d\d-\d\d\.sql$/);

    await page.evaluate(() => {
        navigator.clipboard.writeText = () => Promise.reject(new Error('blocked'));
        document.execCommand = () => false;
    });
    const [dialog] = await Promise.all([page.waitForEvent('dialog'), page.click('#export-copy')]);
    assert.match(dialog.message(), /blocked/);
});

test('the zoom level is still there after a refresh', async () => {
    await page.click('#zoom-out');
    await page.reload();
    assert.equal(await page.textContent('#zoom-level'), '90%');
});
