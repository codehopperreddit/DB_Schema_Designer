// Spreadsheet import logic with no DOM access: column types, names, headers, relationships
// and INSERT statements. Loaded in the page, in the import worker, and with require() in tests.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.ImportCore = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    // PostgreSQL cuts longer names off
    const MAX_NAME_LENGTH = 63;
    const DEFAULT_VARCHAR_LENGTH = 255;
    const INT_MAX = 2147483647n;
    const BIGINT_MAX = 9223372036854775807n;
    const INTEGER_MAX = { tinyint: 127n, smallint: 32767n, mediumint: 8388607n, int: INT_MAX, bigint: BIGINT_MAX };
    const ROWS_PER_INSERT = 500;
    const HEADER_SEARCH_ROWS = 10;

    // Words that stand for "no value". In text columns only the unmistakable ones count,
    // because "NA" can also be a real value such as a country code.
    const MISSING_WORDS = /^(null|n\/a|na|#n\/a|nan|none|nil|-|\\n)$/i;
    const MISSING_IN_TEXT = /^(NULL|\\N)$/;

    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const INTEGER = /^-?(0|[1-9]\d*)$/;
    const CURRENCY = /^(-?)\s*[$€£¥₹]\s*/;
    const EXPONENT = /^[-+]?(\d+\.?\d*|\.\d+)e[-+]?\d+$/i;
    // Digits, optionally grouped by thousands, for each decimal mark
    const NUMBER = {
        '.': /^-?(\d+|[1-9]\d{0,2}(,\d{3})+)?(\.\d+)?$/,
        ',': /^-?(\d+|[1-9]\d{0,2}(\.\d{3})+)?(,\d+)?$/
    };
    // Numbers that are labels, where a leading zero or an odd length matters
    const CODE_NAME = /(^|_)(phone|mobile|tel|telephone|fax|zip|zipcode|postcode|postal_code|pincode|pin_code|ssn|iban|sku|ean|upc|isbn)(_|$)/;

    const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const MONTH = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*';
    const TIME = '(?:(?:T|\\s+)(\\d{1,2}):(\\d{2})(?::(\\d{2})(?:[.,]\\d+)?)?\\s*(am|pm)?\\s*(z|utc|gmt|[+-]\\d{2}:?\\d{2})?)?';
    const DATE_YMD = new RegExp(`^(\\d{4})([-/.])(\\d{1,2})\\2(\\d{1,2})${TIME}$`, 'i');
    const DATE_NUMERIC = new RegExp(`^(\\d{1,2})([-/.])(\\d{1,2})\\2(\\d{4})${TIME}$`, 'i');
    const DATE_DAY_MONTH = new RegExp(`^(\\d{1,2})[-\\s]${MONTH}[-\\s,]+(\\d{4})${TIME}$`, 'i');
    const DATE_MONTH_DAY = new RegExp(`^${MONTH}\\s+(\\d{1,2}),?\\s+(\\d{4})${TIME}$`, 'i');

    const pad = number => String(number).padStart(2, '0');

    // ---- Reading single values ----

    // Returns { date, time } with time null for a plain date, or null if it isn't a real date.
    // Times with an offset are converted to UTC. `dayFirst` only matters for 01/02/2024.
    function parseDate(text, dayFirst) {
        let year, month, day, rest;
        let match = DATE_YMD.exec(text);
        if (match) {
            [year, month, day, rest] = [match[1], match[3], match[4], match.slice(5)];
        } else if ((match = DATE_NUMERIC.exec(text))) {
            [day, month] = dayFirst ? [match[1], match[3]] : [match[3], match[1]];
            [year, rest] = [match[4], match.slice(5)];
        } else if ((match = DATE_DAY_MONTH.exec(text))) {
            [day, month, year, rest] = [match[1], MONTHS.indexOf(match[2].toLowerCase()) + 1, match[3], match.slice(4)];
        } else if ((match = DATE_MONTH_DAY.exec(text))) {
            [month, day, year, rest] = [MONTHS.indexOf(match[1].toLowerCase()) + 1, match[2], match[3], match.slice(4)];
        } else {
            return null;
        }

        [year, month, day] = [Number(year), Number(month), Number(day)];
        // Day 0 of the next month is the last day of this one
        if (year < 1 || month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) {
            return null;
        }
        const date = `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}`;

        const [hourText, minuteText, secondText, meridiem, zone] = rest;
        if (hourText === undefined) return { date, time: null };
        let hour = Number(hourText);
        const minute = Number(minuteText);
        const second = Number(secondText || 0);
        if (meridiem) {
            if (hour < 1 || hour > 12) return null;
            hour = hour % 12 + (meridiem.toLowerCase() === 'pm' ? 12 : 0);
        }
        if (hour > 23 || minute > 59 || second > 59) return null;

        const offset = zone && /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
        if (offset) {
            const shift = (Number(offset[2]) * 60 + Number(offset[3])) * (offset[1] === '+' ? 1 : -1);
            const utc = new Date(Date.UTC(year, month - 1, day, hour, minute - shift, second)).toISOString();
            return { date: utc.slice(0, 10), time: utc.slice(11, 19) };
        }
        return { date, time: `${pad(hour)}:${pad(minute)}:${pad(second)}` };
    }

    // "$1,200.50" becomes "1200.50". Returns null if the text isn't a number.
    function parseNumber(text, decimalMark) {
        if (EXPONENT.test(text)) return Number.isFinite(Number(text)) ? text : null;
        const plain = text.replace(CURRENCY, '$1');
        if (!/\d/.test(plain) || !NUMBER[decimalMark].test(plain)) return null;
        const number = decimalMark === ','
            ? plain.replace(/\./g, '').replace(',', '.')
            : plain.replace(/,/g, '');
        return number.replace(/^(-?)\./, '$10.');
    }

    function parseBoolean(text) {
        if (/^(true|yes|t|y|1)$/i.test(text)) return true;
        if (/^(false|no|f|n|0)$/i.test(text)) return false;
        return null;
    }

    function isJson(text) {
        if (!/^\s*[[{]/.test(text)) return false;
        try {
            JSON.parse(text);
            return true;
        } catch {
            return false;
        }
    }

    const isTextType = type => /^(varchar|char|(tiny|medium|long)?text)/i.test(type);

    function isMissing(text, type) {
        const trimmed = text.trim();
        return trimmed === '' || (isTextType(type) ? MISSING_IN_TEXT : MISSING_WORDS).test(trimmed);
    }

    // ---- Names ----

    // A database-friendly name that keeps letters from any alphabet:
    // "Total ($)" becomes total, "Città" becomes citta, "customerId" becomes customer_id
    function cleanName(text, fallback) {
        const name = String(text)
            .replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1_$2')
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')
            .toLowerCase()
            .replace(/[^\p{L}\p{N}\p{M}]+/gu, '_')
            .replace(/^_+|_+$/g, '');
        return Array.from(name).slice(0, MAX_NAME_LENGTH).join('').replace(/_+$/, '') || fallback;
    }

    // Add _2, _3, ... until the name isn't in `taken`, a Set of lowercase names
    function uniqueName(name, taken) {
        let result = name;
        for (let i = 2; taken.has(result.toLowerCase()); i++) {
            result = `${name.slice(0, MAX_NAME_LENGTH - String(i).length - 1)}_${i}`;
        }
        taken.add(result.toLowerCase());
        return result;
    }

    function singular(name) {
        if (/ies$/.test(name)) return name.replace(/ies$/, 'y');
        if (/(ss|x|ch|sh)es$/.test(name)) return name.replace(/es$/, '');
        return name.replace(/([^su])s$/, '$1');
    }

    // ---- Column types ----

    // Decide a column's type from all of its values.
    // Returns { type, length?, reason, blanks, decimalMark, dayFirst, ambiguousDates }.
    // Columns can have a million values, so this avoids making copies of them.
    function inferColumn(name, values, { preferDecimalComma = false, preferDayFirst = true } = {}) {
        const isPresent = new Uint8Array(values.length);
        let blanks = 0;
        values.forEach((value, i) => {
            const text = value.trim();
            if (text === '' || MISSING_WORDS.test(text)) blanks++;
            else isPresent[i] = 1;
        });
        // Both skip missing values and stop at the first one that decides the answer
        const some = test => values.some((value, i) => isPresent[i] === 1 && test(value.trim()));
        const every = test => !some(text => !test(text));

        const result = { blanks, decimalMark: '.', dayFirst: preferDayFirst, ambiguousDates: false };

        if (blanks === values.length) {
            const looksLikeId = values.length === 0 && /(^|_)id$/.test(name);
            return {
                ...result,
                ...(looksLikeId ? { type: 'int' } : { type: 'varchar', length: DEFAULT_VARCHAR_LENGTH }),
                reason: looksLikeId ? 'No values, guessed from the name' : 'No values'
            };
        }

        if (every(text => UUID.test(text))) {
            return { ...result, type: 'varchar', length: 36, reason: 'UUIDs' };
        }

        const isCode = CODE_NAME.test(name);
        if (!isCode && every(text => INTEGER.test(text))) {
            // The largest by length and then by digits, to use BigInt only once
            let largestDigits = '0';
            every(text => {
                const digits = text.replace('-', '');
                if (digits.length > largestDigits.length || (digits.length === largestDigits.length && digits > largestDigits)) {
                    largestDigits = digits;
                }
                return true;
            });
            const largest = BigInt(largestDigits);
            const isFlag = largest <= 1n && every(text => text === '0' || text === '1') &&
                /^(is|has|can|should|was)_|(^|_)(active|enabled|disabled|deleted|flag|verified|archived)$/.test(name);
            if (isFlag) return { ...result, type: 'boolean', reason: 'Only 0 and 1' };
            if (largest <= INT_MAX) return { ...result, type: 'int', reason: 'Whole numbers' };
            if (largest <= BIGINT_MAX) return { ...result, type: 'bigint', reason: 'Whole numbers too large for int' };
            if (largestDigits.length < DEFAULT_VARCHAR_LENGTH) {
                return { ...result, type: 'varchar', length: DEFAULT_VARCHAR_LENGTH, reason: 'Numbers too long for bigint, kept as text' };
            }
        }

        const marks = preferDecimalComma ? [',', '.'] : ['.', ','];
        // Leading zeros mean a code such as a zip code, not a number
        const decimalMark = isCode || some(text => /^-?0\d/.test(text))
            ? undefined
            : marks.find(mark => every(text => parseNumber(text, mark) !== null));
        if (decimalMark) {
            result.decimalMark = decimalMark;
            let whole = 1;
            let scale = 0;
            let hasExponent = false;
            every(text => {
                const number = parseNumber(text, decimalMark);
                if (EXPONENT.test(number)) hasExponent = true;
                const start = number[0] === '-' ? 1 : 0;
                const point = number.indexOf('.');
                whole = Math.max(whole, (point === -1 ? number.length : point) - start);
                if (point !== -1) scale = Math.max(scale, number.length - point - 1);
                return true;
            });
            if (hasExponent || scale > 6 || whole > 30) {
                return { ...result, type: 'double', reason: 'Numbers with many digits' };
            }
            if (scale === 0) {
                const type = whole < 10 ? 'int' : whole < 19 ? 'bigint' : `decimal(${whole},0)`;
                return { ...result, type, reason: 'Whole numbers' };
            }
            // Leave room for values larger than the ones in the file
            const precision = Math.max(whole + 2, 10) + scale;
            return {
                ...result,
                type: `decimal(${precision},${scale})`,
                reason: `Numbers with up to ${scale} decimal${scale === 1 ? '' : 's'}`
            };
        }

        if (every(text => text.length <= 5 && /^(true|false|yes|no|[yntf])$/i.test(text))) {
            const words = new Set(values.filter((value, i) => isPresent[i]).map(text => text.trim().toLowerCase()));
            const isPair = (yes, no) => words.size === 2 && words.has(yes) && words.has(no);
            if ([...words].every(word => word.length > 1) || isPair('y', 'n') || isPair('t', 'f')) {
                return { ...result, type: 'boolean', reason: 'Yes or no values' };
            }
        }

        const readDates = dayFirst => {
            let hasTime = false;
            const isValid = every(text => {
                const parsed = parseDate(text, dayFirst);
                if (parsed?.time) hasTime = true;
                return parsed !== null;
            });
            return isValid ? { hasTime } : null;
        };
        // The order only matters for dates such as 01/02/2024
        const dependsOnOrder = some(text => DATE_NUMERIC.test(text));
        let dates = readDates(preferDayFirst);
        if (!dates && dependsOnOrder) {
            result.dayFirst = !preferDayFirst;
            dates = readDates(!preferDayFirst);
        } else if (dates && dependsOnOrder && readDates(!preferDayFirst)) {
            result.ambiguousDates = some(text => parseDate(text, true).date !== parseDate(text, false).date);
        }
        if (dates) {
            return {
                ...result,
                type: dates.hasTime ? 'datetime' : 'date',
                reason: dates.hasTime ? 'Dates with times' : 'Dates'
            };
        }
        result.dayFirst = preferDayFirst;

        if (every(isJson)) return { ...result, type: 'json', reason: 'JSON' };

        // Fewer words count as missing in a text column
        result.blanks = values.reduce((count, value) => count + (isMissing(value, 'text') ? 1 : 0), 0);
        const longest = values.reduce((length, value) => Math.max(length, value.length), 0);
        if (longest > DEFAULT_VARCHAR_LENGTH) {
            return { ...result, type: 'text', reason: `Text up to ${longest} characters` };
        }
        return {
            ...result,
            type: 'varchar',
            length: DEFAULT_VARCHAR_LENGTH,
            reason: isCode ? 'Codes, kept as text' : 'Text'
        };
    }

    // ---- Headers ----

    const filled = row => row.reduce((count, cell) => count + (cell.trim() ? 1 : 0), 0);

    // What a single cell looks like, to tell a row of headers from a row of data
    function cellKind(text) {
        text = text.trim();
        if (!text) return 'blank';
        if (UUID.test(text)) return 'uuid';
        if (parseNumber(text, '.') !== null || parseNumber(text, ',') !== null) return 'number';
        return parseDate(text, true) || parseDate(text, false) ? 'date' : 'text';
    }

    // Index of the header row, or -1 when the first row already holds data.
    // Title rows above the headers have fewer cells than the table below them.
    function findHeaderRow(rows) {
        const sample = rows.slice(0, 30);
        if (sample.length === 0) return -1;
        const width = Math.max(...sample.map(filled));
        const index = sample.findIndex((row, i) => i < HEADER_SEARCH_ROWS && filled(row) >= Math.max(1, width * 0.6));
        if (index === -1) return 0;

        const below = sample.slice(index + 1);
        const looksLikeData = sample[index].some((cell, column) => {
            const kind = cellKind(cell);
            if (kind === 'text' || kind === 'blank') return false;
            // Years are common headers, as in region, 2023, 2024
            if (/^(19|20)\d{2}$/.test(cell.trim())) return false;
            return below.length > 0 && below.every(row => [kind, 'blank'].includes(cellKind(row[column] || '')));
        });
        return looksLikeData ? -1 : index;
    }

    // Turn raw rows into named columns. Returns { columns, body, warnings }, where each column
    // has the `index` of its cells in the rows of `body`.
    function readTable(rows, headerRow, tableName, options) {
        const header = headerRow >= 0 ? rows[headerRow] || [] : null;
        const body = rows.slice(headerRow + 1);
        const warnings = [];

        let bodyWidth = 0;
        for (const row of body) bodyWidth = Math.max(bodyWidth, row.length);
        let width = bodyWidth;
        if (header) {
            width = header.length;
            while (width > 0 && !header[width - 1].trim()) width--;
            // A header can be blank at the end of the row while its column is well filled
            for (let column = width; column < Math.min(bodyWidth, header.length); column++) {
                if (body.some(row => (row[column] || '').trim())) width = column + 1;
            }

            let tooLong = 0;
            let tooShort = 0;
            for (const row of body) {
                if (row.length > width && row.slice(width).some(cell => cell.trim())) tooLong++;
                else if (row.length < width && !options?.allowShortRows) tooShort++;
            }
            const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;
            if (tooLong) {
                warnings.push(`${count(tooLong, 'row')} had more cells than there are headers. The extra cells are left out.`);
            }
            if (tooShort) {
                warnings.push(`${count(tooShort, 'row')} had fewer cells than there are headers. The missing cells count as blank.`);
            }
        }

        const taken = new Set();
        const columns = [];
        for (let index = 0; index < width; index++) {
            const original = header ? (header[index] || '').trim() : '';
            const values = body.map(row => row[index] || '');
            if (!original && values.every(value => !value.trim())) continue;

            const name = uniqueName(cleanName(original, `column_${index + 1}`), taken);
            if (header && !original) warnings.push(`Column ${index + 1} has no header, so it is named "${name}".`);
            const inferred = inferColumn(name, values, options);
            const samples = [];
            for (const value of values) {
                const text = value.trim();
                if (text && !samples.includes(text)) samples.push(text);
                if (samples.length === 3) break;
            }
            columns.push({
                index,
                original,
                name,
                isPrimaryKey: false,
                isNotNull: body.length > 0 && inferred.blanks === 0,
                samples,
                ...inferred
            });
        }

        const key = findPrimaryKey(columns, cleanName(tableName, ''), body);
        if (key) {
            key.isPrimaryKey = true;
            key.isNotNull = true;
        }
        return { columns, body, warnings };
    }

    // The column that identifies a row, if one clearly does
    function findPrimaryKey(columns, tableName, body) {
        const isUsable = column => body.length === 0 || (
            column.blanks === 0 && column.type !== 'text' && column.type !== 'json' &&
            distinctHashes(body.map(row => row[column.index] || ''), column.type).length === body.length);
        const names = ['id', 'uuid', `${singular(tableName)}_id`, `${tableName}_id`];
        const byName = names.map(name => columns.find(column => column.name === name)).filter(Boolean).find(isUsable);
        if (byName) return byName;
        const first = columns[0];
        return first && body.length > 1 && /_id$/.test(first.name) && isUsable(first) ? first : undefined;
    }

    // ---- Relationships ----

    // Hash of a value, so columns can be compared without copying every value between threads
    function hash(text) {
        let a = 0xdeadbeef;
        let b = 0x41c6ce57;
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            a = Math.imul(a ^ code, 2654435761);
            b = Math.imul(b ^ code, 1597334677);
        }
        a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
        b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
        return 4294967296 * (2097151 & b) + (a >>> 0);
    }

    // Sorted hashes of a column's distinct values, skipping missing ones
    function distinctHashes(values, type) {
        const hashes = new Float64Array(values.length);
        let count = 0;
        values.forEach(value => {
            if (!isMissing(value, type)) hashes[count++] = hash(value.trim());
        });
        return hashes.subarray(0, count).sort().filter((value, i, sorted) => i === 0 || value !== sorted[i - 1]);
    }

    // How many of `values` are not in `keys`. Both are sorted.
    function countMissing(values, keys) {
        let missing = 0;
        let position = 0;
        for (const value of values) {
            while (position < keys.length && keys[position] < value) position++;
            if (keys[position] !== value) missing++;
        }
        return missing;
    }

    function typeFamily(type) {
        if (/^(int|bigint|smallint)/i.test(type)) return 'integer';
        return isTextType(type) ? 'text' : type.replace(/\(.*/, '').toLowerCase();
    }

    // Does this column's name say that it points at the key of that table?
    function nameMatches(columnName, tableName, keyName) {
        if (keyName !== 'id' && keyName !== 'uuid' && columnName === keyName) return true;
        return [singular(tableName), tableName].some(name =>
            [name, `${name}_id`, `${name}_uuid`, `${name}_${keyName}`].some(ending =>
                columnName === ending || (ending !== name && columnName.endsWith(`_${ending}`))));
    }

    // Suggest foreign keys between tables, given as { id, name, isNew, columns }. A column can
    // have `hashes`. Returns [{ source, sourceColumn, target, targetColumn, total, missing }],
    // where total and missing count distinct values and are null if they can't be compared.
    function suggestRelationships(tables) {
        const suggestions = [];
        tables.forEach(source => source.columns.forEach(column => {
            let best = null;
            tables.forEach(target => {
                if (target.id === source.id || (!source.isNew && !target.isNew) || column.isForeignKey) return;
                const keys = target.columns.filter(candidate => candidate.isPrimaryKey);
                if (keys.length !== 1) return;
                const key = keys[0];
                if (typeFamily(key.type) !== typeFamily(column.type)) return;
                if (!nameMatches(cleanName(column.name, ''), cleanName(target.name, ''), cleanName(key.name, ''))) return;

                const canCompare = column.hashes?.length > 0 && key.hashes?.length > 0;
                const total = canCompare ? column.hashes.length : null;
                const missing = canCompare ? countMissing(column.hashes, key.hashes) : null;
                // Values that mostly don't match say more than a name that does
                if (canCompare && missing > total / 2) return;
                // When both columns are keys, point at the table the key is named after
                if (column.isPrimaryKey) {
                    const owner = singular(cleanName(source.name, ''));
                    if (cleanName(column.name, '').startsWith(`${owner}_`)) return;
                }

                const suggestion = {
                    source: source.id, sourceColumn: column.name,
                    target: target.id, targetColumn: key.name,
                    total, missing
                };
                const score = canCompare ? 1 - missing / total : 0;
                if (!best || score > best.score) best = { score, suggestion };
            });
            if (best) suggestions.push(best.suggestion);
        }));
        return suggestions;
    }

    // Move a box to the first place, reading left to right, where it doesn't touch the others
    function findFreeSpot(box, others, maxX) {
        const gap = 60;
        for (let y = 50; ; y += 40) {
            for (let x = 50; x === 50 || x + box.width <= maxX; x += 40) {
                const isFree = others.every(other =>
                    x >= other.x + other.width + gap || other.x >= x + box.width + gap ||
                    y >= other.y + other.height + gap || other.y >= y + box.height + gap);
                if (isFree) return { ...box, x, y };
            }
        }
    }

    // ---- INSERT statements ----

    function quoteText(text, dialect) {
        // PostgreSQL can't store the NUL character
        const quoted = text.replace(/\0/g, '').replace(/'/g, "''");
        return `'${dialect === 'mysql' ? quoted.replace(/\\/g, '\\\\') : quoted}'`;
    }

    function toHex(text) {
        return Array.from(new TextEncoder().encode(text), byte => byte.toString(16).padStart(2, '0')).join('');
    }

    // Whether a number has few enough digits for a decimal column. MySQL would round it.
    function fitsDecimal(number, column, type) {
        const size = /\((\d+)(?:,(\d+))?\)/.exec(type);
        const precision = column.precision || Number(size?.[1]);
        if (!precision || /e/i.test(number)) return true;
        const scale = column.scale ?? Number(size?.[2] || 0);
        const [, whole, fraction = ''] = /^-?0*(\d*)(?:\.(\d*?)0*)?$/.exec(number);
        return whole.length <= precision - scale && fraction.length <= scale;
    }

    // Write a value for a column. `problem` is set when the value doesn't suit the column;
    // it is then written as it was, so the database reports it instead of it being lost.
    function toSqlValue(text, column, format, dialect) {
        const type = column.type.toLowerCase();
        if (isMissing(text, type)) {
            if (!column.isNotNull && !column.isPrimaryKey) return { sql: 'NULL' };
            return isTextType(type) ? { sql: "''" } : { sql: 'NULL', problem: true };
        }
        const asWritten = { sql: quoteText(text, dialect), problem: true };
        const trimmed = text.trim();

        if (isTextType(type)) {
            const limit = /^(var)?char/.test(type) ? column.length || Number((/\((\d+)\)/.exec(type) || [])[1]) : 0;
            return { sql: quoteText(text, dialect), problem: Boolean(limit) && Array.from(text).length > limit };
        }
        if (type === 'boolean') {
            const value = parseBoolean(trimmed);
            return value === null ? asWritten : { sql: value ? 'TRUE' : 'FALSE' };
        }
        const integer = /^((?:tiny|small|medium|big)?int)( unsigned)?$/.exec(type);
        if (integer) {
            const number = parseNumber(trimmed, format.decimalMark || '.');
            if (number === null || !/^-?\d+$/.test(number)) return asWritten;
            const value = BigInt(number);
            const max = integer[2] ? INTEGER_MAX[integer[1]] * 2n + 1n : INTEGER_MAX[integer[1]];
            const min = integer[2] ? 0n : -max - 1n;
            return { sql: number, problem: value > max || value < min };
        }
        if (/^(decimal|numeric|float|double|real)/.test(type)) {
            const number = parseNumber(trimmed, format.decimalMark || '.');
            if (number === null) return asWritten;
            return { sql: number, problem: !fitsDecimal(number, column, type) };
        }
        if (/^(date|datetime|timestamp)/.test(type)) {
            const parsed = parseDate(trimmed, format.dayFirst);
            if (!parsed) return asWritten;
            return { sql: `'${type === 'date' ? parsed.date : `${parsed.date} ${parsed.time || '00:00:00'}`}'` };
        }
        if (/^jsonb?$/.test(type)) {
            return isJson(trimmed) ? { sql: quoteText(trimmed, dialect) } : asWritten;
        }
        if (/^time/.test(type)) {
            return /^([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?$/.test(trimmed) ? { sql: quoteText(trimmed, dialect) } : asWritten;
        }
        if (type === 'uuid') {
            return UUID.test(trimmed) ? { sql: quoteText(trimmed, dialect) } : asWritten;
        }
        if (/blob$|binary/.test(type)) {
            return { sql: dialect === 'postgres' ? `'\\x${toHex(text)}'` : `X'${toHex(text)}'` };
        }
        return { sql: quoteText(text, dialect) };
    }

    // INSERT statements for every table with imported rows. `getRows(table)` returns
    // { rows, formats } or undefined. A column's `importField` is its position in the rows.
    function toInserts(tables, getRows, dialect) {
        const quote = name => dialect === 'mysql'
            ? '`' + name.replace(/`/g, '``') + '`'
            : '"' + name.replace(/"/g, '""') + '"';
        const comment = text => `-- ${text.replace(/\s+/g, ' ')}\n`;
        const output = [];

        tables.forEach(table => {
            const data = getRows(table);
            const columns = table.columns.filter(column => Number.isInteger(column.importField));
            if (!data || data.rows.length === 0 || columns.length === 0) return;

            const problems = new Map();
            const lines = data.rows.map(row => `  (${columns.map(column => {
                const value = toSqlValue(row[column.importField] || '', column, data.formats[column.importField] || {}, dialect);
                if (value.problem) problems.set(column, (problems.get(column) || 0) + 1);
                return value.sql;
            }).join(', ')})`);

            problems.forEach((count, column) => {
                output.push(comment(`Check ${table.name}.${column.name}: ${count} value${count === 1 ? ' does' : 's do'} not fit ${column.type}${column.isNotNull ? ' not null' : ''}`));
            });
            const start = `INSERT INTO ${quote(table.name)} (${columns.map(column => quote(column.name)).join(', ')}) VALUES\n`;
            for (let i = 0; i < lines.length; i += ROWS_PER_INSERT) {
                output.push(start, lines.slice(i, i + ROWS_PER_INSERT).join(',\n'), ';\n');
            }
            // Adding ids by hand doesn't move PostgreSQL's counter, so the next new row would repeat one
            if (dialect === 'postgres') {
                columns.filter(column => column.isAutoIncrement).forEach(column => {
                    output.push(`SELECT setval(pg_get_serial_sequence(${quoteText(quote(table.name), dialect)}, ${quoteText(column.name, dialect)}), ` +
                        `(SELECT GREATEST(MAX(${quote(column.name)}), 1) FROM ${quote(table.name)}));\n`);
                });
            }
            output.push('\n');
        });
        return output.join('');
    }

    return {
        cleanName,
        uniqueName,
        singular,
        parseDate,
        parseNumber,
        inferColumn,
        findHeaderRow,
        readTable,
        distinctHashes,
        suggestRelationships,
        findFreeSpot,
        toInserts
    };
});
