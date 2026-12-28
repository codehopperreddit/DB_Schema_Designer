// Drives editing on the canvas in a browser: Chromium, or the one named in BROWSER.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const playwright = require('playwright');

const ROOT = path.join(__dirname, '..');
const CONTENT_TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

let server, browser, page, dialogs, acceptDialogs;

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
    const context = await browser.newContext({ viewport: { width: 1300, height: 800 } });
    page = await context.newPage();
    dialogs = [];
    acceptDialogs = true;
    page.on('dialog', dialog => {
        dialogs.push(dialog.message());
        if (acceptDialogs) dialog.accept();
        else dialog.dismiss();
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
});

test.afterEach(() => page.context().close());

const id = { name: 'id', type: 'int', isPrimaryKey: true };
const foreignKey = (name, table, settings) =>
    ({ name, type: 'int', isForeignKey: true, references: { table, column: 'id' }, ...settings });

// Users above, orders to the right, so nothing overlaps
async function open(users = [id, { name: 'email', type: 'varchar', length: 80 }], orders = [foreignKey('user_id', 'u')]) {
    await page.click('#import-btn');
    await page.fill('#import-data', JSON.stringify({
        tables: {
            u: { name: 'users', color: '#123456', x: 50, y: 50, columns: users },
            o: { name: 'orders', x: 450, y: 50, columns: orders }
        }
    }));
    await page.click('#import-modal-import');
    dialogs.length = 0;
}

async function schema() {
    await page.click('#export-btn');
    await page.selectOption('#export-format', 'json');
    const output = JSON.parse(await page.inputValue('#export-output'));
    await page.click('#export-modal-close-btn');
    return output;
}

const row = (table, index) => `#${table} .column-item[data-column-index="${index}"]`;
const names = table => page.locator(`#${table} .column-name`).allTextContents();
const menuItem = text => page.locator('.context-menu button', { hasText: text });
const openRow = (table, index) => page.locator(row(table, index)).dispatchEvent('click');

test('a column can be deleted from its dialog, and links to it become plain columns', async () => {
    await open();
    await openRow('table_1', 0);
    acceptDialogs = false;
    await page.click('#column-modal-delete');
    assert.match(dialogs[0], /orders\.user_id/);
    assert.deepEqual(await names('table_1'), ['id', 'email']);

    acceptDialogs = true;
    await page.click('#column-modal-delete');
    assert.equal(await page.isVisible('#column-modal'), false);
    assert.deepEqual(await names('table_1'), ['email']);
    const { tables, relationships } = await schema();
    assert.equal(tables.table_2.columns[0].isForeignKey, false);
    assert.deepEqual(relationships, []);
});

test('Enter saves, and several columns can be added in a row', async () => {
    await page.click('#new-table-btn');
    await page.fill('#table-name', 'users');
    await page.keyboard.press('Enter');
    await page.click('#table_1 .add-column-btn');
    assert.equal(await page.isVisible('#column-modal-delete'), false);
    await page.fill('#column-name', 'id');
    await page.click('#column-modal-save-another');
    assert.equal(await page.inputValue('#column-name'), '');
    await page.click('#column-modal-save-another');
    assert.match(await page.textContent('#column-name-error'), /Enter a column name/);
    await page.fill('#column-name', 'email');
    await page.keyboard.press('Enter');
    assert.equal(await page.isVisible('#column-modal'), false);
    assert.deepEqual(await names('table_1'), ['id', 'email']);
});

test('a table can link to itself, but a column can\'t', async () => {
    await open();
    await page.click('#table_1 .add-column-btn');
    await page.fill('#column-name', 'manager_id');
    await page.check('#column-foreign-key');
    await page.selectOption('#references-table', 'table_1');
    await page.click('#column-modal-save');
    assert.deepEqual(dialogs, []);
    assert.deepEqual((await schema()).tables.table_1.columns[2].references, { table: 'table_1', column: 'id' });

    await openRow('table_1', 2);
    assert.equal(await page.inputValue('#references-table'), 'table_1');
    assert.deepEqual(await page.locator('#references-column option').allTextContents(), ['id (key)', 'email']);
});

test('a new foreign key takes the type of the column it links to', async () => {
    await open([{ ...id, type: 'varchar', length: 36 }], []);
    await page.click('#table_2 .add-column-btn');
    await page.fill('#column-name', 'user_id');
    await page.check('#column-foreign-key');
    await page.click('#column-modal-save');
    const [column] = (await schema()).tables.table_2.columns;
    assert.deepEqual([column.type, column.length], ['varchar', 36]);
    assert.deepEqual(dialogs, []);
});

test('a foreign key to a column that is not a key, or has another type, is questioned', async () => {
    await open();
    await page.click('#table_2 .add-column-btn');
    await page.fill('#column-name', 'user_email');
    await page.selectOption('#column-type', 'text');
    await page.check('#column-foreign-key');
    await page.selectOption('#references-column', 'email');
    acceptDialogs = false;
    await page.click('#column-modal-save');
    assert.match(dialogs[0], /"users\.email" is not a primary key/);
    assert.equal(await page.isVisible('#column-modal'), true);

    acceptDialogs = true;
    await page.click('#column-modal-save');
    assert.match(dialogs[2], /Change "orders\.user_email" to varchar\(80\)/);
    const column = (await schema()).tables.table_2.columns[1];
    assert.deepEqual([column.type, column.length], ['varchar', 80]);

    // Editing something else later doesn't ask again
    dialogs.length = 0;
    await openRow('table_2', 1);
    await page.check('#column-not-null');
    await page.click('#column-modal-save');
    assert.deepEqual(dialogs, []);
});

test('changing a column that others link to offers to change them too', async () => {
    await open();
    await openRow('table_1', 0);
    await page.selectOption('#column-type', 'text');
    await page.click('#column-modal-save');
    assert.match(dialogs[0], /orders\.user_id/);
    assert.equal((await schema()).tables.table_2.columns[0].type, 'text');

    acceptDialogs = false;
    await openRow('table_1', 0);
    await page.uncheck('#column-primary-key');
    await page.click('#column-modal-save');
    assert.match(dialogs[1], /primary key or a unique column/);
    await page.click('#column-modal-cancel');
    assert.equal((await schema()).tables.table_1.columns[0].isPrimaryKey, true);
});

test('names are edited in place', async () => {
    await open();
    await page.click(`${row('table_1', 0)} .column-name`);
    await page.locator('.inline-edit').fill('email');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#toast:has-text("already has a column")');
    assert.equal(await page.locator('.inline-edit').count(), 1);
    await page.locator('.inline-edit').fill('user_pk');
    await page.keyboard.press('Enter');
    assert.deepEqual(await names('table_1'), ['user_pk', 'email']);
    assert.equal((await schema()).tables.table_2.columns[0].references.column, 'user_pk');

    await page.click(`${row('table_1', 0)} .column-name`);
    await page.locator('.inline-edit').fill('dropped');
    await page.keyboard.press('Escape');
    assert.deepEqual(await names('table_1'), ['user_pk', 'email']);

    // Clicking elsewhere saves
    await page.dblclick('#table_1 .table-card-header span');
    await page.locator('.inline-edit').fill('people');
    await page.mouse.click(800, 600);
    assert.equal(await page.textContent('#table_1 .table-card-header span'), 'people');
    assert.equal(await page.textContent('#table-list .table-list-name'), 'people');
    await page.dblclick('#table_1 .table-card-header span');
    await page.locator('.inline-edit').fill('Orders');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#toast:has-text("already a table named")');
    assert.equal(await page.isVisible('#column-modal'), false);
});

test('Enter on a focused column name opens the dialog, and F2 renames in place', async () => {
    await open();
    await page.focus(`${row('table_1', 0)} .column-name`);
    await page.keyboard.press('Enter');
    assert.equal(await page.inputValue('#column-name'), 'id');
    await page.click('#column-modal-cancel');
    await page.focus(`${row('table_1', 0)} .column-name`);
    await page.keyboard.press('F2');
    assert.equal(await page.inputValue('.inline-edit'), 'id');
});

test('types are edited in place', async () => {
    await open();
    await page.click(`${row('table_1', 1)} .column-type`);
    await page.locator('.inline-edit').selectOption('text');
    assert.equal(await page.textContent(`${row('table_1', 1)} .column-type`), 'text');
    const column = (await schema()).tables.table_1.columns[1];
    assert.equal('length' in column, false);
});

test('columns are reordered by dragging and with the keyboard', async () => {
    await open([id, { name: 'a', type: 'int' }, { name: 'b', type: 'int' }]);
    await page.hover(row('table_1', 0));
    const grip = await page.locator(`${row('table_1', 0)} .column-grip`).boundingBox();
    const last = await page.locator(row('table_1', 2)).boundingBox();
    await page.mouse.move(grip.x + 5, grip.y + 10);
    await page.mouse.down();
    await page.mouse.move(grip.x + 5, last.y + last.height - 4, { steps: 4 });
    assert.equal(await page.locator('.drop-after').count(), 1);
    await page.mouse.up();
    assert.deepEqual(await names('table_1'), ['a', 'b', 'id']);
    assert.equal(await page.isVisible('#column-modal'), false);

    await page.focus(`${row('table_1', 2)} .column-menu-btn`);
    await page.keyboard.press('Alt+ArrowUp');
    await page.keyboard.press('Alt+ArrowUp');
    await page.keyboard.press('Alt+ArrowUp');
    assert.deepEqual(await names('table_1'), ['id', 'a', 'b']);
    await page.reload();
    assert.deepEqual(await names('table_1'), ['id', 'a', 'b']);
    assert.equal((await schema()).relationships.length, 1);
});

test('a column in a collapsed table is dropped where it is shown', async () => {
    await open([{ name: 'a', type: 'int' }, id, { name: 'code', type: 'int', isPrimaryKey: true }]);
    await page.click('#table_1 .collapse-table-btn');
    const middle = async index => {
        const box = await page.locator(row('table_1', index)).boundingBox();
        return { x: box.x + 6, y: box.y + box.height / 2 };
    };
    const from = await middle(1);
    const to = await middle(2);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y + 8, { steps: 4 });
    await page.mouse.up();
    assert.deepEqual(await names('table_1'), ['a', 'code', 'id']);
});

test('several selected tables are deleted or duplicated together', async () => {
    await open();
    await page.click('#table_1 .table-card-header > span');
    await page.click('#table_2 .table-card-header > span', { modifiers: ['Shift'] });
    await page.keyboard.press('Control+d');
    assert.equal(await page.locator('.table-card').count(), 4);

    await page.click('#table_1 .table-card-header > span');
    await page.click('#table_2 .table-card-header > span', { modifiers: ['Shift'] });
    await page.keyboard.press('Delete');
    assert.match(dialogs.at(-1), /delete 2 tables[^]*orders_copy\.user_id/);
    assert.equal(await page.locator('.table-card').count(), 2);
});

test('columns and tables can be duplicated', async () => {
    await open(undefined, [foreignKey('user_id', 'u', { isPrimaryKey: true }), foreignKey('parent_id', 'o'), { name: 'id', type: 'int' }]);
    await page.click(`${row('table_2', 0)} .column-menu-btn`);
    await menuItem('Duplicate').click();
    assert.deepEqual(await names('table_2'), ['user_id', 'user_id_copy', 'parent_id', 'id']);
    assert.equal((await schema()).tables.table_2.columns[1].isPrimaryKey, false);

    await page.click('#table_2 .table-card-header span');
    await page.keyboard.press('Control+d');
    const { tables, relationships } = await schema();
    assert.equal(tables.table_3.name, 'orders_copy');
    assert.deepEqual(tables.table_3.columns.slice(0, 3).map(column => column.references.table), ['table_1', 'table_1', 'table_3']);
    assert.equal(relationships.length, 6);
    assert.equal(tables.table_2.columns[2].references.table, 'table_2');
});

test('a copied column keeps its settings, but not its place in a combined foreign key', async () => {
    const part = name => ({ name, type: 'int', isForeignKey: true, isUnique: name === 'a', comment: name,
        references: { table: 'u', column: name, name: 'fk_pair', onDelete: 'CASCADE' } });
    await open([{ name: 'a', type: 'int', isPrimaryKey: true }, { name: 'b', type: 'int', isPrimaryKey: true }], [part('a'), part('b')]);
    await page.click(`${row('table_2', 0)} .column-menu-btn`);
    await menuItem('Duplicate').click();
    const copy = (await schema()).tables.table_2.columns[1];
    assert.deepEqual([copy.name, copy.isUnique, copy.comment], ['a_copy', true, 'a']);
    assert.deepEqual(copy.references, { table: 'table_1', column: 'a', onDelete: 'CASCADE' });

    // Removing a combined foreign key removes all of its columns' links
    await page.locator('.relationship-line').first().dispatchEvent('pointerdown', { button: 0 });
    await page.keyboard.press('Delete');
    assert.match(dialogs.at(-1), /"orders\.a, b" to "users\.a, b"/);
    const { tables } = await schema();
    assert.deepEqual(tables.table_2.columns.map(column => column.isForeignKey), [false, true, false]);
});

test('unticking a setting in the dialog removes it', async () => {
    await open([{ ...id, isUnique: true, comment: 'x' }]);
    await openRow('table_1', 0);
    await page.uncheck('#column-unique');
    await page.fill('#column-comment', '');
    await page.click('#column-modal-save');
    const [column] = (await schema()).tables.table_1.columns;
    assert.deepEqual(['isUnique' in column, 'comment' in column], [false, false]);
});

test('the right-click menu works with the mouse and the keyboard', async () => {
    await open();
    await page.click('#table_1 .table-card-header', { button: 'right' });
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.context-menu').count(), 0);

    await page.click(row('table_1', 1), { button: 'right' });
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    assert.match(dialogs[0], /Delete the column "users\.email"/);
    assert.deepEqual(await names('table_1'), ['id']);

    await page.click('#canvas', { button: 'right', position: { x: 600, y: 500 } });
    await menuItem('New table').click();
    assert.equal(await page.isVisible('#table-modal'), true);
});

test('shortcuts act on the selection, and stay out of the way of typing', async () => {
    await open();
    await page.keyboard.press('n');
    assert.equal(await page.inputValue('#table-name'), '');
    await page.keyboard.type('n c');
    assert.equal(await page.inputValue('#table-name'), 'n c');
    // The first Escape only warns, because something was typed
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    await page.click('#table_1 .table-card-header span');
    await page.keyboard.press('F2');
    await page.keyboard.type('people');
    await page.keyboard.press('Enter');
    assert.equal(await page.textContent('#table_1 .table-card-header span'), 'people');
    await page.keyboard.press('c');
    assert.equal(await page.isVisible('#column-modal'), true);
    await page.keyboard.press('Escape');

    // On a column, Delete is about the column and not its table
    await page.focus(`${row('table_1', 1)} .column-menu-btn`);
    await page.keyboard.press('Delete');
    assert.deepEqual(await names('table_1'), ['id']);

    // The Mac delete key sends Backspace
    await page.click('#table_1 .table-card-header span');
    await page.keyboard.press('Backspace');
    assert.match(dialogs.at(-1), /delete the table "people"[^]*orders\.user_id/);
    assert.equal(await page.locator('.table-card').count(), 1);
    await page.keyboard.press('Backspace');
    assert.equal(await page.locator('.table-card').count(), 1);
});

test('a selected relationship can be removed with Delete', async () => {
    await open();
    await page.locator('.relationship-line').dispatchEvent('pointerdown', { button: 0 });
    await page.keyboard.press('Delete');
    assert.match(dialogs[0], /Remove the link from "orders\.user_id" to "users\.id"/);
    const { tables, relationships } = await schema();
    assert.deepEqual(relationships, []);
    assert.equal(tables.table_2.columns.length, 1);
});

test('renaming a table in the dialog keeps an imported color', async () => {
    await open();
    await page.click('#table_1 .edit-table-btn');
    await page.fill('#table-name', 'people');
    await page.click('#table-modal-save');
    assert.equal((await schema()).tables.table_1.color, '#123456');
});

test('each edit is one undo step', async () => {
    const linkColumns = async () => {
        await page.hover(row('table_2', 1));
        await page.locator(`${row('table_2', 1)} .link-handle`).hover();
        await page.mouse.down();
        await page.locator(row('table_1', 0)).hover();
        await page.locator(row('table_1', 0)).hover({ position: { x: 20, y: 12 } });
        await page.mouse.up();
    };
    const selectBoth = async () => {
        await page.click('#table_1 .table-card-header', { position: { x: 60, y: 8 } });
        await page.click('#table_2 .table-card-header', { position: { x: 60, y: 8 }, modifiers: ['Shift'] });
    };
    const actions = {
        'duplicate several tables': async () => { await selectBoth(); await page.keyboard.press('Control+d'); },
        'delete several tables': async () => { await selectBoth(); await page.keyboard.press('Delete'); },
        'link by dragging': linkColumns,
        'change a type and the columns that link to it': async () => {
            await page.click(`${row('table_1', 0)} .column-type`);
            await page.selectOption(`${row('table_1', 0)} select`, 'bigint');
            await page.keyboard.press('Enter');
        },
        'move a column': async () => {
            await page.locator(`${row('table_1', 1)} .column-menu-btn`).focus();
            await page.keyboard.press('Alt+ArrowUp');
        },
        'delete a column': async () => {
            await page.locator(`${row('table_1', 0)} .column-menu-btn`).focus();
            await page.keyboard.press('Delete');
        }
    };
    await open(undefined, [foreignKey('user_id', 'u'), { name: 'buyer', type: 'text' }]);
    for (const [name, act] of Object.entries(actions)) {
        const before = await schema();
        await act();
        const after = await schema();
        assert.notDeepEqual(after, before, name);
        await page.click('#undo-btn');
        assert.deepEqual(await schema(), before, `undo ${name}`);
        await page.click('#redo-btn');
        assert.deepEqual(await schema(), after, `redo ${name}`);
        await page.click('#undo-btn');
    }
});

test('undo waits while a column is being dragged', async () => {
    await open();
    await page.locator(`${row('table_1', 0)} .column-menu-btn`).focus();
    await page.keyboard.press('Alt+ArrowDown');
    await page.hover(row('table_1', 0));
    await page.locator(`${row('table_1', 0)} .column-grip`).hover();
    await page.mouse.down();
    await page.keyboard.press('Control+z');
    assert.deepEqual(await names('table_1'), ['email', 'id']);
    await page.mouse.up();
    await page.keyboard.press('Control+z');
    assert.deepEqual(await names('table_1'), ['id', 'email']);
});
