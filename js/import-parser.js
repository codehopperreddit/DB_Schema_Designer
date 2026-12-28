// Reads CSV and Excel files into rows of text. Runs in the import worker, or in the page where
// workers aren't available, such as when index.html is opened without a server.
(function (root) {
    const { cleanName, findHeaderRow, readTable, distinctHashes } = root.ImportCore;

    // Larger files run into the browser's limit on the length of a string
    const MAX_FILE_SIZE = 300 * 1024 * 1024;
    const HEADER_CHOICES = 10;
    const PREVIEW_ROWS = 5;
    // Past this many rows, only compare columns that are named like a key
    const MAX_ROWS_TO_COMPARE_ALL = 200000;

    const startsWith = (bytes, ...signature) => signature.every((byte, i) => bytes[i] === byte);

    // What the file really is, whatever its name says
    function detectFormat(bytes, fileName) {
        if (startsWith(bytes, 0x50, 0x4B, 0x03, 0x04) || startsWith(bytes, 0xD0, 0xCF, 0x11, 0xE0)) return 'excel';
        if (startsWith(bytes, 0xFF, 0xFE) || startsWith(bytes, 0xFE, 0xFF)) return 'text';
        if (startsWith(bytes, 0x25, 0x50, 0x44, 0x46)) return 'unknown';
        if (bytes.subarray(0, 4096).includes(0)) return 'unknown';
        // Some programs save a web page or XML with the ending .xls, which SheetJS can read
        const isExcelName = /\.(xls|xlsx|xlsm|ods)$/i.test(fileName);
        const start = new TextDecoder().decode(bytes.subarray(0, 200)).trimStart();
        return isExcelName && start.startsWith('<') ? 'excel' : 'text';
    }

    function detectEncoding(bytes) {
        if (startsWith(bytes, 0xFF, 0xFE)) return 'utf-16le';
        if (startsWith(bytes, 0xFE, 0xFF)) return 'utf-16be';
        try {
            new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            return 'utf-8';
        } catch {
            return 'windows-1252';
        }
    }

    const hasText = row => row.some(cell => cell.trim());

    // The separator that splits the most rows into the same number of cells. Papa Parse's own
    // guess gives up on short files and on files with a title above the table. Commas come last
    // because they also appear inside text and decimals.
    function detectDelimiter(text) {
        let best = { delimiter: ',', rows: 0, width: 0 };
        for (const delimiter of ['\t', ';', '|', ',']) {
            const { data } = root.Papa.parse(text, { delimiter, preview: 50, skipEmptyLines: 'greedy' });
            const widths = new Map();
            data.forEach(({ length }) => widths.set(length, (widths.get(length) || 0) + 1));
            widths.forEach((rows, width) => {
                if (width > 1 && (rows > best.rows || (rows === best.rows && width > best.width))) {
                    best = { delimiter, rows, width };
                }
            });
        }
        return best.delimiter;
    }

    function readCsv(bytes, encoding) {
        const text = new TextDecoder(encoding).decode(bytes);
        const delimiter = detectDelimiter(text);
        const { data, errors } = root.Papa.parse(text, { delimiter });
        const warnings = [];
        const quoteError = errors.find(error => error.type === 'Quotes');
        if (quoteError) {
            warnings.push(`The quotes around row ${(quoteError.row || 0) + 1} don't match up, so some rows may have been joined together.`);
        }
        return {
            sheets: [{ name: '', rows: data.filter(hasText) }],
            warnings,
            preferDecimalComma: delimiter === ';'
        };
    }

    // The text of an Excel cell, as it would be written in a CSV file
    function cellText(cell, date1904) {
        if (!cell || cell.v === undefined || cell.v === null || cell.t === 'e' || cell.t === 'z') return '';
        if (cell.t === 'b') return cell.v ? 'true' : 'false';
        if (cell.v instanceof Date) return cell.v.toISOString().slice(0, 19).replace('T', ' ').replace(' 00:00:00', '');
        if (cell.t !== 'n') return String(cell.v);

        const { SSF } = root.XLSX;
        const format = typeof cell.z === 'string' ? cell.z : 'General';
        // Zip codes and similar are often numbers shown with leading zeros
        if (/^0{2,}$/.test(format)) return SSF.format(format, cell.v);
        if (format !== 'General' && SSF.is_date(format)) {
            const letters = format.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
            const date = /[yd]/i.test(letters) && SSF.parse_date_code(cell.v, { date1904 });
            if (!date) return SSF.format(format, cell.v, { date1904 });
            const pad = number => String(number).padStart(2, '0');
            const day = `${date.y}-${pad(date.m)}-${pad(date.d)}`;
            return date.H || date.M || date.S ? `${day} ${pad(date.H)}:${pad(date.M)}:${pad(date.S)}` : day;
        }
        // Drop the noise in results such as 0.1 + 0.2
        return String(Number.isInteger(cell.v) ? cell.v : Number(cell.v.toPrecision(15)));
    }

    function readExcel(bytes) {
        let workbook;
        try {
            workbook = root.XLSX.read(bytes, { type: 'array', dense: true, cellNF: true, cellText: false, cellFormula: false, cellHTML: false });
        } catch (error) {
            if (/password|encrypt/i.test(error.message)) {
                throw new Error('This workbook is protected with a password. Remove the password in Excel and try again.', { cause: error });
            }
            throw new Error('This file could not be read as an Excel workbook. It may be damaged.', { cause: error });
        }
        const date1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
        const sheets = workbook.SheetNames.map((name, index) => {
            const rows = [];
            for (const cells of workbook.Sheets[name]['!data'] || []) {
                if (!cells) continue;
                const row = Array.from(cells, cell => cellText(cell, date1904));
                if (hasText(row)) rows.push(row);
            }
            return { name, rows, isHidden: Boolean(workbook.Workbook?.Sheets?.[index]?.Hidden) };
        });
        return { sheets, warnings: [], preferDecimalComma: false, allowShortRows: true };
    }

    // Holds one opened file, so its headers or encoding can be changed without reading it again
    class ImportParser {
        // `loadExcel` makes XLSX available, or throws
        constructor(loadExcel) {
            this.loadExcel = loadExcel;
        }

        open({ buffer, fileName, preferDayFirst }) {
            if (buffer.byteLength > MAX_FILE_SIZE) {
                throw new Error('This file is larger than 300 MB. Import a file with fewer rows; the columns will be the same.');
            }
            this.bytes = new Uint8Array(buffer);
            this.fileName = fileName;
            this.preferDayFirst = preferDayFirst;
            this.format = detectFormat(this.bytes, fileName);
            if (this.format === 'unknown') {
                throw new Error('This is not a CSV or Excel file.');
            }
            return this.read(this.format === 'text' ? detectEncoding(this.bytes) : null);
        }

        // Read the file again with another encoding
        read(encoding) {
            if (this.format === 'excel') {
                try {
                    this.loadExcel();
                } catch {
                    throw new Error('Excel support could not be loaded. Check your connection and reload the page, or save the sheet as CSV.');
                }
            }
            this.file = this.format === 'excel' ? readExcel(this.bytes) : readCsv(this.bytes, encoding);
            this.file.sheets = this.file.sheets.filter(sheet => sheet.rows.length > 0);
            if (this.file.sheets.length === 0) throw new Error('This file is empty.');

            const warnings = [...this.file.warnings];
            if (this.format === 'text' && /\.(xls|xlsx|xlsm|ods)$/i.test(this.fileName)) {
                warnings.push('This is a text file with an Excel ending, so it was read as CSV.');
            }
            const base = cleanName(this.fileName.replace(/\.[^/.]+$/, ''), 'table');
            const { sheets } = this.file;
            return {
                encoding,
                sheets: sheets.map((sheet, index) => {
                    const isGeneric = !sheet.name || (sheets.length === 1 && /^(sheet|tabelle|feuil|hoja|foglio)\s*\d*$/i.test(sheet.name));
                    const tableName = isGeneric ? base : cleanName(sheet.name, base);
                    const table = this.analyse({ sheet: index, headerRow: findHeaderRow(sheet.rows), tableName });
                    table.warnings.unshift(...warnings);
                    return { sheetName: sheet.name, isHidden: Boolean(sheet.isHidden), tableName, fileWarnings: warnings, ...table };
                })
            };
        }

        // Find the columns of a sheet. A headerRow of -1 means that it has no headers.
        analyse({ sheet, headerRow, tableName }) {
            const { rows } = this.file.sheets[sheet];
            const { columns, body, warnings } = readTable(rows, headerRow, tableName, {
                preferDayFirst: this.preferDayFirst,
                preferDecimalComma: this.file.preferDecimalComma,
                allowShortRows: this.file.allowShortRows
            });
            columns.forEach(column => {
                const isKeyLike = column.isPrimaryKey || /(^|_)(id|uuid)$/.test(column.name);
                if (/^(int|bigint|varchar)/.test(column.type) && (isKeyLike || body.length <= MAX_ROWS_TO_COMPARE_ALL)) {
                    column.hashes = distinctHashes(body.map(row => row[column.index] || ''), column.type);
                }
            });
            return {
                headerRow,
                headerChoices: rows.slice(0, HEADER_CHOICES).map(row => row.filter(cell => cell.trim()).join(', ').slice(0, 60)),
                columns,
                rowCount: body.length,
                preview: body.slice(0, PREVIEW_ROWS),
                warnings
            };
        }

        rows({ sheet, headerRow }) {
            return this.file.sheets[sheet].rows.slice(headerRow + 1);
        }
    }

    root.ImportParser = ImportParser;
})(typeof self !== 'undefined' ? self : this);
