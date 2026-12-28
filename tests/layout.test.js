const test = require('node:test');
const assert = require('node:assert/strict');
const Layout = require('../js/layout.js');

const box = (left, y = 0) => ({ left, right: left + 200, y });

test('lines use the facing sides of two tables, whichever way round they are', () => {
    const right = Layout.linePath(box(0), box(500));
    assert.deepEqual([right.source.x, right.target.x], [200, 500]);
    const left = Layout.linePath(box(500), box(0));
    assert.deepEqual([left.source.x, left.target.x], [500, 200]);
});

test('lines between stacked tables loop around one side without leaving the canvas', () => {
    const loop = Layout.linePath(box(300), box(320, 400));
    assert.equal(loop.source.side, loop.target.side);
    // Close to the left edge there is only room on the right
    assert.equal(Layout.linePath(box(0), box(10, 400)).source.side, 1);
});

test('a free spot never touches another table', () => {
    const size = { width: 200, height: 200 };
    const area = { x: 50, y: 50, width: 600, height: 500 };
    const boxes = [];
    for (let i = 0; i < 12; i++) {
        const spot = Layout.findFreeSpot(size, area, boxes);
        boxes.forEach(other => assert.ok(
            Math.abs(other.x - spot.x) >= 200 || Math.abs(other.y - spot.y) >= 200,
            `table ${i} overlaps another one`));
        boxes.push({ ...spot, ...size });
    }
    assert.deepEqual([boxes[0].x, boxes[0].y], [50, 50]);
});

test('arranging puts tables to the right of the ones they reference, without overlaps', () => {
    const tables = Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, width: 220, height: 100 + (i % 5) * 60 }));
    const links = [
        { from: 't1', to: 't0' }, { from: 't2', to: 't1' }, { from: 't3', to: 't3' },
        // A circle, a table that many others reference, and a link to nothing
        { from: 't4', to: 't5' }, { from: 't5', to: 't4' }, { from: 't6', to: 'gone' },
        ...Array.from({ length: 30 }, (_, i) => ({ from: `t${i + 10}`, to: 't0' }))
    ];
    const positions = Layout.arrange(tables, links);
    assert.equal(positions.size, 60);
    assert.ok(positions.get('t0').x < positions.get('t1').x);
    assert.ok(positions.get('t1').x < positions.get('t2').x);

    const placed = tables.map(table => ({ ...table, ...positions.get(table.id) }));
    placed.forEach((a, i) => {
        assert.ok(a.x >= 0 && a.y >= 0);
        placed.slice(i + 1).forEach(b => assert.ok(
            a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y,
            `${a.id} overlaps ${b.id}`));
    });
});

test('arranging no tables works', () => {
    assert.equal(Layout.arrange([], []).size, 0);
});
