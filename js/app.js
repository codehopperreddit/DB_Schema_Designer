document.addEventListener('DOMContentLoaded', function() {
            const DEFAULT_COLOR = '#3498db';

            // Main application state
            const app = {
                tables: {},
                relationships: [],
                nextTableId: 1,
                nextRelationshipId: 1,
                selectedTable: null,
                selectedTables: new Set(),
                selectedRelationship: null,
                editingTable: null,
                editingColumn: null,
                // Whether the type in the column dialog was picked by hand
                typeChosen: false,
                zoomLevel: 1,
                history: SchemaHistory.create(),
                historyPending: false
            };

            // DOM Elements
            const canvas = document.getElementById('canvas');
            const canvasContainer = document.getElementById('canvas-container');
            const tableList = document.getElementById('table-list');
            const tableSearch = document.getElementById('table-search');
            const newTableBtn = document.getElementById('new-table-btn');
            const importFileBtn = document.getElementById('import-file-btn');
            const exportBtn = document.getElementById('export-btn');
            const importBtn = document.getElementById('import-btn');
            const clearBtn = document.getElementById('clear-btn');
            const undoBtn = document.getElementById('undo-btn');
            const redoBtn = document.getElementById('redo-btn');
            const templatesBtn = document.getElementById('templates-btn');
            const zoomInBtn = document.getElementById('zoom-in');
            const zoomOutBtn = document.getElementById('zoom-out');
            const zoomLevelEl = document.getElementById('zoom-level');
            const fitAllBtn = document.getElementById('fit-all');
            const arrangeBtn = document.getElementById('arrange-tables');

            // Modals
            const tableModal = document.getElementById('table-modal');
            const tableModalTitle = document.getElementById('table-modal-title');
            const tableModalSave = document.getElementById('table-modal-save');
            const tableModalCancel = document.getElementById('table-modal-cancel');
            const tableModalClose = document.getElementById('table-modal-close');
            const tableNameInput = document.getElementById('table-name');
            const colorOptions = document.querySelectorAll('#table-modal .color-option');

            const columnModal = document.getElementById('column-modal');
            const columnModalTitle = document.getElementById('column-modal-title');
            const columnModalSave = document.getElementById('column-modal-save');
            const columnModalSaveAnother = document.getElementById('column-modal-save-another');
            const columnModalDelete = document.getElementById('column-modal-delete');
            const columnModalCancel = document.getElementById('column-modal-cancel');
            const columnModalClose = document.getElementById('column-modal-close');
            const columnNameInput = document.getElementById('column-name');
            const columnTypeSelect = document.getElementById('column-type');
            const columnPrimaryKey = document.getElementById('column-primary-key');
            const columnNotNull = document.getElementById('column-not-null');
            const columnForeignKey = document.getElementById('column-foreign-key');
            const foreignKeyOptions = document.getElementById('foreign-key-options');
            const referencesTable = document.getElementById('references-table');
            const referencesColumn = document.getElementById('references-column');
            const foreignKeyHint = document.getElementById('foreign-key-hint');


            const importModal = document.getElementById('import-modal');
            const importModalClose = document.getElementById('import-modal-close');
            const importModalCancel = document.getElementById('import-modal-cancel');
            const importModalImport = document.getElementById('import-modal-import');
            const importData = document.getElementById('import-data');
            const aiDescription = document.getElementById('ai-description');
            const aiIncludeSchema = document.getElementById('ai-include-schema');
            const aiIncludeSchemaRow = document.getElementById('ai-include-schema-row');
            const aiCopyPrompt = document.getElementById('ai-copy-prompt');

            const templatesModal = document.getElementById('templates-modal');
            const templatesModalClose = document.getElementById('templates-modal-close');
            const templatesModalCancel = document.getElementById('templates-modal-cancel');
            const templateList = document.getElementById('template-list');
            const importSchemaFile = document.getElementById('import-schema-file');

            // Lines, dragging, selection, pan and zoom live in canvas.js
            const canvasView = CanvasView.create({
                app,
                canvas,
                container: canvasContainer,
                zoomLevelEl,
                onSelect: renderTableList,
                onMove: saveToBrowser,
                onLink: linkColumns,
                onCollapse: toggleCollapsed
            });
            const { selectTable, setZoom } = canvasView;

            // Make text safe to insert into HTML
            function escapeHtml(value) {
                return String(value).replace(/[&<>"']/g, char => ({
                    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
                })[char]);
            }

            // Keeps the schema in this browser. See projects.js.
            const projects = Projects.create({
                getSchema: () => ({ tables: app.tables, relationships: app.relationships }),
                parseImport: text => SchemaImport.parseFile(text, app.tables),
                loadSchema: schema => {
                    loadSchema(schema);
                    recordHistory();
                },
                showImport: schema => {
                    loadSchema(schema);
                    canvasView.fitAll();
                    recordHistory();
                },
                showSchema: (schema, isRefresh) => {
                    loadSchema(schema);
                    if (!isRefresh) canvasView.fitAll();
                    resetHistory();
                },
                isBusy: () => canvasView.isBusy() || editing.isBusy() || UI.isDialogOpen()
            });

            // Renaming in place, reordering, the right-click menu and shortcuts. See editing.js.
            const editing = Editing.create({
                app,
                canvas,
                container: canvasContainer,
                tableList,
                typeSelect: columnTypeSelect,
                isBlocked: () => UI.isDialogOpen() || canvasView.isBusy(),
                actions: {
                    renderTable,
                    selectTable,
                    newTable: openCreateTableModal,
                    openTable: openEditTableModal,
                    renameTable,
                    duplicateTable,
                    deleteTable: tableId => confirmDeleteTables([tableId]),
                    openAddColumn: openAddColumnModal,
                    openColumn: openEditColumnModal,
                    changeColumn,
                    withType,
                    moveColumn,
                    duplicateColumn,
                    deleteColumn: confirmDeleteColumn,
                    deleteRelationship: confirmDeleteRelationship
                }
            });

            // Call after every change so a refresh doesn't lose it
            function saveToBrowser() {
                recordHistory();
                projects.save();
            }

            // Add an undo step. One action can save several times, such as a file import that adds
            // many columns, so wait until it has finished and record it once.
            function recordHistory() {
                if (app.historyPending) return;
                app.historyPending = true;
                queueMicrotask(() => {
                    app.historyPending = false;
                    app.history.record(historyState());
                    updateHistoryButtons();
                });
            }

            const historyState = () =>
                JSON.stringify({ tables: app.tables, relationships: app.relationships });

            // Start again without undo steps, after opening a different schema
            function resetHistory() {
                app.history.reset(historyState());
                updateHistoryButtons();
            }

            function updateHistoryButtons() {
                undoBtn.disabled = !app.history.canUndo();
                redoBtn.disabled = !app.history.canRedo();
            }

            // Show a state from the history. Does nothing when there is none.
            function showHistoryState(state) {
                if (state === null) return;
                loadSchema(Schema.normalizeSchema(JSON.parse(state)));
                app.history.replaceCurrent(historyState());
                saveToBrowser();
            }

            // Generate unique IDs
            function generateTableId() {
                return `table_${app.nextTableId++}`;
            }

            function generateRelationshipId() {
                return `relationship_${app.nextRelationshipId++}`;
            }

            // Create a new table in a free spot. x and y are the preferred place in the visible canvas.
            function createTable(name, x, y, color = DEFAULT_COLOR) {
                const id = generateTableId();
                
                app.tables[id] = {
                    id,
                    name,
                    x,
                    y,
                    color,
                    columns: []
                };
                
                renderTable(id);
                renderTableList();
                canvasView.moveToFreeSpot(id);
                saveToBrowser();
                
                return id;
            }

            // Delete a table
            function deleteTable(tableId) {
                // Remove all relationships connected to this table
                app.relationships = app.relationships.filter(rel => {
                    if (rel.sourceTable === tableId || rel.targetTable === tableId) {
                        return false;
                    }
                    return true;
                });
                
                // Remove table element from DOM
                const tableEl = document.getElementById(tableId);
                if (tableEl) tableEl.remove();
                
                // Remove from tables object
                delete app.tables[tableId];
                
                // Columns that referenced this table are no longer foreign keys
                clearReferences(ref => ref.table === tableId);
                
                // Update table list
                canvasView.tableRemoved(tableId);
                renderTableList();
                saveToBrowser();
            }

            // Ask first, and say which foreign keys go with the tables
            function confirmDeleteTables(tableIds) {
                const links = tableIds.flatMap(tableId => LinkRules.linksTo(app.tables, tableId))
                    .filter(link => !tableIds.includes(link.tableId));
                const label = tableIds.length === 1 ? `the table "${app.tables[tableIds[0]].name}"` : `${tableIds.length} tables`;
                if (confirm(`Are you sure you want to delete ${label}?${describeLostLinks(links)}`)) {
                    tableIds.forEach(deleteTable);
                }
            }

            function describeLostLinks(links) {
                if (links.length === 0) return '';
                return `\n\nThese columns link to it and will become plain columns: ${LinkRules.listNames(links.map(link => link.label))}.`;
            }

            // Returns false when the name can't be used
            function renameTable(tableId, name) {
                if (!name) {
                    UI.toast('Enter a table name.');
                    return false;
                }
                if (Schema.hasTable(app.tables, name, tableId)) {
                    UI.toast(`There is already a table named "${name}".`);
                    return false;
                }
                app.tables[tableId].name = name;
                renderTable(tableId);
                renderTableList();
                saveToBrowser();
                return true;
            }

            // Copy a table with its columns, next to the original
            function duplicateTable(tableId) {
                const table = app.tables[tableId];
                const name = LinkRules.copyName(table.name, Object.values(app.tables).map(other => other.name));
                // Leave out the link to imported rows, or the export would add them to both tables
                const { importId, ...copy } = structuredClone(table);
                const { columns } = copy;
                columns.forEach(column => { delete column.importField; });
                const copyId = generateTableId();
                app.tables[copyId] = { ...copy, id: copyId, name, x: table.x + 40, y: table.y + 40 };
                renderTable(copyId);
                
                columns.forEach(column => {
                    if (!column.references) return;
                    // A table that links to itself should not link to the original
                    if (column.references.table === tableId) column.references.table = copyId;
                    createRelationship(copyId, column.name, column.references.table, column.references.column);
                });
                
                renderTable(copyId);
                canvasView.moveToFreeSpot(copyId);
                selectTable(copyId);
                saveToBrowser();
            }

            // Turn foreign keys back into plain columns when their target is gone
            function clearReferences(isGone) {
                Object.values(app.tables).forEach(table => {
                    table.columns.forEach(column => {
                        if (column.references && isGone(column.references)) {
                            column.isForeignKey = false;
                            column.references = null;
                            renderTable(table.id);
                        }
                    });
                });
            }

            // Point relationships and foreign keys at a column's new name
            function renameColumnReferences(tableId, oldName, newName) {
                Schema.renameIndexColumn(app.tables[tableId], oldName, newName);
                
                app.relationships.forEach(rel => {
                    if (rel.sourceTable === tableId && rel.sourceColumn === oldName) {
                        rel.sourceColumn = newName;
                    }
                    if (rel.targetTable === tableId && rel.targetColumn === oldName) {
                        rel.targetColumn = newName;
                    }
                });
                
                Object.values(app.tables).forEach(table => {
                    table.columns.forEach(column => {
                        const ref = column.references;
                        if (ref && ref.table === tableId && ref.column === oldName) {
                            ref.column = newName;
                        }
                    });
                });
            }

            // Add a column to a table
            function addColumn(tableId, column) {
                app.tables[tableId].columns.push(column);
                renderTable(tableId);
                
                // If this is a foreign key, create relationship
                if (column.isForeignKey && column.references) {
                    createRelationship(tableId, column.name, column.references.table, column.references.column);
                }
                
                saveToBrowser();
            }

            // Update a column
            function updateColumn(tableId, columnIndex, updatedColumn) {
                const table = app.tables[tableId];
                const oldColumn = table.columns[columnIndex];
                
                // Check if foreign key status has changed
                const foreignKeyChanged = 
                    oldColumn.isForeignKey !== updatedColumn.isForeignKey ||
                    (updatedColumn.isForeignKey && (
                        !oldColumn.references ||
                        oldColumn.references.table !== updatedColumn.references.table ||
                        oldColumn.references.column !== updatedColumn.references.column
                    ));
                
                // Update column
                if (Number.isInteger(oldColumn.importField)) updatedColumn.importField = oldColumn.importField;
                table.columns[columnIndex] = updatedColumn;
                
                if (oldColumn.name !== updatedColumn.name) {
                    renameColumnReferences(tableId, oldColumn.name, updatedColumn.name);
                }
                
                // Handle relationship changes
                if (foreignKeyChanged) {
                    // Remove any existing relationship for this column
                    app.relationships = app.relationships.filter(rel => {
                        if (rel.sourceTable === tableId && rel.sourceColumn === updatedColumn.name) {
                            return false;
                        }
                        return true;
                    });
                    
                    // Create new relationship if needed
                    if (updatedColumn.isForeignKey && updatedColumn.references) {
                        createRelationship(
                            tableId, 
                            updatedColumn.name, 
                            updatedColumn.references.table, 
                            updatedColumn.references.column
                        );
                    }
                }
                
                renderTable(tableId);
                saveToBrowser();
            }

            // Delete a column
            function deleteColumn(tableId, columnIndex) {
                const table = app.tables[tableId];
                const column = table.columns[columnIndex];
                
                // Remove any relationships associated with this column
                app.relationships = app.relationships.filter(rel => {
                    if ((rel.sourceTable === tableId && rel.sourceColumn === column.name) ||
                        (rel.targetTable === tableId && rel.targetColumn === column.name)) {
                        return false;
                    }
                    return true;
                });
                
                // Remove the column
                table.columns.splice(columnIndex, 1);
                Schema.removeIndexColumn(table, column.name);
                clearReferences(ref => ref.table === tableId && ref.column === column.name);
                renderTable(tableId);
                saveToBrowser();
            }

            // Returns true if the column was deleted
            function confirmDeleteColumn(tableId, columnIndex) {
                const table = app.tables[tableId];
                const { name } = table.columns[columnIndex];
                const links = LinkRules.linksTo(app.tables, tableId, name);
                if (!confirm(`Delete the column "${table.name}.${name}"?${describeLostLinks(links)}`)) return false;
                deleteColumn(tableId, columnIndex);
                return true;
            }

            // Relationships use column names, so changing the order doesn't affect them
            function moveColumn(tableId, from, to) {
                const { columns } = app.tables[tableId];
                columns.splice(to, 0, ...columns.splice(from, 1));
                renderTable(tableId);
                saveToBrowser();
            }

            // Copy a column to the row below it
            function duplicateColumn(tableId, columnIndex) {
                const { columns } = app.tables[tableId];
                const copy = structuredClone(columns[columnIndex]);
                copy.name = LinkRules.copyName(copy.name, columns.map(column => column.name));
                // A second key column would change what the primary key means
                copy.isPrimaryKey = false;
                // Databases allow one auto-increment column, and it has to be a key
                delete copy.isAutoIncrement;
                // Imported rows belong to the original
                delete copy.importField;
                // A shared constraint name would make the copy part of the same foreign key
                if (copy.references) delete copy.references.name;
                
                columns.splice(columnIndex + 1, 0, copy);
                if (copy.references) {
                    createRelationship(tableId, copy.name, copy.references.table, copy.references.column);
                }
                renderTable(tableId);
                saveToBrowser();
            }

            // The columns of the foreign key that a relationship belongs to. Columns with the same
            // constraint name form one key.
            function foreignKeyColumns(rel) {
                const { columns } = app.tables[rel.sourceTable];
                const { references } = columns.find(column => column.name === rel.sourceColumn);
                return columns.filter(column => column.name === rel.sourceColumn || (references.name &&
                    column.references?.name === references.name && column.references.table === references.table));
            }

            // Turn a foreign key back into plain columns
            function deleteRelationship(relationshipId) {
                const rel = app.relationships.find(r => r.id === relationshipId);
                const { columns } = app.tables[rel.sourceTable];
                canvasView.clearSelection();
                foreignKeyColumns(rel).forEach(column => {
                    updateColumn(rel.sourceTable, columns.indexOf(column), { ...column, isForeignKey: false, references: null });
                });
            }

            function confirmDeleteRelationship(relationshipId) {
                const rel = app.relationships.find(r => r.id === relationshipId);
                const columns = foreignKeyColumns(rel);
                const listOf = (tableId, names) => `"${app.tables[tableId].name}.${names.join(', ')}"`;
                const source = listOf(rel.sourceTable, columns.map(column => column.name));
                const target = listOf(rel.targetTable, columns.map(column => column.references.column));
                if (confirm(`Remove the link from ${source} to ${target}? The columns stay.`)) {
                    deleteRelationship(relationshipId);
                }
            }

            // A copy of the column with another type, at that type's default size
            function withType(column, type) {
                return LinkRules.withTypeOf(column, { ...Schema.resolveType({ type }), type });
            }

            // Add a column, or change the one at `columnIndex`, after checking its name and the
            // foreign keys it affects. Returns false when nothing was changed.
            function changeColumn(tableId, columnIndex, column, showNameError = UI.toast) {
                const table = app.tables[tableId];
                const oldColumn = columnIndex === null ? null : table.columns[columnIndex];
                
                if (!column.name) {
                    showNameError('Enter a column name.');
                    return false;
                }
                if (Schema.hasColumn(table.columns, column.name, columnIndex === null ? -1 : columnIndex)) {
                    showNameError(`This table already has a column named "${column.name}".`);
                    return false;
                }
                
                const label = `${table.name}.${column.name}`;
                if (column.references) {
                    const target = app.tables[column.references.table];
                    const targetColumn = target.columns.find(other => other.name === column.references.column);
                    const targetLabel = `${target.name}.${targetColumn.name}`;
                    const isNewLink = !oldColumn || !oldColumn.references ||
                        oldColumn.references.table !== target.id || oldColumn.references.column !== targetColumn.name;
                    
                    if (isNewLink && !LinkRules.canLinkTo(target, column.references) &&
                        !confirm(`"${targetLabel}" is not a primary key on its own or a unique column, so most databases will reject this foreign key. Save it anyway?`)) {
                        return false;
                    }
                    // Only ask when this edit causes the difference
                    const isNewType = isNewLink || !LinkRules.sameType(oldColumn, column);
                    if (isNewType && !LinkRules.sameType(column, targetColumn) &&
                        confirm(`"${label}" is ${Schema.displayType(column)} but it links to "${targetLabel}", which is ${Schema.displayType(targetColumn)}. Linked columns need the same type. Change "${label}" to ${Schema.displayType(targetColumn)}?`)) {
                        column = LinkRules.withTypeOf(column, targetColumn);
                    }
                }
                
                const newColumns = [...table.columns];
                newColumns[columnIndex === null ? newColumns.length : columnIndex] = column;
                const { noLongerKeys, otherTypes } = LinkRules.brokenLinks(app.tables, tableId, newColumns);
                const names = links => LinkRules.listNames(links.map(link => link.label));
                
                if (noLongerKeys.length > 0 &&
                    !confirm(`Foreign keys need to point at a primary key or a unique column. After this change, these would not: ${names(noLongerKeys)}. Save it anyway?`)) {
                    return false;
                }
                if (otherTypes.length > 0 &&
                    confirm(`These columns link to "${table.name}.${oldColumn.name}" and need the same type: ${names(otherTypes)}. Change them to ${Schema.displayType(column)} too?`)) {
                    otherTypes.forEach(link => {
                        app.tables[link.tableId].columns[link.index] = LinkRules.withTypeOf(link.column, column);
                        renderTable(link.tableId);
                    });
                }
                
                if (oldColumn) updateColumn(tableId, columnIndex, column);
                else addColumn(tableId, column);
                return true;
            }

            // Create a relationship between two tables
            function createRelationship(sourceTableId, sourceColumnName, targetTableId, targetColumnName) {
                const id = generateRelationshipId();
                
                app.relationships.push({
                    id,
                    sourceTable: sourceTableId,
                    sourceColumn: sourceColumnName,
                    targetTable: targetTableId,
                    targetColumn: targetColumnName
                });
                
                canvasView.queueRedraw();
                return id;
            }

            // Link two columns after one was dragged onto the other
            function linkColumns(from, to) {
                const columnAt = end => app.tables[end.tableId].columns[end.columnIndex];
                // The primary key is the one being referenced, whichever way the line was drawn
                const isReversed = columnAt(from).isPrimaryKey && !columnAt(to).isPrimaryKey;
                const [source, target] = isReversed ? [to, from] : [from, to];
                const column = columnAt(source);
                const targetColumn = columnAt(target);
                const label = (end, item) => `"${app.tables[end.tableId].name}.${item.name}"`;
                const references = { table: target.tableId, column: targetColumn.name };
                
                if (column.references) {
                    const { table, column: name } = column.references;
                    if (table === references.table && name === references.column) return;
                    if (!confirm(`${label(source, column)} already references "${app.tables[table].name}.${name}". Replace that link?`)) return;
                }
                
                changeColumn(source.tableId, source.columnIndex, { ...column, isForeignKey: true, references });
            }

            // Switch a table between all columns and only its keys
            function toggleCollapsed(tableId) {
                const table = app.tables[tableId];
                if (table.collapsed) {
                    delete table.collapsed;
                } else {
                    table.collapsed = true;
                }
                renderTable(tableId);
                saveToBrowser();
            }

            // Render a table on the canvas
            function renderTable(tableId) {
                const table = app.tables[tableId];
                let tableEl = document.getElementById(tableId);
                
                if (!tableEl) {
                    tableEl = document.createElement('div');
                    tableEl.id = tableId;
                    tableEl.className = 'table-card';
                    // Reachable with Tab, then moved with the arrow keys
                    tableEl.tabIndex = 0;
                    tableEl.setAttribute('role', 'group');
                    tableEl.addEventListener('focus', () => {
                        // Presses choose their own selection
                        if (!canvasView.isPressed() && !app.selectedTables.has(tableId)) selectTable(tableId);
                    });
                    canvas.appendChild(tableEl);
                }
                
                tableEl.setAttribute('aria-label', `Table ${table.name}`);
                tableEl.style.left = `${table.x}px`;
                tableEl.style.top = `${table.y}px`;
                
                // Generate HTML content
                tableEl.innerHTML = `
                    <div class="table-card-header" style="background-color: ${table.color}; color: ${UI.textColorOn(table.color)};">
                        <span>${escapeHtml(table.name)}</span>
                        <div class="table-list-item-actions">
                            <button class="edit-table-btn" data-id="${tableId}" title="Edit table" aria-label="Edit table ${escapeHtml(table.name)}">${UI.icon('edit')}</button>
                            <button class="delete-table-btn" data-id="${tableId}" title="Delete table" aria-label="Delete table ${escapeHtml(table.name)}">${UI.icon('delete')}</button>
                        </div>
                    </div>
                    <div class="table-card-body">
                        <ul class="column-list">
                            ${table.columns.map((column, index) => `
                                <li class="column-item" data-table-id="${tableId}" data-column-index="${index}">
                                    <button type="button" class="column-name" aria-label="Edit column ${escapeHtml(column.name)}">${escapeHtml(column.name)}</button>
                                    <span class="column-type">${escapeHtml(Schema.displayType(column))}</span>
                                    ${column.isPrimaryKey ? '<span class="column-icon primary-key">' + UI.icon('key', 'Primary key') + '</span>' : ''}
                                    ${column.isForeignKey ? '<span class="column-icon foreign-key">' + UI.icon('link', 'Foreign key') + '</span>' : ''}
                                    ${column.isNotNull ? '<span class="column-icon not-null">' + UI.icon('required', 'Required') + '</span>' : ''}
                                    <button type="button" class="column-grip" tabindex="-1" aria-hidden="true" title="Drag to reorder">⠿</button>
                                    <button type="button" class="column-menu-btn" aria-haspopup="menu" aria-label="Actions for column ${escapeHtml(column.name)}" title="More actions">⋮</button>
                                </li>
                            `).join('')}
                        </ul>
                    </div>
                    <div class="table-card-footer">
                        <button class="btn btn-success add-column-btn" data-id="${tableId}">Add column</button>
                    </div>
                `;
                
                // Add event listeners for table and column actions
                const editTableBtn = tableEl.querySelector('.edit-table-btn');
                const deleteTableBtn = tableEl.querySelector('.delete-table-btn');
                const addColumnBtn = tableEl.querySelector('.add-column-btn');
                const columnItems = tableEl.querySelectorAll('.column-item');
                
                editTableBtn.addEventListener('click', () => openEditTableModal(tableId));
                deleteTableBtn.addEventListener('click', () => confirmDeleteTables([tableId]));
                
                addColumnBtn.addEventListener('click', () => openAddColumnModal(tableId));
                
                columnItems.forEach(item => {
                    item.addEventListener('click', () => {
                        const tableId = item.getAttribute('data-table-id');
                        const columnIndex = parseInt(item.getAttribute('data-column-index'));
                        openEditColumnModal(tableId, columnIndex);
                    });
                });
                
                canvasView.tableRendered(tableId);
            }

            // Render table list in sidebar
            function renderTableList() {
                // Redrawing removes the focused button, so find it again afterwards
                const focused = tableList.contains(document.activeElement) ? document.activeElement : null;
                const tables = Object.values(app.tables);
                const search = tableSearch.value.trim().toLowerCase();
                const matches = tables.filter(table =>
                    [table, ...table.columns].some(item => item.name.toLowerCase().includes(search)));
                
                tableList.innerHTML = '';
                document.getElementById('welcome').hidden = tables.length > 0;
                document.getElementById('legend').hidden = tables.length === 0;
                tableSearch.hidden = tables.length === 0;
                document.getElementById('table-count').textContent = tables.length || '';
                document.getElementById('table-list-message').textContent =
                    tables.length === 0 ? 'No tables yet.' : matches.length === 0 ? 'Nothing matches your search.' : '';
                
                matches.forEach(table => {
                    const li = document.createElement('li');
                    li.className = 'table-list-item';
                    if (app.selectedTable === table.id) {
                        li.classList.add('active');
                    }
                    
                    li.innerHTML = `
                        <span class="table-dot" style="background-color: ${table.color};"></span>
                        <button type="button" class="table-list-name" data-id="${table.id}" title="${escapeHtml(table.name)}">${escapeHtml(table.name)}</button>
                        <div class="table-list-item-actions">
                            <button class="edit-table-btn" data-id="${table.id}" title="Edit table" aria-label="Edit table ${escapeHtml(table.name)}">${UI.icon('edit')}</button>
                            <button class="delete-table-btn" data-id="${table.id}" title="Delete table" aria-label="Delete table ${escapeHtml(table.name)}">${UI.icon('delete')}</button>
                        </div>
                    `;
                    
                    li.addEventListener('click', () => {
                        canvasView.jumpToTable(table.id);
                    });
                    
                    const editBtn = li.querySelector('.edit-table-btn');
                    const deleteBtn = li.querySelector('.delete-table-btn');
                    
                    editBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        openEditTableModal(table.id);
                    });
                    
                    deleteBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        confirmDeleteTables([table.id]);
                    });
                    
                    tableList.appendChild(li);
                });
                
                if (focused) {
                    tableList.querySelector(`.${focused.classList[0]}[data-id="${focused.dataset.id}"]`)?.focus();
                }
            }

            // Move the selected tables with the arrow keys
            function handleMoveKeys(event) {
                const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
                const direction = directions[event.key];
                const tableEl = document.getElementById(app.selectedTable);
                const onTable = event.target === document.body || event.target === tableEl;
                if (!direction || !tableEl || !onTable || UI.isDialogOpen() || canvasView.isBusy()) return;
                
                event.preventDefault();
                const step = event.shiftKey ? 100 : 20;
                canvasView.moveSelection(direction[0] * step, direction[1] * step);
                saveToBrowser();
            }

            // The color buttons in one dialog. No button is chosen for a color that isn't offered.
            function setChosenColor(options, color) {
                options.forEach(option => { option.checked = option.value === color; });
            }

            function getChosenColor(options, fallback) {
                return [...options].find(option => option.checked)?.value || fallback;
            }

            // Open modal to create a new table
            function openCreateTableModal() {
                app.editingTable = null;
                tableModalTitle.textContent = 'Create a table';
                tableModalSave.textContent = 'Create table';
                tableNameInput.value = '';
                ColumnSettings.showIndexes(null);
                
                setChosenColor(colorOptions, DEFAULT_COLOR);
                
                UI.openDialog(tableModal);
                tableNameInput.focus();
            }

            // Open modal to edit a table
            function openEditTableModal(tableId) {
                const table = app.tables[tableId];
                app.editingTable = tableId;
                
                tableModalTitle.textContent = 'Edit table';
                tableModalSave.textContent = 'Save changes';
                tableNameInput.value = table.name;
                ColumnSettings.showIndexes(table);
                
                setChosenColor(colorOptions, table.color);
                
                UI.openDialog(tableModal);
                tableNameInput.focus();
            }

            // Imported schemas can use types that aren't in the list
            function setColumnType(type) {
                columnTypeSelect.querySelectorAll('[data-imported]').forEach(option => option.remove());
                if (![...columnTypeSelect.options].some(option => option.value === type)) {
                    const option = new Option(type, type);
                    option.dataset.imported = '';
                    columnTypeSelect.add(option);
                }
                columnTypeSelect.value = type;
            }

            // The table's own columns come last, for links such as employees.manager_id
            function fillReferencesTables(tableId) {
                referencesTable.innerHTML = '';
                const others = Object.values(app.tables).filter(table => table.id !== tableId);
                others.forEach(table => referencesTable.add(new Option(table.name, table.id)));
                referencesTable.add(new Option(`${app.tables[tableId].name} (this table)`, tableId));
            }

            // A new foreign key starts with the type of the column it links to
            function matchReferencedType() {
                if (app.editingColumn !== null || app.typeChosen || !columnForeignKey.checked) return;
                const target = app.tables[referencesTable.value];
                const column = target && target.columns.find(other => other.name === referencesColumn.value);
                if (!column) return;
                setColumnType(column.type);
                ColumnSettings.showType(column);
            }

            // Open modal to add a column
            function openAddColumnModal(tableId) {
                app.editingTable = tableId;
                app.editingColumn = null;
                
                columnModalTitle.textContent = 'Add a column';
                columnModalSave.textContent = 'Add column';
                columnNameInput.value = '';
                setColumnType('int');
                app.typeChosen = false;
                columnModalSaveAnother.style.display = '';
                columnModalDelete.style.display = 'none';
                ColumnSettings.showColumn({ type: 'int' });
                columnPrimaryKey.checked = false;
                columnNotNull.checked = false;
                columnForeignKey.checked = false;
                foreignKeyOptions.style.display = 'none';
                
                fillReferencesTables(tableId);
                
                // Handle references table change
                updateReferencesColumnDropdown();
                
                UI.openDialog(columnModal);
                columnNameInput.focus();
            }

            // Open modal to edit a column
            function openEditColumnModal(tableId, columnIndex) {
                const table = app.tables[tableId];
                const column = table.columns[columnIndex];
                
                app.editingTable = tableId;
                app.editingColumn = columnIndex;
                
                columnModalTitle.textContent = 'Edit column';
                columnModalSave.textContent = 'Save changes';
                columnNameInput.value = column.name;
                setColumnType(column.type);
                columnModalSaveAnother.style.display = 'none';
                columnModalDelete.style.display = '';
                ColumnSettings.showColumn(column);
                columnPrimaryKey.checked = column.isPrimaryKey;
                columnNotNull.checked = column.isNotNull;
                columnForeignKey.checked = column.isForeignKey;
                
                if (column.isForeignKey) {
                    foreignKeyOptions.style.display = 'block';
                } else {
                    foreignKeyOptions.style.display = 'none';
                }
                
                fillReferencesTables(tableId);
                
                // Set selected reference table if this is a foreign key
                if (column.isForeignKey && column.references) {
                    referencesTable.value = column.references.table;
                }
                
                // Update references column dropdown
                updateReferencesColumnDropdown();
                
                // Set selected reference column if this is a foreign key
                if (column.isForeignKey && column.references) {
                    referencesColumn.value = column.references.column;
                }
                
                UI.openDialog(columnModal);
                columnNameInput.focus();
            }

            // Update the references column dropdown based on selected table
            function updateReferencesColumnDropdown() {
                referencesColumn.innerHTML = '';
                
                if (referencesTable.value) {
                    const refTable = app.tables[referencesTable.value];
                    if (refTable) {
                        refTable.columns.forEach((column, index) => {
                            // A column can't link to itself
                            if (refTable.id === app.editingTable && index === app.editingColumn) return;
                            const isKey = LinkRules.isKey(refTable, column.name);
                            const option = new Option(isKey ? `${column.name} (key)` : column.name, column.name);
                            referencesColumn.add(option);
                            // Start on a column that a foreign key can point at
                            if (isKey && !referencesColumn.querySelector('[data-key]')) {
                                option.dataset.key = '';
                                option.selected = true;
                            }
                        });
                    }
                }
                
                // Say why there is nothing to choose
                foreignKeyHint.textContent = referencesColumn.value ? '' : 'That table has no column to link to yet. Add one first.';
            }

            // Save a table
            function saveTable() {
                const name = tableNameInput.value.trim();
                
                if (!name) {
                    UI.fieldError(tableNameInput, 'Enter a table name.');
                    return;
                }
                if (Schema.hasTable(app.tables, name, app.editingTable)) {
                    UI.fieldError(tableNameInput, `There is already a table named "${name}".`);
                    return;
                }
                
                const currentColor = app.editingTable ? app.tables[app.editingTable].color : DEFAULT_COLOR;
                const selectedColor = getChosenColor(colorOptions, currentColor);
                
                if (app.editingTable) {
                    // Update existing table
                    app.tables[app.editingTable].name = name;
                    app.tables[app.editingTable].color = selectedColor;
                    ColumnSettings.saveIndexes(app.tables[app.editingTable]);
                    renderTable(app.editingTable);
                    renderTableList();
                    saveToBrowser();
                } else {
                    // Create new table
                    createTable(name, 50, 50, selectedColor);
                }
                
                UI.closeDialog(tableModal);
            }

            // Save a column. Returns false when it still needs a change.
            function saveColumn() {
                const name = columnNameInput.value.trim();
                const type = columnTypeSelect.value;
                const isPrimaryKey = columnPrimaryKey.checked;
                const isNotNull = columnNotNull.checked;
                const isForeignKey = columnForeignKey.checked;
                
                const settings = ColumnSettings.readColumn(type);
                if (settings.error) {
                    UI.fieldError(settings.field, settings.error);
                    return false;
                }
                
                let references = null;
                
                if (isForeignKey) {
                    if (!referencesTable.value || !referencesColumn.value) {
                        UI.fieldError(referencesTable.value ? referencesColumn : referencesTable, 'Choose the table and column this links to.');
                        return false;
                    }
                    
                    references = {
                        table: referencesTable.value,
                        column: referencesColumn.value,
                        ...ColumnSettings.readReference()
                    };
                }
                
                const column = {
                    name,
                    type,
                    isPrimaryKey,
                    isNotNull,
                    isForeignKey,
                    references,
                    ...settings.values
                };
                
                const showNameError = message => UI.fieldError(columnNameInput, message);
                if (!changeColumn(app.editingTable, app.editingColumn, column, showNameError)) return false;
                
                // Look the column up, because the checks can save it with another type
                const { columns } = app.tables[app.editingTable];
                const saved = columns[app.editingColumn ?? columns.length - 1];
                if (ColumnSettings.shareRules(app.tables[app.editingTable], saved)) {
                    saveToBrowser();
                }
                
                UI.closeDialog(columnModal);
                return true;
            }

            // Add imported tables, each with a name, color and columns, where there is room for them.
            // Relationships refer to tables by position in the list, or by id if already on the canvas.
            function addImportedTables(tables, relationships) {
                const ids = tables.map(table => {
                    const id = generateTableId();
                    app.tables[id] = { ...table, id, x: 0, y: 0 };
                    renderTable(id);
                    return id;
                });
                
                const boxOf = id => {
                    const { offsetWidth, offsetHeight } = document.getElementById(id);
                    return { x: app.tables[id].x, y: app.tables[id].y, width: offsetWidth, height: offsetHeight };
                };
                const boxes = Object.keys(app.tables).filter(id => !ids.includes(id)).map(boxOf);
                const maxX = Math.max(1000, canvasContainer.clientWidth / app.zoomLevel);
                ids.forEach(id => {
                    const box = ImportCore.findFreeSpot(boxOf(id), boxes, maxX);
                    boxes.push(box);
                    app.tables[id].x = box.x;
                    app.tables[id].y = box.y;
                });
                
                relationships.forEach(({ source, sourceColumn, target, targetColumn }) => {
                    const sourceId = ids[source];
                    const targetId = ids[target] || target;
                    const column = app.tables[sourceId].columns.find(({ name }) => name === sourceColumn);
                    column.isForeignKey = true;
                    column.references = { table: targetId, column: targetColumn };
                    createRelationship(sourceId, sourceColumn, targetId, targetColumn);
                });
                
                ids.forEach(renderTable);
                renderTableList();
                saveToBrowser();
                selectTable(ids[0]);
                canvasView.revealTable(ids[0]);
            }

            // Import schema
            function importSchema() {
                projects.importText(importData.value, {
                    onDone: () => UI.closeDialog(importModal),
                    onError: message => UI.fieldError(importData, message)
                });
            }

            // Put a chosen or dropped file in the import box
            async function readSchemaFile(file) {
                if (file) importData.value = await file.text();
            }

            // Copy a prompt for an AI assistant. Its answer can be pasted into the import dialog.
            async function copyAiPrompt() {
                const description = aiDescription.value.trim();
                if (!description) {
                    UI.fieldError(aiDescription, 'Please describe what the database is for.');
                    return;
                }
                const includeSchema = aiIncludeSchema.checked && Object.keys(app.tables).length > 0;
                const prompt = AiPrompt.create(description, includeSchema ? Schema.toSql(app, 'postgres', { plainNames: true }) : '');
                try {
                    await navigator.clipboard.writeText(prompt);
                    aiCopyPrompt.textContent = 'Copied. Paste the answer below.';
                    setTimeout(() => { aiCopyPrompt.textContent = 'Copy prompt for your AI'; }, 4000);
                } catch (err) {
                    // Without clipboard access, show the prompt so it can be copied by hand
                    importData.value = prompt;
                    importData.select();
                    UI.toast('The prompt could not be copied. It is selected in the box, so you can copy it yourself.');
                }
            }

            function renderTemplates() {
                Templates.forEach(template => {
                    const button = document.createElement('button');
                    button.className = 'template-option';
                    const name = document.createElement('strong');
                    name.textContent = template.name;
                    const description = document.createElement('span');
                    description.textContent = template.description;
                    button.append(name, description);
                    button.addEventListener('click', () => openTemplate(template));
                    templateList.appendChild(button);
                });
            }

            function openTemplate(template) {
                if (Object.keys(app.tables).length > 0 &&
                    !confirm(`Replace the tables on the canvas with "${template.name}"? You can undo this.`)) {
                    return;
                }
                projects.backUpCanvas('Before template');
                loadSchema(SchemaImport.parse(template.dbml));
                canvasView.fitAll();
                saveToBrowser();
                UI.closeDialog(templatesModal);
            }

            // Replace the canvas with a schema from Schema.normalizeSchema
            function loadSchema(schema) {
                clearCanvas();
                
                app.tables = schema.tables;
                app.relationships = schema.relationships;
                app.nextTableId = Object.keys(app.tables).length + 1;
                app.nextRelationshipId = app.relationships.length + 1;
                
                canvasView.keepOnCanvas(app.tables);
                Object.keys(app.tables).forEach(renderTable);
                renderTableList();
                
                // Files without positions put every table in the same place
                const spots = new Set(Object.values(app.tables).map(table => `${table.x},${table.y}`));
                if (spots.size === 1 && Object.keys(app.tables).length > 1) canvasView.arrange();
            }

            // Clear canvas
            function clearCanvas() {
                // Remove table elements
                Object.keys(app.tables).forEach(tableId => {
                    const tableEl = document.getElementById(tableId);
                    if (tableEl) tableEl.remove();
                });
                
                // Reset state
                app.tables = {};
                app.relationships = [];
                canvasView.reset();
                
                renderTableList();
            }

            // Initialize the application
            function init() {
                // Set up event listeners
                newTableBtn.addEventListener('click', openCreateTableModal);
                document.getElementById('welcome-new-table').addEventListener('click', openCreateTableModal);
                document.getElementById('welcome-import-file').addEventListener('click', ImportDialog.open);
                document.getElementById('welcome-import-schema').addEventListener('click', () => importBtn.click());
                tableSearch.addEventListener('input', renderTableList);
                importFileBtn.addEventListener('click', ImportDialog.open);
                exportBtn.addEventListener('click', ExportScreen.open);
                importBtn.addEventListener('click', () => {
                    importData.value = '';
                    const isEmpty = Object.keys(app.tables).length === 0;
                    aiIncludeSchemaRow.style.display = isEmpty ? 'none' : 'flex';
                    importSchemaFile.value = '';
                    UI.openDialog(importModal);
                });
                clearBtn.addEventListener('click', () => {
                    if (confirm('Are you sure you want to clear the canvas? This will delete all tables and relationships.')) {
                        projects.backUpCanvas('Before clear');
                        clearCanvas();
                        saveToBrowser();
                    }
                });
                
                undoBtn.addEventListener('click', () => showHistoryState(app.history.undo()));
                redoBtn.addEventListener('click', () => showHistoryState(app.history.redo()));
                
                // Templates modal
                renderTemplates();
                templatesBtn.addEventListener('click', () => { UI.openDialog(templatesModal); });
                document.getElementById('welcome-templates').addEventListener('click', () => templatesBtn.click());
                templatesModalClose.addEventListener('click', () => { UI.closeDialog(templatesModal); });
                templatesModalCancel.addEventListener('click', () => { UI.closeDialog(templatesModal); });
                aiCopyPrompt.addEventListener('click', copyAiPrompt);
                
                // Table modal
                tableModalSave.addEventListener('click', saveTable);
                tableModalCancel.addEventListener('click', () => { UI.closeDialog(tableModal); });
                tableModalClose.addEventListener('click', () => { UI.closeDialog(tableModal); });
                
                // Column modal
                columnModalSave.addEventListener('click', saveColumn);
                columnModalSaveAnother.addEventListener('click', () => {
                    if (saveColumn()) openAddColumnModal(app.editingTable);
                });
                columnModalDelete.addEventListener('click', () => {
                    if (confirmDeleteColumn(app.editingTable, app.editingColumn)) UI.closeDialog(columnModal);
                });
                editing.saveOnEnter(tableModal, tableModalSave);
                editing.saveOnEnter(columnModal, columnModalSave);
                columnModalCancel.addEventListener('click', () => { UI.closeDialog(columnModal); });
                columnModalClose.addEventListener('click', () => { UI.closeDialog(columnModal); });
                
                columnTypeSelect.addEventListener('change', () => {
                    app.typeChosen = true;
                });
                
                columnForeignKey.addEventListener('change', () => {
                    foreignKeyOptions.style.display = columnForeignKey.checked ? 'block' : 'none';
                    matchReferencedType();
                });
                
                referencesTable.addEventListener('change', () => {
                    updateReferencesColumnDropdown();
                    matchReferencedType();
                });
                referencesColumn.addEventListener('change', matchReferencedType);
                
                // Import File modal
                ImportDialog.init({ getTables: () => Object.values(app.tables), addTables: addImportedTables });
                
                ColumnSettings.init();
                ExportScreen.init(app, projects);
                
                // Import modal
                importModalClose.addEventListener('click', () => { UI.closeDialog(importModal); });
                importModalCancel.addEventListener('click', () => { UI.closeDialog(importModal); });
                importModalImport.addEventListener('click', importSchema);
                importSchemaFile.addEventListener('change', () => readSchemaFile(importSchemaFile.files[0]));
                // Anywhere in the dialog, so a near miss doesn't open the file in the browser instead
                importModal.addEventListener('dragover', event => event.preventDefault());
                importModal.addEventListener('drop', event => {
                    event.preventDefault();
                    readSchemaFile(event.dataTransfer.files[0]);
                });
                
                // Zoom controls
                zoomInBtn.addEventListener('click', () => setZoom(app.zoomLevel + 0.1));
                zoomOutBtn.addEventListener('click', () => setZoom(app.zoomLevel - 0.1));
                zoomLevelEl.addEventListener('click', () => setZoom(1));
                fitAllBtn.addEventListener('click', canvasView.fitAll);
                arrangeBtn.addEventListener('click', () => {
                    if (Object.keys(app.tables).length > 0 &&
                        confirm('Arrange all tables automatically? You can undo this.')) {
                        canvasView.arrange();
                        canvasView.fitAll();
                        saveToBrowser();
                    }
                });
                
                // Keyboard shortcuts
                document.addEventListener('keydown', handleMoveKeys);
                document.addEventListener('keydown', (event) => {
                    // Leave the keys alone while a dialog is open or text is being edited
                    const dialogOpen = UI.isDialogOpen();
                    const isEditing = event.target.closest('input, textarea, select');
                    
                    // Undo with Ctrl+Z, redo with Ctrl+Shift+Z or Ctrl+Y. Macs use Cmd.
                    const key = event.key.toLowerCase();
                    const isRedo = key === 'y' || (key === 'z' && event.shiftKey);
                    if ((event.ctrlKey || event.metaKey) && (isRedo || key === 'z') && !dialogOpen && !isEditing) {
                        event.preventDefault();
                        // Wait for a drag to end, because undo replaces the table or column being dragged
                        if (!canvasView.isBusy() && !editing.isBusy()) {
                            showHistoryState(isRedo ? app.history.redo() : app.history.undo());
                        }
                    }
                    
                    // Delete selected items
                    if (event.key === 'Delete' || event.key === 'Backspace') {
                        if (dialogOpen || isEditing || canvasView.isBusy()) return;
                        if (app.selectedTables.size > 0) confirmDeleteTables([...app.selectedTables]);
                        else if (app.selectedRelationship) confirmDeleteRelationship(app.selectedRelationship);
                    }
                });
            }

            // Initialize the app
            init();
            renderTableList();
            projects.start();
            resetHistory();
            canvasView.restoreView();
        });
