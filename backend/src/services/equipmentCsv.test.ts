import { describe, expect, it } from 'vitest';
import {
    EQUIPMENT_CSV_MAX_ROWS,
    EquipmentCsvError,
    decodeCsvBytes,
    foldHeader,
    hasUtf8Sequence,
    parseCsvDate,
    parseCsvNumber,
    parseCsvRecords,
    parseEquipmentCsv,
} from './equipmentCsv';

const utf8 = (text: string) => new TextEncoder().encode(text);
const parse = (text: string, slashMayBeMonthFirst = false) => parseEquipmentCsv(utf8(text), { slashMayBeMonthFirst });

// Windows-1254 bytes for the Turkish letters used below (ASCII maps to itself).
const CP1254: Record<string, number> = {
    'ç': 0xe7, 'ğ': 0xf0, 'ı': 0xfd, 'ö': 0xf6, 'ş': 0xfe, 'ü': 0xfc, 'Ç': 0xc7, 'Ğ': 0xd0, 'Ö': 0xd6, 'Ü': 0xdc, 'Ş': 0xde, 'İ': 0xdd,
    '\u00a0': 0xa0, '\u2019': 0x92, '\u201c': 0x93, '\u201d': 0x94, '\u2013': 0x96, '\u2014': 0x97, '\u2026': 0x85, '°': 0xb0,
};
const cp1254 = (text: string) => Uint8Array.from([...text].map((char) => CP1254[char] ?? char.charCodeAt(0)));

function fileError(run: () => unknown): EquipmentCsvError {
    try {
        run();
    } catch (error) {
        if (error instanceof EquipmentCsvError) return error;
        throw error;
    }
    throw new Error('expected an EquipmentCsvError');
}

// The exact header rows of the template the web app offers (EquipmentImportPanel.tsx).
const TEMPLATE_EN = 'System,Part name,Part number,Description,Maintenance interval (days),Last maintenance date,Running hours tracked,Current counter,Interval (hours),Counter at last maintenance,Warning window (hours)';
const TEMPLATE_TR = 'Sistem;Parça adı;Parça numarası;Açıklama;Bakım aralığı (gün);Son bakım tarihi;Çalışma saati takibi;Güncel sayaç;Bakım aralığı (saat);Son bakımdaki sayaç;Uyarı penceresi (saat)';

describe('encoding', () => {
    it('reads UTF-8 with a BOM and reports it as UTF-8', () => {
        const result = parseEquipmentCsv(utf8(`﻿${TEMPLATE_TR}\nAna makine;Yağ pompası;;;90;;hayır;;;;\n`), { slashMayBeMonthFirst: false });
        expect(result.encoding).toBe('utf-8');
        expect(result.rows[0].values).toMatchObject({ systemName: 'Ana makine', name: 'Yağ pompası', maintenanceIntervalDays: 90 });
    });

    it('decodes bytes that are not UTF-8 as Windows-1254 and says so', () => {
        const result = parseEquipmentCsv(cp1254('Sistem;Parça adı;Bakım aralığı (gün)\r\nAna makine;Yağ pompası şaftı;90\r\n'), { slashMayBeMonthFirst: false });
        expect(result.encoding).toBe('windows-1254');
        expect(result.rows[0].values.name).toBe('Yağ pompası şaftı');
    });

    it('refuses damaged UTF-8 instead of garbling it as Windows-1254', () => {
        const text = utf8('System;Part name;Interval days\nAna makine;Yağ pompası;30\n');
        const strayByte = Uint8Array.from([...text, 0xff]);
        const bomThenBroken = Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8('System;Part name;Interval days\nA;B'), 0xfe, ...utf8(';30')]);
        for (const bytes of [strayByte, bomThenBroken]) {
            const error = fileError(() => decodeCsvBytes(bytes));
            expect(error.code).toBe('FILE_NOT_UTF8');
            expect(error.message).toContain('CSV UTF-8');
        }
    });

    it('recognises the UTF-8 that Turkish text is made of, not Windows-1254 capitals before punctuation', () => {
        for (const text of ['ş', 'İ', 'Ğ', 'Ö', 'â', '\u00a0', '°']) expect(hasUtf8Sequence(utf8(text))).toBe(true);
        expect(hasUtf8Sequence(cp1254('Şaft çıkışı ğüö'))).toBe(false);
    });

    it.each([
        ['GİRİŞ\u00a0KAPISI'],
        ['GÜMÜŞ\u2019ÜN'],
        ['ÇIKIŞ\u2013HAT'],
        ['ÖN\u201cTEST\u201d ÜST\u2014ALT ŞAFT\u2026 ĞÖÇ°'],
    ])('decodes the Windows-1254 file %j instead of refusing it', (name) => {
        const result = parseEquipmentCsv(cp1254(`Sistem;Parça adı;Bakım aralığı (gün)\r\nAna makine;${name};90\r\n`), { slashMayBeMonthFirst: false });
        expect(result.encoding).toBe('windows-1254');
        expect(result.rows[0].values.name).toBe(name);
    });

    it.each([
        ['an empty file', new Uint8Array(), 'FILE_EMPTY'],
        ['an .xlsx workbook', Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]), 'FILE_IS_WORKBOOK'],
        ['UTF-16 LE text', Uint8Array.from([0xff, 0xfe, 0x53, 0x00]), 'FILE_NOT_UTF8'],
        ['UTF-16 BE text', Uint8Array.from([0xfe, 0xff, 0x00, 0x53]), 'FILE_NOT_UTF8'],
        ['binary with NUL bytes', Uint8Array.from([0x41, 0x00, 0x42]), 'FILE_NOT_TEXT'],
    ])('refuses %s', (_label, bytes, code) => {
        expect(fileError(() => decodeCsvBytes(bytes)).code).toBe(code);
    });
});

describe('separators and quoting', () => {
    it('detects the separator from the header line', () => {
        expect(parse('System;Part name;Interval days\nA;B;30').separator).toBe(';');
        expect(parse('System,Part name,Interval days\nA,B,30').separator).toBe(',');
        expect(parse('System\tPart name\tInterval days\nA\tB\t30').separator).toBe('\t');
    });

    it('ignores separators inside quoted header cells', () => {
        expect(parse('System;"Part, name";"Interval, days"\nA;B;30').separator).toBe(';');
        expect(parse('System,"Part; name","Interval; days"\nA,B,30').separator).toBe(',');
    });

    it('honours an Excel sep= line', () => {
        const result = parse('sep=,\nSystem,Part name,Interval days\nA;1,B,30');
        expect(result.separator).toBe(',');
        expect(result.rows[0].values).toMatchObject({ systemName: 'A;1', name: 'B' });
        expect(result.rows[0].rowNumber).toBe(2);
    });

    it('keeps separators, doubled quotes and line breaks inside quoted fields and numbers rows as Excel does', () => {
        const result = parse('System;Part name;Description;Interval days\r\n"Main; aft";"Pump ""A""";"line one\r\nline two";30\r\nAux;Fan;;60\r\n');
        expect(result.rows[0]).toMatchObject({
            rowNumber: 2,
            values: { systemName: 'Main; aft', name: 'Pump "A"', description: 'line one\r\nline two' },
        });
        expect(result.rows[1].rowNumber).toBe(3);
    });

    it('skips blank and separator-only rows without counting them against the row limit', () => {
        const result = parse(`System;Part name;Interval days\n\nA;B;30\n;;;\n  ;  ;\n${';;\n'.repeat(EQUIPMENT_CSV_MAX_ROWS + 10)}`);
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0].rowNumber).toBe(3);
    });

    it('reports an unterminated quote with its line', () => {
        const error = fileError(() => parse('System;Part name;Interval days\nA;"B;30\nC;D;1'));
        expect(error.code).toBe('FILE_UNTERMINATED_QUOTE');
        expect(error.details).toEqual({ line: 2 });
    });

    it('treats a quote inside an unquoted value as text', () => {
        expect(parse('System;Part name;Interval days\nA;12" valve;30').rows[0].values.name).toBe('12" valve');
    });
});

describe('limits', () => {
    const header = 'System;Part name;Interval days\n';

    it(`accepts ${EQUIPMENT_CSV_MAX_ROWS} rows and refuses one more`, () => {
        expect(parse(header + 'A;B;30\n'.repeat(EQUIPMENT_CSV_MAX_ROWS)).rows).toHaveLength(EQUIPMENT_CSV_MAX_ROWS);
        const error = fileError(() => parse(header + 'A;B;30\n'.repeat(EQUIPMENT_CSV_MAX_ROWS + 1)));
        expect(error.code).toBe('FILE_TOO_MANY_ROWS');
        expect(error.details).toEqual({ max: EQUIPMENT_CSV_MAX_ROWS });
    });

    it('refuses a row with more than 50 columns', () => {
        expect(fileError(() => parseCsvRecords(`${'x;'.repeat(50)}x`, ';', 10)).code).toBe('FILE_TOO_MANY_COLUMNS');
    });

    it('refuses a file without data rows', () => {
        expect(fileError(() => parse(header)).code).toBe('FILE_NO_ROWS');
        expect(fileError(() => parse('\n;;\n')).code).toBe('FILE_NO_ROWS');
    });
});

describe('headers', () => {
    it('folds case, Turkish letters, accents, punctuation and spaces', () => {
        expect(foldHeader('  BAKIM ARALIĞI  (GÜN) ')).toBe('bakim araligi gun');
        expect(foldHeader('İşletme')).toBe('isletme');
        expect(foldHeader('Descripción')).toBe('descripcion');
    });

    it.each([['English', TEMPLATE_EN], ['Turkish', TEMPLATE_TR]])('reads every column of the %s template header', (_label, header) => {
        const separator = header.includes(';') ? ';' : ',';
        const row = ['Main engine', 'Injector', 'FI-1', 'Check', '180', '2026-06-15', 'yes', '12500', '1000', '12000', '50'].join(separator);
        expect(parse(`${header}\n${row}`).rows[0].values).toEqual({
            systemName: 'Main engine',
            name: 'Injector',
            partNumber: 'FI-1',
            description: 'Check',
            maintenanceIntervalDays: 180,
            lastMaintenanceDate: '2026-06-15',
            runningHoursEnabled: true,
            currentRunningHours: 12500,
            maintenanceIntervalHours: 1000,
            lastMaintenanceHours: 12000,
            warningHoursBefore: 50,
        });
    });

    it.each(['Güncel çalışma saati', 'Çalışma saati sayacı', 'Running hours counter'])('reads %j as the counter column', (header) => {
        expect(parse(`System;Part name;Interval days;Running hours tracked;${header}\nA;B;30;yes;1250`).rows[0].values)
            .toMatchObject({ runningHoursEnabled: true, currentRunningHours: 1250 });
    });

    it('accepts synonyms and lists unknown columns as ignored', () => {
        const result = parse('sistem adı;EKİPMAN;Parça No;Bakım Aralığı;Notes;\nA;B;C;30;x;');
        expect(result.rows[0].values).toMatchObject({ systemName: 'A', name: 'B', partNumber: 'C', maintenanceIntervalDays: 30 });
        expect(result.ignoredColumns).toEqual(['Notes']);
    });

    it.each(['Çalışma saati', 'Running hours', 'SAAT'])('refuses the header %j that could be the flag or the counter', (header) => {
        const error = fileError(() => parse(`System;Part name;Interval days;${header}\nA;B;30;1`));
        expect(error.code).toBe('FILE_AMBIGUOUS_COLUMN');
        expect(error.details).toEqual({ header, columns: ['runningHoursEnabled', 'currentRunningHours'] });
        expect(error.message).toContain('"Running hours tracked"');
        expect(error.message).toContain('"Current counter"');
    });

    it('refuses two columns with the same meaning', () => {
        const error = fileError(() => parse('System;Part name;Name;Interval days\nA;B;C;1'));
        expect(error.code).toBe('FILE_DUPLICATE_COLUMN');
        expect(error.details).toEqual({ column: 'name' });
    });

    it('lists missing required columns', () => {
        const error = fileError(() => parse('Part name;Description\nB;C'));
        expect(error.code).toBe('FILE_MISSING_COLUMNS');
        expect(error.details).toEqual({ columns: ['systemName', 'maintenanceIntervalDays'] });
    });
});

describe('cell values', () => {
    it.each([
        ['', null],
        ['1250', 1250],
        ['1250,5', 1250.5],
        ['1250.5', 1250.5],
        [' 0,500 ', 0.5],
        ['-3', -3],
        ['1.250', { code: 'AMBIGUOUS_NUMBER' }],
        ['1,250', { code: 'AMBIGUOUS_NUMBER' }],
        ['1.250,5', { code: 'AMBIGUOUS_NUMBER' }],
        ['1.250.000', { code: 'AMBIGUOUS_NUMBER' }],
        ['1,250.5', { code: 'AMBIGUOUS_NUMBER' }],
        ['1 250', { code: 'NOT_A_NUMBER' }],
        ['12a', { code: 'NOT_A_NUMBER' }],
        ['=1+1', { code: 'NOT_A_NUMBER' }],
    ])('number %j', (raw, expected) => {
        expect(parseCsvNumber(raw)).toEqual(expected);
    });

    it.each([
        ['2026-11-29', false, '2026-11-29'],
        ['2026-1-5', false, '2026-01-05'],
        ['2026/11/29', true, '2026-11-29'],
        ['2026/1/5', false, '2026-01-05'],
        ['2026-11/29', false, { code: 'INVALID_DATE' }],
        ['29.11.2026', false, '2026-11-29'],
        ['5.1.2026', false, '2026-01-05'],
        ['29/11/2026', false, '2026-11-29'],
        ['29.11.2026 00:00', false, '2026-11-29'],
        ['2026-11-29T08:30:00', false, '2026-11-29'],
        ['03/04/2026', false, '2026-04-03'],
        ['03.04.2026', true, '2026-04-03'],
        ['29/11/2026', true, '2026-11-29'],
        ['04/04/2026', true, '2026-04-04'],
        ['03/04/2026', true, { code: 'AMBIGUOUS_DATE' }],
        ['11/29/2026', true, { code: 'INVALID_DATE' }],
        ['31.02.2026', false, { code: 'INVALID_DATE' }],
        ['29.11.26', false, { code: 'INVALID_DATE' }],
        ['01.01.1899', false, { code: 'INVALID_DATE' }],
        ['next week', false, { code: 'INVALID_DATE' }],
        ['', false, null],
    ])('date %j (slash may be month-first: %s)', (raw, slashMayBeMonthFirst, expected) => {
        expect(parseCsvDate(raw, slashMayBeMonthFirst)).toEqual(expected);
    });

    it('reads yes/no words in Turkish and English and flags anything else', () => {
        const header = 'System;Part name;Interval days;Running hours tracked\n';
        const rows = parse(`${header}A;1;1;Evet\nA;2;1;HAYIR\nA;3;1;y\nA;4;1;\nA;5;1;DOĞRU\nA;6;1;YANLIŞ\nA;7;1;maybe`).rows;
        expect(rows.map((row) => row.values.runningHoursEnabled)).toEqual([true, false, true, false, true, false, false]);
        expect(rows[6].issues).toEqual([{ column: 'runningHoursEnabled', code: 'NOT_YES_NO', message: 'Write yes or no' }]);
    });

    it('reports every unreadable cell of a row with its column', () => {
        const row = parse('System;Part name;Interval days;Last maintenance date;Current counter\nA;B;1.000;31.13.2026;x', true).rows[0];
        expect(row.issues.map(({ column, code }) => [column, code])).toEqual([
            ['maintenanceIntervalDays', 'AMBIGUOUS_NUMBER'],
            ['currentRunningHours', 'NOT_A_NUMBER'],
            ['lastMaintenanceDate', 'INVALID_DATE'],
        ]);
    });

    it('keeps cell text as text: formulas are neither evaluated nor stripped', () => {
        expect(parse('System;Part name;Interval days\n=HYPERLINK("x");@SUM(A1);30').rows[0].values).toMatchObject({
            systemName: '=HYPERLINK("x")',
            name: '@SUM(A1)',
        });
    });
});
