/**
 * Error-tracking retention — expires ErrorTrackingLog rows.
 *
 * Rows are written by the unauthenticated /api/error-report endpoint and by
 * the API error tracker, so they must not accumulate indefinitely. The God
 * dashboard only reads the last 24h / 7d, well inside the retention window.
 *
 * Deletion runs in bounded batches (oldest first, via the createdAt index) so
 * a large backlog never becomes one long-running, lock-heavy statement.
 */
import { prisma } from '../config/database';
import logger from '../config/logger';

export const ERROR_TRACKING_RETENTION_DAYS = 30;
export const ERROR_TRACKING_RETENTION_BATCH_SIZE = 5_000;
export const ERROR_TRACKING_RETENTION_MAX_BATCHES = 100;

export interface ErrorTrackingRetentionResult {
    deleted: number;
    batches: number;
    cutoff: Date;
    complete: boolean;
}

export async function purgeExpiredErrorTrackingLogs(
    now: Date = new Date(),
): Promise<ErrorTrackingRetentionResult> {
    const cutoff = new Date(now.getTime() - ERROR_TRACKING_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    let deleted = 0;
    let batches = 0;
    let complete = false;

    while (batches < ERROR_TRACKING_RETENTION_MAX_BATCHES) {
        const expired = await prisma.errorTrackingLog.findMany({
            where: { createdAt: { lt: cutoff } },
            select: { id: true },
            orderBy: { createdAt: 'asc' },
            take: ERROR_TRACKING_RETENTION_BATCH_SIZE,
        });
        if (expired.length === 0) {
            complete = true;
            break;
        }
        const result = await prisma.errorTrackingLog.deleteMany({
            where: { id: { in: expired.map((row) => row.id) }, createdAt: { lt: cutoff } },
        });
        deleted += result.count;
        batches += 1;
        if (expired.length < ERROR_TRACKING_RETENTION_BATCH_SIZE) {
            complete = true;
            break;
        }
    }

    if (deleted > 0 || !complete) {
        logger.info('Error tracking retention purge', {
            deleted, batches, complete, retentionDays: ERROR_TRACKING_RETENTION_DAYS,
        });
    }
    return { deleted, batches, cutoff, complete };
}
