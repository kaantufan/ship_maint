import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const prismaRoot = path.resolve(__dirname, '../../prisma');

describe('mobile durable sync migration contract', () => {
    it('preserves committed migrations and appends completion fencing forward-only', () => {
        const migrations = fs.readdirSync(path.join(prismaRoot, 'migrations'))
            .filter((entry) => entry.includes('mobile_durable_sync')
                || entry.includes('mobile_attachment_allocation_recovery')
                || entry.includes('mobile_attachment_cleanup_fencing')
                || entry.includes('mobile_attachment_completion_fencing')
                || entry.includes('mobile_attachment_provider_deadline_fencing')
                || entry.includes('mobile_attachment_claim_phase_fencing')
                || entry.includes('mobile_attachment_guc_removal_fencing')
                || entry.includes('mobile_attachment_client_evidence_idempotency')
                || entry.includes('mobile_attachment_late_recovery_fencing'))
            .sort();
        expect(migrations).toEqual([
            '20260805020000_mobile_durable_sync',
            '20260805040000_mobile_durable_sync_remediation',
            '20260805050000_mobile_attachment_allocation_recovery',
            '20260805060000_mobile_attachment_cleanup_fencing',
            '20260805070000_mobile_attachment_completion_fencing',
            '20260805080000_mobile_attachment_provider_deadline_fencing',
            '20260805090000_mobile_attachment_claim_phase_fencing',
            '20260805100000_mobile_attachment_guc_removal_fencing',
            '20260805110000_mobile_attachment_client_evidence_idempotency',
            '20260805120000_mobile_attachment_late_recovery_fencing',
        ]);
        const original = fs.readFileSync(path.join(prismaRoot, 'migrations', migrations[0], 'migration.sql'));
        expect(crypto.createHash('sha256').update(original).digest('hex'))
            .toBe('61b5f16b92b72627824c397f32542ea4543b9c4e782c2a9dad3845c973739825');
        const remediation = fs.readFileSync(path.join(prismaRoot, 'migrations', migrations[1], 'migration.sql'));
        expect(crypto.createHash('sha256').update(remediation).digest('hex'))
            .toBe('dddcb67fdf0ad4e50e5b3778c53c204d61540df2b53bcc04ce35b83bb0a83372');
        const sql = fs.readFileSync(path.join(prismaRoot, 'migrations', migrations[1], 'migration.sql'), 'utf8');
        for (const table of [
            'mobile_sync_snapshots',
            'mobile_sync_snapshot_items',
        ]) expect(sql).toContain(`CREATE TABLE "${table}"`);
        expect(sql).toContain('ALTER TABLE "users"');
        expect(sql).toContain('ADD COLUMN "mobileDeletionRequestedAt"');
        expect(sql).toContain('UPDATE "mobile_sync_batches" AS batch');
        expect(sql).toContain('ALTER COLUMN "deviceSessionId" SET NOT NULL');
        expect(sql).toContain('DROP CONSTRAINT "mobile_sync_operations_batch_company_user_device_fkey"');
        expect(sql).toContain('FOREIGN KEY ("batchId", "companyId", "facilityId", "userId", "deviceId")');
        expect(sql).toContain('FOREIGN KEY ("operationId", "companyId", "facilityId")');
        expect(sql).toContain('OLD."payloadHash" IS DISTINCT FROM NEW."payloadHash"');
        expect(sql).toContain('OLD."operationType" IS DISTINCT FROM NEW."operationType"');
        expect(sql).toContain('OLD."dependencyIds" IS DISTINCT FROM NEW."dependencyIds"');
        expect(sql).toContain('mobile sync operation lifecycle transition is invalid');
        expect(sql).toContain('mobile sync processing lock token is required');
        expect(sql).toContain('mobile sync processing lock token changed outside a lifecycle transition');
        expect(sql).toContain("IF OLD.\"status\" IN ('APPLIED', 'CONFLICT', 'REJECTED', 'QUARANTINED')");
        expect(sql).toContain('AND OLD IS DISTINCT FROM NEW');
        expect(sql).toContain('mobile sync terminal operation row is immutable');
        expect(sql).toContain('mobile sync terminal operation receipt is immutable');
        expect(sql).toContain('mobile sync batch lifecycle transition is invalid');
        expect(sql).toContain("IF OLD.\"status\" = 'COMPLETED' AND OLD IS DISTINCT FROM NEW");
        expect(sql).toContain('mobile sync completed batch row is immutable');
        expect(sql).toContain('mobile sync completed batch receipt is immutable');
        expect(sql).toContain('CREATE TRIGGER "mobile_sync_snapshot_item_immutable_trigger"');
        expect(sql).toContain('CONSTRAINT "time_entries_no_user_overlap" EXCLUDE USING gist');
        expect(sql).toContain('CREATE TRIGGER "mobile_work_order_change_feed_trigger"');
        expect(sql).toContain('CREATE TRIGGER "mobile_checklist_change_feed_trigger"');
        expect(sql).toContain('facility_changed := OLD."facilityId" IS DISTINCT FROM NEW."facilityId"');
        expect(sql).toContain('assignee_changed := OLD."assignedToId" IS DISTINCT FROM NEW."assignedToId"');
        expect(sql).toContain('IF OLD."facilityId" IS NOT NULL AND facility_changed THEN');
        expect(sql).toContain('IF row_data."facilityId" IS NULL THEN RETURN NEW; END IF;');
        expect(sql).toContain('visibility_restored := was_removed AND NOT is_removed');
        expect(sql).toContain('is_removed OR facility_changed OR visibility_restored');
        expect(sql).toContain("'WorkOrderChecklist'");
        expect(sql).toContain("'VISIBILITY_REVOKED'");
        expect(sql).toContain("'ASSIGNEE'");
        expect(sql).toContain("'REQUESTER'");
        expect(sql).toContain("parent_payload := parent_payload - 'assignedToId'");
        const allocationRecovery = fs.readFileSync(path.join(prismaRoot, 'migrations', migrations[2], 'migration.sql'));
        expect(crypto.createHash('sha256').update(allocationRecovery).digest('hex'))
            .toBe('3c35101ce14f47322595f8e0648a2aabaa2b47df44fb0895d9ac12b450d48413');
        const allocationRecoverySql = allocationRecovery.toString('utf8');
        expect(allocationRecoverySql).toContain('ADD COLUMN "clientAllocationId"');
        expect(allocationRecoverySql).toContain('ALTER COLUMN "providerUploadHash" DROP NOT NULL');
        expect(allocationRecoverySql).toContain('mobile_attachment_uploads_company_cleanup_recovery_idx');
        expect(allocationRecoverySql).toContain('mobile attachment allocation identity is immutable');
        expect(allocationRecoverySql).toContain('mobile attachment finalized phase is immutable');
        const attachmentRecovery = fs.readFileSync(path.join(prismaRoot, 'migrations', migrations[3], 'migration.sql'), 'utf8');
        expect(crypto.createHash('sha256').update(attachmentRecovery).digest('hex'))
            .toBe('0a382d5aa0d8d37a14c0e1b206c6b98891e9fb62e9ef546099f3d89e931728d5');
        expect(attachmentRecovery).toContain('ADD COLUMN "providerLifecycle"');
        expect(attachmentRecovery).toContain('ADD COLUMN "cleanupAction"');
        expect(attachmentRecovery).toContain('ADD COLUMN "providerAbsentConfirmedAt"');
        expect(attachmentRecovery).toContain('mobile attachment provider lifecycle transition is invalid');
        expect(attachmentRecovery).toContain('mobile attachment cleanup action transition is invalid');
        expect(attachmentRecovery).toContain('mobile attachment provider upload metadata is required');
        expect(attachmentRecovery).toContain('mobile attachment cleanup lease pair is invalid');
        expect(attachmentRecovery).toContain('mobile attachment storage deletion requires provider absence evidence');
        const completionFencing = fs.readFileSync(path.join(prismaRoot, 'migrations', migrations[4], 'migration.sql'), 'utf8');
        expect(crypto.createHash('sha256').update(completionFencing).digest('hex'))
            .toBe('3c676f929576727fcf5d4b4457a49ad3684dca70e34ca8a48d6cc79070528a89');
        expect(completionFencing).toContain('ADD COLUMN "completionRequestHash"');
        expect(completionFencing).toContain('ADD COLUMN "completionLeaseToken"');
        expect(completionFencing).toContain('mobile attachment completion request hash is immutable');
        expect(completionFencing).toContain('mobile attachment completion owner fencing is invalid');
        expect(completionFencing).toContain('mobile attachment cleanup lease expired or changed');
        expect(completionFencing).toContain('clock_timestamp()');
        const deadlineFencing = fs.readFileSync(path.join(prismaRoot, 'migrations', migrations[5], 'migration.sql'), 'utf8');
        expect(crypto.createHash('sha256').update(deadlineFencing).digest('hex'))
            .toBe('8c0c8943734b18f5ce6bc08dc4606de6f891d2bc88a6a0e01613ac505257c3f5');
        expect(deadlineFencing).toContain('lease cannot be cleared without an owned transition');
        expect(deadlineFencing).toContain('expired cleanup lease must be replaced atomically');
        expect(deadlineFencing).toContain('cleanup claim cannot mutate outside recovery state');
        expect(deadlineFencing).toContain("NEW.\"cleanupReason\" = 'LATE_INITIALIZATION_RECOVERY'");
        expect(deadlineFencing).toContain('AND NOT late_initialization_recovery');
        expect(deadlineFencing).toContain('clock_timestamp()');
        const claimPhaseFencing = fs.readFileSync(path.join(prismaRoot, 'migrations', migrations[6], 'migration.sql'), 'utf8');
        expect(claimPhaseFencing).toContain('cleanup claim cannot commit provider result');
        expect(claimPhaseFencing).toContain('initialization transition changed disallowed fields');
        expect(claimPhaseFencing).toContain("current_setting('neryth.mobile_attachment_operation', true)");
        expect(claimPhaseFencing).toContain("late_initialization_claim");
        expect(claimPhaseFencing).toContain("to_jsonb(OLD) - ARRAY[");
        expect(claimPhaseFencing).toContain('OLD."detectedMimeType", OLD."observedSha256"');
        expect(claimPhaseFencing).toContain('detected MIME evidence is immutable');
        expect(claimPhaseFencing).toContain('observed hash evidence is immutable');
        expect(claimPhaseFencing).toContain('provider result requires a matching live owner');
        expect(crypto.createHash('sha256').update(claimPhaseFencing).digest('hex'))
            .toBe('2a9ae3829ea46169bfcbc7922f7ef777633fff380994fd17b6ca82adf97cbbe4');
        const gucRemovalFencing = fs.readFileSync(path.join(prismaRoot, 'migrations', migrations[7], 'migration.sql'), 'utf8');
        expect(gucRemovalFencing).toContain('completion request hash requires exact completion claim');
        expect(gucRemovalFencing).toContain('completion_claim_disallowed_changed');
        expect(gucRemovalFencing).toContain('terminal provider absence cannot be reversed');
        expect(gucRemovalFencing).toContain('cleanup claim is invalid');
        expect(gucRemovalFencing).not.toContain("current_setting('neryth.mobile_attachment_operation'");
        expect(crypto.createHash('sha256').update(gucRemovalFencing).digest('hex'))
            .toBe('934fb1c63eeaba2d62b2e20bfb60aecd8e3c2610e26cb8543593533f184ffe6b');
        const evidenceIdempotency = fs.readFileSync(path.join(prismaRoot, 'migrations', migrations[8], 'migration.sql'), 'utf8');
        expect(crypto.createHash('sha256').update(evidenceIdempotency).digest('hex'))
            .toBe('926a4281990d5d742f36e90df7ac7f7bae0412aa61a513f86b81c1a222da6153');
        expect(evidenceIdempotency).toContain('mobile_attachment_company_device_evidence_uidx');
        expect(evidenceIdempotency).toContain('mobile_attachment_company_device_init_key_uidx');
        expect(evidenceIdempotency).toContain('mobile attachment client evidence identity is immutable');
        expect(evidenceIdempotency).toContain('mobile attachment client upload token hash is immutable');
        expect(evidenceIdempotency).toContain('mobile attachment client upload token requires a live initialization owner');
        expect(evidenceIdempotency).toContain('mobile attachment initialization claim is invalid');
        expect(evidenceIdempotency).toContain('mobile attachment provider allocation requires a live initialization owner');
        const lateRecoveryFencing = fs.readFileSync(path.join(prismaRoot, 'migrations', migrations[9], 'migration.sql'), 'utf8');
        expect(crypto.createHash('sha256').update(lateRecoveryFencing).digest('hex'))
            .toBe('22f566c08c43a63e97fe65082d1aa7a4b525d4af096f2cf15f1bc40ed7cbab4a');
        expect(lateRecoveryFencing).toContain('late_initialization_reopen_disallowed_changed');
        expect(lateRecoveryFencing).toContain('late_initialization_reopen');
        expect(lateRecoveryFencing).toContain("NEW.\"cleanupReason\" = 'LATE_INITIALIZATION_RECOVERY'");
        expect(lateRecoveryFencing).toContain('AND NOT late_initialization_reopen');
    });

    it('preserves the immutable squashed baseline checksum', () => {
        const baseline = fs.readFileSync(path.join(prismaRoot, 'migrations/20260710120000_v76_baseline/migration.sql'));
        expect(crypto.createHash('sha256').update(baseline).digest('hex')).toBe('f191f0257b3dae587e7fc0d5653e992e886d54440b8e63ae16c97ff337f9abd6');
    });
});
