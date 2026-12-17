import { describe, expect, it, vi } from 'vitest';

vi.mock('../config/database', () => ({ prisma: {} }));

import { executeSystemStatusReport, ReportDependencies } from './systemStatusReport';

function deps(patch: Partial<ReportDependencies> = {}) {
    const out: string[] = [];
    const err: string[] = [];
    const dependencies: ReportDependencies = {
        ingest: vi.fn().mockResolvedValue({ stored: 3, newFailures: ['host-tls'] }),
        blocked: () => false,
        stdout: (value) => out.push(value),
        stderr: (value) => err.push(value),
        ...patch,
    };
    return { dependencies, out, err };
}

const LINE = '[2026-12-17 13:00:00] \u2705 API health: OK (HTTP 200)';

describe('systemStatusReport CLI', () => {
    it('prints one JSON line and exits 0', async () => {
        const { dependencies, out } = deps();
        expect(await executeSystemStatusReport(`${LINE}\n\n${LINE}\n`, dependencies)).toBe(0);
        expect(dependencies.ingest).toHaveBeenCalledWith([LINE, LINE]);
        expect(out).toEqual(['{"stored":3,"newFailures":["host-tls"]}\n']);
    });

    it.each([['no input', undefined], ['blank input', ' \n \n'], ['too many lines', Array.from({ length: 201 }, () => LINE).join('\n')]])('exits 1 and writes nothing for %s', async (_label, input) => {
        const { dependencies, err } = deps();
        expect(await executeSystemStatusReport(input, dependencies)).toBe(1);
        expect(dependencies.ingest).not.toHaveBeenCalled();
        expect(err).toEqual(['SYSTEM_STATUS_REPORT_INVALID_INPUT\n']);
    });

    it('exits 3 and writes nothing while CUTOVER_WRITE_MODE blocks writes', async () => {
        const { dependencies, err } = deps({ blocked: () => true });
        expect(await executeSystemStatusReport(LINE, dependencies)).toBe(3);
        expect(dependencies.ingest).not.toHaveBeenCalled();
        expect(err).toEqual(['SYSTEM_STATUS_REPORT_BLOCKED\n']);
    });

    it('exits 1 without details when the database fails or the write mode is invalid', async () => {
        const failing = deps({ ingest: vi.fn().mockRejectedValue(new Error('password authentication failed for user neryth_app')) });
        expect(await executeSystemStatusReport(LINE, failing.dependencies)).toBe(1);
        expect(failing.err).toEqual(['SYSTEM_STATUS_REPORT_FAILED\n']);
        expect(failing.out).toEqual([]);

        const invalid = deps({ blocked: () => { throw new Error('CUTOVER_WRITE_MODE must be exactly blocked or enabled'); } });
        expect(await executeSystemStatusReport(LINE, invalid.dependencies)).toBe(1);
        expect(invalid.dependencies.ingest).not.toHaveBeenCalled();
    });
});
