// Drives the real page in a browser: Chromium, or the one named in BROWSER.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const playwright = require('playwright');

const ROOT = path.join(__dirname, '..');
const CONTENT_TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

let server, browser, page, dialogs;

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

test.beforeEach(async () => {
    // A new context starts with empty browser storage
    const context = await browser.newContext({ viewport: { width: 1300, height: 800 } });
    page = await context.newPage();
    dialogs = [];
    page.on('dialog', dialog => {
        dialogs.push(dialog.message());
        dialog.accept();
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
});

test.afterEach(() => page.context().close());

async function addTable(name) {
    await page.click('#new-table-btn');
    await page.fill('#table-name', name);
    await page.click('#table-modal-save');
}

async function addColumn(tableId, name, { type = 'int', primaryKey = false, references } = {}) {
    // Dispatched directly because new tables are placed on top of each other
    await page.locator(`#${tableId} .add-column-btn`).dispatchEvent('click');
    await page.fill('#column-name', name);
    await page.selectOption('#column-type', type);
    await page.setChecked('#column-primary-key', primaryKey);
    if (references) {
        await page.check('#column-foreign-key');
        await page.selectOption('#references-table', references[0]);
        await page.selectOption('#references-column', references[1]);
    }
    await page.click('#column-modal-save');
}

async function addUsersAndOrders() {
    await addTable('users');
    await addColumn('table_1', 'id', { primaryKey: true });
    await addTable('orders');
    await addColumn('table_2', 'user_id', { references: ['table_1', 'id'] });
}

async function importJson(schema) {
    await page.click('#import-btn');
    await page.fill('#import-data', typeof schema === 'string' ? schema : JSON.stringify(schema));
    await page.click('#import-modal-import');
}

async function exportAs(format) {
    await page.click('#export-btn');
    await page.selectOption('#export-format', format);
    const output = await page.inputValue('#export-output');
    await page.click('#export-modal-close-btn');
    return output;
}

// The message shown under a field
const fieldError = id => page.locator(`#${id}-error`).textContent();

const columnNames = tableId => page.locator(`#${tableId} .column-name`).allTextContents();

test('relationships are drawn as thin lines that meet the tables at any zoom', async () => {
    await importJson({
        tables: {
            a: { name: 'orders', x: 50, y: 50, columns: [{ name: 'user_id', type: 'int', isForeignKey: true, references: { table: 'b', column: 'id' } }] },
            b: { name: 'users', x: 500, y: 200, columns: [{ name: 'id', type: 'int' }] }
        }
    });
    for (let i = 0; i < 5; i++) await page.click('#zoom-out');

    const line = await page.evaluate(() => {
        const path = document.querySelector('.relationship-line path');
        const box = path.getBoundingClientRect();
        return {
            fill: getComputedStyle(path).fill,
            left: box.left,
            right: box.right,
            sourceRight: document.getElementById('table_1').getBoundingClientRect().right,
            targetLeft: document.getElementById('table_2').getBoundingClientRect().left
        };
    });
    assert.equal(line.fill, 'none');
    assert.ok(Math.abs(line.left - line.sourceRight) < 2, JSON.stringify(line));
    assert.ok(Math.abs(line.right - line.targetLeft) < 2, JSON.stringify(line));
});

test('the schema is still there after a refresh', async () => {
    await addUsersAndOrders();
    const start = JSON.parse(await exportAs('json')).tables.table_2;
    const header = await page.locator('#table_2 .table-card-header span').boundingBox();
    await page.mouse.move(header.x + 5, header.y + 5);
    await page.mouse.down();
    await page.mouse.move(header.x + 305, header.y + 105);
    await page.mouse.up();

    const before = await exportAs('json');
    await page.reload();
    assert.equal(await exportAs('json'), before);
    assert.equal(JSON.parse(before).tables.table_2.x, start.x + 300);
    assert.equal(await page.locator('.relationship-line').count(), 1);

    await page.click('#clear-btn');
    await page.reload();
    assert.equal(await page.locator('.table-card').count(), 0);
});

test('renaming a column updates the foreign keys on both ends', async () => {
    await addUsersAndOrders();
    for (const [tableId, name] of [['table_1', 'user_pk'], ['table_2', 'customer_id']]) {
        await page.locator(`#${tableId} .column-item`).dispatchEvent('click');
        await page.fill('#column-name', name);
        await page.click('#column-modal-save');
    }
    assert.match(await exportAs('sql'), /FOREIGN KEY \("customer_id"\) REFERENCES "users" \("user_pk"\)/);

    await page.locator('#table_2 .column-item').dispatchEvent('click');
    assert.equal(await page.inputValue('#references-column'), 'user_pk');
});

test('deleting a table turns columns that referenced it into plain columns', async () => {
    await addUsersAndOrders();
    await page.locator('#table-list .delete-table-btn').first().click();
    const { tables, relationships } = JSON.parse(await exportAs('json'));
    assert.equal(tables.table_2.columns[0].isForeignKey, false);
    assert.deepEqual(relationships, []);
});

test('varchar columns have an editable length', async () => {
    await addTable('users');
    await page.click('#table_1 .add-column-btn');
    assert.equal(await page.isVisible('#column-length'), false);
    await page.fill('#column-name', 'email');
    await page.selectOption('#column-type', 'varchar');
    await page.fill('#column-length', '0');
    await page.click('#column-modal-save');
    assert.match(await fieldError('column-length'), /length/);
    await page.fill('#column-length', '120');
    await page.click('#column-modal-save');
    assert.match(await exportAs('sqlMysql'), /`email` varchar\(120\)/);
});

test('a table can\'t have two columns with the same name', async () => {
    await addTable('users');
    await addColumn('table_1', 'id');
    await addColumn('table_1', 'ID');
    assert.match(await fieldError('column-name'), /already has a column/);
    assert.deepEqual(await columnNames('table_1'), ['id']);
});

test('Delete only removes the selected table when no dialog is open', async () => {
    await addTable('users');
    await page.click('#table_1 .table-card-header span');
    await page.click('#table_1 .add-column-btn');
    await page.press('#column-name', 'Delete');
    assert.deepEqual(dialogs, []);

    await page.click('#column-modal-cancel');
    await page.keyboard.press('Delete');
    assert.equal(dialogs.length, 1);
    assert.equal(await page.locator('.table-card').count(), 0);
});

test('a bad import leaves the canvas alone', async () => {
    await addTable('users');
    for (const bad of ['not json', '{"tables":{"x":null}}']) {
        await importJson(bad);
        assert.match(await fieldError('import-data'), /could not be imported/);
        await page.click('#import-modal-cancel');
    }
    assert.equal(await page.locator('.table-card').count(), 1);
});

test('foreign keys added after an import without relationships are all drawn', async () => {
    await importJson({
        tables: {
            a: { name: 'users', columns: [{ name: 'id', type: 'int' }] },
            b: { name: 'orders', x: 400, columns: [] }
        }
    });
    await addColumn('table_2', 'buyer', { references: ['table_1', 'id'] });
    await addColumn('table_2', 'seller', { references: ['table_1', 'id'] });
    assert.equal(await page.locator('.relationship-line').count(), 2);
});

test('names and file contents are shown as text, not run as HTML', async () => {
    const html = '<img src=x onerror="window.injected = true">';
    await importJson({ tables: { a: { name: html, columns: [{ name: html, type: 'int' }] } } });
    assert.deepEqual(await columnNames('table_1'), [html]);

    await page.click('#import-file-btn');
    const quoted = `"${html.replace(/"/g, '""')}"`;
    await page.setInputFiles('#import-file', {
        name: 'x.csv', mimeType: 'text/csv', buffer: Buffer.from(`${quoted},b\n${quoted},2\n`)
    });
    await page.waitForSelector('#data-preview tbody tr');
    assert.equal(await page.locator('#canvas img, #table-list img, #import-file-modal img').count(), 0);
    assert.equal(await page.evaluate(() => window.injected), undefined);
});

test('editing a column keeps an imported type that is not in the list', async () => {
    await importJson({ tables: { a: { name: 'users', columns: [{ name: 'id', type: 'inet' }] } } });
    await page.click('#table_1 .column-item');
    await page.fill('#column-name', 'user_id');
    await page.click('#column-modal-save');
    await page.reload();
    assert.match(await exportAs('sql'), /"user_id" inet/);
});

async function openColumn(tableId, index) {
    await page.locator(`#${tableId} .column-item`).nth(index).dispatchEvent('click');
}

const exportedTables = async () => JSON.parse(await exportAs('json')).tables;

test('column settings are kept and exported', async () => {
    await addTable('products');
    await addColumn('table_1', 'id', { primaryKey: true });
    await openColumn('table_1', 0);
    await page.check('#column-auto-increment');
    assert.equal(await page.isVisible('#column-default'), false);
    await page.click('#column-modal-save');

    await addColumn('table_1', 'price', { type: 'decimal' });
    await openColumn('table_1', 1);
    await page.fill('#column-precision', '12');
    await page.fill('#column-scale', '3');
    await page.fill('#column-default', 'free');
    await page.check('#column-unique');
    await page.fill('#column-comment', 'Before tax');
    await page.click('#column-modal-save');
    assert.match(await page.textContent('#column-default-error'), /default value must be a number/);
    // The hint is still read out along with the error
    assert.equal(await page.getAttribute('#column-default', 'aria-describedby'), 'column-default-hint column-default-error');
    await page.fill('#column-default', '0');
    await page.click('#column-modal-save');

    await page.reload();
    await openColumn('table_1', 1);
    assert.equal(await page.inputValue('#column-scale'), '3');
    assert.equal(await page.inputValue('#column-default'), '0');
    assert.equal(await page.isChecked('#column-unique'), true);
    await page.click('#column-modal-cancel');

    const sql = await exportAs('sqlMysql');
    assert.match(sql, /`id` int AUTO_INCREMENT,/);
    assert.match(sql, /`price` decimal\(12,3\) DEFAULT 0 UNIQUE COMMENT 'Before tax'/);

    // A new column starts empty again
    await page.locator('#table_1 .add-column-btn').dispatchEvent('click');
    assert.equal(await page.isChecked('#column-unique'), false);
    assert.equal(await page.inputValue('#column-default'), '');
});

test('columns with the same constraint name become one foreign key with the same rules', async () => {
    await addTable('items');
    await addColumn('table_1', 'a', { primaryKey: true });
    await addColumn('table_1', 'b', { primaryKey: true });
    await addTable('notes');
    for (const name of ['a', 'b']) {
        await addColumn('table_2', name, { references: ['table_1', name] });
        await openColumn('table_2', name === 'a' ? 0 : 1);
        await page.fill('#references-name', 'fk_item');
        await page.selectOption('#references-on-delete', name === 'a' ? 'SET NULL' : 'CASCADE');
        await page.click('#column-modal-save');
    }
    assert.match(await exportAs('sql'),
        /CONSTRAINT "fk_item" FOREIGN KEY \("a", "b"\) REFERENCES "items" \("a", "b"\) ON DELETE CASCADE;/);
    assert.equal((await exportedTables()).table_2.columns[0].references.onDelete, 'CASCADE');
});

test('indexes can be added to a table and follow its columns', async () => {
    await addTable('users');
    for (const name of ['first', 'last', 'city']) await addColumn('table_1', name);

    const openTable = () => page.locator('#table_1 .edit-table-btn').dispatchEvent('click');
    await openTable();
    await page.click('#table-index-add');
    await page.selectOption('[aria-label="Add a column to index 1"]', 'last');
    await page.selectOption('[aria-label="Add a column to index 1"]', 'first');
    await page.selectOption('[aria-label="Kind of index 1"]', 'unique');
    // An index without columns is dropped
    await page.click('#table-index-add');
    await page.click('#table-modal-save');

    await openColumn('table_1', 1);
    await page.fill('#column-name', 'surname');
    await page.click('#column-modal-save');
    await page.reload();
    assert.match(await exportAs('sql'), /CREATE UNIQUE INDEX "uq_users_surname_first" ON "users" \("surname", "first"\);/);

    await openTable();
    await page.click('[aria-label="Remove surname from index 1"]');
    await page.click('#table-modal-cancel');
    assert.deepEqual((await exportedTables()).table_1.indexes[0].columns, ['surname', 'first']);

    await openTable();
    await page.click('[aria-label="Remove index 1"]');
    await page.click('#table-modal-save');
    assert.equal((await exportedTables()).table_1.indexes, undefined);
});

test('two tables can\'t have the same name', async () => {
    await addTable('users');
    await addTable('Users');
    assert.match(await page.textContent('#table-name-error'), /already a table named "Users"/);
    await page.click('#table-modal-cancel');

    // Saving a table under its own name is fine
    await page.locator('#table_1 .edit-table-btn').dispatchEvent('click');
    await page.click('#table-modal-save');
    assert.deepEqual(dialogs, []);
});

test('the export dialog lists problems and remembers its options', async () => {
    await page.click('#export-btn');
    assert.match(await page.textContent('#export-status'), /no tables/);
    await page.click('#export-modal-close-btn');

    await addTable('<b>notes</b>');
    await addColumn('table_1', 'body', { type: 'text', primaryKey: true });
    await page.click('#export-btn');
    await page.selectOption('#export-format', 'sql');
    await page.check('#export-plain-names');
    await page.selectOption('#export-existing', 'drop');
    assert.equal(await page.textContent('#export-problems'), '');
    assert.match(await page.inputValue('#export-output'), /BEGIN;\n\nDROP TABLE IF EXISTS "<b>notes<\/b>" CASCADE;[^]*body text,[^]*COMMIT;/);
    assert.equal(await page.textContent('#export-highlight'), await page.inputValue('#export-output'));
    // The colored words must line up with the text box in front of them
    const font = selector => page.locator(selector).first().evaluate(el => {
        const { fontFamily, fontSize } = getComputedStyle(el);
        return `${fontSize} ${fontFamily}`;
    });
    assert.equal(await font('#export-highlight span'), await font('#export-output'));

    await page.selectOption('#export-format', 'sqlMysql');
    assert.match(await page.textContent('#export-problems'), /1 problem to fix for MySQL<b>notes<\/b>\.body: /);
    assert.equal(await page.isVisible('#export-transaction'), false);

    await page.reload();
    await page.click('#export-btn');
    assert.equal(await page.inputValue('#export-format'), 'sqlMysql');
    assert.equal(await page.isChecked('#export-plain-names'), true);
    // Deleting tables has to be chosen every time
    assert.equal(await page.inputValue('#export-existing'), 'error');
});

test('undo and redo step through changes, one step per action', async () => {
    assert.equal(await page.isDisabled('#undo-btn'), true);
    await addUsersAndOrders();
    await page.click('#import-file-btn');
    await page.setInputFiles('#import-file', { name: 'people.csv', mimeType: 'text/csv', buffer: Buffer.from('id,name,age\n1,Ann,3\n') });
    await page.waitForSelector('#data-preview tbody tr');
    await page.click('#import-file-modal-create');
    const full = await exportAs('sql');

    // The whole file import is one step
    await page.click('#undo-btn');
    assert.equal(await page.locator('.table-card').count(), 2);
    await page.keyboard.press('Control+z');
    assert.equal(await page.locator('.relationship-line').count(), 0);
    assert.deepEqual(await columnNames('table_2'), []);

    await page.keyboard.press('Control+Shift+z');
    await page.keyboard.press('Control+y');
    assert.equal(await exportAs('sql'), full);
    assert.equal(await page.isDisabled('#redo-btn'), true);

    // The rows of the file come back too
    await page.click('#export-btn');
    await page.selectOption('#export-format', 'sql');
    await page.check('#export-rows');
    assert.match(await page.inputValue('#export-output'), /INSERT INTO "?people/);
});

test('undo brings back a cleared canvas, and is saved', async () => {
    await addUsersAndOrders();
    await page.click('#clear-btn');
    await page.click('#undo-btn');
    assert.equal(await page.locator('.relationship-line').count(), 1);
    await page.reload();
    assert.deepEqual(await columnNames('table_2'), ['user_id']);
    assert.equal(await page.isDisabled('#undo-btn'), true);
});

test('changes after an undo keep working and remove the redo steps', async () => {
    await addUsersAndOrders();
    await page.locator('#table-list .delete-table-btn').first().click();
    await page.click('#undo-btn');
    await addTable('extra');
    assert.equal(await page.isDisabled('#redo-btn'), true);
    assert.deepEqual(await page.locator('.table-card-header span').allTextContents(), ['users', 'orders', 'extra']);
});

test('Ctrl+Z in a text box does not undo the schema', async () => {
    await addTable('users');
    await page.click('#table_1 .add-column-btn');
    await page.fill('#column-name', 'abc');
    await page.press('#column-name', 'Control+z');
    assert.equal(await page.locator('.table-card').count(), 1);
});

test('SQL and DBML can be imported, and exported as DBML', async () => {
    const replace = () => page.locator('.project-dialog').getByRole('button', { name: 'Replace' }).click();
    await importJson('CREATE TABLE users (id int PRIMARY KEY); CREATE TABLE orders (user_id int REFERENCES users);');
    assert.deepEqual(dialogs, []);
    assert.equal(await page.locator('.relationship-line').count(), 1);
    const dbml = await exportAs('dbml');
    assert.match(dbml, /Ref: orders\.user_id > users\.id/);
    await importJson(dbml);
    await replace();
    await page.waitForSelector('#import-modal', { state: 'hidden' });
    assert.equal(await exportAs('dbml'), dbml);

    await importJson('CREATE TABLE a (id int CHECK (id > 0));');
    await replace();
    await page.waitForSelector('#import-modal', { state: 'hidden' });
    assert.match(dialogs.at(-1), /CHECK rule/);

    await page.click('#undo-btn');
    assert.equal(await exportAs('dbml'), dbml);
});

test('a SQL file can be chosen', async () => {
    await page.click('#import-btn');
    await page.setInputFiles('#import-schema-file', {
        name: 'shop.sql', mimeType: 'application/sql', buffer: Buffer.from('\uFEFFCREATE TABLE shops (id int);')
    });
    await page.waitForFunction(() => document.getElementById('import-data').value !== '');
    await page.click('#import-modal-import');
    assert.deepEqual(await columnNames('table_1'), ['id']);
});

test('undo stays within one project', async () => {
    await addTable('users');
    await page.click('#projects-btn');
    await page.locator('.project-dialog').getByRole('button', { name: 'New Project' }).click();
    assert.equal(await page.isDisabled('#undo-btn'), true);
    await page.keyboard.press('Control+z');
    assert.equal(await page.locator('.table-card').count(), 0);
});

test('a template fills the canvas and asks before replacing tables', async () => {
    await page.click('#templates-btn');
    await page.click('.template-option:has-text("Blog")');
    assert.deepEqual(dialogs, []);
    assert.equal(await page.locator('.table-card').count(), 5);
    await page.click('#templates-btn');
    await page.click('.template-option:has-text("Online shop")');
    assert.match(dialogs[0], /Replace/);
    assert.equal(await page.locator('.table-card').count(), 6);
});

test('the AI prompt is copied with the tables on the canvas', async () => {
    // Reading the clipboard needs a permission that only Chromium has, so catch the text instead
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
    });
    await addTable('users');
    await page.click('#import-btn');
    await page.click('#ai-copy-prompt');
    assert.match(await page.textContent('#ai-description-error'), /describe/);
    await page.fill('#ai-description', 'add orders');
    await page.click('#ai-copy-prompt');
    await page.waitForFunction(() => /Copied/.test(document.getElementById('ai-copy-prompt').textContent));
    const prompt = await page.evaluate(() => window.copied);
    assert.match(prompt, /add orders[\s\S]*CREATE TABLE users/);
});
