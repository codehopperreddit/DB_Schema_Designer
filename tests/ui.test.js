// Keyboard use, dialogs, themes and small screens, in Chromium.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const playwright = require('playwright');

const PAGE = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;
const SCHEMA = {
    tables: {
        a: { name: 'users', x: 40, y: 40, color: '#34495e', columns: [{ name: 'id', type: 'int', isPrimaryKey: true }] },
        b: { name: 'orders', x: 400, y: 40, color: '#f39c12', columns: [{ name: 'total', type: 'int' }] }
    }
};

let browser, page;

test.before(async () => { browser = await playwright[process.env.BROWSER || 'chromium'].launch(); });
test.after(() => browser?.close());
test.afterEach(() => page.context().close());

async function open({ schema, ...options } = {}) {
    const context = await browser.newContext({ viewport: { width: 1300, height: 800 }, ...options });
    page = await context.newPage();
    await page.goto(PAGE);
    if (schema) {
        // Clicked from the page, because the button is in a menu on small screens
        await page.evaluate(() => document.getElementById('import-btn').click());
        await page.fill('#import-data', JSON.stringify(schema));
        await page.click('#import-modal-import');
    }
}

const focusedId = () => page.evaluate(() => document.activeElement.id);
const savedTable = id => page.evaluate(tableId =>
    window.ProjectFile.parse(window.ProjectStore.read(window.ProjectStore.lastProject())).schema.tables[tableId], id);

test('the first-visit screen shows until there is a table', async () => {
    await open();
    await page.click('#welcome-new-table');
    await page.fill('#table-name', 'users');
    await page.click('#table-modal-save');
    assert.equal(await page.isVisible('#welcome'), false);

    page.once('dialog', dialog => dialog.accept());
    await page.click('#clear-btn');
    assert.equal(await page.isVisible('#welcome'), true);
});

test('a table can be colored, moved and edited with the keyboard', async () => {
    await open();
    await page.focus('#new-table-btn');
    await page.keyboard.press('Enter');
    await page.keyboard.type('users');
    // Safari's Tab key skips radio buttons by default
    await page.focus('#table-modal .color-option:checked');
    await page.keyboard.press('ArrowRight');
    await page.focus('#table-modal-save');
    await page.keyboard.press('Enter');
    assert.equal((await savedTable('table_1')).color, '#2ecc71');

    await page.focus('#table_1');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('ArrowLeft');
    const { x, y } = await savedTable('table_1');
    assert.deepEqual([x, y], [50, 150]);

    await page.focus('#table_1 .add-column-btn');
    await page.keyboard.press('Enter');
    await page.fill('#column-name', 'id');
    await page.click('#column-modal-save');
    // The button that opened the dialog was redrawn, so its table gets the focus
    await page.waitForFunction(() => document.activeElement.id === 'table_1');

    await page.focus('#table_1 button.column-name');
    await page.keyboard.press('Enter');
    assert.equal(await page.inputValue('#column-name'), 'id');
});

test('Tab stays inside an open dialog', async () => {
    await open({ schema: SCHEMA });
    await page.click('#new-table-btn');
    for (let i = 0; i < 12; i++) {
        await page.keyboard.press('Tab');
        assert.ok(await page.evaluate(() =>
            document.activeElement === document.body || document.activeElement.closest('#table-modal')));
    }
});

test('Escape warns before discarding typed work', async () => {
    await open();
    await page.click('#new-table-btn');
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible('#table-modal'), false);

    await page.click('#new-table-btn');
    await page.keyboard.type('users');
    await page.keyboard.press('Escape');
    assert.equal(await page.inputValue('#table-name'), 'users');
    await page.getByText('Press Escape again').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible('#table-modal'), false);
});

test('a missing name is explained next to its field', async () => {
    await open();
    await page.click('#new-table-btn');
    await page.click('#table-modal-save');
    assert.equal(await focusedId(), 'table-name');
    assert.equal(await page.getAttribute('#table-name', 'aria-describedby'), 'table-name-error');
    await page.keyboard.type('u');
    assert.equal(await page.locator('#table-name-error').count(), 0);
});

test('editing a table keeps a color that is not in the list', async () => {
    const schema = structuredClone(SCHEMA);
    schema.tables.a.color = '#123456';
    await open({ schema });
    await page.click('#table_1 .edit-table-btn');
    await page.fill('#table-name', 'people');
    await page.click('#table-modal-save');
    assert.equal((await savedTable('table_1')).color, '#123456');
});

test('searching the sidebar matches tables and columns', async () => {
    await open({ schema: SCHEMA });
    const names = () => page.locator('.table-list-name').allTextContents();
    await page.fill('#table-search', 'USER');
    assert.deepEqual(await names(), ['users']);
    await page.fill('#table-search', 'total');
    assert.deepEqual(await names(), ['orders']);
    await page.fill('#table-search', 'nothing');
    assert.equal(await page.isVisible('#table-list-message'), true);
});

test('dark mode follows the system until it is switched by hand', async () => {
    await open({ colorScheme: 'dark' });
    await page.waitForSelector('html[data-theme="dark"]', { state: 'attached' });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForSelector('html[data-theme="light"]', { state: 'attached' });
    await page.click('#theme-btn');
    await page.reload();
    await page.waitForSelector('html[data-theme="dark"]', { state: 'attached' });
});

test('every toolbar button can be reached on a phone', async () => {
    await open({ schema: SCHEMA, viewport: { width: 390, height: 664 }, hasTouch: true });
    assert.equal(await page.isVisible('#sidebar'), false);
    await page.tap('#sidebar-btn');
    await page.tap('.table-list-name');
    assert.equal(await page.isVisible('#sidebar'), true);

    await page.tap('#menu-btn');
    assert.equal(await page.isVisible('#sidebar'), false);
    const outside = await page.$$eval('#toolbar-actions button', buttons => buttons.filter(button => {
        const box = button.getBoundingClientRect();
        return box.width === 0 || box.left < 0 || box.right > innerWidth || box.bottom > innerHeight;
    }).length);
    assert.equal(outside, 0);
    await page.tap('#import-btn');
    assert.equal(await page.isVisible('#toolbar-actions'), false);
    assert.equal(await page.isVisible('#import-modal'), true);
});

test('text on table headers is readable on every color', async () => {
    await open();
    const lowest = await page.evaluate(() => {
        const luminance = color => {
            const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255)
                .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const colors = [...document.querySelectorAll('#table-modal .color-option')].map(option => option.value);
        return Math.min(...colors.map(color => {
            const pair = [luminance(color), luminance(window.UI.textColorOn(color))].sort();
            return (pair[1] + 0.05) / (pair[0] + 0.05);
        }));
    });
    assert.ok(lowest >= 4.5, `contrast ${lowest}`);
});
