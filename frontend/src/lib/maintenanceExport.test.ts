import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { format } from 'date-fns';
import { ClientReportExportLimitError } from '../pages/Reports';
import { buildPrintDocument, calendarDay, exportFileName, isoDate, isoDateTime, openPrintDocument, saveCsv, toCsv } from './maintenanceExport';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('maintenance export', () => {
    it('writes a UTF-8 BOM, quotes every cell and neutralises spreadsheet formulas', () => {
        const csv = toCsv({
            title: 'Plan',
            columns: ['Equipment', 'Note', 'Count'],
            rows: [['=HYPERLINK("http://x")', 'say "hi";+cmd', 3], ['Şaft yatağı', null, undefined]],
        });
        expect(csv.charCodeAt(0)).toBe(0xfeff);
        const lines = csv.slice(1).split('\n');
        expect(lines[0]).toBe('"Equipment","Note","Count"');
        expect(lines[1]).toBe(`"'=HYPERLINK(""http://x"")","say ""hi"";'+cmd","3"`);
        expect(lines[2]).toBe('"Şaft yatağı","—","—"');
    });

    it('states left-out rows in the file itself, as an escaped first row before the header', () => {
        const csv = toCsv({ title: 'Plan', columns: ['A'], rows: [['x']], notice: '=Only the first 1 of 2 items, "really"' });
        const lines = csv.slice(1).split('\n');
        expect(lines).toEqual([`"'=Only the first 1 of 2 items, ""really"""`, '"A"', '"x"']);
        expect(toCsv({ title: 'Plan', columns: ['A'], rows: [['x']] }).slice(1).split('\n')).toEqual(['"A"', '"x"']);
    });
    it('refuses an export past the size bound', () => {
        const huge = 'x'.repeat(1024 * 1024);
        expect(() => toCsv({ title: 'Plan', columns: ['a'], rows: Array.from({ length: 6 }, () => [huge]) }))
            .toThrow(ClientReportExportLimitError);
    });

    it('formats dates as ISO and names the file by date', () => {
        expect(isoDate('2026-03-04T12:00:00')).toBe('2026-03-04');
        expect(isoDate(null)).toBe('');
        expect(isoDateTime(new Date(2026, 2, 4, 7, 5))).toBe('2026-03-04 07:05');
        expect(isoDateTime(undefined)).toBe('');
        expect(exportFileName('maintenance-plan', new Date(2026, 10, 29))).toBe('maintenance-plan-2026-11-29.csv');
    });

    describe.each([
        // zone, a date picked without a time, a completed order's real time (01:30 Istanbul = 22:30 UTC the day before)
        ['Europe/Istanbul', '2026-12-01', '2026-11-29'],
        ['UTC', '2026-12-01', '2026-11-28'],
        ['America/New_York', '2026-12-01', '2026-11-28'],
    ])('shown day in %s', (zone, pickedDay, instantDay) => {
        const original = process.env.TZ;
        beforeEach(() => { process.env.TZ = zone; });
        afterEach(() => {
            if (original === undefined) delete process.env.TZ;
            else process.env.TZ = original;
        });

        it('a date stored at exactly 00:00 UTC is that calendar day everywhere', () => {
            expect(isoDate('2026-12-01T00:00:00.000Z')).toBe(pickedDay);
            expect(calendarDay('2026-12-01T00:00:00.000Z').getDate()).toBe(1);
        });

        it('a real instant is its local day, as the record log shows it', () => {
            expect(isoDate('2026-11-28T22:30:00.000Z')).toBe(instantDay);
            expect(isoDate('2026-11-28T00:00:00.001Z')).toBe(format(new Date('2026-11-28T00:00:00.001Z'), 'yyyy-MM-dd'));
        });
    });

    /**
     * The server's "N d left / Due today / overdue" is instant-based (utils/maintenanceDue.ts: due today from the due
     * instant for 24 hours) and the server knows no viewer zone, so it can differ by one day from the day printed here.
     * This pins exactly when, sampling every hour around the due date.
     */
    describe('when the server text and the printed day disagree', () => {
        const HOUR = 60 * 60 * 1000;
        const serverSaysToday = (due: Date, now: Date) => (Math.ceil((due.getTime() - now.getTime()) / (24 * HOUR)) || 0) === 0;
        const disagreements = (dueIso: string) => {
            const due = new Date(dueIso);
            const hours: string[] = [];
            // On the whole hour (every zone here is a whole number of hours off UTC).
            const start = Math.floor((due.getTime() - 3 * 24 * HOUR) / HOUR) * HOUR;
            for (let t = start; t <= due.getTime() + 3 * 24 * HOUR; t += HOUR) {
                const now = new Date(t);
                if (serverSaysToday(due, now) !== (format(now, 'yyyy-MM-dd') === isoDate(due))) hours.push(format(now, 'yyyy-MM-dd HH'));
            }
            return hours;
        };
        const hoursFrom = (day: string, first: number, count: number) => Array.from({ length: count }, (_, i) => `${day} ${String(first + i).padStart(2, '0')}`);
        const original = process.env.TZ;
        afterEach(() => {
            if (original === undefined) delete process.env.TZ;
            else process.env.TZ = original;
        });

        it.each([
            // A picked day: in UTC never; elsewhere for as many hours as the zone is off UTC, at both ends of the day.
            ['UTC', '2026-12-01T00:00:00.000Z', []],
            ['Europe/Istanbul', '2026-12-01T00:00:00.000Z', [...hoursFrom('2026-12-01', 0, 3), ...hoursFrom('2026-12-02', 0, 3)]],
            ['America/New_York', '2026-12-01T00:00:00.000Z', [...hoursFrom('2026-11-30', 19, 5), ...hoursFrom('2026-12-01', 19, 5)]],
            // A real instant: from local midnight to the instant's local time, on its day ("1 d left") and the next ("Due today").
            ['Europe/Istanbul', '2026-11-28T22:30:00.000Z', [...hoursFrom('2026-11-29', 0, 2), ...hoursFrom('2026-11-30', 0, 2)]],
            ['UTC', '2026-11-28T22:30:00.000Z', [...hoursFrom('2026-11-28', 0, 23), ...hoursFrom('2026-11-29', 0, 23)]],
            ['America/New_York', '2026-11-28T22:30:00.000Z', [...hoursFrom('2026-11-28', 0, 18), ...hoursFrom('2026-11-29', 0, 18)]],
        ])('%s, due %s', (zone, due, expected) => {
            process.env.TZ = zone;
            expect(disagreements(due)).toEqual(expected);
        });
    });
    it('builds a print page with every value escaped and one section per item', () => {
        const html = buildPrintDocument({
            title: 'History <b>',
            subtitle: 'MV "One"',
            sections: [
                { heading: '<script>x</script>', meta: 'Interval: 90 d', table: { title: 't', columns: ['Date', '<i>'], rows: [['2026-01-01', null], ['', '<img src=x onerror=1>']] } },
                { heading: '', table: { title: 't', columns: ['A'], rows: [] } },
            ],
        }, new Date(2026, 0, 2, 3, 4));
        expect(html).toContain('<title>History &lt;b&gt;</title>');
        expect(html).toContain('<h2>&lt;script&gt;x&lt;/script&gt;</h2>');
        expect(html).toContain('<th scope="col">&lt;i&gt;</th>');
        expect(html).toContain('<td>&lt;img src=x onerror=1&gt;</td>');
        expect(html).toContain('<td>—</td>');
        expect(html).toContain('MV &quot;One&quot; · 2026-01-02 03:04');
        expect(html).toContain('@media print');
        expect(html).not.toContain('<script>');
        expect(html.match(/<section>/g)).toHaveLength(2);
    });

    it('has no inline script or event handler, which the Content-Security-Policy would block', () => {
        const html = buildPrintDocument({
            title: '<img src=x onerror=alert(1)>',
            subtitle: '<script>alert(1)</script>',
            sections: [{ heading: '" onmouseover="x', table: { title: 't', columns: ['<b onclick=x>'], rows: [['<svg onload=x>']] } }],
        });
        const doc = new DOMParser().parseFromString(html, 'text/html');
        expect(doc.querySelectorAll('script')).toHaveLength(0);
        const handlers = [...doc.querySelectorAll('*')].flatMap((element) => [...element.attributes].filter((attribute) => /^on/i.test(attribute.name)));
        expect(handlers).toEqual([]);
        expect(doc.querySelectorAll('img, svg, b')).toHaveLength(0);
    });

    it('opens the print popup and prints from the opener, or reports that it was blocked', () => {
        const calls: string[] = [];
        const write = vi.fn(() => calls.push('write'));
        const close = vi.fn(() => calls.push('close'));
        const popup = { document: { write, close }, focus: vi.fn(() => calls.push('focus')), print: vi.fn(() => calls.push('print')) };
        const open = vi.spyOn(window, 'open').mockReturnValueOnce(popup as unknown as Window).mockReturnValueOnce(null);
        expect(openPrintDocument({ title: 'T', subtitle: '', sections: [] })).toBe(true);
        expect(write).toHaveBeenCalledWith(expect.stringContaining('<h1>T</h1>'));
        expect(calls).toEqual(['write', 'close', 'focus', 'print']);
        expect(openPrintDocument({ title: 'T', subtitle: '', sections: [] })).toBe(false);
        expect(open).toHaveBeenCalledTimes(2);
    });

    it('saves the CSV as a UTF-8 text/csv download', () => {
        const createObjectURL = vi.fn(() => 'blob:csv');
        const revokeObjectURL = vi.fn();
        Object.assign(URL, { createObjectURL, revokeObjectURL });
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        saveCsv('plan.csv', 'a,b');
        const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
        expect(blob.type).toBe('text/csv;charset=utf-8');
        expect(click).toHaveBeenCalled();
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:csv');
    });
});
