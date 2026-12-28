document.addEventListener('DOMContentLoaded', function() {
            const DEFAULT_COLOR = '#3498db';

            // Main application state
            const app = {
                tables: {},
                relationships: [],
                nextTableId: 1,
                nextRelationshipId: 1,
                selectedTable: null,
                selectedRelationship: null,
                editingTable: null,
                editingColumn: null,
                // Whether the type in the column dialog was picked by hand
                typeChosen: false,
                isDragging: false,
                dragOffsetX: 0,
                dragOffsetY: 0,
                zoomLevel: 1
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
            const zoomInBtn = document.getElementById('zoom-in');
            const zoomOutBtn = document.getElementById('zoom-out');
            const zoomLevelEl = document.getElementById('zoom-level');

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
            const importSchemaFile = document.getElementById('import-schema-file');

            // Make text safe to insert into HTML
            function escapeHtml(value) {
                return String(value).replace(/[&<>"']/g, char => ({
                    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
                })[char]);
            }

            // Keeps the schema in this browser. See projects.js.
            const projects = Projects.create({
                getSchema: () => ({ tables: app.tables, relationships: app.relationships }),
                parseImport: ProjectFile.parse,
                loadSchema,
                isBusy: () => app.isDragging || UI.isDialogOpen() || editing.isBusy()
            });

            // Renaming in place, reordering, the right-click menu and shortcuts. See editing.js.
            const editing = Editing.create({
                app,
                canvas,
                container: canvasContainer,
                tableList,
                typeSelect: columnTypeSelect,
                isDialogOpen: UI.isDialogOpen,
                actions: {
                    renderTable,
                    selectTable,
                    newTable: openCreateTableModal,
                    openTable: openEditTableModal,
                    renameTable,
                    duplicateTable,
                    deleteTable: confirmDeleteTable,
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
                projects.save();
            }

            // Generate unique IDs
            function generateTableId() {
                return `table_${app.nextTableId++}`;
            }

            function generateRelationshipId() {
                return `relationship_${app.nextRelationshipId++}`;
            }

            // Create a new table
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
                saveToBrowser();
                
                return id;
            }

            // Delete a table
            function deleteTable(tableId) {
                // Remove all relationships connected to this table
                app.relationships = app.relationships.filter(rel => {
                    if (rel.sourceTable === tableId || rel.targetTable === tableId) {
                        const lineEl = document.getElementById(`relationship-${rel.id}`);
                        if (lineEl) lineEl.remove();
                        return false;
                    }
                    return true;
                });
                
                // Remove table element from DOM
                const tableEl = document.getElementById(tableId);
                if (tableEl) tableEl.remove();
                
                // Remove from tables object
                delete app.tables[tableId];
                if (app.selectedTable === tableId) app.selectedTable = null;
                
                // Columns that referenced this table are no longer foreign keys
                clearReferences(ref => ref.table === tableId);
                
                // Update table list
                renderTableList();
                saveToBrowser();
            }

            // Ask first, and say which foreign keys go with the table
            function confirmDeleteTable(tableId) {
                const links = LinkRules.linksTo(app.tables, tableId).filter(link => link.tableId !== tableId);
                if (confirm(`Are you sure you want to delete the table "${app.tables[tableId].name}"?${describeLostLinks(links)}`)) {
                    deleteTable(tableId);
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
                            const lineEl = document.getElementById(`relationship-${rel.id}`);
                            if (lineEl) lineEl.remove();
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
                        const lineEl = document.getElementById(`relationship-${rel.id}`);
                        if (lineEl) lineEl.remove();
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
                app.selectedRelationship = null;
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
                        confirm(`"${label}" is ${column.type} but it links to "${targetLabel}", which is ${targetColumn.type}. Linked columns need the same type. Change "${label}" to ${Schema.displayType(targetColumn)}?`)) {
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
                
                renderRelationship(id);
                return id;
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
                    tableEl.addEventListener('focus', () => selectTable(tableId));
                    canvas.appendChild(tableEl);
                    
                    // Make the table draggable
                    tableEl.addEventListener('mousedown', handleTableDragStart);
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
                deleteTableBtn.addEventListener('click', () => confirmDeleteTable(tableId));
                
                addColumnBtn.addEventListener('click', () => openAddColumnModal(tableId));
                
                columnItems.forEach(item => {
                    item.addEventListener('click', () => {
                        const tableId = item.getAttribute('data-table-id');
                        const columnIndex = parseInt(item.getAttribute('data-column-index'));
                        openEditColumnModal(tableId, columnIndex);
                    });
                });
                
                // Update any relationships connected to this table
                app.relationships.forEach(rel => {
                    if (rel.sourceTable === tableId || rel.targetTable === tableId) {
                        renderRelationship(rel.id);
                    }
                });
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
                        selectTable(table.id);
                    });
                    
                    const editBtn = li.querySelector('.edit-table-btn');
                    const deleteBtn = li.querySelector('.delete-table-btn');
                    
                    editBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        openEditTableModal(table.id);
                    });
                    
                    deleteBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        confirmDeleteTable(table.id);
                    });
                    
                    tableList.appendChild(li);
                });
                
                if (focused) {
                    tableList.querySelector(`.${focused.classList[0]}[data-id="${focused.dataset.id}"]`)?.focus();
                }
            }

            // Render a relationship line
            function renderRelationship(relationshipId) {
                const relationship = app.relationships.find(r => r.id === relationshipId);
                if (!relationship) return;
                
                const sourceTable = app.tables[relationship.sourceTable];
                const targetTable = app.tables[relationship.targetTable];
                
                if (!sourceTable || !targetTable) return;
                
                let relationshipEl = document.getElementById(`relationship-${relationshipId}`);
                
                if (!relationshipEl) {
                    relationshipEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
                    relationshipEl.id = `relationship-${relationshipId}`;
                    // className is read-only on SVG elements
                    relationshipEl.setAttribute('class', 'relationship-line');
                    relationshipEl.setAttribute('data-id', relationshipId);
                    canvas.appendChild(relationshipEl);
                    
                    relationshipEl.addEventListener('click', () => {
                        selectRelationship(relationshipId);
                    });
                }
                
                // Calculate connector positions
                const sourceEl = document.getElementById(relationship.sourceTable);
                const targetEl = document.getElementById(relationship.targetTable);
                
                if (!sourceEl || !targetEl) return;
                
                // offsetWidth and offsetHeight ignore the zoom level, like the table coordinates
                const sourceX = sourceTable.x + sourceEl.offsetWidth;
                const sourceY = sourceTable.y + sourceEl.offsetHeight / 2;
                const targetX = targetTable.x;
                const targetY = targetTable.y + targetEl.offsetHeight / 2;
                
                // Calculate path
                const midX = (sourceX + targetX) / 2;
                
                // Create SVG content
                relationshipEl.setAttribute('width', canvas.clientWidth);
                relationshipEl.setAttribute('height', canvas.clientHeight);
                
                relationshipEl.innerHTML = `
                    <path d="M ${sourceX} ${sourceY} 
                             C ${midX} ${sourceY}, ${midX} ${targetY}, ${targetX} ${targetY}"
                          stroke-dasharray="${relationship.sourceColumn.includes('id') ? 'none' : '4,4'}" />
                    <polygon class="relationship-line-endpoint" 
                             points="${targetX},${targetY} ${targetX-10},${targetY-5} ${targetX-10},${targetY+5}" />
                `;
                
                if (app.selectedRelationship === relationshipId) {
                    relationshipEl.classList.add('selected');
                } else {
                    relationshipEl.classList.remove('selected');
                }
            }

            // Select a table
            function selectTable(tableId) {
                // Deselect previous selections
                if (app.selectedTable) {
                    const prevTableEl = document.getElementById(app.selectedTable);
                    if (prevTableEl) {
                        prevTableEl.classList.remove('selected');
                    }
                }
                
                if (app.selectedRelationship) {
                    const prevRelEl = document.getElementById(`relationship-${app.selectedRelationship}`);
                    if (prevRelEl) {
                        prevRelEl.classList.remove('selected');
                    }
                    app.selectedRelationship = null;
                }
                
                // Select new table
                app.selectedTable = tableId;
                const tableEl = document.getElementById(tableId);
                if (tableEl) {
                    tableEl.classList.add('selected');
                }
                
                renderTableList();
            }

            // Select a relationship
            function selectRelationship(relationshipId) {
                // Deselect previous selections
                if (app.selectedTable) {
                    const prevTableEl = document.getElementById(app.selectedTable);
                    if (prevTableEl) {
                        prevTableEl.classList.remove('selected');
                    }
                    app.selectedTable = null;
                }
                
                if (app.selectedRelationship) {
                    const prevRelEl = document.getElementById(`relationship-${app.selectedRelationship}`);
                    if (prevRelEl) {
                        prevRelEl.classList.remove('selected');
                    }
                }
                
                // Select new relationship
                app.selectedRelationship = relationshipId;
                const relEl = document.getElementById(`relationship-${relationshipId}`);
                if (relEl) {
                    relEl.classList.add('selected');
                }
                
                renderTableList();
            }

            // Handle starting table drag
            function handleTableDragStart(event) {
                if (event.target.closest('.table-card-header')) {
                    const tableId = event.currentTarget.id;
                    selectTable(tableId);
                    
                    app.isDragging = true;
                    const tableEl = document.getElementById(tableId);
                    const rect = tableEl.getBoundingClientRect();
                    
                    app.dragOffsetX = event.clientX - rect.left;
                    app.dragOffsetY = event.clientY - rect.top;
                    
                    event.preventDefault();
                }
            }

            // Handle table dragging
            function handleTableDrag(event) {
                if (app.isDragging && app.selectedTable) {
                    const containerRect = canvasContainer.getBoundingClientRect();
                    const x = (event.clientX - containerRect.left - app.dragOffsetX + canvasContainer.scrollLeft) / app.zoomLevel;
                    const y = (event.clientY - containerRect.top - app.dragOffsetY + canvasContainer.scrollTop) / app.zoomLevel;
                    
                    app.tables[app.selectedTable].x = x;
                    app.tables[app.selectedTable].y = y;
                    
                    const tableEl = document.getElementById(app.selectedTable);
                    tableEl.style.left = `${x}px`;
                    tableEl.style.top = `${y}px`;
                    
                    // Update relationships
                    app.relationships.forEach(rel => {
                        if (rel.sourceTable === app.selectedTable || rel.targetTable === app.selectedTable) {
                            renderRelationship(rel.id);
                        }
                    });
                }
            }

            // Handle end of table drag
            function handleTableDragEnd() {
                if (app.isDragging) {
                    app.isDragging = false;
                    saveToBrowser();
                }
            }

            // Move the selected table with the arrow keys
            function handleMoveKeys(event) {
                const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
                const direction = directions[event.key];
                const tableEl = document.getElementById(app.selectedTable);
                const onTable = event.target === document.body || event.target === tableEl;
                if (!direction || !tableEl || !onTable || UI.isDialogOpen()) return;
                
                event.preventDefault();
                const step = event.shiftKey ? 100 : 20;
                const table = app.tables[app.selectedTable];
                table.x = Math.max(0, table.x + direction[0] * step);
                table.y = Math.max(0, table.y + direction[1] * step);
                tableEl.style.left = `${table.x}px`;
                tableEl.style.top = `${table.y}px`;
                tableEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                
                app.relationships.forEach(rel => {
                    if (rel.sourceTable === table.id || rel.targetTable === table.id) {
                        renderRelationship(rel.id);
                    }
                });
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
                document.getElementById(ids[0]).scrollIntoView({ block: 'nearest', inline: 'nearest' });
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

            // Replace the canvas with a schema from Schema.normalizeSchema
            function loadSchema(schema) {
                clearCanvas();
                
                app.tables = schema.tables;
                app.relationships = schema.relationships;
                app.nextTableId = Object.keys(app.tables).length + 1;
                app.nextRelationshipId = app.relationships.length + 1;
                
                // Rendering a table also draws the relationships whose tables are both on the canvas
                Object.keys(app.tables).forEach(renderTable);
                renderTableList();
            }

            // Clear canvas
            function clearCanvas() {
                // Remove table elements
                Object.keys(app.tables).forEach(tableId => {
                    const tableEl = document.getElementById(tableId);
                    if (tableEl) tableEl.remove();
                });
                
                // Remove relationship elements
                app.relationships.forEach(rel => {
                    const lineEl = document.getElementById(`relationship-${rel.id}`);
                    if (lineEl) lineEl.remove();
                });
                
                // Reset state
                app.tables = {};
                app.relationships = [];
                app.selectedTable = null;
                app.selectedRelationship = null;
                
                renderTableList();
            }

            // Set zoom level
            function setZoom(level) {
                app.zoomLevel = Math.max(0.1, Math.min(2, level));
                canvas.style.transform = `scale(${app.zoomLevel})`;
                canvas.style.transformOrigin = 'top left';
                ProjectStore.writeZoom(app.zoomLevel);
                zoomLevelEl.textContent = `${Math.round(app.zoomLevel * 100)}%`;
                
                // Update relationship lines after zoom
                app.relationships.forEach(rel => {
                    renderRelationship(rel.id);
                });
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
                
                // Canvas events
                document.addEventListener('mousemove', handleTableDrag);
                document.addEventListener('mouseup', handleTableDragEnd);
                
                canvasContainer.addEventListener('click', (event) => {
                    if (event.target === canvas || event.target === canvasContainer) {
                        if (app.selectedTable) {
                            const tableEl = document.getElementById(app.selectedTable);
                            if (tableEl) {
                                tableEl.classList.remove('selected');
                            }
                            app.selectedTable = null;
                        }
                        
                        if (app.selectedRelationship) {
                            const relEl = document.getElementById(`relationship-${app.selectedRelationship}`);
                            if (relEl) {
                                relEl.classList.remove('selected');
                            }
                            app.selectedRelationship = null;
                        }
                        
                        renderTableList();
                    }
                });
                
                // Zoom controls
                zoomInBtn.addEventListener('click', () => setZoom(app.zoomLevel + 0.1));
                zoomOutBtn.addEventListener('click', () => setZoom(app.zoomLevel - 0.1));
                
                // Keyboard shortcuts
                document.addEventListener('keydown', handleMoveKeys);
                document.addEventListener('keydown', (event) => {
                    // Delete selected items
                    if (event.key === 'Delete' || event.key === 'Backspace') {
                        // Leave the key alone while a dialog is open or text is being edited
                        const isEditing = event.target.closest('input, textarea, select');
                        
                        if (UI.isDialogOpen() || isEditing) return;
                        if (app.selectedTable) confirmDeleteTable(app.selectedTable);
                        else if (app.selectedRelationship) confirmDeleteRelationship(app.selectedRelationship);
                    }
                });
            }

            // Initialize the app
            init();
            renderTableList();
            setZoom(ProjectStore.readZoom());
            projects.start();
        });
