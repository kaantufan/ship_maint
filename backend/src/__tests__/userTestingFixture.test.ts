import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const fixturePath = path.resolve(__dirname, '../../prisma/user-testing-fixture.ts');
const source = fs.readFileSync(fixturePath, 'utf8');

describe('nonce-bound release fixture source contract', () => {
    it('keeps production rehearsal access behind the disposable sentinel, fingerprint, SHA, company prefix, and nonce', () => {
        expect(source).toContain("process.env.ALLOW_RELEASE_REHEARSAL_FIXTURE === 'NERYTH_DISPOSABLE_RELEASE'");
        expect(source).toContain("/^[0-9a-f]{40}$/.test(process.env.NERYTH_RELEASE_EXPECTED_SHA || '')");
        expect(source).toContain('expectedFingerprint !== actualFingerprint');
        expect(source).toContain("COMPANY_ID.startsWith('codex-audit-')");
        expect(source).toContain('features.runNonce !== RUN_NONCE');
    });

    it('integrates CP4 into the owned company without the legacy fixed database or port', () => {
        expect(source).toContain('createCp4Fixture(users, facilityType.id)');
        expect(source).toContain('CP4 Disabled SLA Site');
        expect(source).toContain('CP4 Enabled SLA Site');
        expect(source).not.toContain('localhost:55440');
        expect(source).not.toContain('neryth_cp4');
        expect(source).not.toContain('codex-cp4-hostile');
    });

    it('explicitly removes CP4 RESTRICT relations and exposes a global-zero receipt', () => {
        for (const model of [
            'purchaseReceiptLine',
            'purchaseReceipt',
            'stockMovement',
            'inventoryCommand',
            'procurementCommand',
            'procurementAudit',
            'purchaseOrderItem',
            'purchaseOrder',
            'materialRequestItem',
            'materialRequest',
            'sLAConfig',
            'emailDeliveryEvent',
            'notificationOutbox',
        ]) {
            expect(source).toContain(`tx.${model}.deleteMany`);
        }
        expect(source).toContain("if (mode === 'verify-zero') return verifyZero()");
        expect(source).toContain('Object.values(counts).some((count) => count !== 0)');
    });
});
