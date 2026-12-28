// Drives the canvas in a browser: lines, dragging, selection, zoom and placement.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const playwright = require('playwright');

const ROOT = path.join(__dirname, '..');
const CONTENT_TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const BROWSER = process.env.BROWSER || 'chromium';

let server, browser, page, dialogs, errors;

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
    browser = await playwright[BROWSER].launch();
});

test.after(async () => {
    await browser?.close();
    server?.close();
});

async function openPage(options = {}) {
    const context = await browser.newContext({
        viewport: { width: 1300, height: 800 }, reducedMotion: 'reduce', ...options
    });
    page = await context.newPage();
    dialogs = [];
    errors = [];
    page.on('dialog', dialog => {
        dialogs.push(dialog.message());
        dialog.accept();
    });
    page.on('pageerror', err => errors.push(err.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
}

test.beforeEach(() => openPage());

test.afterEach(async () => {
    await page.context().close();
    assert.deepEqual(errors, []);
});

const column = (name, more = {}) => ({ name, type: 'int', ...more });
const key = column('id', { isPrimaryKey: true, isNotNull: true });
const link = (name, table, more = {}) =>
    column(name, { isForeignKey: true, references: { table, column: 'id' }, ...more });

// users is table_1, orders is table_2 and notes is table_3
const shop = () => ({
    tables: {
        users: { name: 'users', x: 500, y: 60, columns: [key, column('email'), link('manager_id', 'users')] },
        orders: {
            name: 'orders', x: 60, y: 60,
            columns: [key, link('buyer_id', 'users', { isNotNull: true }), link('seller_id', 'users'), column('total')]
        },
        notes: { name: 'notes', x: 60, y: 420, columns: [key, column('user_ref', { type: 'varchar', length: 20 })] }
    }
});

async function load(schema) {
    await page.click('#import-btn');
    await page.fill('#import-data', JSON.stringify(schema));
    await page.click('#import-modal-import');
    await page.waitForSelector('#table_1');
    // Importing moves the view, so start every test from the same place
    await page.click('#zoom-level');
    await page.evaluate(() => document.getElementById('canvas-container').scrollTo(0, 0));
}

async function schema() {
    await page.click('#export-btn');
    await page.selectOption('#export-format', 'json');
    const output = await page.inputValue('#export-output');
    await page.click('#export-modal-close-btn');
    return JSON.parse(output);
}

const position = tableId => page.locator(`#${tableId}`).evaluate(el =>
    ({ x: parseFloat(el.style.left), y: parseFloat(el.style.top) }));
const middle = async selector => {
    const box = await page.locator(selector).boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const view = () => page.evaluate(() => {
    const el = document.getElementById('canvas-container');
    return { zoom: document.getElementById('zoom-level').textContent, left: el.scrollLeft, top: el.scrollTop };
});
const selected = () => page.locator('.table-card.selected').evaluateAll(els => els.map(el => el.id));

async function drag(from, to, { button = 'left', drop = true } = {}) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down({ button });
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2);
    await page.mouse.move(to.x, to.y);
    if (drop) await page.mouse.up({ button });
}

const header = tableId => middle(`#${tableId} .table-card-header > span`);
async function dragTable(tableId, dx, dy, options) {
    const from = await header(tableId);
    await drag(from, { x: from.x + dx, y: from.y + dy }, options);
}

async function linkColumns(from, to) {
    const row = ([tableId, index]) => `#${tableId} .column-item[data-column-index="${index}"]`;
    await page.hover(row(from));
    await drag(await middle(`${row(from)} .link-handle`), await middle(row(to)));
}

test('each line joins its own columns, and a self-reference is visible', async () => {
    await load(shop());
    const lines = await page.evaluate(() => [...document.querySelectorAll('.relationship-line')].map(el => {
        const line = el.querySelector('.relationship-path');
        const matrix = line.getScreenCTM();
        const at = length => line.getPointAtLength(length).matrixTransform(matrix);
        const [start, end] = [at(0), at(line.getTotalLength())];
        return { title: el.querySelector('title').textContent, start: start.y, end: end.y, width: line.getBoundingClientRect().width };
    }));
    assert.equal(lines.length, 3);

    const rowY = (tableId, index) => middle(`#${tableId} .column-item[data-column-index="${index}"]`).then(p => p.y);
    const expected = {
        'orders.buyer_id → users.id (many to one)': [await rowY('table_2', 1), await rowY('table_1', 0)],
        'orders.seller_id → users.id (many to one, optional)': [await rowY('table_2', 2), await rowY('table_1', 0)],
        'users.manager_id → users.id (many to one, optional)': [await rowY('table_1', 2), await rowY('table_1', 0)]
    };
    lines.forEach(line => {
        assert.ok(expected[line.title], line.title);
        assert.ok(Math.abs(line.start - expected[line.title][0]) < 2, line.title);
        assert.ok(Math.abs(line.end - expected[line.title][1]) < 2, line.title);
        assert.ok(line.width > 20, line.title);
    });
});

test('lines reach tables that are far away', async () => {
    const far = shop();
    far.tables.users.x = 3000;
    far.tables.users.y = 2600;
    await load(far);
    const size = await page.locator('#canvas').evaluate(el => [el.offsetWidth, el.offsetHeight]);
    assert.ok(size[0] > 3200 && size[1] > 2800, String(size));
    assert.equal(await page.locator('.relationship-layer').first().evaluate(el => getComputedStyle(el).overflow), 'visible');
});

test('dragging snaps to the grid, stops at the edges and can be cancelled', async () => {
    await load(shop());
    await dragTable('table_3', 103, 48);
    assert.deepEqual(await position('table_3'), { x: 160, y: 470 });

    await dragTable('table_3', 80, 0, { drop: false });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.deepEqual(await position('table_3'), { x: 160, y: 470 });

    await dragTable('table_3', 80, 0, { button: 'right' });
    assert.deepEqual(await position('table_3'), { x: 160, y: 470 });

    await dragTable('table_2', -55, -300);
    assert.equal((await position('table_2')).y, 0);
    assert.deepEqual((await schema()).tables.table_3.x, 160);
});

test('scrolling during a drag keeps the table under the pointer', async () => {
    await load(shop());
    await dragTable('table_3', 100, 0, { drop: false });
    const before = await page.locator('#table_3').boundingBox();
    await page.evaluate(() => { document.getElementById('canvas-container').scrollTop = 100; });
    await page.waitForFunction(() => parseFloat(document.getElementById('table_3').style.top) === 520);
    const after = await page.locator('#table_3').boundingBox();
    await page.mouse.up();
    assert.ok(Math.abs(before.y - after.y) < 2);
});

test('a table that was saved off the canvas is brought back', async () => {
    const lost = shop();
    lost.tables.orders.x = -500;
    lost.tables.orders.y = -80;
    await load(lost);
    const [users, orders] = [await position('table_1'), await position('table_2')];
    assert.ok(orders.x >= 0 && orders.y >= 0);
    assert.equal(users.x - orders.x, 1000);
});

test('new tables go to a free spot', async () => {
    for (const name of ['a', 'b', 'c']) {
        await page.click('#new-table-btn');
        await page.fill('#table-name', name);
        await page.click('#table-modal-save');
    }
    const boxes = await page.locator('.table-card').evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()));
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => assert.ok(
        a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)));
});

test('several tables can be selected, moved and deleted together', async () => {
    await load(shop());
    await page.mouse.click((await header('table_2')).x, (await header('table_2')).y);
    assert.deepEqual(await selected(), ['table_2']);
    await page.locator('#table_3 .table-card-header > span').click({ modifiers: ['Shift'] });
    assert.deepEqual(await selected(), ['table_2', 'table_3']);

    await dragTable('table_2', 50, 20);
    assert.deepEqual([await position('table_2'), await position('table_3')], [{ x: 110, y: 80 }, { x: 110, y: 440 }]);

    // Clicking empty canvas clears the selection, and Shift with a drag draws a box
    await page.mouse.click(1200, 600);
    assert.deepEqual(await selected(), []);
    await page.keyboard.down('Shift');
    await drag({ x: 600, y: 700 }, { x: 300, y: 100 });
    await page.keyboard.up('Shift');
    assert.deepEqual(await selected(), ['table_2', 'table_3']);

    await page.keyboard.press('Delete');
    await page.keyboard.press('Delete');
    assert.deepEqual(dialogs, ['Are you sure you want to delete 2 tables?']);
    assert.deepEqual(Object.keys((await schema()).tables), ['table_1']);
});

test('a line can be clicked near its edge and removed with Delete', async () => {
    await load(shop());
    const point = await page.evaluate(() => {
        const el = [...document.querySelectorAll('.relationship-line')]
            .find(item => item.querySelector('title').textContent.startsWith('orders.seller_id'));
        const line = el.querySelector('.relationship-path');
        const { x, y } = line.getPointAtLength(line.getTotalLength() * 0.3).matrixTransform(line.getScreenCTM());
        return { x, y };
    });
    await page.mouse.click(point.x, point.y + 4);
    assert.equal(await page.locator('.relationship-line.selected').count(), 1);
    await page.keyboard.press('Delete');
    assert.match(dialogs[0], /orders\.seller_id/);

    const { tables, relationships } = await schema();
    assert.equal(relationships.length, 2);
    assert.equal(tables.table_2.columns[2].isForeignKey, false);
    assert.equal(await page.locator('.relationship-line').count(), 2);
});

test('dragging between columns links them, whichever end is the key', async () => {
    await load(shop());
    // From the key of users to a varchar column, which is offered the key's type
    await linkColumns(['table_1', 0], ['table_3', 1]);
    assert.match(dialogs[0], /varchar\(20\).*int/);
    let { tables, relationships } = await schema();
    assert.deepEqual(tables.table_3.columns[1].references, { table: 'table_1', column: 'id' });
    assert.equal(tables.table_3.columns[1].type, 'int');
    assert.equal(relationships.length, 4);

    // Replacing an existing link asks first
    await linkColumns(['table_3', 1], ['table_2', 0]);
    assert.match(dialogs[1], /already references "users\.id"/);
    ({ relationships } = await schema());
    assert.equal(relationships.length, 4);
    assert.equal(relationships.filter(rel => rel.targetTable === 'table_2').length, 1);
    assert.equal(await page.isVisible('#column-modal'), false);
});

test('a linked column takes the whole type of the key, and a unique one is drawn as one to one', async () => {
    const schemaWithSizes = shop();
    schemaWithSizes.tables.users.columns[0] = { ...key, type: 'decimal', precision: 12, scale: 0 };
    schemaWithSizes.tables.notes.indexes = [{ columns: ['user_ref'], isUnique: true }];
    await load(schemaWithSizes);
    await linkColumns(['table_3', 1], ['table_1', 0]);
    const { type, precision, scale, length } = (await schema()).tables.table_3.columns[1];
    assert.deepEqual([type, precision, scale, length], ['decimal', 12, 0, undefined]);
    const titles = await page.locator('.relationship-line title').allTextContents();
    assert.ok(titles.includes('notes.user_ref → users.id (one to one, optional)'), titles.join());
});

test('dragging empty canvas pans, and Ctrl with the wheel zooms at the pointer', async () => {
    await load(shop());
    await drag({ x: 1200, y: 700 }, { x: 1000, y: 600 });
    assert.deepEqual(await view(), { zoom: '100%', left: 200, top: 100 });

    await page.evaluate(() => document.getElementById('canvas-container').scrollTo(0, 0));
    const before = await header('table_1');
    await page.mouse.move(before.x, before.y);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -120);
    await page.keyboard.up('Control');
    await page.waitForFunction(() => document.getElementById('zoom-level').textContent !== '100%');
    const after = await header('table_1');
    assert.equal((await view()).zoom, '122%');
    assert.ok(Math.abs(before.x - after.x) < 3 && Math.abs(before.y - after.y) < 3, JSON.stringify([before, after]));
});

test('the zoom buttons keep the middle of the view still', async () => {
    const far = shop();
    far.tables.users.x = 2500;
    await load(far);
    await page.evaluate(() => document.getElementById('canvas-container').scrollTo(700, 500));
    const centre = () => page.evaluate(() => {
        const el = document.getElementById('canvas-container');
        const zoom = new DOMMatrix(getComputedStyle(document.getElementById('canvas')).transform).a;
        return [(el.scrollLeft + el.clientWidth / 2) / zoom, (el.scrollTop + el.clientHeight / 2) / zoom];
    });
    const before = await centre();
    for (let i = 0; i < 3; i++) await page.click('#zoom-in');
    const after = await centre();
    assert.ok(Math.abs(before[0] - after[0]) < 3 && Math.abs(before[1] - after[1]) < 3, `${before} ${after}`);
});

test('the sidebar jumps to a table, Fit all shows everything, and a refresh keeps the view', async () => {
    const far = shop();
    far.tables.users.x = 2600;
    far.tables.users.y = 1500;
    await load(far);
    const isVisible = tableId => page.locator(`#${tableId}`).evaluate(el => {
        const a = el.getBoundingClientRect();
        const b = document.getElementById('canvas-container').getBoundingClientRect();
        return a.left >= b.left && a.top >= b.top && a.right <= b.right && a.bottom <= b.bottom;
    });
    assert.equal(await isVisible('table_1'), false);
    await page.locator('#table-list li').first().click();
    assert.equal(await isVisible('table_1'), true);
    assert.deepEqual(await selected(), ['table_1']);

    const before = await view();
    await page.reload();
    assert.deepEqual(await view(), before);

    await page.click('#fit-all');
    for (const id of ['table_1', 'table_2', 'table_3']) assert.equal(await isVisible(id), true, id);
});

test('Arrange separates overlapping tables, and an import without positions is arranged', async () => {
    const overlaps = () => page.locator('.table-card').evaluateAll(els => {
        const boxes = els.map(el => el.getBoundingClientRect());
        return boxes.some((a, i) => boxes.slice(i + 1).some(b =>
            a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom));
    });
    const pile = shop();
    Object.values(pile.tables).forEach(table => { delete table.x; delete table.y; });
    await load(pile);
    assert.equal(await overlaps(), false);

    await dragTable('table_3', 60, -60);
    await page.click('#arrange-tables');
    assert.equal(await overlaps(), false);
    const { tables } = await schema();
    assert.deepEqual({ x: tables.table_3.x, y: tables.table_3.y }, await position('table_3'));
});

test('each canvas action is one undo step, and undo keeps the view', async () => {
    await load(shop());
    const header = '.table-card-header > span';
    const actions = {
        arrange: () => page.click('#arrange-tables'),
        'move several tables': async () => {
            await page.click(`#table_2 ${header}`);
            await page.click(`#table_3 ${header}`, { modifiers: ['Shift'] });
            await dragTable('table_3', 50, 70);
        },
        link: () => linkColumns(['table_3', 1], ['table_1', 0]),
        collapse: () => page.click('#table_2 .collapse-table-btn'),
        'delete several tables': async () => {
            await page.click(`#table_2 ${header}`);
            await page.click(`#table_3 ${header}`, { modifiers: ['Shift'] });
            await page.keyboard.press('Delete');
        }
    };
    for (const [name, act] of Object.entries(actions)) {
        const before = await schema();
        await act();
        const after = await schema();
        assert.notDeepEqual(after, before, name);

        const viewBefore = await view();
        await page.click('#undo-btn');
        assert.deepEqual(await schema(), before, `undo ${name}`);
        assert.deepEqual(await view(), viewBefore, `view after undoing ${name}`);
        assert.equal(await page.locator('.relationship-line').count(), before.relationships.length, name);
        await page.click('#redo-btn');
        assert.deepEqual(await schema(), after, `redo ${name}`);
        await page.click('#undo-btn');
        await page.click('#zoom-level');
        await page.evaluate(() => document.getElementById('canvas-container').scrollTo(0, 0));
    }
});

test('a collapsed table shows only its keys, also after a refresh', async () => {
    await load(shop());
    const visible = () => page.locator('#table_2 .column-item:visible .column-name').allTextContents();
    await page.focus('#table_2 .collapse-table-btn');
    await page.keyboard.press('Enter');
    assert.deepEqual(await visible(), ['id', 'buyer_id', 'seller_id']);
    assert.equal(await page.evaluate(() => document.activeElement.className), 'collapse-table-btn');
    await page.reload();
    assert.deepEqual(await visible(), ['id', 'buyer_id', 'seller_id']);
    await page.click('#table_2 .collapse-table-btn');
    assert.equal((await visible()).length, 4);
});

test('tables can be dragged by touch, and two fingers zoom', { skip: BROWSER !== 'chromium' && 'needs Chromium to send touches' }, async () => {
    await page.context().close();
    await openPage({ viewport: { width: 1000, height: 800 }, hasTouch: true });
    await load(shop());
    const client = await page.context().newCDPSession(page);
    const touch = (type, ...points) => client.send('Input.dispatchTouchEvent', {
        type, touchPoints: points.map(([x, y], id) => ({ x, y, id }))
    });

    const { x, y } = await header('table_3');
    await touch('touchStart', [x, y]);
    for (let i = 1; i <= 5; i++) await touch('touchMove', [x + i * 20, y + i * 10]);
    await touch('touchEnd');
    assert.deepEqual(await position('table_3'), { x: 160, y: 470 });

    await touch('touchStart', [600, 600], [700, 600]);
    for (let i = 1; i <= 5; i++) await touch('touchMove', [600 - i * 10, 600], [700 + i * 10, 600]);
    await touch('touchEnd');
    assert.equal((await view()).zoom, '200%');
});
