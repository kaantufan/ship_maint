import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const prismaRoot = path.resolve(__dirname, '../../prisma');

describe('mobile durable-sync migration contract', () => {
    it('appends the exact forward-only durable-sync migrations', () => {
        const migrations = fs.readdirSync(path.join(prismaRoot, 'migrations'))
            .filter((entry) => entry.includes('mobile_durable_sync'))
            .sort();
        expect(migrations).toEqual([
            '20260805020000_mobile_durable_sync',
            '20260805040000_mobile_durable_sync_remediation',
            '20260814120000_mobile_durable_sync_operation_context',
        ]);

        const original = fs.readFileSync(path.join(prismaRoot, 'migrations', migrations[0], 'migration.sql'));
        expect(crypto.createHash('sha256').update(original).digest('hex'))
            .toBe('61b5f16b92b72627824c397f32542ea4543b9c4e782c2a9dad3845c973739825');
        const remediation = fs.readFileSync(path.join(prismaRoot, 'migrations', migrations[1], 'migration.sql'));
        expect(crypto.createHash('sha256').update(remediation).digest('hex'))
            .toBe('dddcb67fdf0ad4e50e5b3778c53c204d61540df2b53bcc04ce35b83bb0a83372');
    });

    it('contains forward-only terminal-state, authorization and scope fences', () => {
        const sql = fs.readFileSync(path.join(prismaRoot, 'migrations', '20260805040000_mobile_durable_sync_remediation', 'migration.sql'), 'utf8');
        for (const expected of [
            'FOREIGN KEY ("batchId", "companyId", "facilityId", "userId", "deviceId")',
            'FOREIGN KEY ("operationId", "companyId", "facilityId")',
            'mobile sync terminal operation row is immutable',
            'mobile sync completed batch row is immutable',
            'mobile sync processing lock token is required',
            'CONSTRAINT "time_entries_no_user_overlap" EXCLUDE USING gist',
            'CREATE TRIGGER "mobile_work_order_change_feed_trigger"',
            'CREATE TRIGGER "mobile_checklist_change_feed_trigger"',
        ]) expect(sql).toContain(expected);
    });

    it('binds trigger-generated change events only to the exact processing operation context', () => {
        const sql = fs.readFileSync(path.join(
            prismaRoot,
            'migrations',
            '20260814120000_mobile_durable_sync_operation_context',
            'migration.sql',
        ), 'utf8');
        for (const expected of [
            "current_setting('neryth.mobile_operation_id', true)",
            'NEW."companyId"',
            'NEW."facilityId"',
            'NEW."entityType"',
            'NEW."entityId"',
            'operation."status" = \'PROCESSING\'',
            "operation.\"operationType\" IN ('WORK_ORDER_START', 'WORK_ORDER_PAUSE', 'WORK_ORDER_COMPLETION_SUBMIT', 'CHECKLIST_ITEM_CAS')",
            'NEW."operationId" := durable_operation_id',
            'BEFORE INSERT ON "mobile_change_events"',
        ]) expect(sql).toContain(expected);
        expect(sql).toContain('mobile change event operation context is invalid');
        expect(sql).toContain('mobile change event operation context conflicts with an explicit operation');
    });
});
