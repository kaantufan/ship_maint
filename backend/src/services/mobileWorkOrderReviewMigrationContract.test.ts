import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const migrationPath = path.resolve(
    __dirname,
    '../../prisma/migrations/20260827030000_mobile_work_order_review_receipts/migration.sql',
);
const schemaPath = path.resolve(__dirname, '../../prisma/schema.prisma');
const tenantPrismaPath = path.resolve(__dirname, '../config/tenantPrisma.ts');

describe('mobile work-order review receipt migration contract', () => {
    it('adds an exact-scope append-only idempotency receipt', () => {
        const sql = fs.readFileSync(migrationPath, 'utf8');
        expect(sql).toContain('CREATE TABLE "mobile_work_order_review_receipts"');
        expect(sql).toContain('"companyId", "userId", "deviceId", "idempotencyKey"');
        expect(sql).toContain('"workOrderId", "facilityId", "companyId"');
        expect(sql).toContain('"maintenanceRecordId", "companyId"');
        expect(sql).toContain('mobile_work_review_receipts_command_status_check');
        expect(sql).toContain('mobile_work_review_receipt_immutable_guard');
        expect(sql).toContain('BEFORE UPDATE OR DELETE ON "mobile_work_order_review_receipts"');
        expect(sql).not.toMatch(/UPDATE\s+"(?:work_orders|maintenance_records)"\s+SET/iu);
        expect(sql).not.toMatch(/DROP\s+(?:TABLE|COLUMN|TYPE)/iu);
    });

    it('keeps Prisma and tenant scoping aligned with the additive migration', () => {
        const schema = fs.readFileSync(schemaPath, 'utf8');
        const tenantPrisma = fs.readFileSync(tenantPrismaPath, 'utf8');
        expect(schema).toContain('model MobileWorkOrderReviewReceipt');
        expect(schema).toContain('@@unique([companyId, userId, deviceId, idempotencyKey])');
        expect(schema).toContain('@@unique([id, companyId])');
        expect(schema).toContain('MobileWorkOrderReviewCommand');
        expect(tenantPrisma).toContain("'mobileWorkOrderReviewReceipt'");
    });
});
