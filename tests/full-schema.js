// A schema that uses every column setting, for running the export on real databases.
const { normalizeSchema } = require('../js/schema.js');

module.exports = () => normalizeSchema({
    tables: {
        orders: {
            name: 'orders',
            columns: [
                { name: 'id', type: 'bigint', isPrimaryKey: true, isAutoIncrement: true },
                {
                    name: 'user_id', type: 'int', isNotNull: true, isForeignKey: true,
                    references: { table: 'users', column: 'id', onDelete: 'CASCADE', onUpdate: 'RESTRICT' }
                },
                { name: 'price', type: 'decimal', precision: 10, scale: 2, default: '12.75' },
                { name: 'status', type: 'varchar', length: 20, default: 'it\'s \\ new', comment: 'Bob\'s \\ status' },
                { name: 'note', type: 'text', default: "''" },
                { name: 'paid', type: 'boolean', default: 'false' },
                { name: 'day', type: 'date', default: 'CURRENT_DATE' },
                { name: 'at', type: 'time', default: '09:30' },
                { name: 'created', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
                { name: 'changed', type: 'timestamptz', default: 'now()' },
                { name: 'data', type: 'json', default: '{"a": 1}' },
                { name: 'rate', type: 'double', default: '1.5' },
                { name: 'token', type: 'uuid', default: '00000000-0000-4000-8000-000000000000' }
            ],
            indexes: [{ columns: ['status', 'created'] }, { name: 'one per day', columns: ['user_id', 'day'], isUnique: true }]
        },
        users: {
            name: 'users',
            columns: [
                { name: 'id', type: 'int', isPrimaryKey: true, isAutoIncrement: true },
                { name: 'email', type: 'varchar', isUnique: true },
                { name: 'order', type: 'smallint' }
            ]
        },
        lines: {
            name: 'order_lines',
            columns: [
                { name: 'order_id', type: 'bigint', isPrimaryKey: true, isForeignKey: true, references: { table: 'orders', column: 'id' } },
                { name: 'line', type: 'int', isPrimaryKey: true }
            ]
        },
        notes: {
            name: 'line_notes',
            columns: [
                { name: 'line', type: 'int', isForeignKey: true, references: { table: 'lines', column: 'line', name: 'fk_line', onDelete: 'SET NULL' } },
                { name: 'order_id', type: 'bigint', isForeignKey: true, references: { table: 'lines', column: 'order_id', name: 'fk_line' } }
            ]
        }
    }
});
