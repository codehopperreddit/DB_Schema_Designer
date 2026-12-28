const test = require('node:test');
const assert = require('node:assert/strict');
const SchemaImport = require('../js/schema-import.js');
const SqlParser = require('../js/sql-parser.js');
const Dbml = require('../js/dbml.js');
const SchemaHistory = require('../js/history.js');
const AiPrompt = require('../js/ai-prompt.js');
const Templates = require('../js/templates.js');
const { displayType, toSql } = require('../js/schema.js');
const fullSchema = require('./full-schema.js');

// Short form of a schema: { users: ['id int pk', 'boss int -> users.id'] }
function summary({ tables }) {
    return Object.fromEntries(Object.values(tables).map(table => [table.name, table.columns.map(column => [
        column.name,
        displayType(column),
        column.isPrimaryKey && 'pk',
        column.isNotNull && 'not null',
        column.references && `-> ${tables[column.references.table].name}.${column.references.column}`
    ].filter(Boolean).join(' '))]));
}

const POSTGRES_DUMP = `
\\restrict abc
SET client_encoding = 'UTF8';
CREATE TYPE public.mood AS ENUM ('sad', 'it''s fine');
CREATE FUNCTION public.f() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN; CREATE TABLE nope (id int); END;
$$;
CREATE TABLE public.users (
    id integer NOT NULL,
    email character varying(120) DEFAULT 'a;b'::character varying NOT NULL,
    mood public.mood,
    tags text[],
    created_at timestamp without time zone DEFAULT now(),
    CONSTRAINT email_check CHECK (((email)::text <> ''::text))
);
CREATE TABLE public."Orders" (id integer NOT NULL, user_id integer, total numeric(10,2) DEFAULT 0);
ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);
COPY public.users (id, email) FROM stdin;
1\tit's; CREATE TABLE nope (id int);
\\.
ALTER TABLE ONLY public.users ADD CONSTRAINT users_pkey PRIMARY KEY (id);
CREATE UNIQUE INDEX orders_idx ON public."Orders" USING btree (user_id, total);
ALTER TABLE ONLY public."Orders"
    ADD CONSTRAINT orders_user_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
COMMENT ON COLUMN public.users.email IS 'Login name';
`;

test('SQL import reads a PostgreSQL dump', () => {
    assert.deepEqual(summary(SchemaImport.parse(POSTGRES_DUMP)), {
        users: [
            'id int pk not null', 'email varchar(120) not null', 'mood varchar(255)', 'tags text',
            'created_at timestamp'
        ],
        Orders: ['id int not null', 'user_id int -> users.id', 'total decimal(10,2)']
    });
});

test('SQL import keeps defaults, comments, indexes and delete rules for the designer', () => {
    const { tables: [users, orders], foreignKeys: [key] } = SqlParser.parse(POSTGRES_DUMP);
    const [id, email, , , createdAt] = users.columns;
    assert.equal(id.isAutoIncrement, true);
    assert.equal(email.default, 'a;b');
    assert.equal(email.comment, 'Login name');
    assert.equal(createdAt.default, 'CURRENT_TIMESTAMP');
    assert.equal(orders.columns[2].default, '0');
    assert.deepEqual(orders.indexes, [{ name: 'orders_idx', columns: ['user_id', 'total'], isUnique: true }]);
    assert.equal(key.onDelete, 'CASCADE');
});

test('SQL import reads a MySQL dump', () => {
    const schema = SchemaImport.parse(`
        /*!40101 SET NAMES utf8 */;
        # the shop's tables
        CREATE TABLE \`items\` (
          \`id\` int(11) unsigned NOT NULL COMMENT 'it\\'s; the key',
          \`order\` int(11) unsigned DEFAULT NULL,
          key varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin,
          \`active\` tinyint(1) NOT NULL DEFAULT '1',
          \`size\` enum('s','m') DEFAULT 's',
          \`body\` longtext,
          \`changed\` datetime(6) DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
          KEY \`by_key\` (\`key\`(10)),
          CONSTRAINT \`fk\` FOREIGN KEY (\`order\`) REFERENCES \`orders\` (\`id\`) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8;
        INSERT INTO \`items\` VALUES (1,'CREATE TABLE \\'x\\' (id int);');
        DELIMITER ;;
        CREATE TRIGGER t BEFORE INSERT ON items FOR EACH ROW BEGIN SET NEW.x = 1; END ;;
        DELIMITER ;
        CREATE TABLE \`orders\` (\`id\` int(11) unsigned NOT NULL);
        ALTER TABLE \`items\` ADD PRIMARY KEY (\`id\`), ADD KEY \`o\` (\`order\`);
        ALTER TABLE \`items\` MODIFY \`id\` int(11) unsigned NOT NULL AUTO_INCREMENT;
        ALTER TABLE \`orders\` ADD PRIMARY KEY (\`id\`);`);
    assert.deepEqual(summary(schema), {
        items: [
            'id int unsigned pk not null', 'order int unsigned -> orders.id', 'key varchar(50)', 'active boolean not null',
            'size varchar(255)', 'body text', 'changed datetime'
        ],
        orders: ['id int unsigned pk not null']
    });
    assert.ok(schema.warnings.some(warning => /items\.size: list of allowed values/.test(warning)));
});

test('SQL import reads a SQL Server script without semicolons', () => {
    assert.deepEqual(summary(SchemaImport.parse(`
        CREATE TABLE [dbo].[Users](
            [Id] [int] IDENTITY(1,1) NOT NULL,
            [Full Name] [nvarchar](100) NULL,
            [Bio] [nvarchar](max) NULL,
            CONSTRAINT [PK_Users] PRIMARY KEY CLUSTERED ([Id] ASC) WITH (PAD_INDEX = OFF) ON [PRIMARY]
        ) ON [PRIMARY]
        GO
        CREATE TABLE [dbo].[Posts]([UserId] [int] NOT NULL, [Score] [decimal](5, 1))
        GO
        ALTER TABLE [dbo].[Posts] WITH CHECK ADD CONSTRAINT [FK] FOREIGN KEY([UserId]) REFERENCES [dbo].[Users] ([Id])
        GO`)), {
        Users: ['Id int pk not null', 'Full Name varchar(100)', 'Bio text'],
        Posts: ['UserId int not null -> Users.Id', 'Score decimal(5,1)']
    });
});

test('SQL import links self-references, composite keys and keys without a target column', () => {
    const schema = SchemaImport.parse(`
        CREATE TABLE line_notes (order_id int, line int, FOREIGN KEY (order_id, line) REFERENCES lines);
        CREATE TABLE lines (order_id int, line int, PRIMARY KEY (order_id, line));
        CREATE TABLE staff (id INTEGER PRIMARY KEY AUTOINCREMENT, manager_id int REFERENCES staff)`);
    assert.deepEqual(summary(schema), {
        line_notes: ['order_id int -> lines.order_id', 'line int -> lines.line'],
        lines: ['order_id int pk', 'line int pk'],
        staff: ['id int pk', 'manager_id int -> staff.id']
    });
});

test('import reports what it leaves out', () => {
    const { warnings } = SchemaImport.parse(`
        CREATE TABLE a (id int, b_id int REFERENCES missing (id), id text, total int CHECK (total > 0));
        CREATE VIEW v AS SELECT 1;`);
    assert.match(warnings.join('\n'), /a\.b_id points to missing/);
    assert.match(warnings.join('\n'), /a\.id is defined twice/);
    assert.match(warnings.join('\n'), /CHECK rule/);
    assert.match(warnings.join('\n'), /view/);
});

test('tables with the same name in two database schemas are both kept', () => {
    assert.deepEqual(summary(SchemaImport.parse(`
        CREATE TABLE auth.users (id int primary key);
        CREATE TABLE public.users (id int primary key, auth_id int references auth.users(id));`)), {
        auth_users: ['id int pk'],
        public_users: ['id int pk', 'auth_id int -> auth_users.id']
    });
});

test('text that is not a schema is refused with a reason', () => {
    assert.throws(() => SchemaImport.parse('hello'), /not a JSON schema/);
    assert.throws(() => SchemaImport.parse("CREATE TABLE a (\n id int DEFAULT 'x\n);"), /line 2 is never closed/);
    assert.throws(() => SchemaImport.parse('Table a {\n id int\n'), /Expected "}"/);
});

test('the code is found inside an answer from an AI', () => {
    const answer = 'Here you go:\n\n```sql\nCREATE TABLE a (id int PRIMARY KEY);\n```\n\nIt\'s ready!';
    assert.deepEqual(summary(SchemaImport.parse(answer)), { a: ['id int pk'] });
});

test('imported tables don\'t overlap, and known tables keep their place and color', () => {
    const sql = Array.from({ length: 30 }, (_, i) =>
        `CREATE TABLE t${i} (id int primary key, other int references t${(i * 7) % 30});`).join('\n');
    const existing = { table_1: { name: 'T3', x: 5, y: 6, color: '#e74c3c' } };
    const tables = Object.values(SchemaImport.parse(sql, existing).tables);
    const known = tables.find(table => table.name === 't3');
    assert.deepEqual([known.x, known.y, known.color], [5, 6, '#e74c3c']);
    const overlaps = (a, b) => Math.abs(a.x - b.x) < 200 && Math.abs(a.y - b.y) < 180;
    tables.forEach((a, i) => tables.slice(i + 1).forEach(b => assert.ok(!overlaps(a, b), `${a.name} ${b.name}`)));
});

test('DBML import reads tables, settings and every kind of reference', () => {
    const schema = SchemaImport.parse(`
        // A comment
        Project shop { database_type: 'PostgreSQL' }
        Enum status { new [note: 'x'] done }
        Table core.users as U [headercolor: #E74C3C] {
          id int [pk, increment]
          "full name" varchar(80) [not null, default: 'it\\'s']
          seen "timestamp with time zone"
          Note: 'People'
        }
        Table orders {
          id int [primary key]
          user_id int [ref: > U.id]
          state status
          indexes { (id, user_id) [unique, name: 'by_user'] }
        }
        Table profiles { user_id int [unique] }
        Table notes { order_id int }
        Ref: U.id - profiles.user_id
        Ref late { orders.id < notes.order_id [delete: cascade] }
        Ref: orders.id <> core.users.id
        TableGroup g { orders }`);
    assert.deepEqual(summary(schema), {
        users: ['id int pk', 'full name varchar(80) not null', 'seen timestamptz'],
        orders: ['id int pk', 'user_id int -> users.id', 'state varchar(255)'],
        profiles: ['user_id int -> users.id'],
        notes: ['order_id int -> orders.id']
    });
    assert.equal(schema.tables.table_1.color, '#E74C3C');
    assert.match(schema.warnings.join('\n'), /many-to-many/);
});

test('exported DBML can be read again', () => {
    const column = (name, type, more) => ({ name, type, isPrimaryKey: false, isNotNull: false, ...more });
    const to = (table, name, more) => ({ isForeignKey: true, references: { table, column: name, ...more } });
    const dbml = Dbml.fromSchema({
        tables: {
            a: {
                id: 'a', name: 'order lines', color: '#3498db',
                columns: [column('id', 'int', { isPrimaryKey: true, isAutoIncrement: true }), column('no', 'int', { isPrimaryKey: true })]
            },
            b: {
                id: 'b', name: 'notes', color: '#3498db',
                columns: [
                    column('line_id', 'int', to('a', 'id', { name: 'fk', onDelete: 'SET NULL' })),
                    column('line_no', 'int', to('a', 'no', { name: 'fk', onDelete: 'SET NULL' })),
                    column('code', 'varchar', { length: 9, isUnique: true, default: '007', comment: 'it\'s\nlong' }),
                    column('at', 'timestamp with time zone', { default: 'CURRENT_TIMESTAMP', isNotNull: true }),
                    column('total', 'decimal(9,2)', { default: '-1.5' })
                ],
                indexes: [{ name: 'i', columns: ['code', 'at'], isUnique: false }]
            }
        }
    }, displayType);
    const { tables: [lines, notes], foreignKeys } = Dbml.parse(dbml);
    assert.equal(lines.name, 'order lines');
    assert.equal(lines.columns[0].isAutoIncrement, true);
    assert.equal(foreignKeys.length, 1);
    assert.deepEqual(foreignKeys[0].columns, ['line_id', 'line_no']);
    assert.deepEqual(foreignKeys[0].targetColumns, ['id', 'no']);
    assert.equal(foreignKeys[0].onDelete, 'SET NULL');
    const [, , code, at, total] = notes.columns;
    assert.deepEqual([code.default, code.isUnique, code.comment], ['007', true, 'it\'s long']);
    assert.deepEqual([at.default, at.isNotNull], ['CURRENT_TIMESTAMP', true]);
    assert.match(at.type.words.join(' '), /^timestamp/);
    assert.deepEqual([total.default, total.type.args], ['-1.5', ['9', '2']]);
    assert.deepEqual(notes.indexes, [{ name: 'i', columns: ['code', 'at'], isUnique: false }]);
});

test('every column setting survives an export and import', () => {
    const settings = ({ tables }) => Object.values(tables).map(table => ({
        name: table.name,
        columns: table.columns.map(column => [
            // PostgreSQL has no datetime, and now() is the same as CURRENT_TIMESTAMP
            column.name, displayType(column).replace('datetime', 'timestamp'), column.isPrimaryKey, column.isNotNull,
            Boolean(column.isUnique), Boolean(column.isAutoIncrement), column.comment,
            column.default && column.default.replace('now()', 'CURRENT_TIMESTAMP')
        ]),
        indexes: (table.indexes || []).map(({ columns, isUnique }) => [columns, isUnique]),
        links: table.columns.filter(column => column.references).map(({ references }) =>
            [tables[references.table].name, references.column, references.onUpdate])
    })).sort((a, b) => a.name.localeCompare(b.name));

    const schema = fullSchema();
    [toSql(schema, 'postgres'), Dbml.fromSchema(schema, displayType)].forEach(text => {
        const again = SchemaImport.parse(text);
        assert.deepEqual(again.warnings, []);
        assert.deepEqual(settings(again), settings(schema));
    });
});

test('every template imports completely', () => {
    Templates.forEach(template => {
        const { tables, relationships, warnings } = SchemaImport.parse(template.dbml);
        assert.deepEqual(warnings, [], template.name);
        assert.ok(Object.keys(tables).length >= 5 && relationships.length >= 4, template.name);
    });
});

test('the history undoes, redoes and forgets the oldest steps', () => {
    const history = SchemaHistory.create(2);
    history.reset('a');
    history.record('a');
    assert.equal(history.canUndo(), false);
    ['b', 'c', 'd'].forEach(history.record);
    assert.deepEqual([history.undo(), history.undo(), history.undo()], ['c', 'b', null]);
    assert.equal(history.redo(), 'c');
    history.record('x');
    assert.equal(history.canRedo(), false);
    assert.equal(history.undo(), 'c');
});

test('the AI prompt includes the current schema only when it is given', () => {
    assert.match(AiPrompt.create('a library'), /Design .*a library/);
    assert.doesNotMatch(AiPrompt.create('a library'), /current schema/);
    assert.match(AiPrompt.create('add fines', 'CREATE TABLE x ();'), /The current schema:[\s\S]*CREATE TABLE x/);
});
