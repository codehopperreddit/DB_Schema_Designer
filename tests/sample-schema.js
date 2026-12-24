// A schema with the cases that are easy to get wrong in SQL: every type, a composite
// key, reserved words, spaces, quotes, and a table that references a later one.
const { normalizeSchema } = require('../js/schema.js');

const types = ['int', 'varchar', 'text', 'boolean', 'date', 'datetime', 'float', 'double', 'decimal', 'json', 'blob'];

module.exports = () => normalizeSchema({
    tables: {
        order: {
            name: 'order',
            columns: [
                { name: 'id', type: 'int', isPrimaryKey: true, isNotNull: true },
                { name: 'user', type: 'int', isForeignKey: true, references: { table: 'users', column: 'id' } }
            ]
        },
        users: {
            name: 'users',
            columns: [
                { name: 'id', type: 'int', isPrimaryKey: true },
                { name: 'first name', type: 'varchar', length: 80 },
                { name: 'odd"`name', type: 'text' }
            ]
        },
        items: {
            name: 'order_items',
            columns: [
                { name: 'order_id', type: 'int', isPrimaryKey: true, isForeignKey: true, references: { table: 'order', column: 'id' } },
                { name: 'line', type: 'int', isPrimaryKey: true }
            ]
        },
        types: {
            name: 'all_types',
            columns: types.map(type => ({ name: `c_${type}`, type }))
        }
    }
});
