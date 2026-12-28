// The canvas: relationship lines, dragging, selection, pan and zoom, and table placement.
// Table data stays in `app`. Anything that changes the schema goes through the callbacks.
(function (root) {
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const MIN_ZOOM = 0.1;
    const MAX_ZOOM = 2;
    // Empty space kept to the right of and below the last table
    const CANVAS_MARGIN = 400;
    // Pointer movement, in pixels, before a press counts as a drag
    const DRAG_THRESHOLD = 4;
    const EDGE_SIZE = 40;
    const EDGE_SPEED = 12;

    function createSvg(name, attributes, parent) {
        const el = document.createElementNS(SVG_NS, name);
        Object.entries(attributes).forEach(([key, value]) => el.setAttribute(key, value));
        parent.appendChild(el);
        return el;
    }

    function create({ app, canvas, container, zoomLevelEl, onSelect, onMove, onLink, onCollapse }) {
        const layer = createSvg('svg', { class: 'relationship-layer' }, canvas);
        const previewLayer = createSvg('svg', { class: 'relationship-layer link-preview' }, canvas);
        const previewPath = createSvg('path', {}, previewLayer);

        // Measured size and row positions of each table, relative to its top left corner
        const measurements = new Map();
        const dirtyTables = new Set();
        const lineElements = new Map();
        let redrawQueued = false;
        let hoveredTable = null;

        // What the pointer is doing: null, or { type, moved, startX, startY, ... }
        let gesture = null;
        let pressed = false;
        let pointer = { x: 0, y: 0 };
        let pinch = null;

        // ---- Measuring ----

        const tableElement = tableId => document.getElementById(tableId);

        function measure(tableId) {
            const cached = measurements.get(tableId);
            if (cached) return cached;

            const el = tableElement(tableId);
            const table = app.tables[tableId];
            if (!el || !table) return null;

            const box = el.getBoundingClientRect();
            const middle = target => {
                const rect = target.getBoundingClientRect();
                return (rect.top + rect.height / 2 - box.top) / app.zoomLevel;
            };
            const headerY = middle(el.querySelector('.table-card-header'));
            const rows = new Map();
            el.querySelectorAll('.column-item').forEach(row => {
                const column = table.columns[Number(row.dataset.columnIndex)];
                // Rows hidden in a collapsed table have no height
                if (column) rows.set(column.name, row.offsetHeight > 0 ? middle(row) : headerY);
            });

            const result = { width: el.offsetWidth, height: el.offsetHeight, headerY, rows };
            measurements.set(tableId, result);
            return result;
        }

        function tableBox(tableId) {
            const size = measure(tableId);
            if (!size) return null;
            const { x, y } = app.tables[tableId];
            return { x, y, width: size.width, height: size.height };
        }

        const allBoxes = () => Object.keys(app.tables).map(tableBox).filter(Boolean);

        // Visible part of the canvas, in canvas coordinates
        function visibleArea() {
            return {
                x: container.scrollLeft / app.zoomLevel,
                y: container.scrollTop / app.zoomLevel,
                width: container.clientWidth / app.zoomLevel,
                height: container.clientHeight / app.zoomLevel
            };
        }

        function toCanvasPoint(clientX, clientY) {
            const rect = container.getBoundingClientRect();
            return {
                x: (clientX - rect.left + container.scrollLeft) / app.zoomLevel,
                y: (clientY - rect.top + container.scrollTop) / app.zoomLevel
            };
        }

        // ---- Relationship lines ----

        // Redraws are grouped, so changing many tables at once measures the page only once
        function queueRedraw() {
            if (redrawQueued) return;
            redrawQueued = true;
            queueMicrotask(() => {
                redrawQueued = false;
                redraw();
            });
        }

        function redrawTable(tableId) {
            dirtyTables.add(tableId);
            queueRedraw();
        }

        function redraw() {
            const relationships = new Map(app.relationships.map(rel => [rel.id, rel]));
            lineElements.forEach((el, id) => {
                if (!relationships.has(id) || !el.isConnected) {
                    el.remove();
                    lineElements.delete(id);
                }
            });

            const changes = [];
            relationships.forEach(rel => {
                if (lineElements.has(rel.id) &&
                    !dirtyTables.has(rel.sourceTable) && !dirtyTables.has(rel.targetTable)) return;
                const line = describeLine(rel);
                if (line) changes.push([rel, line]);
            });
            dirtyTables.clear();
            const size = canvasSize();

            // Everything is measured by now, so the page is only laid out once
            changes.forEach(([rel, line]) => drawLine(rel, line));
            canvas.style.width = `${size.width}px`;
            canvas.style.height = `${size.height}px`;
            updateHighlights();
        }

        function describeLine(rel) {
            const end = (tableId, columnName) => {
                const size = measure(tableId);
                if (!size) return null;
                const { x, y } = app.tables[tableId];
                const rowY = size.rows.has(columnName) ? size.rows.get(columnName) : size.headerY;
                return { left: x, right: x + size.width, y: y + rowY };
            };
            const source = end(rel.sourceTable, rel.sourceColumn);
            const target = end(rel.targetTable, rel.targetColumn);
            if (!source || !target) return null;

            const sourceTable = app.tables[rel.sourceTable];
            const column = sourceTable.columns.find(item => item.name === rel.sourceColumn) || {};
            const keys = sourceTable.columns.filter(item => item.isPrimaryKey);
            const isUnique = Boolean(column.isUnique) || (column.isPrimaryKey && keys.length === 1) ||
                (sourceTable.indexes || []).some(index =>
                    index.isUnique && index.columns.length === 1 && index.columns[0] === rel.sourceColumn);
            const isOptional = !column.isNotNull && !column.isPrimaryKey;
            const path = Layout.linePath(source, target);

            return {
                d: path.d,
                markers: sourceMarker(path.source, isUnique) + targetMarker(path.target, isOptional),
                circle: isOptional ? { x: path.target.x + path.target.side * 14, y: path.target.y } : null,
                label: `${sourceTable.name}.${rel.sourceColumn} → ` +
                    `${app.tables[rel.targetTable].name}.${rel.targetColumn} ` +
                    `(${isUnique ? 'one' : 'many'} to one${isOptional ? ', optional' : ''})`
            };
        }

        const bar = ({ x, y, side }, distance) => `M ${x + side * distance} ${y - 6} v 12 `;

        // A crow's foot for "many", a bar for "one"
        function sourceMarker(end, isUnique) {
            if (isUnique) return bar(end, 8);
            const tip = `${end.x + end.side * 12} ${end.y}`;
            return `M ${end.x} ${end.y - 6} L ${tip} L ${end.x} ${end.y + 6} `;
        }

        // A bar and a circle for "zero or one", two bars for "exactly one"
        function targetMarker(end, isOptional) {
            return isOptional ? bar(end, 6) : bar(end, 6) + bar(end, 10);
        }

        function drawLine(rel, line) {
            let el = lineElements.get(rel.id);
            if (!el) {
                el = createSvg('g', {
                    id: `relationship-${rel.id}`, class: 'relationship-line', 'data-id': rel.id
                }, layer);
                createSvg('path', { class: 'relationship-path' }, el);
                createSvg('path', { class: 'relationship-markers' }, el);
                createSvg('circle', { class: 'relationship-optional', r: 4 }, el);
                // A wide invisible line on top makes the thin one easy to click
                createSvg('path', { class: 'relationship-hit' }, el);
                createSvg('title', {}, el);
                lineElements.set(rel.id, el);
            }
            const [path, markers, circle, hit, title] = el.children;
            path.setAttribute('d', line.d);
            hit.setAttribute('d', line.d);
            markers.setAttribute('d', line.markers);
            circle.style.display = line.circle ? '' : 'none';
            if (line.circle) {
                circle.setAttribute('cx', line.circle.x);
                circle.setAttribute('cy', line.circle.y);
            }
            title.textContent = line.label;
        }

        // Big enough for every table, and never smaller than the visible area
        function canvasSize() {
            const boxes = allBoxes();
            return {
                width: Math.ceil(Math.max(2000, container.clientWidth / app.zoomLevel,
                    ...boxes.map(box => box.x + box.width + CANVAS_MARGIN))),
                height: Math.ceil(Math.max(2000, container.clientHeight / app.zoomLevel,
                    ...boxes.map(box => box.y + box.height + CANVAS_MARGIN)))
            };
        }

        // ---- Selection and highlights ----

        function updateHighlights() {
            const focus = gesture && gesture.type === 'link' ? null : hoveredTable || app.selectedTable;
            const neighbours = new Set();
            let hasLinks = false;
            app.relationships.forEach(rel => {
                const isRelated = focus !== null && (rel.sourceTable === focus || rel.targetTable === focus);
                if (isRelated) {
                    hasLinks = true;
                    neighbours.add(rel.sourceTable).add(rel.targetTable);
                }
                const el = lineElements.get(rel.id);
                if (el) {
                    el.classList.toggle('related', isRelated);
                    el.classList.toggle('selected', app.selectedRelationship === rel.id);
                }
            });
            neighbours.delete(focus);
            layer.classList.toggle('has-focus', hasLinks);
            Object.keys(app.tables).forEach(tableId => {
                const el = tableElement(tableId);
                if (!el) return;
                el.classList.toggle('selected', app.selectedTables.has(tableId));
                el.classList.toggle('neighbour', neighbours.has(tableId));
            });
        }

        // `app.selectedTable` is the last table selected, `app.selectedTables` is all of them
        function setSelection(tableIds, relationshipId = null) {
            app.selectedTables = new Set(tableIds);
            app.selectedTable = [...app.selectedTables].pop() || null;
            app.selectedRelationship = relationshipId;
            updateHighlights();
            onSelect();
        }

        const selectTable = tableId => setSelection([tableId]);
        const selectRelationship = relationshipId => setSelection([], relationshipId);
        const clearSelection = () => setSelection([]);

        function toggleTable(tableId) {
            const tableIds = new Set(app.selectedTables);
            if (!tableIds.delete(tableId)) tableIds.add(tableId);
            setSelection(tableIds);
        }

        // ---- Zoom and scrolling ----

        // Zoom while keeping one point of the screen still, by default the middle
        function setZoom(level, clientX, clientY) {
            const rect = container.getBoundingClientRect();
            const offsetX = clientX === undefined ? container.clientWidth / 2 : clientX - rect.left;
            const offsetY = clientY === undefined ? container.clientHeight / 2 : clientY - rect.top;
            const point = toCanvasPoint(rect.left + offsetX, rect.top + offsetY);

            applyZoom(level);
            container.scrollLeft = point.x * app.zoomLevel - offsetX;
            container.scrollTop = point.y * app.zoomLevel - offsetY;
            saveView();
        }

        function applyZoom(level) {
            // Measure at the old zoom first, because sizes are read from the screen
            allBoxes();
            app.zoomLevel = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, level));
            canvas.style.transform = `scale(${app.zoomLevel})`;
            zoomLevelEl.textContent = `${Math.round(app.zoomLevel * 100)}%`;
            redraw();
        }

        function centreOn(box, smooth) {
            const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            container.scrollTo({
                left: (box.x + box.width / 2) * app.zoomLevel - container.clientWidth / 2,
                top: (box.y + box.height / 2) * app.zoomLevel - container.clientHeight / 2,
                behavior: smooth && !reduceMotion ? 'smooth' : 'auto'
            });
        }

        function jumpToTable(tableId) {
            selectTable(tableId);
            centreOn(tableBox(tableId), true);
        }

        // Scroll to a table only if part of it is out of sight
        function revealTable(tableId) {
            const box = tableBox(tableId);
            const area = visibleArea();
            if (box.x < area.x || box.y < area.y ||
                box.x + box.width > area.x + area.width || box.y + box.height > area.y + area.height) {
                redraw();
                centreOn(box, true);
            }
        }

        function fitAll() {
            const boxes = allBoxes();
            if (boxes.length === 0) return;
            const x = Math.min(...boxes.map(box => box.x));
            const y = Math.min(...boxes.map(box => box.y));
            const width = Math.max(...boxes.map(box => box.x + box.width)) - x;
            const height = Math.max(...boxes.map(box => box.y + box.height)) - y;
            const padding = 40;
            applyZoom(Math.min(1,
                container.clientWidth / (width + padding * 2),
                container.clientHeight / (height + padding * 2)));
            centreOn({ x, y, width, height }, false);
            saveView();
        }

        // Remember the zoom and scroll position between visits
        let saveTimer = null;
        function saveView() {
            clearTimeout(saveTimer);
            saveTimer = setTimeout(writeView, 200);
        }

        function writeView() {
            clearTimeout(saveTimer);
            ProjectStore.writeView({
                zoom: app.zoomLevel, left: container.scrollLeft, top: container.scrollTop
            });
        }

        function restoreView() {
            const view = ProjectStore.readView();
            if (!view || !Number.isFinite(view.zoom)) return;
            applyZoom(view.zoom);
            container.scrollTo(view.left || 0, view.top || 0);
        }

        // ---- Placing tables ----

        function moveTable(tableId, x, y) {
            app.tables[tableId].x = x;
            app.tables[tableId].y = y;
            const el = tableElement(tableId);
            if (el) {
                el.style.left = `${x}px`;
                el.style.top = `${y}px`;
            }
            redrawTable(tableId);
        }

        // Move the selected tables together, stopping at the top and left edges
        function moveSelection(moveX, moveY) {
            const tables = [...app.selectedTables].map(id => app.tables[id]);
            const x = Math.max(moveX, -Math.min(...tables.map(table => table.x)));
            const y = Math.max(moveY, -Math.min(...tables.map(table => table.y)));
            tables.forEach(table => moveTable(table.id, table.x + x, table.y + y));
            redraw();
            tableElement(app.selectedTable).scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }

        // Move a new table to the first free spot, counting from its place in the visible area
        function moveToFreeSpot(tableId) {
            const others = Object.keys(app.tables).filter(id => id !== tableId).map(tableBox).filter(Boolean);
            const area = visibleArea();
            const table = app.tables[tableId];
            const { x, y } = Layout.findFreeSpot(measure(tableId), {
                x: area.x + table.x, y: area.y + table.y,
                width: area.width - table.x * 2, height: area.height - table.y * 2
            }, others);
            moveTable(tableId, x, y);
            revealTable(tableId);
        }

        // Older versions let tables be dragged off the top and left, where they can't be reached
        function keepOnCanvas(tables) {
            const list = Object.values(tables);
            const shiftX = Math.max(0, ...list.map(table => 20 - table.x).filter(shift => shift > 20));
            const shiftY = Math.max(0, ...list.map(table => 20 - table.y).filter(shift => shift > 20));
            list.forEach(table => {
                table.x += shiftX;
                table.y += shiftY;
            });
        }

        function arrange() {
            const tables = Object.keys(app.tables).map(id => ({ id, ...tableBox(id) }));
            const links = app.relationships.map(rel => ({ from: rel.sourceTable, to: rel.targetTable }));
            Layout.arrange(tables, links).forEach(({ x, y }, tableId) => moveTable(tableId, x, y));
        }

        // ---- Table cards ----

        const resizeObserver = new ResizeObserver(entries => {
            entries.forEach(({ target }) => {
                measurements.delete(target.id);
                redrawTable(target.id);
            });
        });

        // Call after a table's HTML is written. Adds the canvas controls to it.
        function tableRendered(tableId) {
            const el = tableElement(tableId);
            const table = app.tables[tableId];
            el.classList.toggle('collapsed', Boolean(table.collapsed));

            const name = el.querySelector('.table-card-header > span');
            if (name) name.title = table.name;

            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'collapse-table-btn';
            toggle.textContent = table.collapsed ? '▸' : '▾';
            toggle.title = table.collapsed ? 'Show all columns' : 'Show only key columns';
            toggle.setAttribute('aria-label', toggle.title);
            toggle.setAttribute('aria-expanded', String(!table.collapsed));
            toggle.addEventListener('click', () => {
                onCollapse(tableId);
                // Redrawing the table replaced this button
                el.querySelector('.collapse-table-btn').focus();
            });
            el.querySelector('.table-card-header').prepend(toggle);

            el.querySelectorAll('.column-item').forEach(row => {
                const column = table.columns[Number(row.dataset.columnIndex)];
                row.classList.toggle('is-key', column.isPrimaryKey || column.isForeignKey);
                row.querySelector('.column-name').title = column.name;

                const handle = document.createElement('span');
                handle.className = 'link-handle';
                handle.title = 'Drag to another column to link them';
                // The row opens the column dialog when clicked
                handle.addEventListener('click', event => event.stopPropagation());
                row.appendChild(handle);
            });

            measurements.delete(tableId);
            resizeObserver.observe(el);
            redrawTable(tableId);
        }

        function tableRemoved(tableId) {
            measurements.delete(tableId);
            if (hoveredTable === tableId) hoveredTable = null;
            if (app.selectedTables.has(tableId)) {
                setSelection([...app.selectedTables].filter(id => id !== tableId));
            }
            queueRedraw();
        }

        // Forget everything about the current tables, before they are replaced
        function reset() {
            cancelGesture();
            measurements.clear();
            hoveredTable = null;
            app.selectedTables = new Set();
            app.selectedTable = null;
            app.selectedRelationship = null;
            queueRedraw();
        }

        // ---- Pointer gestures ----

        function startGesture(type, event, details) {
            pointer = { x: event.clientX, y: event.clientY };
            gesture = {
                type,
                moved: false,
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                start: toCanvasPoint(event.clientX, event.clientY),
                ...details
            };
        }

        function handlePointerDown(event) {
            if (gesture || pinch) return;
            const target = event.target;
            const isMouse = event.pointerType === 'mouse';

            // The middle button moves the view from anywhere
            if (isMouse && event.button === 1) {
                event.preventDefault();
                startGesture('pan', event, { left: container.scrollLeft, top: container.scrollTop });
                return;
            }
            if (event.button !== 0) return;

            const line = target.closest('.relationship-line');
            if (line) {
                selectRelationship(line.dataset.id);
                return;
            }

            const card = target.closest('.table-card');
            if (card) {
                handleCardPointerDown(event, card);
                return;
            }

            // The zoom buttons and the welcome message sit on top of the canvas
            if (target !== container && !canvas.contains(target)) return;
            // Ignore presses on the scrollbars
            if (target === container) {
                const rect = container.getBoundingClientRect();
                if (event.clientX - rect.left >= container.clientWidth ||
                    event.clientY - rect.top >= container.clientHeight) return;
            }

            if (event.shiftKey) {
                startGesture('marquee', event, {
                    element: canvas.appendChild(document.createElement('div')),
                    selected: [...app.selectedTables]
                });
                gesture.element.className = 'selection-marquee';
            } else if (isMouse) {
                startGesture('pan', event, {
                    left: container.scrollLeft, top: container.scrollTop, clears: true
                });
            } else {
                // The browser already scrolls with one finger
                startGesture('tap', event, { clears: true });
            }
        }

        function handleCardPointerDown(event, card) {
            const handle = event.target.closest('.link-handle');
            if (handle) {
                event.preventDefault();
                const row = handle.closest('.column-item');
                startGesture('link', event, {
                    tableId: card.id,
                    columnIndex: Number(row.dataset.columnIndex),
                    target: null
                });
                updateHighlights();
                return;
            }
            const onButton = event.target.closest('button');
            if (!onButton && (event.shiftKey || event.ctrlKey || event.metaKey)) {
                toggleTable(card.id);
                return;
            }
            const wasSelected = app.selectedTables.has(card.id);
            if (!wasSelected) selectTable(card.id);

            if (!onButton && event.target.closest('.table-card-header')) {
                startGesture('move', event, {
                    tableId: card.id,
                    // A click on one of several selected tables selects just that one
                    selectsOne: wasSelected,
                    positions: [...app.selectedTables].map(id =>
                        ({ id, x: app.tables[id].x, y: app.tables[id].y }))
                });
            }
        }

        function handlePointerMove(event) {
            if (!gesture || event.pointerId !== gesture.pointerId) return;
            pointer = { x: event.clientX, y: event.clientY, isFree: event.altKey };
            if (!gesture.moved) {
                const distance = Math.hypot(pointer.x - gesture.startX, pointer.y - gesture.startY);
                if (distance < DRAG_THRESHOLD) return;
                gesture.moved = true;
                canvas.classList.toggle('panning', gesture.type === 'pan');
                if (['move', 'link', 'marquee'].includes(gesture.type)) requestAnimationFrame(scrollAtEdges);
            }
            updateGesture();
        }

        function updateGesture() {
            if (!gesture || !gesture.moved) return;
            if (gesture.type === 'pan') {
                container.scrollLeft = gesture.left - (pointer.x - gesture.startX);
                container.scrollTop = gesture.top - (pointer.y - gesture.startY);
            } else if (gesture.type === 'move') {
                updateMove();
            } else if (gesture.type === 'link') {
                updateLink();
            } else if (gesture.type === 'marquee') {
                updateMarquee();
            }
        }

        function updateMove() {
            const point = toCanvasPoint(pointer.x, pointer.y);
            const positions = gesture.positions.filter(({ id }) => app.tables[id]);
            const main = positions.find(({ id }) => id === gesture.tableId) || positions[0];
            if (!main) return;

            const place = pointer.isFree ? Math.round : Layout.snap;
            let moveX = place(main.x + point.x - gesture.start.x) - main.x;
            let moveY = place(main.y + point.y - gesture.start.y) - main.y;
            // Stop at the top and left edges, where tables could no longer be reached
            moveX = Math.max(moveX, -Math.min(...positions.map(({ x }) => x)));
            moveY = Math.max(moveY, -Math.min(...positions.map(({ y }) => y)));
            positions.forEach(({ id, x, y }) => moveTable(id, x + moveX, y + moveY));
        }

        function updateLink() {
            const { tableId, columnIndex } = gesture;
            const hit = document.elementFromPoint(pointer.x, pointer.y);
            const row = hit && hit.closest('.table-card .column-item');
            const isSelf = row && row.dataset.tableId === tableId &&
                Number(row.dataset.columnIndex) === columnIndex;
            if (gesture.target !== row) {
                if (gesture.target) gesture.target.classList.remove('link-target');
                gesture.target = row && !isSelf ? row : null;
                if (gesture.target) gesture.target.classList.add('link-target');
            }

            const { x, y } = app.tables[tableId];
            const size = measure(tableId);
            const point = toCanvasPoint(pointer.x, pointer.y);
            const rowY = y + size.rows.get(app.tables[tableId].columns[columnIndex].name);
            const startX = point.x < x + size.width / 2 ? x : x + size.width;
            previewPath.setAttribute('d', `M ${startX} ${rowY} L ${point.x} ${point.y}`);
        }

        function updateMarquee() {
            const point = toCanvasPoint(pointer.x, pointer.y);
            const box = {
                x: Math.min(point.x, gesture.start.x),
                y: Math.min(point.y, gesture.start.y),
                width: Math.abs(point.x - gesture.start.x),
                height: Math.abs(point.y - gesture.start.y)
            };
            Object.assign(gesture.element.style, {
                left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px`
            });
            const inside = Object.keys(app.tables).filter(tableId => {
                const table = tableBox(tableId);
                return table && table.x < box.x + box.width && table.x + table.width > box.x &&
                    table.y < box.y + box.height && table.y + table.height > box.y;
            });
            setSelection([...gesture.selected, ...inside]);
        }

        // Keep scrolling while something is held near an edge
        function scrollAtEdges() {
            if (!gesture || !gesture.moved) return;
            const rect = container.getBoundingClientRect();
            const speed = (position, start, end) =>
                position < start + EDGE_SIZE ? -EDGE_SPEED : position > end - EDGE_SIZE ? EDGE_SPEED : 0;
            const { scrollLeft, scrollTop } = container;
            container.scrollLeft += speed(pointer.x, rect.left, rect.right);
            container.scrollTop += speed(pointer.y, rect.top, rect.bottom);
            if (container.scrollLeft !== scrollLeft || container.scrollTop !== scrollTop) updateGesture();
            requestAnimationFrame(scrollAtEdges);
        }

        function handlePointerUp(event) {
            if (!gesture || event.pointerId !== gesture.pointerId) return;
            const finished = endGesture();
            if (!finished.moved) {
                if (finished.clears) clearSelection();
                if (finished.selectsOne && app.selectedTables.size > 1) selectTable(finished.tableId);
            } else if (finished.type === 'move') {
                onMove();
            } else if (finished.type === 'link' && finished.target) {
                const { tableId, columnIndex } = finished.target.dataset;
                onLink(
                    { tableId: finished.tableId, columnIndex: finished.columnIndex },
                    { tableId, columnIndex: Number(columnIndex) }
                );
            }
        }

        function endGesture() {
            const finished = gesture;
            gesture = null;
            canvas.classList.remove('panning');
            previewPath.removeAttribute('d');
            if (finished.type === 'marquee') finished.element.remove();
            if (finished.type === 'link') {
                if (finished.target) finished.target.classList.remove('link-target');
                updateHighlights();
            }
            return finished;
        }

        // Stop without applying anything. Returns false if nothing was going on.
        function cancelGesture() {
            if (!gesture) return false;
            const cancelled = endGesture();
            if (cancelled.type === 'move' && cancelled.moved) {
                cancelled.positions.forEach(({ id, x, y }) => {
                    if (app.tables[id]) moveTable(id, x, y);
                });
            }
            return true;
        }

        // ---- Wheel and pinch ----

        function handleWheel(event) {
            // Trackpad pinches also arrive as wheel events with Ctrl held
            if (!event.ctrlKey && !event.metaKey) return;
            event.preventDefault();
            const pixels = event.deltaMode === 0 ? event.deltaY : event.deltaY * 30;
            const step = Math.max(-40, Math.min(40, pixels)) * 0.005;
            setZoom(app.zoomLevel * Math.exp(-step), event.clientX, event.clientY);
        }

        function describePinch({ touches: [a, b] }) {
            return {
                distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
                x: (a.clientX + b.clientX) / 2,
                y: (a.clientY + b.clientY) / 2
            };
        }

        function handleTouchStart(event) {
            if (event.touches.length !== 2) return;
            event.preventDefault();
            cancelGesture();
            pinch = { ...describePinch(event), zoom: app.zoomLevel };
        }

        function handleTouchMove(event) {
            if (!pinch || event.touches.length !== 2) return;
            event.preventDefault();
            const now = describePinch(event);
            container.scrollLeft -= now.x - pinch.x;
            container.scrollTop -= now.y - pinch.y;
            pinch.x = now.x;
            pinch.y = now.y;
            setZoom(pinch.zoom * now.distance / pinch.distance, now.x, now.y);
        }

        function handleTouchEnd(event) {
            if (event.touches.length < 2) pinch = null;
        }

        // ---- Events ----

        window.addEventListener('pointerdown', () => { pressed = true; }, true);
        ['pointerup', 'pointercancel'].forEach(type =>
            window.addEventListener(type, () => { pressed = false; }, true));
        container.addEventListener('pointerdown', handlePointerDown);
        window.addEventListener('pointermove', handlePointerMove);
        window.addEventListener('pointerup', handlePointerUp);
        window.addEventListener('pointercancel', event => {
            if (gesture && event.pointerId === gesture.pointerId) cancelGesture();
        });
        // Stop the browser's own middle-button scrolling
        container.addEventListener('mousedown', event => {
            if (event.button === 1) event.preventDefault();
        });
        container.addEventListener('scroll', () => {
            if (gesture && gesture.type !== 'pan') updateGesture();
            saveView();
        });
        container.addEventListener('wheel', handleWheel, { passive: false });
        container.addEventListener('touchstart', handleTouchStart, { passive: false });
        container.addEventListener('touchmove', handleTouchMove, { passive: false });
        container.addEventListener('touchend', handleTouchEnd);
        container.addEventListener('touchcancel', handleTouchEnd);
        container.addEventListener('pointerover', event => {
            const card = event.pointerType === 'mouse' && event.target.closest('.table-card');
            const tableId = card ? card.id : null;
            if (tableId === hoveredTable || gesture) return;
            hoveredTable = tableId;
            updateHighlights();
        });
        container.addEventListener('pointerleave', () => {
            if (hoveredTable === null || gesture) return;
            hoveredTable = null;
            updateHighlights();
        });
        window.addEventListener('keydown', event => {
            if (event.key === 'Escape') cancelGesture();
        });
        window.addEventListener('resize', queueRedraw);
        window.addEventListener('pagehide', writeView);
        redraw();

        return {
            tableRendered, tableRemoved, reset, queueRedraw,
            selectTable, selectRelationship, clearSelection, jumpToTable, revealTable,
            setZoom, fitAll, restoreView, moveToFreeSpot, moveSelection, keepOnCanvas, arrange,
            isBusy: () => gesture !== null,
            isPressed: () => pressed
        };
    }

    root.CanvasView = { create };
})(self);
