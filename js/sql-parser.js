// Reads the tables out of a SQL script: PostgreSQL, MySQL, SQLite or SQL Server, including
// database dumps. Anything that isn't part of a table is skipped, not treated as an error.
// Returns the draft described in schema-import.js.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.SqlParser = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    // Words that end a column's type
    const COLUMN_KEYWORDS = new Set([
        'NOT', 'NULL', 'DEFAULT', 'PRIMARY', 'UNIQUE', 'KEY', 'REFERENCES', 'CHECK', 'CONSTRAINT',
        'AUTO_INCREMENT', 'AUTOINCREMENT', 'IDENTITY', 'GENERATED', 'COMMENT', 'COLLATE', 'ON',
        'CHARSET', 'AS', 'VIRTUAL', 'STORED', 'VISIBLE', 'INVISIBLE', 'ROWGUIDCOL', 'SPARSE'
    ]);
    const NOW = /^(now|current_timestamp|localtimestamp|getdate|sysdatetime|getutcdate)$/i;

    // Parts of a dump that don't follow normal SQL quoting
    function removeDumpBlocks(sql) {
        return sql
            // Rows in a PostgreSQL dump
            .replace(/^COPY\s[^;]*\sFROM\s+stdin[^;]*;[^\n]*\n[\s\S]*?^\\\.[ \t\r]*$/gim, '')
            // psql commands such as \connect
            .replace(/^\\.*$/gm, '')
            // Triggers and procedures in a MySQL dump
            .replace(/^[ \t]*DELIMITER[ \t]+(?!;[ \t\r]*$)\S+[\s\S]*?^[ \t]*DELIMITER[ \t]+;[ \t\r]*$/gim, '');
    }

    // Split into statements. Each is a list of tokens: { type, text }, where type is
    // 'word', 'name' (a quoted identifier), 'string', 'number' or 'symbol'.
    function readStatements(source) {
        const sql = removeDumpBlocks(source);
        // Only MySQL uses backslashes to escape quotes in ordinary strings
        const backslashes = /`|\bENGINE\s*=/i.test(sql);
        const patterns = [
            ['space', /\s+|--[^\n]*|#(?![>-])[^\n]*|\/\*[\s\S]*?\*\//y],
            ['escaped', /[eE]'(?:[^'\\]|\\[\s\S]|'')*'/y],
            ['string', backslashes ? /[nNbB]?'(?:[^'\\]|\\[\s\S]|'')*'/y : /[nNbB]?'(?:[^']|'')*'/y],
            ['dollar', /\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$/y],
            ['name', /"(?:[^"]|"")*"|`(?:[^`]|``)*`/y],
            ['bracket', /\[[A-Za-z_][^\]\n]*\]/y],
            ['number', /\d+(?:\.\d+)?(?:e[+-]?\d+)?(?![\w$])/iy],
            ['word', /[\p{L}\p{N}_@][\p{L}\p{N}_$@#]*/uy],
            ['symbol', /::|[\s\S]/y]
        ];

        const statements = [];
        let tokens = [];
        let depth = 0;
        let position = 0;
        let previousEnd = -1;
        let previousType = '';

        function endStatement() {
            if (tokens.length) statements.push(tokens);
            tokens = [];
            depth = 0;
        }

        while (position < sql.length) {
            let type, match;
            for (const [name, pattern] of patterns) {
                // text[] and ARRAY[x] are arrays, not [bracketed] names
                if (name === 'bracket' && previousEnd === position && previousType !== 'symbol') continue;
                pattern.lastIndex = position;
                match = pattern.exec(sql);
                if (match) {
                    type = name;
                    break;
                }
            }
            let text = match[0];
            const start = position;
            position += text.length;
            if (type === 'space') continue;
            previousEnd = position;
            previousType = type;

            if (type === 'symbol' && /['"`]/.test(text)) {
                const line = sql.slice(0, start).split('\n').length;
                throw new Error(`The quote ${text} on line ${line} is never closed.`);
            }
            if (type === 'escaped' || type === 'string') {
                const escapes = type === 'escaped' || backslashes;
                text = text.slice(text.indexOf("'") + 1, -1).replace(/''/g, "'");
                if (escapes) text = text.replace(/\\([\s\S])/g, (_, char) => (char === 'n' ? '\n' : char));
                type = 'string';
            } else if (type === 'dollar') {
                type = 'string';
            } else if (type === 'name') {
                const quote = text[0];
                text = text.slice(1, -1).split(quote + quote).join(quote);
            } else if (type === 'bracket') {
                text = text.slice(1, -1);
                type = 'name';
            }

            if (type === 'symbol') {
                if (text === ';') {
                    endStatement();
                    continue;
                }
                if (text === '(') depth++;
                if (text === ')') depth--;
            }
            if (type === 'word' && depth <= 0) {
                if (/^go$/i.test(text)) {
                    endStatement();
                    continue;
                }
                // A missing semicolon after a table
                if (/^create$/i.test(text) && tokens.length && /^(create|alter)$/i.test(tokens[0].text)) {
                    endStatement();
                }
            }
            // Rows can make a dump very large, so don't keep them
            if (tokens.length > 0 && !/^(create|alter|comment)$/i.test(tokens[0].text)) continue;
            tokens.push({ type, text });
        }
        endStatement();
        return statements;
    }

    // Walks over the tokens of one statement
    class Reader {
        constructor(tokens) {
            this.tokens = tokens;
            this.index = 0;
        }

        get done() {
            return this.index >= this.tokens.length;
        }

        peek(offset = 0) {
            return this.tokens[this.index + offset] || { type: 'end', text: '' };
        }

        next() {
            const token = this.peek();
            this.index++;
            return token;
        }

        // Is the next token one of these keywords? Quoted names never are.
        is(...words) {
            return this.peek().type === 'word' && words.includes(this.peek().text.toUpperCase());
        }

        isSymbol(symbol) {
            return this.peek().type === 'symbol' && this.peek().text === symbol;
        }

        // Skip a sequence of keywords, if all of them come next
        accept(...words) {
            const matches = words.every((word, i) =>
                this.peek(i).type === 'word' && this.peek(i).text.toUpperCase() === word);
            if (matches) this.index += words.length;
            return matches;
        }

        acceptSymbol(symbol) {
            const matches = this.isSymbol(symbol);
            if (matches) this.index++;
            return matches;
        }

        // The tokens inside the parentheses that come next
        group() {
            const start = ++this.index;
            for (let depth = 1; !this.done; this.index++) {
                if (this.isSymbol('(')) depth++;
                if (this.isSymbol(')') && --depth === 0) return this.tokens.slice(start, this.index++);
            }
            return this.tokens.slice(start);
        }

        // Skip one token, or a whole group
        skip() {
            if (this.isSymbol('(')) this.group();
            else this.index++;
        }

        // A name such as users, public.users or [dbo].[users]
        qualifiedName() {
            const parts = [this.next().text];
            while (this.acceptSymbol('.')) parts.push(this.next().text);
            return parts;
        }
    }

    // Split tokens at the commas that aren't inside parentheses
    function splitByComma(tokens) {
        const parts = [[]];
        let depth = 0;
        tokens.forEach(token => {
            if (token.type === 'symbol' && token.text === '(') depth++;
            if (token.type === 'symbol' && token.text === ')') depth--;
            if (token.type === 'symbol' && token.text === ',' && depth === 0) parts.push([]);
            else parts[parts.length - 1].push(token);
        });
        return parts.filter(part => part.length);
    }

    // Column names in a key or index, or null when it uses an expression
    function columnList(tokens) {
        const names = splitByComma(tokens).map(part => {
            const isName = part[0].type === 'word' || part[0].type === 'name';
            const args = part[1]?.text === '(' ? part[2] : null;
            // MySQL can index the first characters of a column, as in name(10)
            return isName && (!args || args.type === 'number') ? part[0].text : null;
        });
        return names.length && !names.includes(null) ? names : null;
    }

    function parse(sql) {
        const draft = { tables: [], foreignKeys: [], enums: new Set(), warnings: [] };
        const skipped = new Map();
        const skip = what => skipped.set(what, (skipped.get(what) || 0) + 1);

        function findTable(parts) {
            const name = parts[parts.length - 1].toLowerCase();
            const schema = parts.length > 1 ? parts[parts.length - 2].toLowerCase() : null;
            const matches = draft.tables.filter(table => table.name.toLowerCase() === name);
            return matches.find(table => schema && table.schema?.toLowerCase() === schema) || matches[0];
        }

        const findColumn = (table, name) =>
            table.columns.find(column => column.name.toLowerCase() === name.toLowerCase());

        function parseReference(reader) {
            const reference = { target: reader.qualifiedName(), targetColumns: null };
            if (reader.isSymbol('(')) reference.targetColumns = columnList(reader.group());
            for (;;) {
                if (reader.accept('ON', 'DELETE')) reference.onDelete = parseRule(reader);
                else if (reader.is('ON') && reader.peek(1).text.toUpperCase() === 'UPDATE') {
                    reader.accept('ON', 'UPDATE');
                    reference.onUpdate = parseRule(reader);
                } else if (reader.accept('MATCH')) reader.next();
                else return reference;
            }
        }

        function parseRule(reader) {
            if (reader.accept('CASCADE')) return 'CASCADE';
            if (reader.accept('RESTRICT')) return 'RESTRICT';
            if (reader.accept('SET', 'NULL')) return 'SET NULL';
            if (reader.accept('SET', 'DEFAULT')) skip('SET DEFAULT rule');
            else reader.accept('NO', 'ACTION');
            return undefined;
        }

        function parseType(reader) {
            const type = { words: [], args: [], isArray: false };
            while (!reader.done) {
                const token = reader.peek();
                if (token.type === 'word') {
                    const word = token.text.toUpperCase();
                    if (COLUMN_KEYWORDS.has(word)) break;
                    if (word === 'CHARACTER' && reader.peek(1).text.toUpperCase() === 'SET') break;
                    if (word === 'ARRAY') type.isArray = true;
                    else type.words.push(token.text);
                    reader.next();
                } else if (token.type === 'name' && type.words.length === 0) {
                    type.words.push(token.text);
                    reader.next();
                } else if (reader.isSymbol('(')) {
                    type.args = reader.group().filter(arg => arg.text !== ',').map(arg => arg.text);
                } else if (reader.acceptSymbol('.')) {
                    // The part before the dot was a schema name
                    type.words = [reader.next().text];
                } else if (reader.acceptSymbol('[')) {
                    type.isArray = true;
                    while (!reader.done && !reader.acceptSymbol(']')) reader.next();
                } else {
                    break;
                }
            }
            return type;
        }

        // A plain default value, or undefined when there is none or it is an expression
        function parseDefault(reader, column) {
            const label = `default of ${column.name}`;
            if (reader.isSymbol('(')) {
                return parseDefault(new Reader(reader.group()), column);
            }
            const sign = reader.acceptSymbol('-') ? '-' : '';
            const token = reader.next();
            const hasArguments = reader.isSymbol('(');
            if (hasArguments) reader.group();

            // A cast such as 'draft'::character varying doesn't change the value
            const isExpression = reader.peek().type === 'symbol' && !reader.isSymbol('::');
            if (token.type === 'word' && !isExpression) {
                if (NOW.test(token.text)) return 'CURRENT_TIMESTAMP';
                if (/^current_(date|time)$/i.test(token.text)) return token.text.toUpperCase();
                if (/^nextval$/i.test(token.text)) {
                    column.isAutoIncrement = true;
                    return undefined;
                }
                if (/^null$/i.test(token.text)) return undefined;
                if (/^(true|false)$/i.test(token.text)) return token.text.toLowerCase();
            }
            // MySQL also allows double quotes around a value
            if (['string', 'number', 'name'].includes(token.type) && !isExpression) {
                // The designer writes an empty text as ''
                return token.text === '' ? "''" : sign + token.text;
            }
            skip(label);
            return undefined;
        }

        function parseColumn(reader, table) {
            const column = { name: reader.next().text, isPrimaryKey: false, isNotNull: false };
            column.type = parseType(reader);
            let constraintName;

            while (!reader.done) {
                if (reader.accept('NOT', 'NULL')) column.isNotNull = true;
                else if (reader.accept('CONSTRAINT')) constraintName = reader.next().text;
                else if (reader.accept('PRIMARY', 'KEY')) column.isPrimaryKey = true;
                else if (reader.accept('UNIQUE')) {
                    column.isUnique = true;
                    reader.accept('KEY');
                } else if (reader.accept('AUTO_INCREMENT') || reader.accept('AUTOINCREMENT') ||
                    reader.accept('IDENTITY')) {
                    column.isAutoIncrement = true;
                } else if (reader.accept('GENERATED')) {
                    if (!reader.accept('ALWAYS')) reader.accept('BY', 'DEFAULT');
                    reader.accept('AS');
                    if (reader.accept('IDENTITY')) column.isAutoIncrement = true;
                    else skip('computed column formula');
                } else if (reader.is('AS') && reader.peek(1).text === '(') {
                    reader.next();
                    reader.group();
                    skip('computed column formula');
                } else if (reader.accept('DEFAULT')) {
                    const value = parseDefault(reader, column);
                    if (value !== undefined) column.default = value;
                } else if (reader.accept('COMMENT')) column.comment = reader.next().text;
                else if (reader.accept('REFERENCES')) {
                    draft.foreignKeys.push({
                        table, columns: [column.name], name: constraintName, ...parseReference(reader)
                    });
                    constraintName = undefined;
                } else if (reader.accept('CHECK')) {
                    skip('CHECK rule');
                } else if (reader.accept('ON', 'UPDATE')) {
                    skip('ON UPDATE timestamp');
                    reader.next();
                } else reader.skip();
            }
            return column;
        }

        // A key, index or check. Returns false when the tokens are something else.
        function parseConstraint(reader, table) {
            const name = reader.accept('CONSTRAINT') ? reader.next().text : undefined;

            if (reader.accept('PRIMARY', 'KEY')) {
                while (!reader.done && !reader.isSymbol('(')) reader.next();
                (columnList(reader.group()) || []).forEach(columnName => {
                    const column = findColumn(table, columnName);
                    if (column) column.isPrimaryKey = true;
                });
                return true;
            }
            if (reader.accept('FOREIGN', 'KEY')) {
                while (!reader.done && !reader.isSymbol('(')) reader.next();
                const columns = columnList(reader.group());
                if (columns && reader.accept('REFERENCES')) {
                    draft.foreignKeys.push({ table, columns, name, ...parseReference(reader) });
                }
                return true;
            }
            if (reader.accept('CHECK')) {
                skip('CHECK rule');
                return true;
            }
            // SQL Server writes defaults as: ADD CONSTRAINT df DEFAULT (0) FOR status
            if (reader.is('DEFAULT')) {
                const columnName = reader.tokens[reader.tokens.length - 1].text;
                const column = findColumn(table, columnName);
                reader.next();
                const value = column && parseDefault(reader, column);
                if (value !== undefined) column.default = value;
                return true;
            }
            if (reader.is('EXCLUDE', 'FULLTEXT', 'SPATIAL') && /^(USING|KEY|INDEX|\()$/i.test(reader.peek(1).text)) {
                skip(`${reader.peek().text.toUpperCase()} rule`);
                return true;
            }

            const start = reader.index;
            const isUnique = reader.accept('UNIQUE');
            if (isUnique || reader.is('KEY', 'INDEX')) {
                if (!reader.accept('KEY')) reader.accept('INDEX');
                let indexName = name;
                while (!reader.done && !reader.isSymbol('(')) {
                    if (reader.accept('USING')) reader.next();
                    else if (reader.accept('CLUSTERED') || reader.accept('NONCLUSTERED')) continue;
                    else if (reader.accept('NULLS', 'NOT', 'DISTINCT')) continue;
                    else indexName = reader.next().text;
                }
                // A column can also be called key or index, as in: key varchar(50)
                if (!reader.done && (isUnique || reader.peek(1).type !== 'number')) {
                    addIndex(table, indexName, columnList(reader.group()), isUnique);
                    return true;
                }
                reader.index = start;
            }
            return name !== undefined;
        }

        function addIndex(table, name, columns, isUnique) {
            if (!columns) {
                skip('index on an expression');
                return;
            }
            const column = columns.length === 1 && findColumn(table, columns[0]);
            if (isUnique && column) column.isUnique = true;
            else table.indexes.push({ name, columns, isUnique });
        }

        function parseCreateTable(reader) {
            reader.accept('IF', 'NOT', 'EXISTS');
            const parts = reader.qualifiedName();
            if (!reader.isSymbol('(')) {
                draft.warnings.push(`${parts.join('.')} was skipped: it copies another table or query.`);
                return;
            }

            const table = {
                name: parts[parts.length - 1],
                schema: parts.length > 1 ? parts[parts.length - 2] : null,
                columns: [],
                indexes: []
            };
            draft.tables.push(table);
            const constraints = [];
            // Keys can be written before the columns they use
            splitByComma(reader.group()).forEach(tokens => {
                const isKeyword = tokens[0].type === 'word' &&
                    /^(constraint|primary|foreign|unique|key|index|check|exclude|fulltext|spatial)$/i.test(tokens[0].text);
                if (isKeyword) constraints.push({ tokens, position: table.columns.length + constraints.length });
                else if (/^like$/i.test(tokens[0].text) && tokens[0].type === 'word') skip('LIKE clause');
                else table.columns.push(parseColumn(new Reader(tokens), table));
            });
            let keys = 0;
            constraints.forEach(({ tokens, position }) => {
                if (parseConstraint(new Reader(tokens), table)) keys++;
                // It was a column after all, so put it back where it was written
                else table.columns.splice(position - keys, 0, parseColumn(new Reader(tokens), table));
            });
        }

        function parseAlterTable(reader) {
            reader.accept('IF', 'EXISTS');
            reader.accept('ONLY');
            const table = findTable(reader.qualifiedName());
            if (!table) return;

            splitByComma(reader.tokens.slice(reader.index)).forEach(tokens => {
                const action = new Reader(tokens);
                if (action.accept('WITH')) action.next();
                if (action.accept('ADD')) {
                    if (parseConstraint(action, table)) return;
                    action.accept('COLUMN');
                    action.accept('IF', 'NOT', 'EXISTS');
                    if (!action.done && !action.isSymbol('(')) table.columns.push(parseColumn(action, table));
                } else if (action.is('MODIFY', 'CHANGE')) {
                    const isRename = action.next().text.toUpperCase() === 'CHANGE';
                    action.accept('COLUMN');
                    const old = findColumn(table, isRename ? action.next().text : action.peek().text);
                    const column = parseColumn(action, table);
                    // The keys were set by other statements, so keep them
                    if (old) Object.assign(old, column, {
                        isPrimaryKey: old.isPrimaryKey || column.isPrimaryKey,
                        isUnique: old.isUnique || column.isUnique
                    });
                } else if (action.accept('ALTER')) {
                    action.accept('COLUMN');
                    const column = findColumn(table, action.next().text);
                    if (!column) return;
                    if (action.accept('SET', 'NOT', 'NULL')) column.isNotNull = true;
                    else if (action.accept('SET', 'DEFAULT')) {
                        const value = parseDefault(action, column);
                        if (value !== undefined) column.default = value;
                    } else if (action.accept('ADD', 'GENERATED')) column.isAutoIncrement = true;
                }
            });
        }

        function parseCreateIndex(reader, isUnique) {
            let name;
            while (!reader.done && !reader.is('ON')) {
                if (!reader.accept('CONCURRENTLY') && !reader.accept('IF', 'NOT', 'EXISTS')) name = reader.next().text;
            }
            reader.accept('ON');
            reader.accept('ONLY');
            const table = findTable(reader.qualifiedName());
            if (!table) return;
            if (reader.accept('USING')) reader.next();
            if (!reader.isSymbol('(')) return;
            const columns = columnList(reader.group());
            while (!reader.done && !reader.is('WHERE')) reader.skip();
            if (reader.is('WHERE')) skip('index with a WHERE condition');
            else addIndex(table, name, columns, isUnique);
        }

        readStatements(sql).forEach(tokens => {
            const reader = new Reader(tokens);
            if (reader.accept('CREATE')) {
                reader.accept('OR', 'REPLACE');
                while (reader.is('GLOBAL', 'LOCAL', 'TEMP', 'TEMPORARY', 'UNLOGGED')) reader.next();
                const isUnique = reader.accept('UNIQUE');
                while (reader.is('CLUSTERED', 'NONCLUSTERED')) reader.next();

                if (reader.accept('TABLE')) parseCreateTable(reader);
                else if (reader.accept('INDEX')) parseCreateIndex(reader, isUnique);
                else if (reader.accept('TYPE')) {
                    const name = reader.qualifiedName().pop();
                    if (reader.accept('AS', 'ENUM')) draft.enums.add(name.toLowerCase());
                } else if (tokens.some(token => /^(view|function|procedure|trigger)$/i.test(token.text))) {
                    const kind = tokens.find(token => /^(view|function|procedure|trigger)$/i.test(token.text));
                    skip(kind.text.toLowerCase());
                }
            } else if (reader.accept('ALTER', 'TABLE')) {
                parseAlterTable(reader);
            } else if (reader.accept('COMMENT', 'ON', 'COLUMN')) {
                const parts = reader.qualifiedName();
                const columnName = parts.pop();
                const table = parts.length && findTable(parts);
                const column = table && findColumn(table, columnName);
                if (column && reader.accept('IS') && reader.peek().type === 'string') {
                    column.comment = reader.next().text;
                }
            }
        });

        skipped.forEach((count, what) => {
            draft.warnings.push(`Not imported: ${what}${count > 1 ? ` (${count} times)` : ''}.`);
        });
        return draft;
    }

    return { parse };
});
