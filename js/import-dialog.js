// The "Import CSV/Excel" dialog: turns one or more files into tables, suggests relationships
// between them, and keeps their rows for the SQL export.
(function (root) {
    // Rows are held in memory and written into the export box, so there is a limit
    const MAX_KEPT_ROWS = 50000;
    const MAX_VISIBLE_RELATIONSHIPS = 100;

    const hasLength = type => /^(var)?char$/.test(type);
    const maxLength = type => (type === 'char' ? Schema.MAX_CHAR_LENGTH : Schema.MAX_VARCHAR_LENGTH);

    const byId = id => document.getElementById(id);
    const plural = (count, word) => `${count.toLocaleString('en')} ${word}${count === 1 ? '' : 's'}`;

    // Create an element. Text children are added as text, never as HTML.
    function element(tag, properties = {}, ...children) {
        const node = Object.assign(document.createElement(tag), properties);
        node.append(...children);
        return node;
    }

    // ---- Reading files ----

    // Starts a worker, or returns null where the browser doesn't allow it (pages opened from disk)
    function startWorker() {
        return new Promise(resolve => {
            let worker;
            try {
                worker = new Worker('js/import-worker.js');
            } catch {
                resolve(null);
                return;
            }
            worker.onmessage = () => resolve(worker);
            worker.onerror = event => {
                event.preventDefault();
                worker.terminate();
                resolve(null);
            };
        });
    }

    // Returns { call(method, argument, transfer), stop() } for one file
    async function openReader() {
        const worker = await startWorker();
        if (!worker) {
            const parser = new ImportParser(() => {
                if (!window.XLSX) throw new Error('SheetJS is not loaded');
            });
            return {
                stop() {},
                async call(method, argument) {
                    // Let the page show its progress first
                    await new Promise(resolve => setTimeout(resolve, 30));
                    return parser[method](argument);
                }
            };
        }

        const waiting = new Map();
        let nextId = 1;
        worker.onmessage = ({ data }) => {
            const { resolve, reject } = waiting.get(data.id);
            waiting.delete(data.id);
            if (data.error === undefined) resolve(data.result);
            else reject(new Error(data.error));
        };
        worker.onerror = event => {
            event.preventDefault();
            waiting.forEach(({ reject }) => reject(new Error('This file could not be read. It may be too large for this browser.')));
            waiting.clear();
        };
        return {
            stop: () => worker.terminate(),
            call: (method, argument, transfer = []) => new Promise((resolve, reject) => {
                const id = nextId++;
                waiting.set(id, { resolve, reject });
                worker.postMessage({ id, method, argument }, transfer);
            })
        };
    }

    // ---- State ----

    let host;
    // Tables found in the files so far, and files that couldn't be read
    let entries = [];
    let selected = null;
    let relationships = [];
    // Relationships the person ticked or unticked, by source column
    let choices = new Map();
    let nextEntryId = 1;
    // The files being read now. Replaced when reading stops, so late results are ignored.
    let queue = { files: [], isStopped: true };

    // Rows of imported tables by importId, until the page is closed
    const keptRows = new Map();

    const isOpen = () => byId('import-file-modal').open;
    const included = () => entries.filter(entry => entry.columns && entry.include);

    function reset() {
        queue.isStopped = true;
        queue.reader?.stop();
        queue = { files: [], isStopped: true };
        new Set(entries.map(entry => entry.reader)).forEach(reader => reader?.stop());
        entries = [];
        selected = null;
        relationships = [];
        choices = new Map();
        byId('import-file').value = '';
        showError('');
        showProgress('');
    }

    function open() {
        reset();
        render();
        UI.openDialog(byId('import-file-modal'));
    }

    const close = () => UI.closeDialog(byId('import-file-modal'));

    function showError(message) {
        byId('import-error').textContent = message;
    }

    function showProgress(message, share = 0) {
        byId('import-progress').style.display = message ? 'block' : 'none';
        byId('import-progress-text').textContent = message;
        byId('file-progress-bar').style.width = `${Math.round(share * 100)}%`;
        updateCreateButton();
    }

    // ---- Loading ----

    async function addFiles(files) {
        showError('');
        queue.files.push(...files);
        if (!queue.isStopped || queue.files.length === 0) return;

        const current = queue;
        current.isStopped = false;
        for (let i = 0; i < current.files.length; i++) {
            const file = current.files[i];
            const count = current.files.length > 1 ? ` (${i + 1} of ${current.files.length})` : '';
            showProgress(`Reading ${file.name}${count}...`, (i + 0.5) / current.files.length);

            let found;
            try {
                current.reader = null;
                const reader = await openReader();
                if (current.isStopped) {
                    reader.stop();
                    return;
                }
                current.reader = reader;
                found = await readFile(file, reader);
            } catch (error) {
                console.error(`Could not import ${file.name}:`, error);
                current.reader?.stop();
                found = [{ fileName: file.name, error: error.message }];
            }
            if (current.isStopped) return;
            addEntries(found);
        }
        queue = { files: [], isStopped: true };
        showProgress('');
    }

    async function readFile(file, reader) {
        const buffer = await file.arrayBuffer();
        // Only the United States writes the month first by default
        const preferDayFirst = !/^en-US$/i.test(navigator.language);
        const { sheets, encoding } = await reader.call('open', { buffer, fileName: file.name, preferDayFirst }, [buffer]);

        const isTable = sheet => !sheet.isHidden && sheet.columns.length > 1 && sheet.rowCount > 0;
        return sheets.map((sheet, index) => ({
            ...sheet,
            reader,
            encoding,
            sheet: index,
            fileName: file.name,
            color: '#3498db',
            name: sheet.tableName,
            // In a workbook, leave out sheets of notes
            include: sheets.length === 1 || isTable(sheet) || !sheets.some(isTable)
        }));
    }

    function addEntries(found) {
        found.forEach(entry => {
            entry.id = `import_${nextEntryId++}`;
            if (entry.columns) {
                setUpColumns(entry);
                entry.name = ImportCore.uniqueName(entry.name, takenNames());
            }
            entries.push(entry);
        });
        if (!selected) selected = found.find(entry => entry.columns && entry.include) || null;
        render();
    }

    function takenNames(except) {
        const names = [...host.getTables(), ...entries.filter(entry => entry.columns && entry !== except)];
        return new Set(names.map(table => table.name.trim().toLowerCase()));
    }

    function setUpColumns(entry) {
        entry.columns.forEach(column => { column.include = true; });
    }

    function stopReading() {
        queue.isStopped = true;
        queue.reader?.stop();
        queue = { files: [], isStopped: true };
        showProgress('');
    }

    function removeEntry(entry) {
        entries = entries.filter(other => other !== entry);
        if (entry.reader && !entries.some(other => other.reader === entry.reader)) entry.reader.stop();
        if (selected === entry) selected = entries.find(other => other.columns) || null;
        render();
    }

    // Read the selected table again with other headers or another encoding
    async function readAgain(method, argument, apply) {
        const entry = selected;
        // Only the latest request counts
        const request = entry.request = {};
        showError('');
        showProgress(`Reading ${entry.fileName}...`, 0.5);
        try {
            const result = await entry.reader.call(method, argument);
            if (entry.request !== request || !entries.includes(entry)) return;
            Object.assign(entry, apply(result));
            setUpColumns(entry);
        } catch (error) {
            showError(error.message);
        } finally {
            if (entry.request === request) {
                entry.request = null;
                if (queue.isStopped) showProgress('');
                render();
            }
        }
    }

    function changeHeaderRow(headerRow) {
        const entry = selected;
        readAgain('analyse', { sheet: entry.sheet, headerRow, tableName: entry.name },
            result => ({ ...result, warnings: [...entry.fileWarnings, ...result.warnings] }));
    }

    function changeEncoding(encoding) {
        readAgain('read', encoding, result => {
            const { tableName, ...table } = result.sheets[0];
            return { ...table, encoding };
        });
    }

    // ---- Relationships ----

    function updateRelationships() {
        const candidates = included().map(entry => ({
            id: entry.id,
            name: entry.name,
            isNew: true,
            columns: entry.columns.filter(column => column.include)
        }));
        const existing = host.getTables().map(table => ({ ...table, isNew: false }));
        relationships = ImportCore.suggestRelationships([...candidates, ...existing])
            // Columns of tables already on the canvas are left alone
            .filter(({ source }) => candidates.some(({ id }) => id === source))
            .slice(0, MAX_VISIBLE_RELATIONSHIPS)
            .map(suggestion => {
                const key = JSON.stringify([suggestion.source, suggestion.sourceColumn, suggestion.target]);
                return { ...suggestion, key, include: choices.get(key) ?? suggestion.missing === 0 };
            });
        renderRelationships();
    }

    function describeMatch({ total, missing }) {
        if (total === null) return 'Matched by name only';
        if (missing === 0) return total === 1 ? 'Its only value was found' : `All ${total.toLocaleString('en')} different values were found`;
        return `${missing.toLocaleString('en')} of ${plural(total, 'different value')} not found, so a database would reject it`;
    }

    function renderRelationships() {
        byId('import-relationships').style.display = relationships.length ? 'block' : 'none';
        const nameOf = id => [...entries, ...host.getTables()].find(table => table.id === id).name;
        byId('import-relationship-list').replaceChildren(...relationships.map((relationship, index) => {
            const id = `import-relationship-${index}`;
            const checkbox = element('input', { type: 'checkbox', id, checked: relationship.include });
            checkbox.addEventListener('change', () => {
                relationship.include = checkbox.checked;
                choices.set(relationship.key, checkbox.checked);
            });
            const { source, sourceColumn, target, targetColumn } = relationship;
            return element('li', {}, checkbox, element('label', { htmlFor: id },
                `${nameOf(source)}.${sourceColumn} → ${nameOf(target)}.${targetColumn}`,
                element('span', { className: 'import-detail' }, describeMatch(relationship))));
        }));
    }

    // ---- Rendering ----

    function render() {
        renderEntries();
        renderSelected();
        updateRelationships();
        updateCreateButton();
    }

    function updateCreateButton() {
        const button = byId('import-file-modal-create');
        const count = included().length;
        const isBusy = !queue.isStopped || entries.some(entry => entry.request);
        button.disabled = count === 0 || isBusy;
        button.textContent = count > 1 ? `Create ${count} tables` : 'Create table';
    }

    function renderEntries() {
        byId('import-tables').replaceChildren(...entries.map(entry => {
            const source = entry.sheetName ? `${entry.fileName}, ${entry.sheetName}` : entry.fileName;
            const remove = element('button', { type: 'button', className: 'import-remove', title: `Remove ${source}` }, '×');
            remove.setAttribute('aria-label', `Remove ${source}`);
            remove.addEventListener('click', () => removeEntry(entry));

            if (entry.error) {
                return element('li', { className: 'import-failed' },
                    element('span', { className: 'import-table-name' }, source,
                        element('span', { className: 'import-detail' }, entry.error)),
                    remove);
            }

            const checkbox = element('input', { type: 'checkbox', checked: entry.include });
            checkbox.setAttribute('aria-label', `Create a table from ${source}`);
            checkbox.addEventListener('change', () => {
                entry.include = checkbox.checked;
                if (entry.include) selected = entry;
                render();
            });

            const details = [source, plural(entry.rowCount, 'row'), plural(entry.columns.length, 'column')];
            if (entry.isHidden) details.push('hidden sheet');
            if (entry.warnings.length) details.push(plural(entry.warnings.length, 'warning'));
            const choose = element('button', { type: 'button', className: 'import-table-name' },
                entry.name || '(no name)', element('span', { className: 'import-detail' }, details.join(' · ')));
            choose.setAttribute('aria-pressed', String(entry === selected));
            choose.addEventListener('click', () => {
                selected = entry;
                render();
            });
            return element('li', {}, checkbox, choose, remove);
        }));
    }

    function renderSelected() {
        byId('data-preview-container').style.display = selected ? 'block' : 'none';
        if (!selected) return;

        const warnings = [...selected.warnings];
        if (selected.rowCount > MAX_KEPT_ROWS) {
            warnings.push(`The table can be created, but SQL export can only include rows from files with up to ${MAX_KEPT_ROWS.toLocaleString('en')} rows.`);
        }
        byId('import-warnings').replaceChildren(...warnings.map(text => element('li', {}, text)));

        byId('import-header-row').replaceChildren(
            ...selected.headerChoices.map((text, index) => element('option', { value: index }, `Row ${index + 1}: ${text}`)),
            element('option', { value: -1 }, 'No headers in this file'));
        byId('import-header-row').value = selected.headerRow;

        const encoding = byId('import-encoding');
        byId('import-encoding-row').style.display = selected.encoding ? 'block' : 'none';
        if (selected.encoding && ![...encoding.options].some(option => option.value === selected.encoding)) {
            encoding.append(element('option', { value: selected.encoding }, selected.encoding));
        }
        encoding.value = selected.encoding || 'utf-8';

        byId('table-name-from-file').value = selected.name;
        colorOptions().forEach(option => {
            option.checked = option.value === selected.color;
        });

        const { columns, preview } = selected;
        byId('data-preview').replaceChildren(
            element('thead', {}, element('tr', {}, ...columns.map(column => element('th', {}, column.original || column.name)))),
            element('tbody', {}, ...preview.map(row =>
                element('tr', {}, ...columns.map(column => element('td', {}, (row[column.index] || '').slice(0, 200)))))));
        renderColumns();
    }

    function updateAllColumns() {
        const count = selected.columns.filter(column => column.include).length;
        const all = byId('import-all-columns');
        all.checked = count === selected.columns.length;
        all.indeterminate = count > 0 && !all.checked;
    }

    function typeOptions(type) {
        const types = [...byId('column-type').options].map(option => option.value);
        if (!types.includes(type)) types.push(type);
        return types.map(value => element('option', { value, selected: value === type }, value));
    }

    function renderColumns() {
        updateAllColumns();
        byId('column-settings').replaceChildren(...selected.columns.map((column, index) => {
            const check = (id, label, property) => {
                const input = element('input', { type: 'checkbox', id: `${id}-${index}`, checked: column[property] });
                input.addEventListener('change', () => {
                    column[property] = input.checked;
                    updateAllColumns();
                    updateRelationships();
                });
                return element('div', { className: 'form-check' }, input, element('label', { htmlFor: input.id }, label));
            };

            const name = element('input', { type: 'text', id: `column-name-${index}`, value: column.name, placeholder: 'Column name' });
            name.setAttribute('aria-label', `Name of column ${index + 1}`);
            name.addEventListener('input', () => { column.name = name.value; });
            name.addEventListener('change', updateRelationships);

            const type = element('select', { id: `column-type-${index}` }, ...typeOptions(column.type));
            type.setAttribute('aria-label', `Type of column ${index + 1}`);
            const length = element('input', {
                type: 'number', id: `column-length-${index}`, className: 'column-length-input',
                min: 1, value: column.length || Schema.DEFAULT_VARCHAR_LENGTH
            });
            length.setAttribute('aria-label', `Length of column ${index + 1}`);
            length.addEventListener('input', () => { column.length = Number(length.value); });

            const dateOrder = element('select', { id: `date-order-${index}` },
                element('option', { value: 'day', selected: column.dayFirst }, 'Day first (31/12)'),
                element('option', { value: 'month', selected: !column.dayFirst }, 'Month first (12/31)'));
            dateOrder.setAttribute('aria-label', `Order of dates in column ${index + 1}`);
            dateOrder.addEventListener('change', () => { column.dayFirst = dateOrder.value === 'day'; });

            const showTypeOptions = () => {
                length.style.display = hasLength(column.type) ? '' : 'none';
                length.max = maxLength(column.type);
                dateOrder.style.display = column.ambiguousDates && /^date/.test(column.type) ? '' : 'none';
            };
            type.addEventListener('change', () => {
                column.type = type.value;
                if (hasLength(column.type)) column.length = Number(length.value);
                showTypeOptions();
                updateRelationships();
            });
            showTypeOptions();

            const details = [column.reason];
            if (column.blanks) details.push(plural(column.blanks, 'blank'));
            if (column.samples.length) details.push(`e.g. ${column.samples.map(text => text.slice(0, 40)).join(', ')}`);

            return element('div', { className: 'column-setting-item' },
                check('include-column', 'Include', 'include'),
                element('div', { className: 'column-name-input' }, name),
                element('div', { className: 'column-type-select' }, type, length, dateOrder),
                element('div', { className: 'column-options' },
                    check('primary-key', 'Primary key', 'isPrimaryKey'),
                    check('not-null', 'Required', 'isNotNull')),
                element('div', { className: 'import-detail' }, details.join(' · ')));
        }));
    }

    const colorOptions = () => document.querySelectorAll('#import-file-modal .color-option');

    // ---- Creating tables ----

    // The first problem that has to be fixed, as { entry, fieldId, message }
    function findProblem() {
        for (const entry of included()) {
            const problem = (fieldId, message) => ({ entry, fieldId, message });
            const name = entry.name.trim();
            if (!name) return problem('table-name-from-file', 'Enter a table name.');
            const others = [...host.getTables(), ...included().filter(other => other !== entry)];
            if (others.some(table => table.name.trim().toLowerCase() === name.toLowerCase())) {
                return problem('table-name-from-file', `There is already a table named "${name}".`);
            }

            if (!entry.columns.some(column => column.include)) {
                return problem('import-all-columns', 'Include at least one column.');
            }
            const names = new Set();
            for (const [index, column] of entry.columns.entries()) {
                if (!column.include) continue;
                const columnName = column.name.trim();
                if (!columnName) return problem(`column-name-${index}`, 'Enter a name, or untick Include.');
                if (names.has(columnName.toLowerCase())) {
                    return problem(`column-name-${index}`, `Two columns are named "${columnName}". Rename one of them.`);
                }
                names.add(columnName.toLowerCase());
                if (hasLength(column.type) && !Schema.isIntegerBetween(column.length, 1, maxLength(column.type))) {
                    return problem(`column-length-${index}`, `Enter a length from 1 to ${maxLength(column.type)}.`);
                }
            }
        }
        return null;
    }

    // A column's type and size the way the designer stores them, so decimal(12,2) is split up
    function typeSettings(column) {
        const { type, length, precision, scale, size } = Schema.resolveType({
            ...column,
            length: hasLength(column.type) ? column.length : undefined
        });
        return { type: size?.length ? `${type}(${size.join(',')})` : type, ...(length && { length }), ...(precision && { precision, scale }) };
    }

    async function createTables() {
        const problem = findProblem();
        if (problem) {
            selected = problem.entry;
            render();
            UI.fieldError(byId(problem.fieldId), problem.message);
            byId(`${problem.fieldId}-error`).scrollIntoView({ block: 'center' });
            return;
        }

        const sources = included();
        const tables = sources.map(entry => ({
            name: entry.name.trim(),
            color: entry.color,
            columns: entry.columns.filter(column => column.include).map(column => ({
                name: column.name.trim(),
                ...typeSettings(column),
                isPrimaryKey: column.isPrimaryKey,
                isNotNull: column.isNotNull,
                isForeignKey: false,
                references: null,
                importField: column.index
            }))
        }));

        // Keep the rows of each table that isn't too large
        const button = byId('import-file-modal-create');
        button.disabled = true;
        try {
            await Promise.all(sources.map(async (entry, index) => {
                if (entry.rowCount === 0 || entry.rowCount > MAX_KEPT_ROWS) return;
                const rows = await entry.reader.call('rows', { sheet: entry.sheet, headerRow: entry.headerRow });
                const formats = {};
                entry.columns.forEach(({ index: field, decimalMark, dayFirst }) => { formats[field] = { decimalMark, dayFirst }; });
                const importId = crypto.getRandomValues(new Uint32Array(4)).join('-');
                keptRows.set(importId, { rows, formats });
                tables[index].importId = importId;
            }));
        } catch (error) {
            showError(`The tables were not created. ${error.message}`);
            updateCreateButton();
            return;
        }
        // The dialog was closed in the meantime
        if (sources.some(entry => !entries.includes(entry))) return;

        const links = relationships.filter(relationship => relationship.include).map(relationship => {
            const source = sources.findIndex(entry => entry.id === relationship.source);
            const position = sources.findIndex(entry => entry.id === relationship.target);
            const targetTable = position === -1
                ? host.getTables().find(table => table.id === relationship.target)
                : tables[position];
            const sourceColumn = relationship.sourceColumn.trim();
            const targetColumn = relationship.targetColumn.trim();
            // Databases want both ends of a foreign key to have the same type
            const column = tables[source].columns.find(({ name }) => name === sourceColumn);
            const key = targetTable.columns.find(({ name }) => name === targetColumn);
            ['length', 'precision', 'scale'].forEach(setting => delete column[setting]);
            Object.assign(column, typeSettings(key));
            return { source, sourceColumn, target: position === -1 ? relationship.target : position, targetColumn };
        });

        close();
        reset();
        host.addTables(tables, links);
    }

    // ---- SQL export ----

    const rowsOf = table => keptRows.get(table.importId);

    // Offer to include rows if there are any for the tables on the canvas
    function updateRowsOption(isSql, existing) {
        const count = host.getTables().reduce((total, table) => total + (rowsOf(table)?.rows.length || 0), 0);
        byId('export-rows-option').style.display = isSql && count > 0 ? '' : 'none';
        byId('export-rows-label').textContent =
            `Include the ${plural(count, 'imported row')} as INSERT statements. Rows are forgotten when you close or refresh this page.` +
            (existing === 'skip' ? ' They are also added to tables that already exist.' : '');
    }

    function insertStatements(dialect) {
        return byId('export-rows').checked ? ImportCore.toInserts(host.getTables(), rowsOf, dialect) : '';
    }

    // ---- Events ----

    // `getTables` returns the tables on the canvas and `addTables` puts new ones there
    function init(newHost) {
        host = newHost;
        const modal = byId('import-file-modal');
        const input = byId('import-file');

        input.addEventListener('change', () => {
            addFiles([...input.files]);
            // So that choosing the same file again counts as a change
            input.value = '';
        });
        byId('import-stop').addEventListener('click', stopReading);
        byId('import-file-modal-close').addEventListener('click', close);
        byId('import-file-modal-cancel').addEventListener('click', close);
        byId('import-file-modal-create').addEventListener('click', createTables);

        // However it was closed, stop the workers and forget the files
        modal.addEventListener('close', () => { if (!isOpen()) reset(); });
        modal.addEventListener('dragover', event => {
            event.preventDefault();
            modal.classList.add('is-dropping');
        });
        modal.addEventListener('dragleave', event => {
            if (!modal.contains(event.relatedTarget)) modal.classList.remove('is-dropping');
        });
        modal.addEventListener('drop', event => {
            event.preventDefault();
            modal.classList.remove('is-dropping');
            addFiles([...event.dataTransfer.files]);
        });
        document.addEventListener('paste', event => {
            if (!isOpen() || event.target.closest?.('input[type=text], input[type=number], textarea')) return;
            const files = [...event.clipboardData.files].filter(file => !file.type.startsWith('image/'));
            const text = event.clipboardData.getData('text/plain');
            if (text.trim()) addFiles([new File([text], 'pasted_table')]);
            else addFiles(files);
        });

        byId('import-header-row').addEventListener('change', event => changeHeaderRow(Number(event.target.value)));
        byId('import-encoding').addEventListener('change', event => changeEncoding(event.target.value));
        byId('table-name-from-file').addEventListener('input', event => {
            selected.name = event.target.value;
            renderEntries();
            updateRelationships();
        });
        byId('import-all-columns').addEventListener('change', event => {
            selected.columns.forEach(column => { column.include = event.target.checked; });
            renderColumns();
            updateRelationships();
        });
        colorOptions().forEach(option => {
            option.addEventListener('change', () => { selected.color = option.value; });
        });
    }

    root.ImportDialog = { init, open, updateRowsOption, insertStatements };
})(window);
