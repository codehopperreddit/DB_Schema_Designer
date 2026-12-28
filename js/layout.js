// Canvas geometry with no DOM access: line paths, free spots and automatic layout.
// Loaded as a plain script in the browser and with require() in the tests.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.Layout = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    const SNAP = 10;
    const COLUMN_GAP = 120;
    const ROW_GAP = 40;
    // How far a line bulges when it leaves and arrives on the same side
    const LOOP = 60;

    const snap = value => Math.round(value / SNAP) * SNAP;

    // Choose which side of each table a line uses. Boxes are { left, right }.
    // Sides are 1 for right and -1 for left.
    function chooseSides(source, target) {
        if (target.left >= source.right) return [1, -1];
        if (source.left >= target.right) return [-1, 1];

        // The tables overlap horizontally, so loop around the side where they line up best
        const leftIsCloser =
            Math.abs(source.left - target.left) < Math.abs(source.right - target.right);
        const leftHasRoom = Math.min(source.left, target.left) >= LOOP;
        return leftIsCloser && leftHasRoom ? [-1, -1] : [1, 1];
    }

    // Work out a line between two rows. Each end is { left, right, y }.
    function linePath(source, target) {
        const [sourceSide, targetSide] = chooseSides(source, target);
        const x1 = sourceSide > 0 ? source.right : source.left;
        const x2 = targetSide > 0 ? target.right : target.left;

        let c1, c2;
        if (sourceSide === targetSide) {
            c1 = c2 = sourceSide > 0 ? Math.max(x1, x2) + LOOP : Math.min(x1, x2) - LOOP;
        } else {
            const reach = Math.max(Math.abs(x2 - x1) / 2, 20);
            c1 = x1 + sourceSide * reach;
            c2 = x2 + targetSide * reach;
        }

        return {
            d: `M ${x1} ${source.y} C ${c1} ${source.y}, ${c2} ${target.y}, ${x2} ${target.y}`,
            source: { x: x1, y: source.y, side: sourceSide },
            target: { x: x2, y: target.y, side: targetSide }
        };
    }

    // Find room for a box near the top left of `area`, reading left to right and then down.
    // Falls back to below everything when the area is full.
    function findFreeSpot(size, area, boxes) {
        const isFree = (x, y) => boxes.every(box =>
            x >= box.x + box.width + ROW_GAP || x + size.width + ROW_GAP <= box.x ||
            y >= box.y + box.height + ROW_GAP || y + size.height + ROW_GAP <= box.y);

        const left = snap(area.x);
        const top = snap(area.y);
        for (let y = top; y === top || y + size.height <= area.y + area.height; y += SNAP * 2) {
            for (let x = left; x === left || x + size.width <= area.x + area.width; x += SNAP * 2) {
                if (isFree(x, y)) return { x, y };
            }
        }
        const bottom = Math.max(...boxes.map(box => box.y + box.height));
        return { x: left, y: Math.max(top, Math.ceil((bottom + ROW_GAP) / SNAP) * SNAP) };
    }

    // Split tables into groups that are linked to each other
    function findGroups(ids, neighbours) {
        const seen = new Set();
        const groups = [];
        ids.forEach(start => {
            if (seen.has(start)) return;
            seen.add(start);
            const group = [start];
            for (let i = 0; i < group.length; i++) {
                neighbours.get(group[i]).forEach(next => {
                    if (!seen.has(next)) {
                        seen.add(next);
                        group.push(next);
                    }
                });
            }
            groups.push(group);
        });
        return groups;
    }

    // Give each table a column: a table goes to the right of the ones it references.
    // Links that would close a circle are ignored.
    function findRanks(ids, parents) {
        const ranks = new Map();
        const active = new Set();
        ids.forEach(start => {
            if (ranks.has(start)) return;
            const stack = [{ id: start, parents: [...parents.get(start)], next: 0, rank: 0 }];
            active.add(start);
            while (stack.length > 0) {
                const top = stack[stack.length - 1];
                if (top.next === top.parents.length) {
                    ranks.set(top.id, top.rank);
                    active.delete(top.id);
                    stack.pop();
                    continue;
                }
                const parent = top.parents[top.next];
                if (ranks.has(parent)) {
                    top.rank = Math.max(top.rank, ranks.get(parent) + 1);
                    top.next++;
                } else if (active.has(parent)) {
                    top.next++;
                } else {
                    active.add(parent);
                    stack.push({ id: parent, parents: [...parents.get(parent)], next: 0, rank: 0 });
                }
            }
        });
        return ranks;
    }

    // Lay out one group in columns, starting at 0,0
    function layoutGroup(group, sizes, parents, neighbours, maxHeight) {
        const ranks = findRanks(group, parents);
        const layers = [];
        group.forEach(id => (layers[ranks.get(id)] = layers[ranks.get(id)] || []).push(id));

        // Put each table level with the tables it is linked to, to reduce crossing lines
        const order = new Map();
        const renumber = layer => layer.forEach((id, index) => order.set(id, (index + 0.5) / layer.length));
        layers.forEach(renumber);
        for (let pass = 0; pass < 6; pass++) {
            const sweep = pass % 2 === 0 ? layers : [...layers].reverse();
            sweep.forEach(layer => {
                const wanted = new Map(layer.map(id => {
                    const linked = [...neighbours.get(id)];
                    const total = linked.reduce((sum, other) => sum + order.get(other), 0);
                    return [id, linked.length > 0 ? total / linked.length : order.get(id)];
                }));
                layer.sort((a, b) => wanted.get(a) - wanted.get(b));
                renumber(layer);
            });
        }

        // A layer that is too tall becomes several columns
        const columns = [];
        layers.forEach(layer => {
            let column = null;
            layer.forEach(id => {
                const { width, height } = sizes.get(id);
                if (!column || column.height + ROW_GAP + height > maxHeight) {
                    column = { ids: [], width: 0, height: -ROW_GAP };
                    columns.push(column);
                }
                column.ids.push(id);
                column.width = Math.max(column.width, width);
                column.height += ROW_GAP + height;
            });
        });

        const height = Math.max(...columns.map(column => column.height));
        const positions = new Map();
        let x = 0;
        columns.forEach(column => {
            let y = (height - column.height) / 2;
            column.ids.forEach(id => {
                positions.set(id, { x, y });
                y += sizes.get(id).height + ROW_GAP;
            });
            x += column.width + COLUMN_GAP;
        });
        return { positions, width: x - COLUMN_GAP, height };
    }

    // Arrange every table. `tables` is [{ id, width, height }] and `links` is [{ from, to }],
    // where `from` holds the foreign key. Returns a Map of id to { x, y }.
    function arrange(tables, links, origin = { x: 50, y: 50 }) {
        const sizes = new Map(tables.map(table => [table.id, table]));
        const parents = new Map(tables.map(table => [table.id, new Set()]));
        const neighbours = new Map(tables.map(table => [table.id, new Set()]));
        links.forEach(({ from, to }) => {
            if (from === to || !sizes.has(from) || !sizes.has(to)) return;
            parents.get(from).add(to);
            neighbours.get(from).add(to);
            neighbours.get(to).add(from);
        });

        const area = tables.reduce((sum, { width, height }) =>
            sum + (width + COLUMN_GAP) * (height + ROW_GAP), 0);
        const maxHeight = Math.max(900, Math.sqrt(area));
        const groups = findGroups(tables.map(table => table.id), neighbours)
            .map(group => layoutGroup(group, sizes, parents, neighbours, maxHeight))
            .sort((a, b) => b.height - a.height);
        const maxWidth = Math.max(1200, Math.sqrt(area) * 1.4, ...groups.map(group => group.width));

        // Place the groups in rows, tallest first
        const result = new Map();
        let x = 0, y = 0, rowHeight = 0;
        groups.forEach(group => {
            if (x > 0 && x + group.width > maxWidth) {
                x = 0;
                y += rowHeight + ROW_GAP * 2;
                rowHeight = 0;
            }
            group.positions.forEach((position, id) => {
                result.set(id, {
                    x: snap(origin.x + x + position.x),
                    y: snap(origin.y + y + position.y)
                });
            });
            x += group.width + COLUMN_GAP;
            rowHeight = Math.max(rowHeight, group.height);
        });
        return result;
    }

    return { snap, linePath, findFreeSpot, arrange };
});
