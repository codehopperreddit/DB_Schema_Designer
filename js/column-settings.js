// The settings in the column and table dialogs that end up in the exported SQL: size,
// unique, auto-increment, default, comment, foreign key rules and indexes.
(function (root) {
    const element = id => document.getElementById(id);

    const DEFAULT_HINTS = {
        boolean: 'true or false',
        date: 'A date like 2025-01-31, or CURRENT_DATE',
        datetime: 'A date and time like 2025-01-31 09:30, or CURRENT_TIMESTAMP',
        timestamp: 'A date and time like 2025-01-31 09:30, or CURRENT_TIMESTAMP',
        timestamptz: 'A date and time like 2025-01-31 09:30, or CURRENT_TIMESTAMP',
        time: 'A time like 09:30, or CURRENT_TIME',
        uuid: 'gen_random_uuid() to make a new one for each row, or a fixed UUID',
        json: 'JSON such as {} or []'
    };
    const TEXT_HINT = "Text without quotes. Type '' for an empty text.";

    // Show only the fields that fit the chosen type
    function updateFields() {
        const type = element('column-type').value;
        const canAutoIncrement = Schema.canAutoIncrement({ type });
        const isAutoIncrement = canAutoIncrement && element('column-auto-increment').checked;
        const isNumber = canAutoIncrement || ['decimal', 'float', 'double', 'real'].includes(type);

        const show = (id, isShown) => { element(id).style.display = isShown ? '' : 'none'; };
        show('column-length-row', ['varchar', 'char'].includes(type));
        show('column-precision-row', type === 'decimal');
        show('column-auto-increment-row', canAutoIncrement);
        show('column-default-row', !isAutoIncrement && type !== 'blob');

        element('column-length').max = type === 'char' ? Schema.MAX_CHAR_LENGTH : Schema.MAX_VARCHAR_LENGTH;
        element('column-default-hint').textContent = DEFAULT_HINTS[type] || (isNumber ? 'A number' : TEXT_HINT);
    }

    // Fill the size fields. The type list must already show the column's type.
    function showType(column) {
        const { length, precision, scale } = Schema.resolveType(column);
        element('column-length').value = length || Schema.DEFAULT_VARCHAR_LENGTH;
        element('column-precision').value = precision || Schema.DEFAULT_PRECISION;
        element('column-scale').value = scale ?? Schema.DEFAULT_SCALE;
        updateFields();
    }

    // Fill all the fields from a column
    function showColumn(column) {
        element('column-unique').checked = Boolean(column.isUnique);
        element('column-auto-increment').checked = Boolean(column.isAutoIncrement);
        element('column-default').value = column.default ?? '';
        element('column-comment').value = column.comment || '';

        const reference = column.references || {};
        element('references-on-delete').value = reference.onDelete || '';
        element('references-on-update').value = reference.onUpdate || '';
        element('references-name').value = reference.name || '';
        showType(column);
    }

    // Read the fields that apply to the type. Returns { values } or, if one is wrong, its
    // { field, error }.
    function readColumn(type) {
        const values = {};

        if (type === 'varchar' || type === 'char') {
            const max = type === 'char' ? Schema.MAX_CHAR_LENGTH : Schema.MAX_VARCHAR_LENGTH;
            values.length = Number(element('column-length').value);
            if (!Schema.isIntegerBetween(values.length, 1, max)) {
                return { field: element('column-length'), error: `Enter a length from 1 to ${max}.` };
            }
        }
        if (type === 'decimal') {
            const scale = element('column-scale').value;
            values.precision = Number(element('column-precision').value);
            values.scale = scale === '' ? NaN : Number(scale);
            if (!Schema.isIntegerBetween(values.precision, 1, Schema.MAX_PRECISION)) {
                return { field: element('column-precision'), error: `Enter from 1 to ${Schema.MAX_PRECISION} total digits.` };
            }
            const maxScale = Math.min(values.precision, Schema.MAX_SCALE);
            if (!Schema.isIntegerBetween(values.scale, 0, maxScale)) {
                return { field: element('column-scale'), error: `Enter from 0 to ${maxScale} digits after the point.` };
            }
        }

        if (element('column-unique').checked) values.isUnique = true;
        if (element('column-auto-increment').checked && Schema.canAutoIncrement({ type })) {
            values.isAutoIncrement = true;
        }

        const defaultValue = element('column-default').value;
        if (defaultValue !== '' && !values.isAutoIncrement && type !== 'blob') {
            values.default = defaultValue;
            const { error } = Schema.defaultSql({ type, ...values }, 'postgres');
            if (error) return { field: element('column-default'), error: `The default value ${error}.` };
        }

        const comment = element('column-comment').value.trim();
        if (comment) values.comment = comment;
        return { values };
    }

    function readReference() {
        const reference = {};
        const onDelete = element('references-on-delete').value;
        const onUpdate = element('references-on-update').value;
        const name = element('references-name').value.trim();
        if (onDelete) reference.onDelete = onDelete;
        if (onUpdate) reference.onUpdate = onUpdate;
        if (name) reference.name = name;
        return reference;
    }

    // Columns that together form one foreign key have the same rules. Returns whether any changed.
    function shareRules(table, column) {
        const reference = column.references;
        if (!reference || !reference.name) return false;

        const others = table.columns.filter(other => other !== column && other.references &&
            other.references.name === reference.name && other.references.table === reference.table);
        others.forEach(other => {
            ['onDelete', 'onUpdate'].forEach(key => {
                if (reference[key]) other.references[key] = reference[key];
                else delete other.references[key];
            });
        });
        return others.length > 0;
    }

    // The indexes being edited in the table dialog. They are copied to the table on save.
    let indexes = [];
    let indexColumns = [];

    function showIndexes(table) {
        indexColumns = table ? table.columns.map(column => column.name) : [];
        indexes = ((table && table.indexes) || []).map(index => ({ ...index, columns: [...index.columns] }));
        element('table-indexes').style.display = indexColumns.length > 0 ? '' : 'none';
        renderIndexes();
    }

    function renderIndexes() {
        element('table-index-list').replaceChildren(...indexes.map(renderIndex));
    }

    function changeIndexes() {
        renderIndexes();
        // Tells the dialog that closing it would lose something
        element('table-indexes').dispatchEvent(new Event('change', { bubbles: true }));
    }

    function renderIndex(index, position) {
        const row = document.createElement('div');
        row.className = 'table-index';

        const button = (text, label, onClick) => {
            const el = document.createElement('button');
            el.type = 'button';
            el.textContent = text;
            el.setAttribute('aria-label', label);
            el.addEventListener('click', () => {
                onClick();
                changeIndexes();
            });
            return el;
        };

        const kind = document.createElement('select');
        kind.setAttribute('aria-label', `Kind of index ${position + 1}`);
        kind.add(new Option('Index', ''));
        kind.add(new Option('Unique', 'unique'));
        kind.value = index.isUnique ? 'unique' : '';
        kind.addEventListener('change', () => { index.isUnique = kind.value === 'unique'; });

        const chips = index.columns.map(name => {
            const chip = document.createElement('span');
            chip.className = 'table-index-column';
            chip.append(name, button('×', `Remove ${name} from index ${position + 1}`, () => {
                index.columns = index.columns.filter(other => other !== name);
            }));
            return chip;
        });

        const add = document.createElement('select');
        add.setAttribute('aria-label', `Add a column to index ${position + 1}`);
        add.add(new Option('Add column…', ''));
        indexColumns.filter(name => !index.columns.includes(name)).forEach(name => add.add(new Option(name, name)));
        add.addEventListener('change', () => {
            index.columns.push(add.value);
            changeIndexes();
        });

        row.append(kind, ...chips);
        if (add.options.length > 1) row.append(add);
        row.append(button('Remove', `Remove index ${position + 1}`, () => { indexes.splice(position, 1); }));
        return row;
    }

    function saveIndexes(table) {
        const complete = indexes.filter(index => index.columns.length > 0);
        if (complete.length > 0) table.indexes = complete;
        else delete table.indexes;
    }

    function init() {
        element('column-type').addEventListener('change', updateFields);
        element('column-auto-increment').addEventListener('change', updateFields);
        element('table-index-add').addEventListener('click', () => {
            indexes.push({ name: '', columns: [], isUnique: false });
            changeIndexes();
        });
    }

    root.ColumnSettings = {
        init, showType, showColumn, readColumn, readReference, shareRules, showIndexes, saveIndexes
    };
})(self);
