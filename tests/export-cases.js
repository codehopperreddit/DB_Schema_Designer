// Schemas for checking that the problems the designer reports match what a database does.
// Each case lists the databases that reject it, then the ones that run it but don't create
// what was drawn, such as PostgreSQL cutting off a long name.
const { normalizeSchema } = require('../js/schema.js');

const column = (name, type, settings = {}) => ({ name, type, ...settings });
const primaryKey = (name = 'id', type = 'int', settings = {}) => column(name, type, { isPrimaryKey: true, ...settings });
const foreignKey = (name, type, table, target = 'id', rules = {}, settings = {}) =>
    column(name, type, { isForeignKey: true, references: { table, column: target, ...rules }, ...settings });
const table = (name, columns, indexes) => ({ name, columns, indexes });

const ALL = ['postgres', 'mysql', 'sqlite'];
const LONG = 'a'.repeat(40);

const orderItems = table('order_items', [primaryKey('order_id'), primaryKey('line')]);
const users = table('users', [primaryKey(), column('email', 'varchar', { isUnique: true }), column('city', 'text')]);

const cases = {
    'two tables with one name': [ALL, { a: users, b: users }],
    'a foreign key to a primary key': [[], { a: users, b: table('orders', [foreignKey('u', 'int', 'a')]) }],
    'a foreign key to a unique column': [[], { a: users, b: table('orders', [foreignKey('u', 'varchar', 'a', 'email')]) }],
    // SQLite only notices when rows are added
    'a foreign key to a plain column': [ALL, { a: table('p', [primaryKey(), column('n', 'int')]), b: table('c', [foreignKey('p', 'int', 'a', 'n')]) }],
    'a foreign key of another type': [['postgres', 'mysql'], { a: users, b: table('orders', [foreignKey('u', 'varchar', 'a')]) }],
    'a foreign key to a wider integer': [['mysql'], { a: table('p', [primaryKey('id', 'bigint')]), b: table('c', [foreignKey('p', 'int', 'a')]) }],
    'a foreign key to part of a key': [ALL, { a: orderItems, b: table('c', [foreignKey('l', 'int', 'a', 'line')]) }],
    'a foreign key with two columns': [[], {
        a: orderItems,
        // Listed in the other order than the key
        b: table('c', [foreignKey('l', 'int', 'a', 'line', { name: 'fk_item' }), foreignKey('o', 'int', 'a', 'order_id', { name: 'fk_item' })])
    }],
    'a table that references itself': [[], { a: table('staff', [primaryKey(), foreignKey('boss', 'int', 'a')]) }],
    'tables that reference each other': [[], { a: table('a', [primaryKey(), foreignKey('b', 'int', 'b')]), b: table('b', [primaryKey(), foreignKey('a', 'int', 'a')]) }],
    'a json primary key': [['postgres', 'mysql'], { a: table('t', [primaryKey('id', 'json')]) }],
    'a text primary key': [['mysql'], { a: table('t', [primaryKey('id', 'text')]) }],
    'a unique text column': [['mysql'], { a: table('t', [primaryKey(), column('c', 'text', { isUnique: true })]) }],
    'an index on a text column': [['mysql'], { a: table('t', [primaryKey(), column('c', 'text')], [{ columns: ['c'] }]) }],
    'a long varchar key': [['mysql'], { a: table('t', [primaryKey('id', 'varchar', { length: 1000 })]) }],
    'the longest varchar key': [[], { a: table('t', [primaryKey('id', 'varchar', { length: 767 })]) }],
    'a row that is too long': [['mysql'], { a: table('t', [primaryKey(), column('a', 'varchar(10000)'), column('b', 'varchar(10000)')]) }],
    'a table name with 70 characters': [['mysql'], { a: table('x'.repeat(70), [primaryKey()]) }, ['postgres']],
    'long names with two foreign keys': [[], {
        a: table('p', [primaryKey()]),
        b: table(LONG, [foreignKey('reference_number_one_x_first', 'int', 'a'), foreignKey('reference_number_one_x_second', 'int', 'a')])
    }],
    'one constraint name in two tables': [[], {
        a: table('p', [primaryKey()]),
        b: table('c', [foreignKey('p', 'int', 'a', 'id', { name: 'fk_p' })]),
        c: table('d', [foreignKey('p', 'int', 'a', 'id', { name: 'fk_p' })])
    }],
    'auto-increment': [[], { a: table('t', [primaryKey('id', 'bigint', { isAutoIncrement: true }), column('c', 'int')]) }],
    'auto-increment outside a key': [['mysql'], { a: table('t', [primaryKey(), column('c', 'int', { isAutoIncrement: true })]) }, ['sqlite']],
    'a comment and a default with quotes': [[], { a: table('t', [column('c', 'varchar', { default: "it's \\ here", comment: "Bob's \\ note" })]) }],
    'a default that isn\'t a number': [[], { a: table('t', [column('c', 'int', { default: 'abc' })]) }, ALL],
    'a default longer than the column': [[], { a: table('t', [column('c', 'varchar', { length: 3, default: 'abcd' })]) }, ALL],
    'a type from another database': [['mysql'], { a: table('t', [column('c', 'inet')]) }],
    'an unknown type': [['postgres', 'mysql'], { a: table('t', [column('c', 'banana')]) }]
};

module.exports = Object.entries(cases).map(([name, [rejectedBy, tables, changedBy = []]]) => ({
    name,
    rejectedBy,
    changedBy,
    schema: () => normalizeSchema({ tables: JSON.parse(JSON.stringify(tables)) })
}));
