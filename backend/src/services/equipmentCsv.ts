/**
 * Reads an equipment list saved from Excel as CSV (one row per part) into typed rows.
 * Pure: no database, no file system; the caller has already bounded the byte size.
 *
 * Rules (also what the import screen and its template promise):
 * - Encoding: UTF-8 (with or without BOM). Bytes that are not valid UTF-8 are decoded as
 *   Windows-1254 (Turkish Excel "CSV"), and the result reports which one was used.
 *   UTF-16 and .xlsx files are refused with a "save as CSV UTF-8" error.
 * - Separator: an Excel `sep=X` first line wins; otherwise the most frequent of `;` `,` tab
 *   in the header line (outside quotes), `;` on a tie. Quotes follow RFC 4180.
 * - Headers: Turkish or English names, compared case-, accent- and punctuation-insensitively.
 * - Numbers: `1250`, `1250,5` or `1250.5`. A thousands separator is refused, and a value such
 *   as `1.250` (1250 or 1,25?) is refused as ambiguous rather than guessed.
 * - Dates: `2026-11-29` or `2026/11/29` (year first), `29.11.2026` or `29/11/2026` (day first); a trailing time is ignored.
 *   For English-language uploads a slash date whose day and month could be swapped
 *   (`03/04/2026`) is refused as ambiguous; dotted and ISO dates never are.
 * - Yes/no: yes, y, true, 1, evet, e, doğru / no, n, false, 0, hayır, h, yanlış, or empty (= no).
 * - A header that could name the tracking flag or the counter ("Çalışma saati") is refused, not guessed.
 * - Blank rows (Excel's trailing `;;;;`) are skipped. Row numbers are spreadsheet rows (header = 1).
 */

export const EQUIPMENT_CSV_MAX_BYTES = 1024 * 1024;
export const EQUIPMENT_CSV_MAX_ROWS = 2000;
const MAX_COLUMNS = 50;

export type EquipmentField =
    | 'systemName'
    | 'name'
    | 'partNumber'
    | 'description'
    | 'maintenanceIntervalDays'
    | 'lastMaintenanceDate'
    | 'runningHoursEnabled'
    | 'currentRunningHours'
    | 'maintenanceIntervalHours'
    | 'lastMaintenanceHours'
    | 'warningHoursBefore';

/** Accepted header names per field, already folded (see foldHeader). The first two are the template's EN and TR headers. */
export const EQUIPMENT_HEADERS: Readonly<Record<EquipmentField, readonly string[]>> = {
    systemName: ['system', 'sistem', 'system name', 'sistem adi'],
    name: ['part name', 'parca adi', 'name', 'part', 'equipment', 'equipment name', 'parca', 'ekipman', 'ekipman adi'],
    partNumber: ['part number', 'parca numarasi', 'part no', 'parca no'],
    description: ['description', 'aciklama'],
    maintenanceIntervalDays: ['maintenance interval days', 'bakim araligi gun', 'interval days', 'maintenance interval', 'bakim araligi', 'bakim periyodu gun'],
    lastMaintenanceDate: ['last maintenance date', 'son bakim tarihi', 'last maintenance', 'son bakim'],
    runningHoursEnabled: ['running hours tracked', 'calisma saati takibi'],
    currentRunningHours: [
        'current counter', 'guncel sayac', 'counter', 'current running hours', 'sayac', 'mevcut sayac',
        'guncel calisma saati', 'calisma saati sayaci', 'running hours counter', 'hour counter', 'hours counter',
    ],
    maintenanceIntervalHours: ['interval hours', 'bakim araligi saat', 'maintenance interval hours', 'aralik saat'],
    lastMaintenanceHours: ['counter at last maintenance', 'son bakimdaki sayac', 'last maintenance counter', 'last maintenance hours', 'son bakim sayaci'],
    warningHoursBefore: ['warning window hours', 'uyari penceresi saat', 'warning hours', 'warning window', 'uyari penceresi'],
};

/** Headers that could mean the yes/no tracking flag or the current counter. */
const AMBIGUOUS_HEADERS = new Set(['running hours', 'calisma saati', 'calisma saatleri', 'hours', 'saat']);

export type CsvFileErrorCode =
    | 'FILE_EMPTY'
    | 'FILE_IS_WORKBOOK'
    | 'FILE_NOT_UTF8'
    | 'FILE_NOT_TEXT'
    | 'FILE_UNTERMINATED_QUOTE'
    | 'FILE_TOO_MANY_ROWS'
    | 'FILE_TOO_MANY_COLUMNS'
    | 'FILE_NO_ROWS'
    | 'FILE_MISSING_COLUMNS'
    | 'FILE_DUPLICATE_COLUMN'
    | 'FILE_AMBIGUOUS_COLUMN';

export class EquipmentCsvError extends Error {
    constructor(readonly code: CsvFileErrorCode, message: string, readonly details: Record<string, unknown> = {}) {
        super(message);
    }
}

export type RowIssue = { column: EquipmentField; code: string; message: string; max?: number };

export type EquipmentRowValues = {
    systemName: string;
    name: string;
    partNumber: string;
    description: string;
    maintenanceIntervalDays?: number;
    /** YYYY-MM-DD, the same shape the single-part form sends. */
    lastMaintenanceDate?: string;
    runningHoursEnabled: boolean;
    currentRunningHours?: number;
    maintenanceIntervalHours?: number;
    lastMaintenanceHours?: number;
    warningHoursBefore?: number;
};

export type ParsedEquipmentRow = { rowNumber: number; values: EquipmentRowValues; issues: RowIssue[] };

export type ParsedEquipmentCsv = {
    encoding: 'utf-8' | 'windows-1254';
    separator: ';' | ',' | '\t';
    ignoredColumns: string[];
    rows: ParsedEquipmentRow[];
};

/** Lowercase, Turkish letters and accents folded to ASCII, punctuation and extra spaces dropped. */
export function foldHeader(value: string): string {
    return value
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/ı/g, 'i')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

/**
 * True when the bytes hold a UTF-8 character of the kind UTF-8 Turkish text is made of: a 2-byte
 * sequence led by C2-C5 (every Turkish letter, NBSP, degree sign). Windows-1254 capitals (Ç C7, Ğ D0,
 * Ö D6, Ü DC, İ DD, Ş DE) lead other pairs that are also valid UTF-8 when followed by an NBSP, curly
 * quote or dash, so counting every valid sequence refused ordinary Windows-1254 files. Only Â (C2)
 * before such a character still counts.
 */
export function hasUtf8Sequence(bytes: Uint8Array): boolean {
    for (let index = 0; index + 1 < bytes.length; index += 1) {
        if (bytes[index] >= 0xc2 && bytes[index] <= 0xc5 && bytes[index + 1] >= 0x80 && bytes[index + 1] <= 0xbf) return true;
    }
    return false;
}

export function decodeCsvBytes(bytes: Uint8Array): { text: string; encoding: ParsedEquipmentCsv['encoding'] } {
    if (bytes.length === 0) throw new EquipmentCsvError('FILE_EMPTY', 'The file is empty');
    if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
        throw new EquipmentCsvError('FILE_IS_WORKBOOK', 'This is an Excel workbook; save it as "CSV UTF-8" and upload that file');
    }
    if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
        throw new EquipmentCsvError('FILE_NOT_UTF8', 'This file is UTF-16 text; save it as "CSV UTF-8" and upload that file');
    }
    let text: string;
    let encoding: ParsedEquipmentCsv['encoding'] = 'utf-8';
    try {
        // fatal: invalid UTF-8 throws instead of turning into U+FFFD; the BOM is dropped by default.
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        // A BOM or real UTF-8 letters next to invalid bytes is a damaged UTF-8 file: decoding it as
        // Windows-1254 would garble every ş, ı, ğ. Only text with no UTF-8 at all is read as Windows-1254.
        const hasBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
        if (hasBom || hasUtf8Sequence(bytes)) {
            throw new EquipmentCsvError('FILE_NOT_UTF8', 'The file mixes UTF-8 and other text; save it as "CSV UTF-8" and upload that file');
        }
        try {
            text = new TextDecoder('windows-1254').decode(bytes);
            encoding = 'windows-1254';
        } catch {
            throw new EquipmentCsvError('FILE_NOT_UTF8', 'The file is not UTF-8; save it as "CSV UTF-8" and upload that file');
        }
    }
    if (text.includes('\u0000')) throw new EquipmentCsvError('FILE_NOT_TEXT', 'The file is not a CSV text file');
    return { text, encoding };
}

function detectSeparator(text: string): { separator: ParsedEquipmentCsv['separator']; start: number } {
    const sepLine = /^sep=([;,\t])\r?\n/i.exec(text);
    if (sepLine) return { separator: sepLine[1] as ParsedEquipmentCsv['separator'], start: sepLine[0].length };
    const counts = { ';': 0, ',': 0, '\t': 0 };
    let quoted = false;
    for (const char of text) {
        if (char === '"') quoted = !quoted;
        else if (!quoted && (char === '\n' || char === '\r')) break;
        else if (!quoted && char in counts) counts[char as keyof typeof counts] += 1;
    }
    const separator = counts[','] > counts[';'] && counts[','] >= counts['\t'] ? ','
        : counts['\t'] > counts[';'] ? '\t'
            : ';';
    return { separator, start: 0 };
}

export type CsvRecord = { rowNumber: number; cells: string[] };

/**
 * RFC 4180 records that are not blank, numbered as spreadsheet rows (1-based, a quoted line break
 * stays inside its row). Fails once more than maxRecords non-blank records have been read.
 */
export function parseCsvRecords(text: string, separator: string, maxRecords: number): CsvRecord[] {
    const records: CsvRecord[] = [];
    let record: string[] = [];
    let rowNumber = 1;
    let field = '';
    let quoted = false;
    let afterQuote = false;
    let line = 1;
    let recordLine = 1;
    const endField = () => {
        record.push(field);
        field = '';
        afterQuote = false;
        if (record.length > MAX_COLUMNS) {
            throw new EquipmentCsvError('FILE_TOO_MANY_COLUMNS', `Row ${rowNumber} has more than ${MAX_COLUMNS} columns`, { max: MAX_COLUMNS });
        }
    };
    const endRecord = () => {
        endField();
        if (record.some((cell) => cell.trim() !== '')) records.push({ rowNumber, cells: record });
        record = [];
        rowNumber += 1;
        recordLine = line;
        if (records.length > maxRecords) {
            throw new EquipmentCsvError('FILE_TOO_MANY_ROWS', `The file has more than ${maxRecords - 1} rows`, { max: maxRecords - 1 });
        }
    };
    for (let i = 0; i < text.length; i += 1) {
        const char = text[i];
        if (quoted) {
            if (char === '"' && text[i + 1] === '"') {
                field += '"';
                i += 1;
            } else if (char === '"') {
                quoted = false;
                afterQuote = true;
            } else {
                if (char === '\n') line += 1;
                field += char;
            }
        } else if (char === '"' && field === '' && !afterQuote) {
            quoted = true;
        } else if (char === separator) {
            endField();
        } else if (char === '\r' || char === '\n') {
            if (char === '\r' && text[i + 1] === '\n') i += 1;
            line += 1;
            endRecord();
        } else {
            // A quote inside an unquoted field is kept as text, as Excel does.
            field += char;
        }
    }
    if (quoted) {
        throw new EquipmentCsvError('FILE_UNTERMINATED_QUOTE', `A quoted value starting on line ${recordLine} is never closed`, { line: recordLine });
    }
    if (field !== '' || record.length > 0) endRecord();
    return records;
}

function mapHeaders(header: string[]): { columns: Array<EquipmentField | null>; ignoredColumns: string[] } {
    const lookup = new Map<string, EquipmentField>();
    for (const [field, names] of Object.entries(EQUIPMENT_HEADERS) as Array<[EquipmentField, readonly string[]]>) {
        for (const name of names) lookup.set(name, field);
    }
    const seen = new Set<EquipmentField>();
    const ignoredColumns: string[] = [];
    const columns = header.map((cell) => {
        const folded = foldHeader(cell);
        if (!folded) return null;
        if (AMBIGUOUS_HEADERS.has(folded)) {
            throw new EquipmentCsvError(
                'FILE_AMBIGUOUS_COLUMN',
                `Column "${cell.trim().slice(0, 100)}" could mean "Running hours tracked" (yes/no) or "Current counter"; rename it to one of them`,
                { header: cell.trim().slice(0, 100), columns: ['runningHoursEnabled', 'currentRunningHours'] },
            );
        }
        const field = lookup.get(folded);
        if (!field) {
            ignoredColumns.push(cell.trim().slice(0, 100));
            return null;
        }
        if (seen.has(field)) {
            throw new EquipmentCsvError('FILE_DUPLICATE_COLUMN', `Two columns mean the same thing: ${field}`, { column: field });
        }
        seen.add(field);
        return field;
    });
    const missing = (['systemName', 'name', 'maintenanceIntervalDays'] as const).filter((field) => !seen.has(field));
    if (missing.length > 0) {
        throw new EquipmentCsvError('FILE_MISSING_COLUMNS', `Required columns are missing: ${missing.join(', ')}`, { columns: missing });
    }
    return { columns, ignoredColumns };
}

/** `null` = empty cell; a string = the issue code. */
export function parseCsvNumber(raw: string): number | null | { code: 'NOT_A_NUMBER' | 'AMBIGUOUS_NUMBER' } {
    const value = raw.trim();
    if (value === '') return null;
    // 1.250 (1250 or 1,25?) and any value with two separators (1.250,5) carry a thousands separator.
    if (/^-?[1-9]\d{0,2}[.,]\d{3}$/.test(value) || /^-?\d+(?:[.,]\d+){2,}$/.test(value)) return { code: 'AMBIGUOUS_NUMBER' };
    if (!/^-?\d+(?:[.,]\d+)?$/.test(value)) return { code: 'NOT_A_NUMBER' };
    return Number(value.replace(',', '.'));
}

export function parseCsvDate(raw: string, slashMayBeMonthFirst: boolean): string | null | { code: 'INVALID_DATE' | 'AMBIGUOUS_DATE' } {
    const value = raw.trim().replace(/[ T]\d{1,2}:\d{2}(?::\d{2})?$/, '');
    if (value === '') return null;
    let year: number;
    let month: number;
    let day: number;
    const iso = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})$/.exec(value);
    const dayFirst = /^(\d{1,2})([./])(\d{1,2})\2(\d{4})$/.exec(value);
    if (iso) {
        [year, month, day] = [Number(iso[1]), Number(iso[3]), Number(iso[4])];
    } else if (dayFirst) {
        [day, month, year] = [Number(dayFirst[1]), Number(dayFirst[3]), Number(dayFirst[4])];
        if (dayFirst[2] === '/' && slashMayBeMonthFirst && day <= 12 && month <= 12 && day !== month) {
            return { code: 'AMBIGUOUS_DATE' };
        }
    } else {
        return { code: 'INVALID_DATE' };
    }
    const date = new Date(Date.UTC(year, month - 1, day));
    if (year < 1900 || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return { code: 'INVALID_DATE' };
    return date.toISOString().slice(0, 10);
}

// doğru/yanlış: what Turkish Excel writes for TRUE/FALSE cells.
const YES = new Set(['yes', 'y', 'true', '1', 'evet', 'e', 'dogru']);
const NO = new Set(['', 'no', 'n', 'false', '0', 'hayir', 'h', 'yanlis']);

const ISSUE_MESSAGES: Record<string, string> = {
    NOT_A_NUMBER: 'Not a number',
    AMBIGUOUS_NUMBER: 'Ambiguous number: write it without a thousands separator (for example 1250 or 1250,5)',
    INVALID_DATE: 'Not a date; use 29.11.2026 or 2026-11-29',
    AMBIGUOUS_DATE: 'Day and month could be swapped; use 29.11.2026 or 2026-11-29',
    NOT_YES_NO: 'Write yes or no',
};

const issue = (column: EquipmentField, code: string): RowIssue => ({ column, code, message: ISSUE_MESSAGES[code] });

function readRow(cells: Map<EquipmentField, string>, rowNumber: number, slashMayBeMonthFirst: boolean): ParsedEquipmentRow {
    const issues: RowIssue[] = [];
    const text = (field: EquipmentField) => (cells.get(field) ?? '').trim();
    const number = (field: EquipmentField): number | undefined => {
        const parsed = parseCsvNumber(cells.get(field) ?? '');
        if (parsed === null) return undefined;
        if (typeof parsed === 'object') {
            issues.push(issue(field, parsed.code));
            return undefined;
        }
        return parsed;
    };
    const values: EquipmentRowValues = {
        systemName: text('systemName'),
        name: text('name'),
        partNumber: text('partNumber'),
        description: text('description'),
        maintenanceIntervalDays: number('maintenanceIntervalDays'),
        runningHoursEnabled: false,
        currentRunningHours: number('currentRunningHours'),
        maintenanceIntervalHours: number('maintenanceIntervalHours'),
        lastMaintenanceHours: number('lastMaintenanceHours'),
        warningHoursBefore: number('warningHoursBefore'),
    };
    const date = parseCsvDate(cells.get('lastMaintenanceDate') ?? '', slashMayBeMonthFirst);
    if (typeof date === 'string') values.lastMaintenanceDate = date;
    else if (date) issues.push(issue('lastMaintenanceDate', date.code));
    const tracked = foldHeader(cells.get('runningHoursEnabled') ?? '');
    if (YES.has(tracked)) values.runningHoursEnabled = true;
    else if (!NO.has(tracked)) issues.push(issue('runningHoursEnabled', 'NOT_YES_NO'));
    return { rowNumber, values, issues };
}

/**
 * @param options.slashMayBeMonthFirst true for uploads from an English-language UI, where 03/04/2026
 *   may be month-first; such a date is then refused instead of read day-first.
 */
export function parseEquipmentCsv(bytes: Uint8Array, options: { slashMayBeMonthFirst: boolean }): ParsedEquipmentCsv {
    const { text, encoding } = decodeCsvBytes(bytes);
    const { separator, start } = detectSeparator(text);
    // +1 for the header record, +1 so "more than the limit" is detectable.
    const [header, ...data] = parseCsvRecords(text.slice(start), separator, EQUIPMENT_CSV_MAX_ROWS + 1);
    if (!header) throw new EquipmentCsvError('FILE_NO_ROWS', 'The file has no header row');
    const { columns, ignoredColumns } = mapHeaders(header.cells);
    const rows = data.map((record) => {
        const cells = new Map<EquipmentField, string>();
        columns.forEach((field, column) => {
            if (field) cells.set(field, record.cells[column] ?? '');
        });
        return readRow(cells, record.rowNumber, options.slashMayBeMonthFirst);
    });
    if (rows.length === 0) throw new EquipmentCsvError('FILE_NO_ROWS', 'The file has no equipment rows');
    return { encoding, separator, ignoredColumns, rows };
}
