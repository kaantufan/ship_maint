import { UserRole, UserStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { prisma } from '../../config/database';
import { getTenantPrisma } from '../../config/tenantPrisma';
import type { MobileAuthContext } from '../../services/mobileAuthService';
import { readMobileAccountAuthority } from '../../services/mobileAccountAuthorityService';
import { createMobileFieldOperationsService } from '../../services/mobileFieldOperationsService';
import {
    addWorkOrderChecklistItem,
    BusinessRuleError,
    deleteWorkOrderChecklistItem,
    toggleWorkOrderChecklistItem,
} from '../../services/workOrderService';
import { reviewMaintenanceRecordInTransaction } from '../../services/maintenanceService';
import { buildUserAuthorizationVersion, USER_AUTHORIZATION_STATE_SELECT } from '../../utils/userAuthorizationVersion';
import {
    deterministicHostileUuid,
    fingerprintDatabaseIdentity,
    validateMobileSyncHostileEnvironment,
} from './mobileSyncHostileTestSupport';

const integrationConfigured = process.env.NERYTH_MOBILE_SYNC_HOSTILE_TEST_DATABASE_URL !== undefined
    || process.env.NERYTH_MOBILE_SYNC_HOSTILE_TEST_SENTINEL !== undefined;
const integrationDescribe = integrationConfigured ? describe : describe.skip;

integrationDescribe.sequential('mobile supervisor review receipts on real disposable PostgreSQL', () => {
    it('serializes replay and races, scopes authority, and enforces receipt immutability', async () => {
        const environment = validateMobileSyncHostileEnvironment(process.env);
        const id = (label: string) => deterministicHostileUuid(environment.runNonce, `review-${label}`);
        const [identity] = await prisma.$queryRaw<Array<{
            database: string;
            username: string;
            serverAddress: string | null;
            serverPort: number | null;
        }>>`SELECT current_database() AS database, current_user AS username,
            inet_server_addr()::text AS "serverAddress", inet_server_port() AS "serverPort"`;
        expect(fingerprintDatabaseIdentity(identity!)).toBe(environment.databaseFingerprint);

        const userId = id('manager');
        const rankId = id('rank');
        const deviceId = id('device');
        const sessionId = id('session');
        // Mobile review needs a rank with canApprove for a non-admin (rule since 96b1060a).
        await prisma.rank.create({
            data: { id: rankId, companyId: environment.companyId, name: 'Disposable approver', level: 50, canApprove: true },
        });
        await prisma.user.create({
            data: {
                id: userId,
                companyId: environment.companyId,
                email: `mobile.review.${environment.runNonce.slice(0, 12)}@neryth.test`,
                username: `mobile_review_${environment.runNonce.slice(0, 12)}`,
                passwordHash: 'disposable-mobile-review-password-hash',
                name: 'Disposable Mobile Review Manager',
                role: UserRole.MANAGER,
                rankId,
                status: UserStatus.APPROVED,
                isActive: true,
                emailVerified: true,
                onboardingCompleted: true,
            },
        });
        await prisma.facilityAssignment.create({
            data: {
                id: id('assignment'),
                companyId: environment.companyId,
                facilityId: environment.facilityId,
                userId,
            },
        });
        const userState = await prisma.user.findUniqueOrThrow({
            where: { id: userId },
            select: USER_AUTHORIZATION_STATE_SELECT,
        });
        const authzFingerprint = buildUserAuthorizationVersion(userState);
        await prisma.mobileDevice.create({
            data: {
                id: deviceId,
                companyId: environment.companyId,
                userId,
                installationId: `review-${environment.runNonce}`,
                deviceName: 'Disposable Review Device',
                platform: 'IOS',
                sessionId,
                refreshExpiresAt: new Date('2099-01-01T00:00:00.000Z'),
                authzFingerprint,
                isActive: true,
            },
        });
        const authority = await readMobileAccountAuthority(
            getTenantPrisma(environment.companyId),
            { companyId: environment.companyId, principalId: userId },
        );
        if (authority.graphStatus !== 'SCOPED' || !authority.principal) {
            throw new Error('Disposable mobile review authority is not scoped');
        }
        const auth: MobileAuthContext = {
            claims: {} as MobileAuthContext['claims'],
            accessToken: 'disposable-mobile-review-access-token',
            authzFingerprint,
            contractVersion: 2,
            accountAccess: authority.accountAccess,
            accountAccessRevision: authority.accountAccessRevision,
            device: { id: deviceId, sessionId, userId, companyId: environment.companyId, platform: 'IOS' },
            user: {
                id: userId,
                companyId: environment.companyId,
                email: userState.email,
                name: 'Disposable Mobile Review Manager',
                role: UserRole.MANAGER,
                rank: null,
            },
        };
        const service = createMobileFieldOperationsService({ tenantDb: getTenantPrisma });
        const systemId = id('system');
        const partId = id('part');
        await prisma.system.create({
            data: { id: systemId, companyId: environment.companyId, facilityId: environment.facilityId, name: 'Review system' },
        });
        await prisma.part.create({
            data: { id: partId, companyId: environment.companyId, systemId, name: 'Review part', version: 1 },
        });

        async function seedPendingReview(label: string, version = 7) {
            const maintenanceRecordId = id(`${label}-record`);
            const workOrderId = id(`${label}-work-order`);
            await prisma.maintenanceRecord.create({
                data: {
                    id: maintenanceRecordId,
                    companyId: environment.companyId,
                    partId,
                    performedDate: new Date('2026-08-27T00:00:00.000Z'),
                    workDescription: `Disposable ${label} review`,
                    status: 'PENDING',
                },
            });
            await prisma.workOrder.create({
                data: {
                    id: workOrderId,
                    companyId: environment.companyId,
                    facilityId: environment.facilityId,
                    facilityNameSnapshot: 'Disposable review facility',
                    assignedToId: userId,
                    assignedToNameSnapshot: auth.user.name,
                    createdById: userId,
                    createdByNameSnapshot: auth.user.name,
                    workOrderNumber: `WO-REVIEW-${environment.runNonce.slice(0, 8)}-${label}`,
                    type: 'PLANNED',
                    priority: 'MEDIUM',
                    status: 'COMPLETED',
                    title: `Disposable ${label} review`,
                    version,
                    partId,
                    partNameSnapshot: 'Review part',
                    maintenanceRecordId,
                },
            });
            return { maintenanceRecordId, workOrderId, version };
        }

        const exact = await seedPendingReview('exact');
        const exactCommand = {
            protocolVersion: 2 as const,
            schemaVersion: 1 as const,
            facilityId: environment.facilityId,
            command: 'APPROVE' as const,
            expectedVersion: exact.version,
            idempotencyKey: `review-${environment.runNonce}-exact`,
        };
        const exactResults = await Promise.all([
            service.commandWorkOrder(auth, exact.workOrderId, exactCommand),
            service.commandWorkOrder(auth, exact.workOrderId, exactCommand),
        ]);
        const reviewResults = exactResults.map((result) => {
            if (!('review' in result)) throw new Error('Expected a mobile work-review response');
            return result;
        });
        expect(reviewResults.map((result) => result.replayed).sort()).toEqual([false, true]);
        expect(reviewResults[0]!.review).toEqual(reviewResults[1]!.review);
        expect(await prisma.mobileWorkOrderReviewReceipt.count({
            where: { companyId: environment.companyId, workOrderId: exact.workOrderId },
        })).toBe(1);
        expect(await prisma.maintenanceRecord.findUniqueOrThrow({ where: { id: exact.maintenanceRecordId } }))
            .toMatchObject({ status: 'APPROVED', approvedById: userId });

        await expect(service.commandWorkOrder(auth, exact.workOrderId, {
            ...exactCommand,
            command: 'REQUEST_CORRECTION',
            reviewComment: 'Different immutable intent',
        })).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_MISMATCH' });

        const raced = await seedPendingReview('different-key-race');
        const racedResults = await Promise.allSettled([
            service.commandWorkOrder(auth, raced.workOrderId, {
                ...exactCommand,
                expectedVersion: raced.version,
                idempotencyKey: `review-${environment.runNonce}-race-a`,
            }),
            service.commandWorkOrder(auth, raced.workOrderId, {
                ...exactCommand,
                expectedVersion: raced.version,
                idempotencyKey: `review-${environment.runNonce}-race-b`,
            }),
        ]);
        expect(racedResults.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
        expect(racedResults.filter(({ status }) => status === 'rejected')).toHaveLength(1);
        expect(await prisma.mobileWorkOrderReviewReceipt.count({
            where: { companyId: environment.companyId, workOrderId: raced.workOrderId },
        })).toBe(1);

        const stale = await seedPendingReview('stale-version');
        await expect(service.commandWorkOrder(auth, stale.workOrderId, {
            ...exactCommand,
            expectedVersion: stale.version - 1,
            idempotencyKey: `review-${environment.runNonce}-stale`,
        })).rejects.toMatchObject({ statusCode: 409, code: 'MOBILE_VERSION_CONFLICT' });
        expect(await prisma.mobileWorkOrderReviewReceipt.count({
            where: { companyId: environment.companyId, workOrderId: stale.workOrderId },
        })).toBe(0);

        const foreignFacility = await prisma.facility.findFirstOrThrow({
            where: { companyId: environment.decoyCompanyId },
            select: { id: true },
        });
        await expect(service.commandWorkOrder(auth, stale.workOrderId, {
            ...exactCommand,
            facilityId: foreignFacility.id,
            expectedVersion: stale.version,
            idempotencyKey: `review-${environment.runNonce}-foreign`,
        })).rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_FACILITY_NOT_FOUND' });

        const receipt = await prisma.mobileWorkOrderReviewReceipt.findFirstOrThrow({
            where: { companyId: environment.companyId, workOrderId: exact.workOrderId },
        });
        await expect(prisma.mobileWorkOrderReviewReceipt.update({
            where: { id: receipt.id },
            data: { responseHash: 'f'.repeat(64) },
        })).rejects.toThrow();
        await expect(prisma.mobileWorkOrderReviewReceipt.delete({ where: { id: receipt.id } })).rejects.toThrow();

        const executionActor = { id: userId, companyId: environment.companyId, role: UserRole.MANAGER };
        for (const mutation of ['add', 'toggle', 'delete'] as const) {
            const target = await seedPendingReview(`lock-order-${mutation}`);
            const checklist = await prisma.workOrderChecklist.create({
                data: {
                    companyId: environment.companyId,
                    workOrderId: target.workOrderId,
                    description: `Disposable ${mutation} lock-order step`,
                },
            });
            const command = {
                ...exactCommand,
                expectedVersion: target.version,
                idempotencyKey: `review-${environment.runNonce}-lock-order-${mutation}`,
            };
            let markReviewReady!: () => void;
            let releaseReview!: () => void;
            const reviewReady = new Promise<void>((resolve) => { markReviewReady = resolve; });
            const release = new Promise<void>((resolve) => { releaseReview = resolve; });
            const interleavingService = createMobileFieldOperationsService({
                tenantDb: getTenantPrisma,
                reviewMaintenanceRecord: async (...args) => {
                    markReviewReady();
                    await release;
                    return reviewMaintenanceRecordInTransaction(...args);
                },
            });
            const reviewOutcome = interleavingService.commandWorkOrder(auth, target.workOrderId, command).then(
                (value) => ({ status: 'fulfilled' as const, value }),
                (reason: unknown) => ({ status: 'rejected' as const, reason }),
            );
            await reviewReady;
            const executionPromise = mutation === 'add'
                ? addWorkOrderChecklistItem(
                    getTenantPrisma(environment.companyId),
                    target.workOrderId,
                    'Concurrent required step',
                    executionActor,
                )
                : mutation === 'toggle'
                    ? toggleWorkOrderChecklistItem(
                        getTenantPrisma(environment.companyId),
                        target.workOrderId,
                        checklist.id,
                        executionActor,
                    )
                    : deleteWorkOrderChecklistItem(
                        getTenantPrisma(environment.companyId),
                        target.workOrderId,
                        checklist.id,
                        executionActor,
                    );
            const executionOutcome = executionPromise.then(
                (value) => ({ status: 'fulfilled' as const, value }),
                (reason: unknown) => ({ status: 'rejected' as const, reason }),
            );
            const earlyExecution = await Promise.race([
                executionOutcome.then(() => 'settled' as const),
                new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 100)),
            ]);
            releaseReview();
            const [reviewResult, executionResult] = await Promise.all([reviewOutcome, executionOutcome]);

            expect(earlyExecution).toBe('pending');
            expect(reviewResult.status).toBe('fulfilled');
            expect(executionResult).toMatchObject({
                status: 'rejected',
                reason: expect.any(BusinessRuleError),
            });
            expect(String(executionResult.status === 'rejected' ? executionResult.reason : ''))
                .not.toMatch(/40P01|P2034|MOBILE_INTERNAL_ERROR/);
            expect(await prisma.mobileWorkOrderReviewReceipt.count({
                where: {
                    companyId: environment.companyId,
                    workOrderId: target.workOrderId,
                    idempotencyKey: command.idempotencyKey,
                },
            })).toBe(1);
            expect(await prisma.activityLog.count({
                where: {
                    companyId: environment.companyId,
                    facilityId: environment.facilityId,
                    entityId: target.workOrderId,
                    category: 'MOBILE_WORK_REVIEW',
                    eventCode: 'MOBILE_WORK_ORDER_APPROVED',
                },
            })).toBe(1);
        }

        await prisma.user.update({ where: { id: userId }, data: { role: UserRole.TECHNICIAN } });
        await expect(service.commandWorkOrder(auth, exact.workOrderId, exactCommand))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_APPROVAL_FORBIDDEN' });
    }, 60_000);
});
