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

const CONFLICT_TEST_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_SYNC_CONFLICTS';
const HOSTILE_SUPPORT_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_SYNC_HOSTILE';
const integrationConfigured = process.env.NERYTH_MOBILE_SYNC_CONFLICT_TEST_DATABASE_URL !== undefined
    || process.env.NERYTH_MOBILE_SYNC_CONFLICT_TEST_SENTINEL !== undefined;
const integrationDescribe = integrationConfigured ? describe : describe.skip;
const NOW = new Date('2030-01-01T00:00:00.000Z');
const AUTHORITATIVE_UPDATE_AT = new Date('2030-01-01T00:01:00.000Z');
const TOKEN_SECRET = 'mobile-sync-conflicts-disposable-token-secret-v1';
const CURSOR_SECRET = 'mobile-sync-conflicts-disposable-cursor-secret-v1';

function validateConflictEnvironment(environment: NodeJS.ProcessEnv): MobileSyncHostileEnvironment {
    if (environment.NERYTH_MOBILE_SYNC_CONFLICT_TEST_SENTINEL !== CONFLICT_TEST_SENTINEL) {
        throw new Error('Mobile sync conflict PostgreSQL test requires its exact disposable sentinel');
    }
    return validateMobileSyncHostileEnvironment({
        ...environment,
        NERYTH_MOBILE_SYNC_HOSTILE_TEST_DATABASE_URL:
            environment.NERYTH_MOBILE_SYNC_CONFLICT_TEST_DATABASE_URL,
        NERYTH_MOBILE_SYNC_HOSTILE_TEST_SENTINEL: HOSTILE_SUPPORT_SENTINEL,
    });
}

integrationDescribe('mobile sync authoritative conflicts on real disposable PostgreSQL', () => {
    let environment: MobileSyncHostileEnvironment;
    let auth: MobileAuthContext;
    let privateKey: crypto.KeyObject;
    let validLeaseToken: string;
    let service: ReturnType<typeof createMobileSyncService>;
    let processor: ReturnType<typeof createMobileSyncProcessor>;
    let authoritativeDb: ReturnType<typeof getTenantPrisma>;
    let checklistWorkOrderId: string;
    let checklistId: string;
    let statusWorkOrderId: string;
    let inventoryWorkOrderId: string;
    let inventoryItemId: string;
    let sentinelBefore: Awaited<ReturnType<typeof captureSentinels>>;

    const id = (label: string) => deterministicHostileUuid(environment.runNonce, `phase2-conflicts-${label}`);

    async function captureSentinels(existing?: {
        userIds: string[];
        assignmentIds: string[];
        workOrderIds: string[];
        deviceIds: string[];
    }) {
        const [companies, facilities, users, assignments, workOrders, devices, crossScopeChangeEvents] = await Promise.all([
            prisma.company.findMany({
                orderBy: { id: 'asc' },
                select: { id: true, name: true, isActive: true, status: true, plan: true, features: true, updatedAt: true },
            }),
            prisma.facility.findMany({
                orderBy: { id: 'asc' },
                select: { id: true, companyId: true, name: true, sector: true, isActive: true, deletedAt: true, updatedAt: true },
            }),
            prisma.user.findMany({
                where: existing ? { id: { in: existing.userIds } } : undefined,
                orderBy: { id: 'asc' },
                select: { id: true, companyId: true, role: true, status: true, isActive: true, deletedAt: true, updatedAt: true },
            }),
            prisma.facilityAssignment.findMany({
                where: existing ? { id: { in: existing.assignmentIds } } : undefined,
                orderBy: { id: 'asc' },
                select: { id: true, companyId: true, facilityId: true, userId: true },
            }),
            prisma.workOrder.findMany({
                where: existing ? { id: { in: existing.workOrderIds } } : undefined,
                orderBy: { id: 'asc' },
                select: {
                    id: true,
                    companyId: true,
                    facilityId: true,
                    assignedToId: true,
                    createdById: true,
                    status: true,
                    version: true,
                    deletedAt: true,
                    updatedAt: true,
                },
            }),
            prisma.mobileDevice.findMany({
                where: existing ? { id: { in: existing.deviceIds } } : undefined,
                orderBy: { id: 'asc' },
                select: {
                    id: true,
                    companyId: true,
                    userId: true,
                    sessionId: true,
                    authzFingerprint: true,
                    isActive: true,
                    revokedAt: true,
                    updatedAt: true,
                },
            }),
            prisma.mobileChangeEvent.findMany({
                where: {
                    OR: [
                        { companyId: environment.decoyCompanyId },
                        { facilityId: { not: environment.facilityId } },
                    ],
                },
                orderBy: { sequence: 'asc' },
                select: {
                    sequence: true,
                    id: true,
                    companyId: true,
                    facilityId: true,
                    audienceType: true,
                    audienceUserId: true,
                    entityType: true,
                    entityId: true,
                    serverVersion: true,
                    tombstone: true,
                    payload: true,
                },
            }),
        ]);
        return { companies, facilities, users, assignments, workOrders, devices, crossScopeChangeEvents };
    }

    function operation(input: {
        label: string;
        operationType: string;
        entityType: string;
        entityId: string;
        baseVersion: string | null;
        payload: Record<string, CanonicalJsonValue>;
    }): MobileOperationEnvelope {
        const batchId = id(`batch-${input.label}`);
        const envelope = {
            protocolVersion: 2,
            schemaVersion: 1,
            opId: id(`operation-${input.label}`),
            batchId,
            deviceId: auth.device.id,
            principalId: auth.user.id,
            companyId: auth.user.companyId,
            facilityId: environment.facilityId,
            authzVersion: toMobileWireAuthzVersion(auth.authzFingerprint),
            operationType: input.operationType,
            entityType: input.entityType,
            entityId: input.entityId,
            baseVersion: input.baseVersion,
            clientTimestamp: NOW.toISOString(),
            payloadHash: computeCanonicalPayloadHash(input.payload),
            dependencyIds: [],
            idempotencyKey: `phase2-conflicts-${environment.runNonce}-${input.label}`,
            deviceSignature: '',
            payload: input.payload,
            state: 'QUEUED' as MobileOperationEnvelope['state'],
        } satisfies MobileOperationEnvelope;
        envelope.deviceSignature = crypto.sign(null, mobileOperationSigningBytes(envelope), privateKey).toString('base64url');
        return envelope;
    }

    function batch(envelope: MobileOperationEnvelope): MobileSyncBatchRequest {
        return {
            protocolVersion: 2,
            schemaVersion: 1,
            batchId: envelope.batchId,
            deviceId: auth.device.id,
            principalId: auth.user.id,
            companyId: auth.user.companyId,
            facilityId: environment.facilityId,
            authzVersion: toMobileWireAuthzVersion(auth.authzFingerprint),
            offlineLeaseToken: validLeaseToken,
            clientTimestamp: NOW.toISOString(),
            operations: [envelope],
        };
    }

    async function acceptThenConflict(input: {
        label: string;
        envelope: MobileOperationEnvelope;
        errorCode: string;
        authoritativeUpdate: () => Promise<unknown>;
        expectedChangeEventsAfterUpdate: number;
        changeEntityIds: string[];
    }) {
        const requestId = `phase2-conflicts-${input.label}`;
        const accepted = await service.acceptBatch(auth, batch(input.envelope), {
            ipAddress: '127.0.0.1',
            requestId,
        });
        expect(accepted).toMatchObject({
            batchId: input.envelope.batchId,
            replayed: false,
            status: 'ACCEPTED',
            operations: [{ opId: input.envelope.opId, state: 'ACCEPTED' }],
        });
        expect(await prisma.mobileSyncBatch.count({ where: { id: input.envelope.batchId } })).toBe(1);
        expect(await prisma.mobileSyncOperation.count({ where: { opId: input.envelope.opId } })).toBe(1);
        expect(await prisma.activityLog.count({
            where: { companyId: environment.companyId, requestId, eventCode: 'MOBILE_SYNC_BATCH_ACCEPTED' },
        })).toBe(1);

        await input.authoritativeUpdate();
        expect(await prisma.mobileChangeEvent.count({ where: { entityId: { in: input.changeEntityIds } } }))
            .toBe(input.expectedChangeEventsAfterUpdate);

        await expect(processor.processBatch(environment.companyId, input.envelope.batchId))
            .resolves.toEqual({ processed: 1, outstanding: 0 });
        await expect(processor.processBatch(environment.companyId, input.envelope.batchId))
            .resolves.toEqual({ processed: 0, outstanding: 0 });

        expect(await prisma.mobileSyncBatch.findUniqueOrThrow({ where: { id: input.envelope.batchId } }))
            .toMatchObject({ status: 'COMPLETED', completedAt: NOW });
        expect(await prisma.mobileSyncOperation.findUniqueOrThrow({ where: { opId: input.envelope.opId } }))
            .toMatchObject({
                status: 'CONFLICT',
                attemptCount: 1,
                errorCode: input.errorCode,
                processedAt: NOW,
                serverVersion: null,
            });
        expect(await prisma.mobileChangeEvent.count({ where: { entityId: { in: input.changeEntityIds } } }))
            .toBe(input.expectedChangeEventsAfterUpdate);
        expect(await prisma.mobileChangeEvent.count({ where: { operation: { opId: input.envelope.opId } } })).toBe(0);
        expect(await prisma.activityLog.count({
            where: {
                companyId: environment.companyId,
                userId: auth.user.id,
                eventCode: 'MOBILE_SYNC_OPERATION_NOT_APPLIED',
                metadata: { path: ['opId'], equals: input.envelope.opId },
            },
        })).toBe(1);
        expect(await prisma.activityLog.count({
            where: {
                companyId: environment.companyId,
                userId: auth.user.id,
                eventCode: 'MOBILE_SYNC_OPERATION_APPLIED',
                metadata: { path: ['opId'], equals: input.envelope.opId },
            },
        })).toBe(0);
    }

    beforeAll(async () => {
        environment = validateConflictEnvironment(process.env);
        const [identity] = await prisma.$queryRaw<Array<{
            database: string;
            username: string;
            serverAddress: string | null;
            serverPort: number | null;
        }>>`SELECT current_database() AS database, current_user AS username,
            inet_server_addr()::text AS "serverAddress", inet_server_port() AS "serverPort"`;
        expect(fingerprintDatabaseIdentity(identity!)).toBe(environment.databaseFingerprint);

        const companies = await prisma.company.findMany({ select: { id: true, features: true }, orderBy: { id: 'asc' } });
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

        sentinelBefore = await captureSentinels();
        const userId = id('user');
        const deviceId = id('device');
        const sessionId = id('session');
        checklistWorkOrderId = id('checklist-work-order');
        checklistId = id('checklist');
        statusWorkOrderId = id('status-work-order');
        inventoryWorkOrderId = id('inventory-work-order');
        inventoryItemId = id('inventory-item');

        await prisma.user.create({
            data: {
                id: userId,
                companyId: environment.companyId,
                email: `phase2.conflicts.${environment.runNonce.slice(0, 12)}@neryth.test`,
                username: `mobile_sync_conflicts_${environment.runNonce.slice(0, 12)}`,
                passwordHash: 'disposable-conflict-password-hash',
                name: 'Mobile Sync Conflict Technician',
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
        for (const [workOrderId, suffix, title] of [
            [checklistWorkOrderId, 'CHECKLIST', 'Checklist CAS conflict target'],
            [statusWorkOrderId, 'STATUS', 'Work-order state conflict target'],
            [inventoryWorkOrderId, 'INVENTORY', 'Inventory conflict target'],
        ] as const) {
            await prisma.workOrder.create({
                data: {
                    id: workOrderId,
                    companyId: environment.companyId,
                    facilityId: environment.facilityId,
                    facilityNameSnapshot: 'Disposable conflict facility',
                    assignedToId: userId,
                    assignedToNameSnapshot: 'Mobile Sync Conflict Technician',
                    createdById: userId,
                    createdByNameSnapshot: 'Mobile Sync Conflict Technician',
                    workOrderNumber: `WO-CONFLICT-${suffix}-${environment.runNonce.slice(0, 12)}`,
                    type: 'PLANNED',
                    priority: 'MEDIUM',
                    status: 'OPEN',
                    title,
                    version: 1,
                },
            });
        }
        await prisma.workOrderChecklist.create({
            data: {
                id: checklistId,
                companyId: environment.companyId,
                workOrderId: checklistWorkOrderId,
                description: 'Authoritative checklist conflict target',
                isCompleted: false,
            },
        });
        await prisma.inventoryItem.create({
            data: {
                id: inventoryItemId,
                companyId: environment.companyId,
                facilityId: environment.facilityId,
                name: 'Disposable conflict spare',
                partNumber: `CONFLICT-${environment.runNonce.slice(0, 12)}`,
                unit: 'piece',
                currentStock: '5.000',
                minimumStock: '0.000',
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
                installationId: `phase2-conflicts-${environment.runNonce}`,
                deviceName: 'Disposable conflict iPhone',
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
            throw new Error('Disposable conflict mobile account authority is not scoped');
        }
        auth = {
            claims: {} as never,
            accessToken: 'disposable-conflict-access-token',
            authzFingerprint,
            contractVersion: 2,
            accountAccess: accountAuthority.accountAccess,
            accountAccessRevision: accountAuthority.accountAccessRevision,
            device: { id: deviceId, sessionId, userId, companyId: environment.companyId, platform: 'IOS' },
            user: {
                id: userId,
                companyId: environment.companyId,
                email: userState.email,
                name: 'Mobile Sync Conflict Technician',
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
            leaseId: id('lease'),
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
            concurrency: 1,
        });
        authoritativeDb = getTenantPrisma(environment.companyId);
    });

    afterAll(async () => {
        await prisma.$disconnect();
    });

    it('preserves authoritative checklist, work-order, inventory, and scope facts across stale offline writes', async () => {
        expect(await prisma.mobileChangeEvent.count({
            where: { entityId: { in: [checklistWorkOrderId, checklistId, statusWorkOrderId, inventoryWorkOrderId] } },
        })).toBe(12);

        const checklistOperation = operation({
            label: 'checklist-cas',
            operationType: 'CHECKLIST_ITEM_CAS',
            entityType: 'WorkOrderChecklist',
            entityId: checklistId,
            baseVersion: null,
            payload: { workOrderId: checklistWorkOrderId, expectedCompleted: false, newCompleted: true },
        });
        await acceptThenConflict({
            label: 'checklist-cas',
            envelope: checklistOperation,
            errorCode: 'CHECKLIST_CAS_CONFLICT',
            changeEntityIds: [checklistWorkOrderId, checklistId],
            expectedChangeEventsAfterUpdate: 9,
            authoritativeUpdate: async () => {
                const updated = await authoritativeDb.workOrderChecklist.updateMany({
                    where: { id: checklistId, workOrderId: checklistWorkOrderId, isCompleted: false },
                    data: {
                        isCompleted: true,
                        completedAt: AUTHORITATIVE_UPDATE_AT,
                        completedById: auth.user.id,
                        completedByNameSnapshot: 'Authoritative Online Technician',
                    },
                });
                expect(updated.count).toBe(1);
            },
        });
        expect(await prisma.workOrderChecklist.findUniqueOrThrow({ where: { id: checklistId } })).toMatchObject({
            isCompleted: true,
            completedAt: AUTHORITATIVE_UPDATE_AT,
            completedById: auth.user.id,
            completedByNameSnapshot: 'Authoritative Online Technician',
        });

        const statusOperation = operation({
            label: 'work-order-state',
            operationType: 'WORK_ORDER_START',
            entityType: 'WorkOrder',
            entityId: statusWorkOrderId,
            baseVersion: '1',
            payload: { expectedVersion: 1 },
        });
        await acceptThenConflict({
            label: 'work-order-state',
            envelope: statusOperation,
            errorCode: 'WORK_ORDER_STATE_CONFLICT',
            changeEntityIds: [statusWorkOrderId],
            expectedChangeEventsAfterUpdate: 6,
            authoritativeUpdate: async () => {
                const updated = await authoritativeDb.workOrder.updateMany({
                    where: { id: statusWorkOrderId, status: 'OPEN', version: 1 },
                    data: { status: 'CANCELLED', version: { increment: 1 } },
                });
                expect(updated.count).toBe(1);
            },
        });
        expect(await prisma.workOrder.findUniqueOrThrow({ where: { id: statusWorkOrderId } })).toMatchObject({
            status: 'CANCELLED',
            version: 2,
            completedDate: null,
            completedById: null,
        });

        const inventoryOperation = operation({
            label: 'inventory-version-stock',
            operationType: 'INVENTORY_CONSUMPTION_APPEND',
            entityType: 'WorkOrder',
            entityId: inventoryWorkOrderId,
            baseVersion: null,
            payload: {
                items: [{ inventoryItemId, quantity: '2', expectedVersion: 1 }],
                reason: 'Stale offline consumption must conflict',
            },
        });
        await acceptThenConflict({
            label: 'inventory-version-stock',
            envelope: inventoryOperation,
            errorCode: 'INVENTORY_VERSION_CONFLICT',
            changeEntityIds: [inventoryWorkOrderId, inventoryItemId],
            expectedChangeEventsAfterUpdate: 3,
            authoritativeUpdate: async () => {
                const updated = await authoritativeDb.inventoryItem.updateMany({
                    where: { id: inventoryItemId, facilityId: environment.facilityId, version: 1 },
                    data: { currentStock: '1.000', version: { increment: 1 } },
                });
                expect(updated.count).toBe(1);
            },
        });
        const inventory = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: inventoryItemId } });
        expect(inventory.currentStock.toString()).toBe('1');
        expect(inventory.currentStock.isNegative()).toBe(false);
        expect(inventory.version).toBe(2);
        expect(await prisma.inventoryCommand.count({
            where: { companyId: environment.companyId, workOrderId: inventoryWorkOrderId },
        })).toBe(0);
        expect(await prisma.stockMovement.count({
            where: { companyId: environment.companyId, workOrderId: inventoryWorkOrderId },
        })).toBe(0);
        expect(await prisma.workOrderMaterialLine.count({
            where: { companyId: environment.companyId, workOrderId: inventoryWorkOrderId },
        })).toBe(0);

        const batchIds = [checklistOperation.batchId, statusOperation.batchId, inventoryOperation.batchId];
        const operationIds = [checklistOperation.opId, statusOperation.opId, inventoryOperation.opId];
        expect(await prisma.mobileSyncBatch.count({ where: { id: { in: batchIds } } })).toBe(3);
        expect(await prisma.mobileSyncOperation.count({
            where: { opId: { in: operationIds }, status: 'CONFLICT', attemptCount: 1 },
        })).toBe(3);
        expect(await prisma.workOrder.count({
            where: { id: { in: [checklistWorkOrderId, statusWorkOrderId, inventoryWorkOrderId] } },
        })).toBe(3);
        expect(await prisma.workOrderChecklist.count({ where: { id: checklistId } })).toBe(1);
        expect(await prisma.inventoryItem.count({ where: { id: inventoryItemId } })).toBe(1);
        expect(await prisma.mobileChangeEvent.count({
            where: { entityId: { in: [checklistWorkOrderId, checklistId, statusWorkOrderId, inventoryWorkOrderId, inventoryItemId] } },
        })).toBe(18);
        expect(await prisma.mobileChangeEvent.count({
            where: { operation: { opId: { in: operationIds } } },
        })).toBe(0);
        expect(await prisma.activityLog.count({
            where: { companyId: environment.companyId, userId: auth.user.id, category: 'MOBILE_SYNC' },
        })).toBe(6);
        expect(await prisma.activityLog.count({
            where: { companyId: environment.companyId, userId: auth.user.id, eventCode: 'MOBILE_SYNC_BATCH_ACCEPTED' },
        })).toBe(3);
        expect(await prisma.activityLog.count({
            where: { companyId: environment.companyId, userId: auth.user.id, eventCode: 'MOBILE_SYNC_OPERATION_NOT_APPLIED' },
        })).toBe(3);
        expect(await prisma.activityLog.count({
            where: { companyId: environment.companyId, userId: auth.user.id, eventCode: 'MOBILE_SYNC_OPERATION_APPLIED' },
        })).toBe(0);

        const sentinelAfter = await captureSentinels({
            userIds: sentinelBefore.users.map(({ id: userId }) => userId),
            assignmentIds: sentinelBefore.assignments.map(({ id: assignmentId }) => assignmentId),
            workOrderIds: sentinelBefore.workOrders.map(({ id: workOrderId }) => workOrderId),
            deviceIds: sentinelBefore.devices.map(({ id: deviceId }) => deviceId),
        });
        expect(sentinelAfter).toEqual(sentinelBefore);
    });
});
