/**
 * Called by scripts/monitor.sh every run:
 *   docker compose exec -T backend node dist/scripts/systemStatusReport.js "<log lines of this run>"
 * Parses the lines into the System status table and prints {"stored":N,"newFailures":[...]}.
 * Exit codes: 0 stored, 1 bad input or database failure (nothing written), 3 writes are blocked
 * by CUTOVER_WRITE_MODE (monitor.sh then keeps its own mail path).
 * No network surface and no secret: only whoever can `docker exec` can call it.
 */
import { prisma } from '../config/database';
import { isCutoverWriteBlocked } from '../config/cutover';
import { ingestReport } from '../services/systemStatusService';
import { MAX_MONITOR_LINES } from '../services/systemStatusRegistry';

export interface ReportDependencies {
    ingest: typeof ingestReport;
    blocked: () => boolean;
    stdout: (value: string) => void;
    stderr: (value: string) => void;
}

const defaults: ReportDependencies = {
    ingest: ingestReport,
    blocked: () => isCutoverWriteBlocked(),
    stdout: (value) => process.stdout.write(value),
    stderr: (value) => process.stderr.write(value),
};

export async function executeSystemStatusReport(input: string | undefined, dependencies: ReportDependencies = defaults): Promise<0 | 1 | 3> {
    let blocked: boolean;
    try {
        blocked = dependencies.blocked();
    } catch {
        dependencies.stderr('SYSTEM_STATUS_REPORT_FAILED\n');
        return 1;
    }
    if (blocked) {
        dependencies.stderr('SYSTEM_STATUS_REPORT_BLOCKED\n');
        return 3;
    }
    const lines = (input ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
    if (!lines.length || lines.length > MAX_MONITOR_LINES) {
        dependencies.stderr('SYSTEM_STATUS_REPORT_INVALID_INPUT\n');
        return 1;
    }
    try {
        dependencies.stdout(`${JSON.stringify(await dependencies.ingest(lines))}\n`);
        return 0;
    } catch {
        dependencies.stderr('SYSTEM_STATUS_REPORT_FAILED\n');
        return 1;
    }
}

export async function runSystemStatusReportProcess(
    argv: string[] = process.argv,
    dependencies: ReportDependencies = defaults,
    disconnect: () => Promise<void> = () => prisma.$disconnect(),
): Promise<void> {
    try {
        process.exitCode = await executeSystemStatusReport(argv[2], dependencies);
    } finally {
        await disconnect();
    }
}

if (require.main === module) {
    void runSystemStatusReportProcess();
}
