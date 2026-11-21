import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const migrationPath = path.resolve(
    __dirname,
    '../../prisma/migrations/20260827020000_mobile_sync_append_only_recovery/migration.sql',
);
const schemaPath = path.resolve(__dirname, '../../prisma/schema.prisma');

describe('mobile sync append-only recovery migration contract', () => {
    it('adds a dedicated scoped idempotency receipt without rewriting terminal operations', () => {
        const sql = fs.readFileSync(migrationPath, 'utf8');
        expect(sql).toContain('CREATE TABLE "mobile_sync_recovery_receipts"');
        expect(sql).toContain('"companyId", "userId", "deviceId", "idempotencyKey"');
        expect(sql).toContain('mobile_sync_recovery_receipt_immutable_guard');
        expect(sql).toContain('BEFORE UPDATE OR DELETE ON "mobile_sync_recovery_receipts"');
        expect(sql).toContain('mobile sync retry scheduling may only change availableAt');
        expect(sql).not.toMatch(/UPDATE\s+"mobile_sync_operations"\s+SET/iu);
        expect(sql).not.toMatch(/DROP\s+(?:TABLE|COLUMN|TYPE)/iu);
    });

    it('binds one signed successor to the exact tenant facility principal and device lineage', () => {
        const sql = fs.readFileSync(migrationPath, 'utf8');
        expect(sql).toContain('"correctionForOperationId", "companyId", "facilityId", "userId", "deviceId"');
        expect(sql).toContain('mobile_sync_operations_correction_scope_fkey');
        expect(sql).toContain('mobile_sync_operation_correction_lineage_guard');

        const schema = fs.readFileSync(schemaPath, 'utf8');
        expect(schema).toContain('model MobileSyncRecoveryReceipt');
        expect(schema).toContain('@@unique([companyId, userId, deviceId, idempotencyKey])');
        expect(schema).toContain('@@unique([correctionForOperationId, companyId, facilityId, userId, deviceId])');
    });
});
