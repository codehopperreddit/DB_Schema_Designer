// Reads and writes DBML, the text format used by dbdiagram.io: https://dbml.dbdiagram.io/docs
// parse returns the draft described in schema-import.js.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.Dbml = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    const RULES = { cascade: 'CASCADE', 'set null': 'SET NULL', restrict: 'RESTRICT' };
    const TEXT_TYPE = /char|text|enum/i;

    // Tokens are { type, text, line }, where type is 'word', 'name' (double quotes),
    // 'string', 'expression' (backticks) or 'symbol'
    function tokenize(source) {
        const pattern = new RegExp([
            /(?<space>\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)/,
            /(?<long>'''(?:\\[\s\S]|[^\\])*?''')/,
            /(?<string>'(?:\\[\s\S]|[^'\\])*')/,
            /(?<name>"(?:\\[\s\S]|[^"\\])*")/,
            /(?<expression>`[^`]*`)/,
            /(?<word>#?[\p{L}\p{N}_]+(?:\.\d+)?)/,
            /(?<symbol>\??(?:<>|[<>])\??|[\s\S])/
        ].map(part => part.source).join('|'), 'gu');

        const tokens = [];
        let line = 1;
        for (const match of source.matchAll(pattern)) {
            const [type, raw] = Object.entries(match.groups).find(([, text]) => text !== undefined);
            if (/^['"`]$/.test(raw)) throw new Error(`The quote ${raw} on line ${line} is never closed.`);
            if (type !== 'space') {
                const size = { long: 3, string: 1, name: 1, expression: 1 }[type] || 0;
                const text = raw.slice(size, raw.length - size);
                tokens.push({
                    type: type === 'long' ? 'string' : type,
                    text: size && type !== 'expression' ? text.replace(/\\([\s\S])/g, '$1') : text,
                    line
                });
            }
            line += raw.split('\n').length - 1;
        }
        return tokens;
    }

    function parse(source) {
        const tokens = tokenize(source);
        const draft = { tables: [], foreignKeys: [], enums: new Set(), warnings: [] };
        const aliases = new Map();
        let index = 0;

        const peek = (offset = 0) => tokens[index + offset] || { type: 'end', text: '', line: tokens.at(-1)?.line };
        const next = () => tokens[index++] || peek();
        const isSymbol = (text, offset = 0) => peek(offset).type === 'symbol' && peek(offset).text === text;
        const isWord = (word, offset = 0) =>
            peek(offset).type === 'word' && peek(offset).text.toLowerCase() === word;

        function expect(symbol) {
            const token = next();
            if (token.type !== 'symbol' || token.text !== symbol) {
                throw new Error(`Expected "${symbol}" on line ${token.line}, but found "${token.text || 'the end'}".`);
            }
        }

        // Skip to the end of a { block }
        function skipBlock() {
            while (index < tokens.length && !isSymbol('{')) index++;
            for (let depth = 0; index < tokens.length; index++) {
                if (isSymbol('{')) depth++;
                if (isSymbol('}') && --depth === 0) {
                    index++;
                    return;
                }
            }
        }

        function qualifiedName() {
            const parts = [next().text];
            while (isSymbol('.')) {
                index++;
                parts.push(next().text);
            }
            return parts;
        }

        // [name: value, other] as a list of { name, tokens }
        function parseSettings() {
            const settings = [];
            if (!isSymbol('[')) return settings;
            index++;
            while (index < tokens.length && !isSymbol(']')) {
                const words = [];
                while (peek().type === 'word') words.push(next().text.toLowerCase());
                const value = [];
                if (isSymbol(':')) {
                    index++;
                    for (let depth = 0; index < tokens.length; index++) {
                        if (isSymbol('(')) depth++;
                        if (isSymbol(')')) depth--;
                        if (isSymbol(']') || (isSymbol(',') && depth === 0)) break;
                        value.push(peek());
                    }
                }
                settings.push({ name: words.join(' '), tokens: value, text: value.map(token => token.text).join(' ') });
                if (!isSymbol(',') && !isSymbol(']')) index++;
                if (isSymbol(',')) index++;
            }
            expect(']');
            return settings;
        }

        // schema.table.column or table.(a, b)
        function parseEndpoint() {
            const parts = [next().text];
            while (isSymbol('.')) {
                index++;
                if (isSymbol('(')) {
                    index++;
                    const columns = [];
                    while (index < tokens.length && !isSymbol(')')) {
                        if (isSymbol(',')) index++;
                        else columns.push(next().text);
                    }
                    expect(')');
                    return { table: parts, columns };
                }
                parts.push(next().text);
            }
            return { table: parts.slice(0, -1), columns: parts.slice(-1) };
        }

        const references = [];

        function addReference(left, operator, right, settings, name) {
            references.push({ left, operator: operator.replace(/\?/g, ''), right, settings, name });
        }

        function parseRef() {
            const name = isSymbol(':') || isSymbol('{') ? undefined : qualifiedName().pop();
            const inBlock = isSymbol('{');
            if (!inBlock) expect(':');
            else index++;
            do {
                const left = parseEndpoint();
                const operator = next().text;
                const right = parseEndpoint();
                addReference(left, operator, right, parseSettings(), name);
            } while (inBlock && index < tokens.length && !isSymbol('}'));
            if (inBlock) expect('}');
        }

        function defaultValue(token, isNegative) {
            if (token.type === 'expression') {
                if (/^(now\(\)|current_timestamp(\(\))?)$/i.test(token.text)) return 'CURRENT_TIMESTAMP';
                if (/^current_(date|time)$/i.test(token.text)) return token.text.toUpperCase();
                return /^-?[\d.]+$/.test(token.text) ? token.text : undefined;
            }
            if (token.type === 'word' && /^null$/i.test(token.text)) return undefined;
            return (isNegative ? '-' : '') + token.text;
        }

        function parseColumn(table) {
            const column = { name: next().text, isPrimaryKey: false, isNotNull: false };
            const type = { words: [], args: [], isArray: false };
            const first = next();
            // A quoted type can hold anything, such as "timestamp with time zone"
            const [, words, args] = first.text.match(/^([^(]*)(?:\((.*)\))?/);
            type.words = words.trim().split(/\s+/);
            if (args) type.args = args.split(',').map(arg => arg.trim());
            while (isSymbol('.')) {
                index++;
                type.words = [next().text];
            }
            if (isSymbol('(')) {
                index++;
                while (index < tokens.length && !isSymbol(')')) {
                    if (!isSymbol(',')) type.args.push(peek().text);
                    index++;
                }
                expect(')');
            }
            if (isSymbol('[') && (isSymbol(']', 1) || /^\d+$/.test(peek(1).text))) {
                type.isArray = true;
                while (!isSymbol(']')) index++;
                index++;
            }
            column.type = type;

            // Older DBML also allowed: id int pk
            while (isWord('pk') || isWord('unique')) {
                if (next().text.toLowerCase() === 'pk') column.isPrimaryKey = true;
                else column.isUnique = true;
            }
            parseSettings().forEach(setting => {
                if (setting.name === 'pk' || setting.name === 'primary key') column.isPrimaryKey = true;
                else if (setting.name === 'not null') column.isNotNull = true;
                else if (setting.name === 'unique') column.isUnique = true;
                else if (setting.name === 'increment') column.isAutoIncrement = true;
                else if (setting.name === 'note') column.comment = setting.text;
                else if (setting.name === 'default') {
                    const isNegative = setting.tokens[0]?.text === '-';
                    const value = defaultValue(setting.tokens[isNegative ? 1 : 0] || { text: '' }, isNegative);
                    if (value !== undefined) column.default = value;
                    else if (!/^null$/i.test(setting.text)) {
                        draft.warnings.push(`Not imported: default of ${table.name}.${column.name}.`);
                    }
                } else if (setting.name === 'ref' && setting.tokens.length > 1) {
                    // Read the value again as an endpoint
                    const end = index;
                    index = tokens.indexOf(setting.tokens[1]);
                    const right = parseEndpoint();
                    index = end;
                    addReference({ table: table.path, columns: [column.name] }, setting.tokens[0].text, right, []);
                }
            });
            table.columns.push(column);
        }

        function parseIndexes(table) {
            expect('{');
            while (index < tokens.length && !isSymbol('}')) {
                let columns = [];
                if (isSymbol('(')) {
                    index++;
                    while (index < tokens.length && !isSymbol(')')) {
                        if (!isSymbol(',')) columns.push(peek());
                        index++;
                    }
                    expect(')');
                } else {
                    columns = [next()];
                }
                const settings = parseSettings();
                const has = name => settings.some(setting => setting.name === name);
                const names = columns.map(token => token.text);

                if (columns.some(token => token.type === 'expression')) {
                    draft.warnings.push(`Not imported: an index on an expression in ${table.name}.`);
                } else if (has('pk')) {
                    table.columns.filter(column => names.includes(column.name))
                        .forEach(column => { column.isPrimaryKey = true; });
                } else {
                    table.indexes.push({
                        name: settings.find(setting => setting.name === 'name')?.text,
                        columns: names,
                        isUnique: has('unique')
                    });
                }
            }
            expect('}');
        }

        function parseTable() {
            const path = qualifiedName();
            const table = {
                name: path[path.length - 1],
                schema: path.length > 1 ? path[path.length - 2] : null,
                path,
                columns: [],
                indexes: []
            };
            if (isWord('as')) {
                index++;
                aliases.set(next().text, path);
            }
            const color = parseSettings().find(setting => setting.name === 'headercolor');
            if (color) table.color = color.text;
            draft.tables.push(table);

            expect('{');
            while (index < tokens.length && !isSymbol('}')) {
                if (isWord('indexes') && isSymbol('{', 1)) {
                    index++;
                    parseIndexes(table);
                } else if (isWord('note') && isSymbol(':', 1)) {
                    index += 3;
                } else if (peek().type === 'word' && isSymbol('{', 1)) {
                    // Notes, checks and sample records
                    skipBlock();
                } else if (isSymbol('~')) {
                    index++;
                    draft.warnings.push(`Not imported: the shared columns ${next().text} in ${table.name}.`);
                } else if (peek().type === 'word' || peek().type === 'name') {
                    parseColumn(table);
                } else {
                    throw new Error(`Unexpected "${peek().text}" on line ${peek().line}.`);
                }
            }
            expect('}');
        }

        while (index < tokens.length) {
            const keyword = next();
            const word = keyword.type === 'word' ? keyword.text.toLowerCase() : '';
            if (word === 'table') parseTable();
            else if (word === 'ref') parseRef();
            else if (word === 'enum') {
                draft.enums.add(qualifiedName().pop().toLowerCase());
                skipBlock();
            } else if (word) {
                // Projects, notes, table groups and views don't change the tables
                if (word === 'records' || word === 'tablepartial') {
                    draft.warnings.push(`Not imported: ${keyword.text} on line ${keyword.line}.`);
                }
                skipBlock();
            } else {
                throw new Error(`Unexpected "${keyword.text}" on line ${keyword.line}.`);
            }
        }

        function resolve(endpoint) {
            const path = aliases.get(endpoint.table.join('.')) || endpoint.table;
            const name = path[path.length - 1]?.toLowerCase();
            const schema = path.length > 1 ? path[path.length - 2].toLowerCase() : null;
            const matches = draft.tables.filter(table => table.name.toLowerCase() === name);
            const table = matches.find(match => (match.schema?.toLowerCase() || null) === schema) || matches[0];
            return { ...endpoint, table, path };
        }

        references.forEach(({ left, operator, right, settings, name }) => {
            let source = resolve(left);
            let target = resolve(right);
            const describe = end => `${end.path.join('.')}.${end.columns.join(', ')}`;

            if (operator === '<>') {
                draft.warnings.push(`Not imported: ${describe(source)} <> ${describe(target)}. ` +
                    'A many-to-many link needs a table in between.');
                return;
            }
            const isKey = end => end.table?.columns.some(column =>
                column.isPrimaryKey && end.columns.includes(column.name));
            // In a one-to-one link, the side that isn't the primary key holds the foreign key
            if (operator === '<' || (operator === '-' && isKey(source) && !isKey(target))) {
                [source, target] = [target, source];
            }
            if (!source.table) {
                draft.warnings.push(`${describe(source)} is not a complete foreign key.`);
                return;
            }
            const rule = key => RULES[settings.find(setting => setting.name === key)?.text.toLowerCase()];
            draft.foreignKeys.push({
                table: source.table,
                columns: source.columns,
                target: target.path,
                targetColumns: target.columns,
                onDelete: rule('delete'),
                onUpdate: rule('update'),
                name
            });
        });
        return draft;
    }

    const quoteName = name => (/^[A-Za-z_]\w*$/.test(name) ? name : `"${name.replace(/(["\\])/g, '\\$1')}"`);
    const quoteText = text => `'${text.replace(/(['\\])/g, '\\$1').replace(/\s*\n\s*/g, ' ')}'`;

    function defaultToDbml(column) {
        const value = String(column.default);
        if (/^CURRENT_(TIMESTAMP|DATE|TIME)$/i.test(value)) return `\`${value}\``;
        const isPlain = /^(-?\d+(\.\d+)?|true|false)$/i.test(value) && !TEXT_TYPE.test(column.type);
        return isPlain ? value : quoteText(value);
    }

    // Write a schema as DBML. displayType turns a column into its type, e.g. varchar(255).
    function fromSchema(schema, displayType) {
        const blocks = [];
        const refs = [];
        const composite = new Map();

        Object.values(schema.tables).forEach(table => {
            const lines = table.columns.map(column => {
                const settings = [];
                const type = displayType(column);
                if (column.isPrimaryKey) settings.push('pk');
                if (column.isAutoIncrement) settings.push('increment');
                if (column.isNotNull) settings.push('not null');
                if (column.isUnique) settings.push('unique');
                if (column.default !== undefined && column.default !== null && column.default !== '') {
                    settings.push(`default: ${defaultToDbml(column)}`);
                }
                if (column.comment) settings.push(`note: ${quoteText(column.comment)}`);

                const reference = column.references;
                const target = reference && schema.tables[reference.table];
                if (target) {
                    // Columns that share a name form one foreign key
                    const key = reference.name ? `${table.id} ${reference.table} ${reference.name}` : Symbol('single');
                    if (!composite.has(key)) composite.set(key, { table, target, reference, from: [], to: [] });
                    composite.get(key).from.push(column.name);
                    composite.get(key).to.push(reference.column);
                }
                return `  ${quoteName(column.name)} ${/\s/.test(type) ? `"${type}"` : type}` +
                    (settings.length ? ` [${settings.join(', ')}]` : '');
            });

            if (table.indexes?.length) {
                lines.push('', '  indexes {', ...table.indexes.map(item => {
                    const settings = [];
                    if (item.isUnique) settings.push('unique');
                    if (item.name) settings.push(`name: ${quoteText(item.name)}`);
                    return `    (${item.columns.map(quoteName).join(', ')})` +
                        (settings.length ? ` [${settings.join(', ')}]` : '');
                }), '  }');
            }
            const color = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(table.color) ? ` [headercolor: ${table.color}]` : '';
            blocks.push(`Table ${quoteName(table.name)}${color} {\n${lines.join('\n')}\n}\n`);
        });

        composite.forEach(({ table, target, reference, from, to }) => {
            const list = names => (names.length > 1 ? `(${names.map(quoteName).join(', ')})` : quoteName(names[0]));
            const settings = [];
            if (reference.onDelete) settings.push(`delete: ${reference.onDelete.toLowerCase()}`);
            if (reference.onUpdate) settings.push(`update: ${reference.onUpdate.toLowerCase()}`);
            refs.push(`Ref${reference.name ? ` ${quoteName(reference.name)}` : ''}: ` +
                `${quoteName(table.name)}.${list(from)} > ${quoteName(target.name)}.${list(to)}` +
                (settings.length ? ` [${settings.join(', ')}]` : ''));
        });

        return blocks.concat(refs.length ? `${refs.join('\n')}\n` : []).join('\n');
    }

    return { parse, fromSchema };
});
