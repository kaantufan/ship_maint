import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const prismaRoot = path.resolve(__dirname, '../../prisma');

describe('mobile durable sync migration contract', () => {
    it('adds exactly one forward migration without changing the baseline', () => {
        const migrations = fs.readdirSync(path.join(prismaRoot, 'migrations'))
            .filter((entry) => entry.includes('mobile_durable_sync'));
        expect(migrations).toHaveLength(1);
        const sql = fs.readFileSync(path.join(prismaRoot, 'migrations', migrations[0], 'migration.sql'), 'utf8');
        for (const table of [
            'mobile_sync_batches',
            'mobile_sync_operations',
            'mobile_change_events',
            'mobile_attachment_uploads',
            'mobile_deletion_requests',
            'mobile_sync_snapshots',
            'mobile_sync_snapshot_items',
        ]) expect(sql).toContain(`CREATE TABLE "${table}"`);
        expect(sql).toContain('"sequence" BIGSERIAL NOT NULL');
        expect(sql).toContain('UNIQUE INDEX "mobile_sync_operations_opId_key"');
        expect(sql).toContain('FOREIGN KEY ("facilityId", "companyId")');
        expect(sql).toContain('FOREIGN KEY ("deviceId", "companyId", "userId")');
        expect(sql).toContain('FOREIGN KEY ("batchId", "companyId", "facilityId", "userId", "deviceId")');
        expect(sql).toContain('FOREIGN KEY ("operationId", "companyId", "facilityId")');
        expect(sql).toContain('CREATE TRIGGER "mobile_sync_operation_immutable_trigger"');
        expect(sql).toContain('OLD."payloadHash" IS DISTINCT FROM NEW."payloadHash"');
        expect(sql).toContain('OLD."operationType" IS DISTINCT FROM NEW."operationType"');
        expect(sql).toContain('OLD."dependencyIds" IS DISTINCT FROM NEW."dependencyIds"');
        expect(sql).toContain('mobile sync operation lifecycle transition is invalid');
        expect(sql).toContain('mobile sync processing lock token is required');
        expect(sql).toContain('mobile sync processing lock token changed outside a lifecycle transition');
        expect(sql).toContain('mobile sync batch lifecycle transition is invalid');
        expect(sql).toContain('CREATE TRIGGER "mobile_sync_snapshot_item_immutable_trigger"');
        expect(sql).toContain('CONSTRAINT "time_entries_no_user_overlap" EXCLUDE USING gist');
        expect(sql).toContain('CREATE TRIGGER "mobile_work_order_change_feed_trigger"');
        expect(sql).toContain('CREATE TRIGGER "mobile_checklist_change_feed_trigger"');
        expect(sql).toContain("'VISIBILITY_REVOKED'");
        expect(sql).toContain("'ASSIGNEE'");
        expect(sql).toContain("'REQUESTER'");
        expect(sql).toContain("requester_payload := facility_payload - 'assignedToId'");
    });

    it('preserves the immutable squashed baseline checksum', () => {
        const baseline = fs.readFileSync(path.join(prismaRoot, 'migrations/20260710120000_v76_baseline/migration.sql'));
        expect(crypto.createHash('sha256').update(baseline).digest('hex')).toBe('f191f0257b3dae587e7fc0d5653e992e886d54440b8e63ae16c97ff337f9abd6');
    });
});
