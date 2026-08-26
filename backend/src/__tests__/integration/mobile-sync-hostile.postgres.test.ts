import crypto from 'node:crypto';

import type { CanonicalJsonValue, MobileOperationEnvelope, MobileSyncBatchRequest } from '@neryth/shared/mobile';
import { UserRole, UserStatus } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '../../config/database';
import { getTenantPrisma } from '../../config/tenantPrisma';
import { type MobileAuthContext } from '../../services/mobileAuthService';
import { readMobileAccountAuthority } from '../../services/mobileAccountAuthorityService';
import { createMobileSyncProcessor } from '../../services/mobileSyncProcessor';
import { createMobileSyncService } from '../../services/mobileSyncService';
import { computeCanonicalPayloadHash, mobileOperationSigningBytes } from '../../services/mobileSyncProtocol';
import { createMobileTokenService, toMobileWireAuthzVersion } from '../../services/mobileTokenService';
import {
    buildUserAuthorizationVersion,
    USER_AUTHORIZATION_STATE_SELECT,
} from '../../utils/userAuthorizationVersion';
import {
    deterministicHostileUuid,
    fingerprintDatabaseIdentity,
    validateMobileSyncHostileEnvironment,
    type MobileSyncHostileEnvironment,
} from './mobileSyncHostileTestSupport';

const integrationConfigured = process.env.NERYTH_MOBILE_SYNC_HOSTILE_TEST_DATABASE_URL !== undefined
    || process.env.NERYTH_MOBILE_SYNC_HOSTILE_TEST_SENTINEL !== undefined;
const integrationDescribe = integrationConfigured ? describe : describe.skip;
const NOW = new Date('2030-01-01T00:00:00.000Z');
const TOKEN_SECRET = 'mobile-sync-hostile-disposable-token-secret-v1';
const CURSOR_SECRET = 'mobile-sync-hostile-disposable-cursor-secret-v1';

integrationDescribe('mobile sync hostile acceptance on real disposable PostgreSQL', () => {
    let environment: MobileSyncHostileEnvironment;
    let auth: MobileAuthContext;
    let privateKey: crypto.KeyObject;
    let validLeaseToken: string;
    let service: ReturnType<typeof createMobileSyncService>;
    let processor: ReturnType<typeof createMobileSyncProcessor>;
    let workOrderId: string;
    let exactReplayOperationId: string;
    let exactReplayIdempotencyKey: string;

    const id = (label: string) => deterministicHostileUuid(environment.runNonce, label);

    function operation(input: {
        batchId: string;
        label: string;
        payload: Record<string, CanonicalJsonValue>;
        dependencyIds?: string[];
        idempotencyKey?: string;
        clientTimestamp?: string;
        opId?: string;
    }): MobileOperationEnvelope {
        const envelope = {
            protocolVersion: 2,
            schemaVersion: 1,
            opId: input.opId ?? id(`operation-${input.label}`),
            batchId: input.batchId,
            deviceId: auth.device.id,
            principalId: auth.user.id,
            companyId: auth.user.companyId,
            facilityId: environment.facilityId,
            authzVersion: toMobileWireAuthzVersion(auth.authzFingerprint),
            operationType: 'COMMENT_APPEND',
            entityType: 'WorkOrder',
            entityId: workOrderId,
            baseVersion: null,
            clientTimestamp: input.clientTimestamp ?? NOW.toISOString(),
            payloadHash: computeCanonicalPayloadHash(input.payload),
            dependencyIds: input.dependencyIds ?? [],
            idempotencyKey: input.idempotencyKey ?? `hostile-${environment.runNonce}-${input.label}`,
            deviceSignature: '',
            payload: input.payload,
            state: 'QUEUED' as MobileOperationEnvelope['state'],
        } satisfies MobileOperationEnvelope;
        envelope.deviceSignature = crypto.sign(null, mobileOperationSigningBytes(envelope), privateKey).toString('base64url');
        return envelope;
    }

    function batch(input: {
        label: string;
        operations: MobileOperationEnvelope[];
        offlineLeaseToken?: string;
    }): MobileSyncBatchRequest {
        const batchId = input.operations[0]!.batchId;
        return {
            protocolVersion: 2,
            schemaVersion: 1,
            batchId,
            deviceId: auth.device.id,
            principalId: auth.user.id,
            companyId: auth.user.companyId,
            facilityId: environment.facilityId,
            authzVersion: toMobileWireAuthzVersion(auth.authzFingerprint),
            offlineLeaseToken: input.offlineLeaseToken ?? validLeaseToken,
            clientTimestamp: NOW.toISOString(),
            operations: input.operations,
        };
    }

    beforeAll(async () => {
        environment = validateMobileSyncHostileEnvironment(process.env);
        const [identity] = await prisma.$queryRaw<Array<{
            database: string;
            username: string;
            serverAddress: string | null;
            serverPort: number | null;
        }>>`SELECT current_database() AS database, current_user AS username,
            inet_server_addr()::text AS "serverAddress", inet_server_port() AS "serverPort"`;
        expect(fingerprintDatabaseIdentity(identity!)).toBe(environment.databaseFingerprint);

        const companies = await prisma.company.findMany({
            select: { id: true, features: true },
            orderBy: { id: 'asc' },
        });
        expect(companies.map(({ id: companyId }) => companyId)).toEqual([
            environment.companyId,
            environment.decoyCompanyId,
        ].sort());
        for (const company of companies) {
            expect(company.features).toMatchObject({
                disposableMobileE2e: true,
                runNonce: environment.runNonce,
                mobileE2eTenantRole: company.id === environment.companyId ? 'PRIMARY' : 'DECOY',
            });
        }

        const userId = id('user');
        const deviceId = id('device');
        const sessionId = id('session');
        workOrderId = id('work-order');
        await prisma.user.create({
            data: {
                id: userId,
                companyId: environment.companyId,
                email: `hostile.${environment.runNonce.slice(0, 12)}@neryth.test`,
                username: `mobile_sync_hostile_${environment.runNonce.slice(0, 12)}`,
                passwordHash: 'disposable-hostile-password-hash',
                name: 'Mobile Sync Hostile Technician',
                role: UserRole.TECHNICIAN,
                status: UserStatus.APPROVED,
                isActive: true,
                emailVerified: true,
                onboardingCompleted: true,
            },
        });
        await prisma.facilityAssignment.create({
            data: { id: id('assignment'), companyId: environment.companyId, facilityId: environment.facilityId, userId },
        });
        await prisma.workOrder.create({
            data: {
                id: workOrderId,
                companyId: environment.companyId,
                facilityId: environment.facilityId,
                facilityNameSnapshot: 'Disposable hostile facility',
                assignedToId: userId,
                assignedToNameSnapshot: 'Mobile Sync Hostile Technician',
                createdById: userId,
                createdByNameSnapshot: 'Mobile Sync Hostile Technician',
                workOrderNumber: `WO-HOSTILE-${environment.runNonce.slice(0, 12)}`,
                type: 'PLANNED',
                priority: 'MEDIUM',
                status: 'OPEN',
                title: 'Disposable hostile sync target',
                version: 1,
            },
        });
        const userState = await prisma.user.findUniqueOrThrow({
            where: { id: userId },
            select: USER_AUTHORIZATION_STATE_SELECT,
        });
        const authzFingerprint = buildUserAuthorizationVersion(userState);
        const keys = crypto.generateKeyPairSync('ed25519');
        privateKey = keys.privateKey;
        await prisma.mobileDevice.create({
            data: {
                id: deviceId,
                companyId: environment.companyId,
                userId,
                installationId: `hostile-${environment.runNonce}`,
                deviceName: 'Disposable hostile iPhone',
                platform: 'IOS',
                publicKey: keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
                sessionId,
                refreshExpiresAt: new Date(NOW.getTime() + 7 * 24 * 60 * 60 * 1_000),
                authzFingerprint,
                isActive: true,
            },
        });
        const accountAuthority = await readMobileAccountAuthority(
            getTenantPrisma(environment.companyId),
            { companyId: environment.companyId, principalId: userId },
        );
        if (accountAuthority.graphStatus !== 'SCOPED'
            || !accountAuthority.principal
            || !/^[a-f0-9]{64}$/.test(accountAuthority.accountAccessRevision)) {
            throw new Error('Disposable hostile mobile account authority is not scoped');
        }
        auth = {
            claims: {} as never,
            accessToken: 'disposable-hostile-access-token',
            authzFingerprint,
            contractVersion: 2,
            accountAccess: accountAuthority.accountAccess,
            accountAccessRevision: accountAuthority.accountAccessRevision,
            device: { id: deviceId, sessionId, userId, companyId: environment.companyId, platform: 'IOS' },
            user: {
                id: userId,
                companyId: environment.companyId,
                email: userState.email,
                name: 'Mobile Sync Hostile Technician',
                role: UserRole.TECHNICIAN,
                rank: null,
            },
        };
        const tokenService = createMobileTokenService(TOKEN_SECRET);
        validLeaseToken = tokenService.issueLeaseToken({
            companyId: environment.companyId,
            userId,
            facilityId: environment.facilityId,
            deviceId,
            deviceSessionId: sessionId,
            leaseId: id('valid-lease'),
            authzVersion: authzFingerprint,
            accountAccessRevision: accountAuthority.accountAccessRevision,
            protocolVersion: 2,
            expiresAtSeconds: Math.floor(NOW.getTime() / 1_000) + 3_600,
        }, Math.floor(NOW.getTime() / 1_000));
        service = createMobileSyncService({
            tenantDb: getTenantPrisma,
            tokenService,
            cursorSecret: CURSOR_SECRET,
            now: () => NOW,
        });
        processor = createMobileSyncProcessor({
            tenantDb: getTenantPrisma,
            now: () => NOW,
            random: () => 0,
            concurrency: 2,
        });
    });

    afterAll(async () => {
        await prisma.$disconnect();
    });

    it('replays exact accepted content without duplicating the durable ledger or domain mutation', async () => {
        const batchId = id('batch-exact-replay');
        exactReplayOperationId = id('operation-exact-replay');
        exactReplayIdempotencyKey = `hostile-${environment.runNonce}-exact-replay`;
        const envelope = operation({
            batchId,
            label: 'exact-replay',
            opId: exactReplayOperationId,
            idempotencyKey: exactReplayIdempotencyKey,
            payload: { content: 'hostile exact replay comment' },
        });
        const request = batch({ label: 'exact-replay', operations: [envelope] });

        const accepted = await service.acceptBatch(auth, request, { ipAddress: '127.0.0.1', requestId: 'hostile-replay-1' });
        expect(accepted).toMatchObject({ replayed: false, status: 'ACCEPTED' });
        await expect(processor.processBatch(environment.companyId, batchId)).resolves.toMatchObject({ processed: 1, outstanding: 0 });
        const beforeReplay = await prisma.mobileSyncOperation.findUniqueOrThrow({ where: { opId: exactReplayOperationId } });
        const replayed = await service.acceptBatch(auth, request, { ipAddress: '127.0.0.1', requestId: 'hostile-replay-2' });
        expect(replayed).toMatchObject({ replayed: true, status: 'COMPLETED' });
        expect(replayed.operations[0]).toMatchObject({
            opId: exactReplayOperationId,
            receiptId: accepted.operations[0]!.receiptId,
            state: 'APPLIED',
        });
        await expect(processor.processBatch(environment.companyId, batchId)).resolves.toMatchObject({ processed: 0, outstanding: 0 });
        const afterReplay = await prisma.mobileSyncOperation.findUniqueOrThrow({ where: { opId: exactReplayOperationId } });
        expect(afterReplay).toMatchObject({
            id: beforeReplay.id,
            batchId: beforeReplay.batchId,
            payloadHash: beforeReplay.payloadHash,
            idempotencyKey: beforeReplay.idempotencyKey,
            status: 'APPLIED',
            attemptCount: 1,
            serverVersion: beforeReplay.serverVersion,
        });
        expect(await prisma.mobileSyncBatch.count({ where: { id: batchId } })).toBe(1);
        expect(await prisma.mobileSyncOperation.count({ where: { opId: exactReplayOperationId } })).toBe(1);
        expect(await prisma.workOrderComment.count({ where: { workOrderId, content: 'hostile exact replay comment' } })).toBe(1);
        expect(await prisma.activityLog.count({
            where: { companyId: environment.companyId, eventCode: 'MOBILE_SYNC_OPERATION_APPLIED', metadata: { path: ['opId'], equals: exactReplayOperationId } },
        })).toBe(1);
    });

    it('rejects a reused operation ID with a different payload hash and preserves the original facts', async () => {
        const batchId = id('batch-opid-mismatch');
        const poisoned = operation({
            batchId,
            label: 'opid-mismatch',
            opId: exactReplayOperationId,
            payload: { content: 'hostile changed payload must not apply' },
        });
        await expect(service.acceptBatch(auth, batch({ label: 'opid-mismatch', operations: [poisoned] }), {
            ipAddress: '127.0.0.1',
            requestId: 'hostile-opid-mismatch',
        })).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_MISMATCH' });
        expect(await prisma.mobileSyncBatch.count({ where: { id: batchId } })).toBe(0);
        expect(await prisma.mobileSyncOperation.count({ where: { opId: exactReplayOperationId } })).toBe(1);
        expect(await prisma.workOrderComment.count({ where: { workOrderId, content: 'hostile changed payload must not apply' } })).toBe(0);
    });

    it('rolls a multi-operation batch back atomically when a later idempotency constraint fails', async () => {
        const batchId = id('batch-atomic-failure');
        const first = operation({
            batchId,
            label: 'atomic-first',
            payload: { content: 'hostile atomic first must not persist' },
            clientTimestamp: new Date(NOW.getTime() + 1_000).toISOString(),
        });
        const second = operation({
            batchId,
            label: 'atomic-second',
            payload: { content: 'hostile atomic second must not persist' },
            idempotencyKey: exactReplayIdempotencyKey,
            clientTimestamp: new Date(NOW.getTime() + 2_000).toISOString(),
        });
        await expect(service.acceptBatch(auth, batch({ label: 'atomic-failure', operations: [first, second] }), {
            ipAddress: '127.0.0.1',
            requestId: 'hostile-atomic-failure',
        })).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_MISMATCH' });
        expect(await prisma.mobileSyncBatch.count({ where: { id: batchId } })).toBe(0);
        expect(await prisma.mobileSyncOperation.count({ where: { opId: { in: [first.opId, second.opId] } } })).toBe(0);
        expect(await prisma.workOrderComment.count({
            where: { workOrderId, content: { in: ['hostile atomic first must not persist', 'hostile atomic second must not persist'] } },
        })).toBe(0);
    });

    it('rejects an expired lease before creating any ledger or domain row', async () => {
        const batchId = id('batch-expired-lease');
        const envelope = operation({
            batchId,
            label: 'expired-lease',
            payload: { content: 'hostile expired lease must not apply' },
        });
        const tokenService = createMobileTokenService(TOKEN_SECRET);
        const expiredLease = tokenService.issueLeaseToken({
            companyId: environment.companyId,
            userId: auth.user.id,
            facilityId: environment.facilityId,
            deviceId: auth.device.id,
            deviceSessionId: auth.device.sessionId,
            leaseId: id('expired-lease'),
            authzVersion: auth.authzFingerprint,
            accountAccessRevision: auth.accountAccessRevision,
            protocolVersion: 2,
            expiresAtSeconds: Math.floor(NOW.getTime() / 1_000) - 1,
        }, Math.floor(NOW.getTime() / 1_000) - 3_600);
        await expect(service.acceptBatch(auth, batch({
            label: 'expired-lease',
            operations: [envelope],
            offlineLeaseToken: expiredLease,
        }), { ipAddress: '127.0.0.1', requestId: 'hostile-expired-lease' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_LEASE_INVALID' });
        expect(await prisma.mobileSyncBatch.count({ where: { id: batchId } })).toBe(0);
        expect(await prisma.mobileSyncOperation.count({ where: { opId: envelope.opId } })).toBe(0);
        expect(await prisma.workOrderComment.count({ where: { workOrderId, content: 'hostile expired lease must not apply' } })).toBe(0);
        expect(await prisma.activityLog.count({
            where: { companyId: environment.companyId, requestId: 'hostile-expired-lease', eventCode: 'MOBILE_SYNC_SECURITY_REJECTED' },
        })).toBe(1);
    });

    it('accepts reversed dependency input in deterministic topological order and applies each operation once', async () => {
        const batchId = id('batch-dependency-reorder');
        const parentId = id('operation-dependency-parent');
        const child = operation({
            batchId,
            label: 'dependency-child',
            payload: { content: 'hostile dependency child' },
            dependencyIds: [parentId],
            clientTimestamp: new Date(NOW.getTime() + 5_000).toISOString(),
        });
        const parent = operation({
            batchId,
            label: 'dependency-parent',
            opId: parentId,
            payload: { content: 'hostile dependency parent' },
            clientTimestamp: new Date(NOW.getTime() + 4_000).toISOString(),
        });
        const accepted = await service.acceptBatch(auth, batch({
            label: 'dependency-reorder',
            operations: [child, parent],
        }), { ipAddress: '127.0.0.1', requestId: 'hostile-dependency-reorder' });
        expect(accepted.operations.map(({ opId }) => opId)).toEqual([child.opId, parent.opId]);
        const stored = await prisma.mobileSyncOperation.findMany({ where: { batchId }, orderBy: { batchOrder: 'asc' } });
        expect(stored.map(({ opId, batchOrder, dependencyIds }) => ({ opId, batchOrder, dependencyIds }))).toEqual([
            { opId: parent.opId, batchOrder: 0, dependencyIds: [] },
            { opId: child.opId, batchOrder: 1, dependencyIds: [parent.opId] },
        ]);
        await expect(processor.processBatch(environment.companyId, batchId)).resolves.toMatchObject({ processed: 2, outstanding: 0 });
        await expect(processor.processBatch(environment.companyId, batchId)).resolves.toMatchObject({ processed: 0, outstanding: 0 });
        expect(await prisma.mobileSyncOperation.count({ where: { batchId, status: 'APPLIED' } })).toBe(2);
        expect(await prisma.workOrderComment.count({
            where: { workOrderId, content: { in: ['hostile dependency parent', 'hostile dependency child'] } },
        })).toBe(2);
    });
});
