const test = require('node:test');
const assert = require('node:assert/strict');
const {
    cleanName, parseDate, inferColumn, findHeaderRow, readTable, distinctHashes, suggestRelationships, findFreeSpot, toInserts
} = require('../js/import-core.js');

const typeOf = (values, name = 'value', options) => inferColumn(name, values, options).type;

test('columns get a type that holds all of their values', () => {
    const cases = [
        [['1', '-20'], 'int'],
        [['1', 'NULL', 'N/A', ''], 'int'],
        [['9876543210'], 'bigint'],
        [['98765432109876543210'], 'varchar'],
        [['19.99', '5', '$1,200.50'], 'decimal(12,2)'],
        [['1,50', '2,75'], 'decimal(12,2)'],
        [['1e5', '2'], 'double'],
        [['yes', 'no'], 'boolean'],
        [['Y', 'N'], 'boolean'],
        [['F', 'F'], 'varchar'],
        [['0', '1'], 'int'],
        [['2024-01-05', '2024-02-29'], 'date'],
        [['2024-01-05T10:30:00Z', '2024-01-06'], 'datetime'],
        [['5-Jan-2024', 'Jan 6, 2024'], 'date'],
        [['{"a":1}', '[]'], 'json'],
        [['x'.repeat(256)], 'text'],
        // Text that only starts like a number or a date
        [['12 Main St', '99 High Rd'], 'varchar'],
        [['555-1234'], 'varchar'],
        [['1.2.3', '2.0.1'], 'varchar'],
        [['Item 1', 'Item 2'], 'varchar'],
        [['2024-02-30'], 'varchar'],
        [['01234', '99999'], 'varchar'],
        [['', ''], 'varchar'],
        [[], 'varchar']
    ];
    cases.forEach(([values, type]) => assert.equal(typeOf(values), type, JSON.stringify(values).slice(0, 80)));
    assert.equal(typeOf(['0', '1'], 'is_active'), 'boolean');
    assert.equal(typeOf(['5551234567'], 'phone'), 'varchar');
    assert.equal(typeOf([], 'user_id'), 'int');
    assert.equal(inferColumn('id', ['3f2504e0-4f89-11d3-9a0c-0305e82c3301']).length, 36);
});

test('values after the first rows still count', () => {
    const start = Array(1000).fill('1');
    assert.equal(typeOf([...start, '2.5']), 'decimal(11,1)');
    assert.equal(typeOf([...start, 'x'.repeat(300)]), 'text');
    assert.equal(inferColumn('n', [...start, '']).blanks, 1);
});

test('NA is a value in a text column', () => {
    assert.equal(inferColumn('country', ['NA', 'US', '']).blanks, 1);
});

test('dates are read day first or month first, whichever fits', () => {
    assert.equal(inferColumn('d', ['25/12/2024', '01/02/2024']).dayFirst, true);
    assert.equal(inferColumn('d', ['12/25/2024', '01/02/2024']).dayFirst, false);
    assert.equal(inferColumn('d', ['12/25/2024']).ambiguousDates, false);
    assert.equal(inferColumn('d', ['01/02/2024']).ambiguousDates, true);
    assert.equal(inferColumn('d', ['25/12/2024', '12/25/2024']).type, 'varchar');
    assert.deepEqual(parseDate('01/02/2024', true), { date: '2024-02-01', time: null });
    assert.deepEqual(parseDate('01/02/2024 3:04 PM', false), { date: '2024-01-02', time: '15:04:00' });
    assert.deepEqual(parseDate('2024-01-05T23:30:00-05:30'), { date: '2024-01-06', time: '05:00:00' });
});

test('names are clean and keep letters from any alphabet', () => {
    const names = { 'Total ($)': 'total', 'Città': 'citta', customerId: 'customer_id', '名前': '名前', '???': 'fallback' };
    Object.entries(names).forEach(([text, name]) => assert.equal(cleanName(text, 'fallback'), name));
});

test('the header row is found below titles, and missing headers are noticed', () => {
    const rows = text => text.split('\n').map(line => line.split(','));
    assert.equal(findHeaderRow(rows('id,name\n1,Ann')), 0);
    assert.equal(findHeaderRow(rows('Sales report\nid,name\n1,Ann')), 1);
    assert.equal(findHeaderRow(rows('region,2023,2024\nNorth,1,2')), 0);
    assert.equal(findHeaderRow(rows('1,Ann,30\n2,Bob,40')), -1);
    assert.equal(findHeaderRow(rows('id,name')), 0);
});

test('blank and repeated headers become separate columns', () => {
    const { columns, warnings } = readTable([['name', 'name', '', ''], ['a', 'b', 'c', '']], 0, 'people');
    assert.deepEqual(columns.map(column => column.name), ['name', 'name_2', 'column_3']);
    assert.deepEqual(columns.map(column => column.samples[0]), ['a', 'b', 'c']);
    assert.match(warnings[0], /Column 3 has no header/);
});

test('rows of the wrong length are reported', () => {
    const { warnings } = readTable([['a', 'b'], ['1', '2', '3'], ['4'], ['5', '6']], 0, 't');
    assert.match(warnings[0], /^1 row had more cells/);
    assert.match(warnings[1], /^1 row had fewer cells/);
});

test('one column that identifies each row becomes the primary key', () => {
    const keys = (rows, name) => readTable(rows, 0, name).columns.filter(column => column.isPrimaryKey).map(column => column.name);
    assert.deepEqual(keys([['id', 'user_id'], ['1', '5'], ['2', '6']], 'orders'), ['id']);
    assert.deepEqual(keys([['name', 'customer_id'], ['a', '5'], ['b', '6']], 'customers'), ['customer_id']);
    assert.deepEqual(keys([['id'], ['1'], ['1']], 'orders'), []);
});

const makeTable = (id, name, columns) => ({
    id, name, isNew: true,
    columns: columns.map(([columnName, values, isPrimaryKey = false]) => {
        const { type } = inferColumn(columnName, values);
        return { name: columnName, type, isPrimaryKey, hashes: distinctHashes(values, type) };
    })
});

test('relationships are suggested when the name and the values match', () => {
    const customers = makeTable('c', 'customers', [['id', ['1', '2', '3'], true]]);
    const suggest = (...columns) => suggestRelationships([customers, makeTable('o', 'orders', [['id', ['1', '2'], true], ...columns])]);

    assert.deepEqual(suggest(['customer_id', ['1', '3', '3', '']]), [
        { source: 'o', sourceColumn: 'customer_id', target: 'c', targetColumn: 'id', total: 2, missing: 0 }
    ]);
    assert.equal(suggest(['billing_customer_id', ['1', '2', '9']])[0].missing, 1);
    assert.deepEqual(suggest(['quantity', ['1', '2']]), []);
    assert.deepEqual(suggest(['customer_id', ['7', '8', '9']]), []);
    assert.deepEqual(suggest(['customer_id', ['ann', 'bob']]), []);
});

test('two tables with the same key are linked one way', () => {
    const suggestions = suggestRelationships([
        makeTable('c', 'customers', [['customer_id', ['1', '2'], true]]),
        makeTable('p', 'profiles', [['customer_id', ['1', '2'], true]])
    ]);
    assert.deepEqual(suggestions.map(({ source, target }) => [source, target]), [['p', 'c']]);
});

test('a free spot does not touch other boxes', () => {
    const others = [{ x: 50, y: 50, width: 200, height: 300 }];
    const spot = findFreeSpot({ width: 200, height: 100 }, others, 1000);
    assert.ok(spot.x >= 310 && spot.y === 50, JSON.stringify(spot));
    assert.ok(findFreeSpot({ width: 900, height: 100 }, others, 1000).y >= 410);
});

test('INSERT statements escape text and report values that do not fit', () => {
    const table = {
        name: "o'hara", columns: [
            { name: 'n', type: 'int', importField: 0 },
            { name: 'note', type: 'varchar', length: 10, isNotNull: true, importField: 2 },
            { name: 'added later', type: 'int' }
        ]
    };
    const data = { rows: [['1', 'skipped', "it's \\ ok"], ['x', '', '']], formats: {} };
    assert.equal(toInserts([table], () => data, 'mysql'),
        "-- Check o'hara.n: 1 value does not fit int\n" +
        "INSERT INTO `o'hara` (`n`, `note`) VALUES\n  (1, 'it''s \\\\ ok'),\n  ('x', '');\n\n");
    assert.match(toInserts([table], () => data, 'postgres'), /\(1, 'it''s \\ ok'\)/);
    assert.equal(toInserts([table], () => undefined, 'postgres'), '');
});

test('values that would be changed or refused by a column are reported', () => {
    const fits = (type, value, settings) => {
        const table = { name: 't', columns: [{ name: 'c', type, ...settings, importField: 0 }] };
        return !toInserts([table], () => ({ rows: [[value]], formats: {} }), 'sqlite').startsWith('-- Check');
    };
    const cases = [
        ['smallint', '32767', '32768'],
        ['smallint', '-32768', '-32769'],
        ['tinyint unsigned', '255', '256'],
        ['int unsigned', '4294967295', '-1'],
        ['decimal', '12345678.90', '123456789', { precision: 10, scale: 2 }],
        ['decimal', '1.250', '1.255', { precision: 10, scale: 2 }],
        ['decimal(4,1)', '-999.9', '1000'],
        ['char', 'ab', 'abc', { length: 2 }],
        ['time', '09:30', '25:00'],
        ['uuid', '3f2504e0-4f89-11d3-9a0c-0305e82c3301', '3f2504e0']
    ];
    cases.forEach(([type, good, bad, settings]) => {
        assert.equal(fits(type, good, settings), true, `${type} ${good}`);
        assert.equal(fits(type, bad, settings), false, `${type} ${bad}`);
    });
});
