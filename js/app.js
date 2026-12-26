document.addEventListener('DOMContentLoaded', function() {
            // Where the current schema is kept between visits
            const STORAGE_KEY = 'db-schema-designer.schema';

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
                isDragging: false,
                dragOffsetX: 0,
                dragOffsetY: 0,
                zoomLevel: 1,
                canvasOffset: { x: 0, y: 0 },
                tooltip: null,
                autosaveFailed: false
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
            const colorOptions = document.querySelectorAll('.color-option');

            const columnModal = document.getElementById('column-modal');
            const columnModalTitle = document.getElementById('column-modal-title');
            const columnModalSave = document.getElementById('column-modal-save');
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

            const importFileModal = document.getElementById('import-file-modal');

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

            // Make text safe to insert into HTML
            function escapeHtml(value) {
                return String(value).replace(/[&<>"']/g, char => ({
                    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
                })[char]);
            }

            // The current schema as JSON, used for both export and autosave
            function schemaToJson() {
                return JSON.stringify({
                    tables: app.tables,
                    relationships: app.relationships
                }, null, 2);
            }

            // Keep the schema in this browser so a refresh doesn't lose it
            function saveToBrowser() {
                try {
                    localStorage.setItem(STORAGE_KEY, schemaToJson());
                    app.autosaveFailed = false;
                } catch (err) {
                    console.error('Autosave failed:', err);
                    // Only warn once, not on every change
                    if (!app.autosaveFailed) {
                        app.autosaveFailed = true;
                        alert('Your changes could not be saved in this browser. Export the schema to keep your work.');
                    }
                }
            }

            // Load the schema from the last visit
            function restoreFromBrowser() {
                try {
                    const saved = localStorage.getItem(STORAGE_KEY);
                    if (saved) {
                        loadSchema(Schema.normalizeSchema(JSON.parse(saved)));
                    }
                } catch (err) {
                    console.error('Could not restore the saved schema:', err);
                }
            }

            // Initialize tooltip
            function initTooltip() {
                app.tooltip = document.createElement('div');
                app.tooltip.className = 'tooltip';
                document.body.appendChild(app.tooltip);
            }

            // Show tooltip
            function showTooltip(text, x, y) {
                app.tooltip.textContent = text;
                app.tooltip.style.left = `${x}px`;
                app.tooltip.style.top = `${y}px`;
                app.tooltip.classList.add('visible');
            }

            // Hide tooltip
            function hideTooltip() {
                app.tooltip.classList.remove('visible');
            }

            // Generate unique IDs
            function generateTableId() {
                return `table_${app.nextTableId++}`;
            }

            function generateRelationshipId() {
                return `relationship_${app.nextRelationshipId++}`;
            }

            // Create a new table
            function createTable(name, x, y, color = '#3498db') {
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
                
                // Columns that referenced this table are no longer foreign keys
                clearReferences(ref => ref.table === tableId);
                
                // Update table list
                renderTableList();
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
                clearReferences(ref => ref.table === tableId && ref.column === column.name);
                renderTable(tableId);
                saveToBrowser();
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
                deleteTableBtn.addEventListener('click', () => {
                    if (confirm(`Are you sure you want to delete the table "${table.name}"?`)) {
                        deleteTable(tableId);
                    }
                });
                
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
                        if (confirm(`Are you sure you want to delete the table "${table.name}"?`)) {
                            deleteTable(table.id);
                        }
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

            // Open modal to add a column
            function openAddColumnModal(tableId) {
                app.editingTable = tableId;
                app.editingColumn = null;
                
                columnModalTitle.textContent = 'Add New Column';
                columnModalSave.textContent = 'Add Column';
                columnNameInput.value = '';
                columnTypeSelect.value = 'int';
                columnLength.value = Schema.DEFAULT_VARCHAR_LENGTH;
                updateLengthVisibility();
                columnPrimaryKey.checked = false;
                columnNotNull.checked = false;
                columnForeignKey.checked = false;
                foreignKeyOptions.style.display = 'none';
                
                // Fill reference tables dropdown
                referencesTable.innerHTML = '';
                Object.values(app.tables).forEach(table => {
                    if (table.id !== tableId) {
                        const option = document.createElement('option');
                        option.value = table.id;
                        option.textContent = table.name;
                        referencesTable.appendChild(option);
                    }
                });
                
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
                // Imported schemas can use types that aren't in the list
                if (![...columnTypeSelect.options].some(option => option.value === column.type)) {
                    columnTypeSelect.add(new Option(column.type, column.type));
                }
                columnTypeSelect.value = column.type;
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
                
                // Fill reference tables dropdown
                referencesTable.innerHTML = '';
                Object.values(app.tables).forEach(table => {
                    if (table.id !== tableId) {
                        const option = document.createElement('option');
                        option.value = table.id;
                        option.textContent = table.name;
                        referencesTable.appendChild(option);
                    }
                });
                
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
                        refTable.columns.forEach(column => {
                            const option = document.createElement('option');
                            option.value = column.name;
                            option.textContent = column.name;
                            referencesColumn.appendChild(option);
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
                
                // Get selected color
                let selectedColor = '#3498db';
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

            // Save a column
            function saveColumn() {
                const name = columnNameInput.value.trim();
                const type = columnTypeSelect.value;
                const isPrimaryKey = columnPrimaryKey.checked;
                const isNotNull = columnNotNull.checked;
                const isForeignKey = columnForeignKey.checked;
                
                if (!name) {
                    alert('Please enter a column name.');
                    return;
                }
                
                const siblings = app.tables[app.editingTable].columns;
                const ignoreIndex = app.editingColumn === null ? -1 : app.editingColumn;
                if (Schema.hasColumn(siblings, name, ignoreIndex)) {
                    alert(`This table already has a column named "${name}".`);
                    return;
                }
                
                const length = Number(columnLength.value);
                if (type === 'varchar' && !Schema.isValidLength(length)) {
                    alert(`Please enter a length from 1 to ${Schema.MAX_VARCHAR_LENGTH}.`);
                    return;
                }
                
                let references = null;
                
                if (isForeignKey) {
                    if (!referencesTable.value || !referencesColumn.value) {
                        alert('Please select a reference table and column.');
                        return;
                    }
                    
                    references = {
                        table: referencesTable.value,
                        column: referencesColumn.value
                    };
                }
                
                const column = {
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
                
                if (app.editingColumn !== null) {
                    // Update existing column
                    updateColumn(app.editingTable, app.editingColumn, column);
                } else {
                    // Add new column
                    addColumn(app.editingTable, column);
                }
                
                columnModal.style.display = 'none';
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

            // Export schema
            function exportSchema() {
                const format = exportFormat.value;
                let output = '';
                
                ImportDialog.updateRowsOption(format !== 'json');
                if (format === 'json') {
                    output = schemaToJson();
                } else {
                    const dialect = format === 'sqlMysql' ? 'mysql' : 'postgres';
                    output = Schema.toSql(app, dialect, { beforeForeignKeys: ImportDialog.insertStatements(dialect) });
                }
                
                exportOutput.value = output;
                exportModal.style.display = 'flex';
            }

            // Import schema
            function importSchema() {
                const json = importData.value.trim();
                
                if (!json) {
                    alert('Please paste a schema to import.');
                    return;
                }
                
                let schema;
                try {
                    // Check the whole file before replacing what's on the canvas
                    schema = Schema.normalizeSchema(JSON.parse(json));
                } catch (err) {
                    alert('Error importing schema: ' + err.message);
                    return;
                }
                
                loadSchema(schema);
                saveToBrowser();
                importModal.style.display = 'none';
                
                if (schema.warnings.length > 0) {
                    alert('Some foreign keys could not be imported:\n\n' + schema.warnings.join('\n'));
                }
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
                zoomLevelEl.textContent = `${Math.round(app.zoomLevel * 100)}%`;
                
                // Update relationship lines after zoom
                app.relationships.forEach(rel => {
                    renderRelationship(rel.id);
                });
            }

            // Initialize the application
            function init() {
                // Initialize tooltip
                initTooltip();
                
                // Set up event listeners
                newTableBtn.addEventListener('click', openCreateTableModal);
                importFileBtn.addEventListener('click', ImportDialog.open);
                exportBtn.addEventListener('click', exportSchema);
                importBtn.addEventListener('click', () => {
                    importData.value = '';
                    importModal.style.display = 'flex';
                });
                clearBtn.addEventListener('click', () => {
                    if (confirm('Are you sure you want to clear the canvas? This will delete all tables and relationships.')) {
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
                columnModalCancel.addEventListener('click', () => { columnModal.style.display = 'none'; });
                columnModalClose.addEventListener('click', () => { columnModal.style.display = 'none'; });
                
                columnTypeSelect.addEventListener('change', updateLengthVisibility);
                
                columnForeignKey.addEventListener('change', () => {
                    foreignKeyOptions.style.display = columnForeignKey.checked ? 'block' : 'none';
                });
                
                referencesTable.addEventListener('change', updateReferencesColumnDropdown);
                
                // Import File modal
                ImportDialog.init({ getTables: () => Object.values(app.tables), addTables: addImportedTables });
                
                // Export modal
                exportFormat.addEventListener('change', exportSchema);
                document.getElementById('export-rows').addEventListener('change', exportSchema);
                exportModalClose.addEventListener('click', () => { exportModal.style.display = 'none'; });
                exportModalCloseBtn.addEventListener('click', () => { exportModal.style.display = 'none'; });
                
                exportCopy.addEventListener('click', () => {
                    exportOutput.select();
                    document.execCommand('copy');
                    alert('Copied to clipboard!');
                });
                
                exportDownload.addEventListener('click', () => {
                    const format = exportFormat.value;
                    const extension = format.startsWith('sql') ? 'sql' : 'json';
                    const blob = new Blob([exportOutput.value], { type: 'text/plain' });
                    const a = document.createElement('a');
                    a.href = URL.createObjectURL(blob);
                    a.download = `schema.${extension}`;
                    a.click();
                });
                
                // Import modal
                importModalClose.addEventListener('click', () => { importModal.style.display = 'none'; });
                importModalCancel.addEventListener('click', () => { importModal.style.display = 'none'; });
                importModalImport.addEventListener('click', importSchema);
                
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
                    if (event.key === 'Delete') {
                        // Leave the key alone while a dialog is open or text is being edited
                        const dialogOpen = [tableModal, columnModal, importFileModal, exportModal, importModal]
                            .some(modal => modal.style.display !== 'none');
                        const isEditing = event.target.closest('input, textarea, select');
                        
                        if (app.selectedTable && !dialogOpen && !isEditing) {
                            const tableId = app.selectedTable;
                            const table = app.tables[tableId];
                            if (confirm(`Are you sure you want to delete the table "${table.name}"?`)) {
                                deleteTable(tableId);
                            }
                        }
                    }
                    
                    // Escape to close modals
                    if (event.key === 'Escape') {
                        tableModal.style.display = 'none';
                        columnModal.style.display = 'none';
                        ImportDialog.dismiss();
                        exportModal.style.display = 'none';
                        importModal.style.display = 'none';
                    }
                });
            }

            // Initialize the app
            init();
            restoreFromBrowser();
        });