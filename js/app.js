document.addEventListener('DOMContentLoaded', function() {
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
                zoomLevel: 1,
                fileImport: {
                    file: null,
                    data: null,
                    headers: [],
                    preview: [],
                    columnTypes: {},
                    columnSettings: []
                }
            };

            // DOM Elements
            const canvas = document.getElementById('canvas');
            const canvasContainer = document.getElementById('canvas-container');
            const tableList = document.getElementById('table-list');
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
            const columnLength = document.getElementById('column-length');
            const columnLengthRow = document.getElementById('column-length-row');
            const columnPrimaryKey = document.getElementById('column-primary-key');
            const columnNotNull = document.getElementById('column-not-null');
            const columnForeignKey = document.getElementById('column-foreign-key');
            const foreignKeyOptions = document.getElementById('foreign-key-options');
            const referencesTable = document.getElementById('references-table');
            const referencesColumn = document.getElementById('references-column');

            // Import File Modal
            const importFileModal = document.getElementById('import-file-modal');
            const importFileModalClose = document.getElementById('import-file-modal-close');
            const importFileModalCancel = document.getElementById('import-file-modal-cancel');
            const importFileModalCreate = document.getElementById('import-file-modal-create');
            const importFileInput = document.getElementById('import-file');
            const fileName = document.getElementById('file-name');
            const importProgress = document.getElementById('import-progress');
            const fileProgressBar = document.getElementById('file-progress-bar');
            const dataPreviewContainer = document.getElementById('data-preview-container');
            const dataPreview = document.getElementById('data-preview');
            const tableNameFromFile = document.getElementById('table-name-from-file');
            const columnSettings = document.getElementById('column-settings');
            const importFileColorOptions = document.querySelectorAll('#import-file-modal .color-option');

            const exportModal = document.getElementById('export-modal');
            const exportModalClose = document.getElementById('export-modal-close');
            const exportModalCloseBtn = document.getElementById('export-modal-close-btn');
            const exportFormat = document.getElementById('export-format');
            const exportOutput = document.getElementById('export-output');
            const exportCopy = document.getElementById('export-copy');
            const exportDownload = document.getElementById('export-download');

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

            const isDialogOpen = () => [...document.querySelectorAll('.modal-backdrop')]
                .some(modal => modal.style.display !== 'none');

            // Keeps the schema in this browser. See projects.js.
            const projects = Projects.create({
                getSchema: () => ({ tables: app.tables, relationships: app.relationships }),
                parseImport: ProjectFile.parse,
                loadSchema,
                isBusy: () => app.isDragging || isDialogOpen() || editing.isBusy()
            });

            // Renaming in place, reordering, the right-click menu and shortcuts. See editing.js.
            const editing = Editing.create({
                app,
                canvas,
                container: canvasContainer,
                tableList,
                typeSelect: columnTypeSelect,
                isDialogOpen,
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
            function createTable(name, x, y, color = '#3498db', columns = []) {
                const id = generateTableId();
                
                app.tables[id] = {
                    id,
                    name,
                    x,
                    y,
                    color,
                    columns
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
                    alert('Please enter a table name.');
                    return false;
                }
                const isTaken = Object.values(app.tables).some(table =>
                    table.id !== tableId && table.name.toLowerCase() === name.toLowerCase());
                if (isTaken) {
                    alert(`There is already a table named "${name}".`);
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
                const { columns, ...settings } = structuredClone(table);
                const copyId = createTable(name, table.x + 40, table.y + 40, table.color, columns);
                // Keep settings that createTable doesn't know
                app.tables[copyId] = { ...settings, ...app.tables[copyId] };
                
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
                
                columns.splice(columnIndex + 1, 0, copy);
                if (copy.references) {
                    createRelationship(tableId, copy.name, copy.references.table, copy.references.column);
                }
                renderTable(tableId);
                saveToBrowser();
            }

            // Turn a foreign key back into a plain column
            function deleteRelationship(relationshipId) {
                const rel = app.relationships.find(r => r.id === relationshipId);
                const { columns } = app.tables[rel.sourceTable];
                const index = columns.findIndex(column => column.name === rel.sourceColumn);
                app.selectedRelationship = null;
                updateColumn(rel.sourceTable, index, { ...columns[index], isForeignKey: false, references: null });
            }

            function confirmDeleteRelationship(relationshipId) {
                const rel = app.relationships.find(r => r.id === relationshipId);
                const source = `${app.tables[rel.sourceTable].name}.${rel.sourceColumn}`;
                const target = `${app.tables[rel.targetTable].name}.${rel.targetColumn}`;
                if (confirm(`Remove the link from "${source}" to "${target}"? The columns stay.`)) {
                    deleteRelationship(relationshipId);
                }
            }

            // A copy of the column with another type, at that type's default size
            function withType(column, type) {
                const size = type === 'varchar' ? { length: Schema.DEFAULT_VARCHAR_LENGTH } : {};
                return LinkRules.withTypeOf(column, { type, ...size });
            }

            // Add a column, or change the one at `columnIndex`, after checking its name and the
            // foreign keys it affects. Returns false when nothing was changed.
            function changeColumn(tableId, columnIndex, column) {
                const table = app.tables[tableId];
                const oldColumn = columnIndex === null ? null : table.columns[columnIndex];
                
                if (!column.name) {
                    alert('Please enter a column name.');
                    return false;
                }
                if (Schema.hasColumn(table.columns, column.name, columnIndex === null ? -1 : columnIndex)) {
                    alert(`This table already has a column named "${column.name}".`);
                    return false;
                }
                
                const label = `${table.name}.${column.name}`;
                if (column.references) {
                    const target = app.tables[column.references.table];
                    const targetColumn = target.columns.find(other => other.name === column.references.column);
                    const targetLabel = `${target.name}.${targetColumn.name}`;
                    const isNewLink = !oldColumn || !oldColumn.references ||
                        oldColumn.references.table !== target.id || oldColumn.references.column !== targetColumn.name;
                    
                    if (isNewLink && !LinkRules.isKey(target, targetColumn.name) &&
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
                    canvas.appendChild(tableEl);
                    
                    // Make the table draggable
                    tableEl.addEventListener('mousedown', handleTableDragStart);
                }
                
                tableEl.style.left = `${table.x}px`;
                tableEl.style.top = `${table.y}px`;
                
                // Generate HTML content
                tableEl.innerHTML = `
                    <div class="table-card-header" style="background-color: ${table.color};">
                        <span>${escapeHtml(table.name)}</span>
                        <div class="table-list-item-actions">
                            <button class="edit-table-btn" data-id="${tableId}" title="Edit table">✏️</button>
                            <button class="delete-table-btn" data-id="${tableId}" title="Delete table">🗑️</button>
                        </div>
                    </div>
                    <div class="table-card-body">
                        <ul class="column-list">
                            ${table.columns.map((column, index) => `
                                <li class="column-item" data-table-id="${tableId}" data-column-index="${index}">
                                    <span class="column-name">${escapeHtml(column.name)}</span>
                                    <span class="column-type">${escapeHtml(Schema.displayType(column))}</span>
                                    ${column.isPrimaryKey ? '<span class="column-icon primary-key" title="Primary Key">🔑</span>' : ''}
                                    ${column.isForeignKey ? '<span class="column-icon foreign-key" title="Foreign Key">🔗</span>' : ''}
                                    ${column.isNotNull ? '<span class="column-icon not-null" title="Not Null">*</span>' : ''}
                                    <button type="button" class="column-grip" tabindex="-1" aria-hidden="true" title="Drag to reorder">⠿</button>
                                    <button type="button" class="column-menu-btn" aria-haspopup="menu" aria-label="Actions for column ${escapeHtml(column.name)}" title="More actions">⋮</button>
                                </li>
                            `).join('')}
                        </ul>
                    </div>
                    <div class="table-card-footer">
                        <button class="btn btn-success add-column-btn" data-id="${tableId}">Add Column</button>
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
                tableList.innerHTML = '';
                
                Object.values(app.tables).forEach(table => {
                    const li = document.createElement('li');
                    li.className = 'table-list-item';
                    if (app.selectedTable === table.id) {
                        li.classList.add('active');
                    }
                    
                    li.innerHTML = `
                        <span>${escapeHtml(table.name)}</span>
                        <div class="table-list-item-actions">
                            <button class="edit-table-btn" data-id="${table.id}" title="Edit table">✏️</button>
                            <button class="delete-table-btn" data-id="${table.id}" title="Delete table">🗑️</button>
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

            // Open modal to create a new table
            function openCreateTableModal() {
                app.editingTable = null;
                tableModalTitle.textContent = 'Create New Table';
                tableModalSave.textContent = 'Create Table';
                tableNameInput.value = '';
                
                // Select first color
                colorOptions.forEach(option => {
                    if (option.classList.contains('color-1')) {
                        option.classList.add('selected');
                    } else {
                        option.classList.remove('selected');
                    }
                });
                
                tableModal.style.display = 'flex';
                tableNameInput.focus();
            }

            // Open modal to edit a table
            function openEditTableModal(tableId) {
                const table = app.tables[tableId];
                app.editingTable = tableId;
                
                tableModalTitle.textContent = 'Edit Table';
                tableModalSave.textContent = 'Update Table';
                tableNameInput.value = table.name;
                
                // Select correct color
                colorOptions.forEach(option => {
                    const color = option.getAttribute('data-color');
                    if (color === table.color) {
                        option.classList.add('selected');
                    } else {
                        option.classList.remove('selected');
                    }
                });
                
                tableModal.style.display = 'flex';
                tableNameInput.focus();
            }

            // Only varchar columns have a length
            function updateLengthVisibility() {
                columnLengthRow.style.display = columnTypeSelect.value === 'varchar' ? 'block' : 'none';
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
                columnLength.value = column.length || Schema.DEFAULT_VARCHAR_LENGTH;
                updateLengthVisibility();
            }

            // Open modal to add a column
            function openAddColumnModal(tableId) {
                app.editingTable = tableId;
                app.editingColumn = null;
                
                columnModalTitle.textContent = 'Add New Column';
                columnModalSave.textContent = 'Add Column';
                columnNameInput.value = '';
                setColumnType('int');
                app.typeChosen = false;
                columnModalSaveAnother.style.display = '';
                columnModalDelete.style.display = 'none';
                columnLength.value = Schema.DEFAULT_VARCHAR_LENGTH;
                updateLengthVisibility();
                columnPrimaryKey.checked = false;
                columnNotNull.checked = false;
                columnForeignKey.checked = false;
                foreignKeyOptions.style.display = 'none';
                
                fillReferencesTables(tableId);
                
                // Handle references table change
                updateReferencesColumnDropdown();
                
                columnModal.style.display = 'flex';
                columnNameInput.focus();
            }

            // Open modal to edit a column
            function openEditColumnModal(tableId, columnIndex) {
                const table = app.tables[tableId];
                const column = table.columns[columnIndex];
                
                app.editingTable = tableId;
                app.editingColumn = columnIndex;
                
                columnModalTitle.textContent = 'Edit Column';
                columnModalSave.textContent = 'Update Column';
                columnNameInput.value = column.name;
                setColumnType(column.type);
                columnModalSaveAnother.style.display = 'none';
                columnModalDelete.style.display = '';
                columnLength.value = column.length || Schema.DEFAULT_VARCHAR_LENGTH;
                updateLengthVisibility();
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
                
                columnModal.style.display = 'flex';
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
            }

            // Save a table
            function saveTable() {
                const name = tableNameInput.value.trim();
                
                if (!name) {
                    alert('Please enter a table name.');
                    return;
                }
                
                // Get selected color. An imported color isn't among the options, so nothing is selected.
                let selectedColor = app.editingTable ? app.tables[app.editingTable].color : '#3498db';
                colorOptions.forEach(option => {
                    if (option.classList.contains('selected')) {
                        selectedColor = option.getAttribute('data-color');
                    }
                });
                
                if (app.editingTable) {
                    // Update existing table
                    app.tables[app.editingTable].name = name;
                    app.tables[app.editingTable].color = selectedColor;
                    renderTable(app.editingTable);
                    renderTableList();
                    saveToBrowser();
                } else {
                    // Create new table
                    createTable(name, 50, 50, selectedColor);
                }
                
                tableModal.style.display = 'none';
            }

            // Save a column. Returns false when it still needs a change.
            function saveColumn() {
                const name = columnNameInput.value.trim();
                const type = columnTypeSelect.value;
                const isPrimaryKey = columnPrimaryKey.checked;
                const isNotNull = columnNotNull.checked;
                const isForeignKey = columnForeignKey.checked;
                
                const length = Number(columnLength.value);
                if (type === 'varchar' && !Schema.isValidLength(length)) {
                    alert(`Please enter a length from 1 to ${Schema.MAX_VARCHAR_LENGTH}.`);
                    return false;
                }
                
                let references = null;
                
                if (isForeignKey) {
                    if (!referencesTable.value || !referencesColumn.value) {
                        alert('Please select a reference table and column.');
                        return false;
                    }
                    
                    references = {
                        table: referencesTable.value,
                        column: referencesColumn.value
                    };
                }
                
                // Start from the old column, to keep settings this form doesn't show
                const oldColumn = app.editingColumn === null ? null : app.tables[app.editingTable].columns[app.editingColumn];
                const base = !oldColumn || oldColumn.type === type ? oldColumn : LinkRules.withTypeOf(oldColumn, { type });
                const column = {
                    ...base,
                    name,
                    type,
                    isPrimaryKey,
                    isNotNull,
                    isForeignKey,
                    references
                };
                
                if (type === 'varchar') {
                    column.length = length;
                }
                
                if (!changeColumn(app.editingTable, app.editingColumn, column)) return false;
                
                columnModal.style.display = 'none';
                return true;
            }

            // Open import file modal
            function openImportFileModal() {
                // Reset state
                app.fileImport = {
                    file: null,
                    data: null,
                    headers: [],
                    preview: [],
                    columnTypes: {},
                    columnSettings: []
                };
                
                // Reset UI
                importFileInput.value = '';
                fileName.textContent = '';
                importProgress.style.display = 'none';
                dataPreviewContainer.style.display = 'none';
                dataPreview.innerHTML = '';
                tableNameFromFile.value = '';
                columnSettings.innerHTML = '';
                importFileModalCreate.disabled = true;
                
                // Select first color
                importFileColorOptions.forEach(option => {
                    if (option.classList.contains('color-1')) {
                        option.classList.add('selected');
                    } else {
                        option.classList.remove('selected');
                    }
                });
                
                importFileModal.style.display = 'flex';
            }

            // Handle file selection
            function handleFileSelect(event) {
                const file = event.target.files[0];
                if (!file) return;
                
                app.fileImport.file = file;
                fileName.textContent = file.name;
                
                // Auto-fill table name from filename
                const nameWithoutExtension = file.name.replace(/\.[^/.]+$/, "");
                tableNameFromFile.value = nameWithoutExtension.toLowerCase().replace(/[^a-z0-9_]/g, '_');
                
                // Show progress
                importProgress.style.display = 'block';
                fileProgressBar.style.width = '0%';
                
                // Process the file
                processFile(file);
            }

            // Process uploaded file
            function processFile(file) {
                // Check file type
                const fileType = file.name.toLowerCase().endsWith('.csv') ? 'csv' : 'excel';
                
                if (fileType === 'csv') {
                    // Parse CSV
                    Papa.parse(file, {
                        header: true,
                        dynamicTyping: true,
                        skipEmptyLines: true,
                        complete: handleParsedData,
                        // No step callback: with one, Papa doesn't pass the rows to complete
                        error: handleParseError
                    });
                } else {
                    // Parse Excel
                    const reader = new FileReader();
                    
                    reader.onprogress = function(event) {
                        if (event.lengthComputable) {
                            const progress = Math.round((event.loaded / event.total) * 100);
                            fileProgressBar.style.width = `${progress}%`;
                        }
                    };
                    
                    reader.onload = function(e) {
                        try {
                            const data = new Uint8Array(e.target.result);
                            const workbook = XLSX.read(data, { type: 'array', cellDates: true });
                            
                            // Get first sheet
                            const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
                            
                            // Convert to JSON
                            const jsonData = XLSX.utils.sheet_to_json(firstSheet, { header: 1 });
                            
                            // Process data
                            if (jsonData.length > 0) {
                                const headers = jsonData[0];
                                const rows = jsonData.slice(1);
                                
                                // Format data for the handler
                                const formattedData = {
                                    data: rows.map(row => {
                                        const obj = {};
                                        headers.forEach((header, i) => {
                                            obj[header] = row[i];
                                        });
                                        return obj;
                                    }),
                                    meta: { fields: headers }
                                };
                                
                                handleParsedData(formattedData);
                            } else {
                                handleParseError({ message: 'Empty file or no data found' });
                            }
                        } catch (error) {
                            handleParseError(error);
                        }
                    };
                    
                    reader.onerror = function() {
                        handleParseError({ message: 'Error reading file' });
                    };
                    
                    reader.readAsArrayBuffer(file);
                }
            }

            // Handle parsed data
            function handleParsedData(results) {
                // Store data
                app.fileImport.data = results.data;
                app.fileImport.headers = results.meta.fields || [];
                
                // Get a preview of the data (up to 5 rows)
                app.fileImport.preview = results.data.slice(0, 5);
                
                // Determine column types
                inferColumnTypes();
                
                // Render preview
                renderDataPreview();
                
                // Hide progress
                importProgress.style.display = 'none';
                
                // Show preview container
                dataPreviewContainer.style.display = 'block';
                
                // Enable create button
                importFileModalCreate.disabled = false;
            }

            // Handle parse error
            function handleParseError(error) {
                console.error('Error parsing file:', error);
                alert(`Error parsing file: ${error.message}`);
                importProgress.style.display = 'none';
            }

            // Infer column types from data
            function inferColumnTypes() {
                const columnTypes = {};
                const headers = app.fileImport.headers;
                const data = app.fileImport.data;
                
                // Start again if another file was already chosen
                app.fileImport.columnSettings = [];
                
                headers.forEach(header => {
                    // Default to varchar
                    let inferredType = 'varchar';
                    let isId = false;
                    let hasNull = false;
                    
                    // Check if it's an ID column
                    if (header.toLowerCase() === 'id' || header.toLowerCase().endsWith('_id')) {
                        isId = true;
                    }
                    
                    // Sample data for type inference
                    const sampleSize = Math.min(data.length, 20);
                    const samples = [];
                    
                    for (let i = 0; i < sampleSize; i++) {
                        const value = data[i][header];
                        if (value !== undefined && value !== null) {
                            samples.push(value);
                        } else {
                            hasNull = true;
                        }
                    }
                    
                    // Check if all values are numbers
                    const allNumbers = samples.every(val => typeof val === 'number' || !isNaN(parseFloat(val)));
                    
                    // Check if all values are boolean
                    const allBooleans = samples.every(val => 
                        typeof val === 'boolean' || 
                        val === 0 || val === 1 || 
                        val === '0' || val === '1' || 
                        val === 'true' || val === 'false' || 
                        val === 'True' || val === 'False'
                    );
                    
                    // Check if all values look like dates
                    const dateRegex = /^\d{4}-\d{2}-\d{2}$|^\d{4}\/\d{2}\/\d{2}$|^\d{2}-\d{2}-\d{4}$|^\d{2}\/\d{2}\/\d{4}$/;
                    const allDates = samples.every(val => {
                        if (typeof val === 'string') {
                            return dateRegex.test(val) || !isNaN(Date.parse(val));
                        } else if (val instanceof Date) {
                            return true;
                        }
                        return false;
                    });
                    
                    // Check if all values are short enough for varchar
                    const allShortTexts = samples.every(val => 
                        typeof val !== 'string' || val.length <= 255
                    );
                    
                    // Infer type based on checks
                    if (isId) {
                        inferredType = 'int';
                    } else if (allBooleans) {
                        inferredType = 'boolean';
                    } else if (allDates) {
                        inferredType = 'date';
                    } else if (allNumbers) {
                        // Check if all integers
                        const allIntegers = samples.every(val => {
                            const num = parseFloat(val);
                            return num === Math.floor(num);
                        });
                        
                        inferredType = allIntegers ? 'int' : 'float';
                    } else if (!allShortTexts) {
                        inferredType = 'text';
                    }
                    
                    // Store inferred type
                    columnTypes[header] = inferredType;
                    
                    // Create column settings
                    app.fileImport.columnSettings.push({
                        original: header,
                        name: header.toLowerCase().replace(/[^a-z0-9_]/g, '_'),
                        type: inferredType,
                        isPrimaryKey: isId && header.toLowerCase() === 'id',
                        isNotNull: !hasNull,
                        include: true
                    });
                });
                
                app.fileImport.columnTypes = columnTypes;
            }

            // Render data preview
            function renderDataPreview() {
                const headers = app.fileImport.headers;
                const preview = app.fileImport.preview;
                
                // Create table header
                let tableHtml = '<thead><tr>';
                headers.forEach(header => {
                    tableHtml += `<th>${escapeHtml(header)}</th>`;
                });
                tableHtml += '</tr></thead>';
                
                // Create table body
                tableHtml += '<tbody>';
                preview.forEach(row => {
                    tableHtml += '<tr>';
                    headers.forEach(header => {
                        const value = row[header];
                        tableHtml += `<td>${value !== undefined && value !== null ? escapeHtml(value) : ''}</td>`;
                    });
                    tableHtml += '</tr>';
                });
                tableHtml += '</tbody>';
                
                dataPreview.innerHTML = tableHtml;
                
                // Render column settings
                renderColumnSettings();
            }

            // Render column settings
            function renderColumnSettings() {
                columnSettings.innerHTML = '';
                
                app.fileImport.columnSettings.forEach((column, index) => {
                    const columnSettingItem = document.createElement('div');
                    columnSettingItem.className = 'column-setting-item';
                    
                    columnSettingItem.innerHTML = `
                        <div class="form-check">
                            <input type="checkbox" id="include-column-${index}" ${column.include ? 'checked' : ''}>
                            <label for="include-column-${index}">Include</label>
                        </div>
                        <div class="column-name-input">
                            <input type="text" id="column-name-${index}" value="${escapeHtml(column.name)}" placeholder="Column name">
                        </div>
                        <div class="column-type-select">
                            <select id="column-type-${index}">
                                <option value="int" ${column.type === 'int' ? 'selected' : ''}>int</option>
                                <option value="varchar" ${column.type === 'varchar' ? 'selected' : ''}>varchar</option>
                                <option value="text" ${column.type === 'text' ? 'selected' : ''}>text</option>
                                <option value="boolean" ${column.type === 'boolean' ? 'selected' : ''}>boolean</option>
                                <option value="date" ${column.type === 'date' ? 'selected' : ''}>date</option>
                                <option value="datetime" ${column.type === 'datetime' ? 'selected' : ''}>datetime</option>
                                <option value="float" ${column.type === 'float' ? 'selected' : ''}>float</option>
                                <option value="double" ${column.type === 'double' ? 'selected' : ''}>double</option>
                                <option value="decimal" ${column.type === 'decimal' ? 'selected' : ''}>decimal</option>
                                <option value="json" ${column.type === 'json' ? 'selected' : ''}>json</option>
                                <option value="blob" ${column.type === 'blob' ? 'selected' : ''}>blob</option>
                            </select>
                        </div>
                        <div class="column-options">
                            <div class="form-check">
                                <input type="checkbox" id="primary-key-${index}" ${column.isPrimaryKey ? 'checked' : ''}>
                                <label for="primary-key-${index}">PK</label>
                            </div>
                            <div class="form-check">
                                <input type="checkbox" id="not-null-${index}" ${column.isNotNull ? 'checked' : ''}>
                                <label for="not-null-${index}">Not Null</label>
                            </div>
                        </div>
                    `;
                    
                    columnSettings.appendChild(columnSettingItem);
                    
                    // Add event listeners
                    const includeCheckbox = columnSettingItem.querySelector(`#include-column-${index}`);
                    const nameInput = columnSettingItem.querySelector(`#column-name-${index}`);
                    const typeSelect = columnSettingItem.querySelector(`#column-type-${index}`);
                    const primaryKeyCheckbox = columnSettingItem.querySelector(`#primary-key-${index}`);
                    const notNullCheckbox = columnSettingItem.querySelector(`#not-null-${index}`);
                    
                    includeCheckbox.addEventListener('change', () => {
                        app.fileImport.columnSettings[index].include = includeCheckbox.checked;
                    });
                    
                    nameInput.addEventListener('input', () => {
                        app.fileImport.columnSettings[index].name = nameInput.value;
                    });
                    
                    typeSelect.addEventListener('change', () => {
                        app.fileImport.columnSettings[index].type = typeSelect.value;
                    });
                    
                    primaryKeyCheckbox.addEventListener('change', () => {
                        app.fileImport.columnSettings[index].isPrimaryKey = primaryKeyCheckbox.checked;
                    });
                    
                    notNullCheckbox.addEventListener('change', () => {
                        app.fileImport.columnSettings[index].isNotNull = notNullCheckbox.checked;
                    });
                });
            }

            // Create table from file data
            function createTableFromFile() {
                const tableName = tableNameFromFile.value.trim();
                
                if (!tableName) {
                    alert('Please enter a table name.');
                    return;
                }
                
                // Check the column names before creating anything
                const columns = [];
                for (const column of app.fileImport.columnSettings) {
                    if (!column.include) continue;
                    
                    const name = column.name.trim();
                    if (!name) {
                        alert('Please enter a name for every included column.');
                        return;
                    }
                    if (Schema.hasColumn(columns, name)) {
                        alert(`Two columns are named "${name}". Please rename one of them.`);
                        return;
                    }
                    
                    const newColumn = {
                        name,
                        type: column.type,
                        isPrimaryKey: column.isPrimaryKey,
                        isNotNull: column.isNotNull,
                        isForeignKey: false,
                        references: null
                    };
                    if (column.type === 'varchar') {
                        newColumn.length = Schema.DEFAULT_VARCHAR_LENGTH;
                    }
                    columns.push(newColumn);
                }
                
                // Get selected color
                let selectedColor = '#3498db';
                importFileColorOptions.forEach(option => {
                    if (option.classList.contains('selected')) {
                        selectedColor = option.getAttribute('data-color');
                    }
                });
                
                // Create the table with its columns in one step, so it is drawn and saved once
                const tableId = createTable(tableName, 50, 50, selectedColor, columns);
                
                // Close modal
                importFileModal.style.display = 'none';
                
                // Select the new table
                selectTable(tableId);
            }

            // Export schema
            function exportSchema() {
                const format = exportFormat.value;
                let output;
                
                if (format === 'json') {
                    output = JSON.stringify(projects.currentDocument(), null, 2);
                } else {
                    output = Schema.toSql(app, format === 'sqlMysql' ? 'mysql' : 'postgres');
                }
                
                exportOutput.value = output;
                exportModal.style.display = 'flex';
            }

            // Import schema
            function importSchema() {
                projects.importText(importData.value, () => { importModal.style.display = 'none'; });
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
                importFileBtn.addEventListener('click', openImportFileModal);
                exportBtn.addEventListener('click', exportSchema);
                importBtn.addEventListener('click', () => {
                    importData.value = '';
                    importSchemaFile.value = '';
                    importModal.style.display = 'flex';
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
                tableModalCancel.addEventListener('click', () => { tableModal.style.display = 'none'; });
                tableModalClose.addEventListener('click', () => { tableModal.style.display = 'none'; });
                
                colorOptions.forEach(option => {
                    option.addEventListener('click', () => {
                        colorOptions.forEach(opt => opt.classList.remove('selected'));
                        option.classList.add('selected');
                    });
                });
                
                // Column modal
                columnModalSave.addEventListener('click', saveColumn);
                columnModalSaveAnother.addEventListener('click', () => {
                    if (saveColumn()) openAddColumnModal(app.editingTable);
                });
                columnModalDelete.addEventListener('click', () => {
                    if (confirmDeleteColumn(app.editingTable, app.editingColumn)) columnModal.style.display = 'none';
                });
                editing.saveOnEnter(tableModal, tableModalSave);
                editing.saveOnEnter(columnModal, columnModalSave);
                columnModalCancel.addEventListener('click', () => { columnModal.style.display = 'none'; });
                columnModalClose.addEventListener('click', () => { columnModal.style.display = 'none'; });
                
                columnTypeSelect.addEventListener('change', () => {
                    app.typeChosen = true;
                    updateLengthVisibility();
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
                importFileInput.addEventListener('change', handleFileSelect);
                importFileModalClose.addEventListener('click', () => { importFileModal.style.display = 'none'; });
                importFileModalCancel.addEventListener('click', () => { importFileModal.style.display = 'none'; });
                importFileModalCreate.addEventListener('click', createTableFromFile);
                
                importFileColorOptions.forEach(option => {
                    option.addEventListener('click', () => {
                        importFileColorOptions.forEach(opt => opt.classList.remove('selected'));
                        option.classList.add('selected');
                    });
                });
                
                // Export modal
                exportFormat.addEventListener('change', exportSchema);
                exportModalClose.addEventListener('click', () => { exportModal.style.display = 'none'; });
                exportModalCloseBtn.addEventListener('click', () => { exportModal.style.display = 'none'; });
                
                exportCopy.addEventListener('click', async () => {
                    alert(await Projects.copyFrom(exportOutput)
                        ? 'Copied to clipboard!'
                        : 'Copying was blocked. The text is selected, so press Ctrl+C or Cmd+C.');
                });
                
                exportDownload.addEventListener('click', () => {
                    Projects.download(exportOutput.value, ProjectFile.fileName(projects.name, exportFormat.value));
                });
                
                // Import modal
                importModalClose.addEventListener('click', () => { importModal.style.display = 'none'; });
                importModalCancel.addEventListener('click', () => { importModal.style.display = 'none'; });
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
                document.addEventListener('keydown', (event) => {
                    // Delete selected items
                    if (event.key === 'Delete' || event.key === 'Backspace') {
                        // Leave the key alone while a dialog is open or text is being edited
                        const isEditing = event.target.closest('input, textarea, select');
                        
                        if (isDialogOpen() || isEditing) return;
                        if (app.selectedTable) confirmDeleteTable(app.selectedTable);
                        else if (app.selectedRelationship) confirmDeleteRelationship(app.selectedRelationship);
                    }
                    
                    // Escape to close modals
                    if (event.key === 'Escape') {
                        tableModal.style.display = 'none';
                        columnModal.style.display = 'none';
                        importFileModal.style.display = 'none';
                        exportModal.style.display = 'none';
                        importModal.style.display = 'none';
                    }
                });
            }

            // Initialize the app
            init();
            setZoom(ProjectStore.readZoom());
            projects.start();
        });