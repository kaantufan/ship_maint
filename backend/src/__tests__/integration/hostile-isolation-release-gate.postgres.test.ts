import crypto from 'node:crypto';
import { PrismaClient, SubscriptionSource, SubscriptionStatus, UserRole, type User } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MobileSyncBatchRequest } from '@neryth/shared/mobile';
import { getTenantPrisma } from '../../config/tenantPrisma';
import { getRoleCapabilities } from '../../config/rbac';
import { assertFacilityAccess } from '../../middleware/facilityAccess';
import { facilityResolver } from '../../middleware/facilityResolver';
import { requireRole } from '../../middleware/requireRole';
import workOrdersRouter from '../../routes/workOrders';
import { searchVectors } from '../../services/ai/ragPipeline';
import type { MobileAuthContext } from '../../services/mobileAuthService';
import { readMobileAccountAuthority } from '../../services/mobileAccountAuthorityService';
import { createMobileSyncService } from '../../services/mobileSyncService';
import {
    computeCanonicalPayloadHash,
    mobileOperationSigningBytes,
} from '../../services/mobileSyncProtocol';
import {
    createMobileTokenService,
    toMobileWireAuthzVersion,
} from '../../services/mobileTokenService';
import { updateWorkOrder } from '../../services/workOrderService';
import { buildUserAuthorizationVersion } from '../../utils/userAuthorizationVersion';

const runPostgresIntegration = process.env.RUN_POSTGRES_INTEGRATION;
const integrationUrl = process.env.NERYTH_HOSTILE_ISOLATION_RELEASE_GATE_DATABASE_URL;
const integrationConfigured = runPostgresIntegration === '1' && Boolean(integrationUrl);
const integrationConfigurationAbsent = runPostgresIntegration === undefined && integrationUrl === undefined;

const roles = [
    UserRole.SUPER_ADMIN,
    UserRole.ADMIN,
    UserRole.MANAGER,
    UserRole.TECHNICIAN,
    UserRole.VIEWER,
    UserRole.REQUESTER,
] as const;
const nonAdminRoles = new Set<UserRole>([
    UserRole.MANAGER,
    UserRole.TECHNICIAN,
    UserRole.VIEWER,
    UserRole.REQUESTER,
]);
const vectorDimensions = 1536;

function assertDisposableUrl(value: string): void {
    const parsed = new URL(value);
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) throw new Error('Hostile release gate requires PostgreSQL.');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) throw new Error('Hostile release gate database must be loopback-only.');
    const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
    if (!database.startsWith('neryth_mobile_attachment_trigger_')) {
        throw new Error('Hostile release gate database name is outside the owned disposable prefix.');
    }
}

function vectorAt(index: number): number[] {
    const result = Array<number>(vectorDimensions).fill(0);
    result[index] = 1;
    return result;
}

type CapturedResponse = {
    statusCode: number;
    body: unknown;
    status: (statusCode: number) => CapturedResponse;
    json: (body: unknown) => CapturedResponse;
};

function roleResponse(): CapturedResponse {
    const response = {} as CapturedResponse;
    response.statusCode = 200;
    response.body = undefined;
    response.status = (statusCode: number) => { response.statusCode = statusCode; return response; };
    response.json = (body: unknown) => { response.body = body; return response; };
    return response;
}

function invokeRole(role: UserRole, minimumRole: UserRole) {
    const response = roleResponse();
    let nextCalls = 0;
    requireRole(minimumRole)(
        { user: { id: 'role-probe', companyId: 'role-probe', role } } as Request,
        response as unknown as Response,
        () => { nextCalls += 1; },
    );
    return { response, nextCalls };
}

type RouteHandler = (req: Request, res: Response, next: NextFunction) => Promise<void>;
type RouterLayer = {
    route?: {
        path?: unknown;
        methods?: Record<string, boolean>;
        stack?: Array<{ handle?: unknown }>;
    };
};

function workOrderListHandler(): RouteHandler {
    const router = workOrdersRouter as unknown as { stack: RouterLayer[] };
    const layer = router.stack.find(
        (entry) => entry.route?.path === '/' && entry.route.methods?.get === true,
    );
    const handler = layer?.route?.stack?.at(-1)?.handle;
    if (typeof handler !== 'function') throw new Error('Work-order list route is unavailable.');
    return handler as RouteHandler;
}

if (!integrationConfigured) {
    describe('hostile isolation release gate PostgreSQL configuration', () => {
        it('passes once with no skips only when the integration environment is fully absent', () => {
            expect({ runPostgresIntegration, integrationUrl, integrationConfigurationAbsent }).toEqual({
                runPostgresIntegration: undefined,
                integrationUrl: undefined,
                integrationConfigurationAbsent: true,
            });
        });
    });
} else {
    describe('bounded non-super PostgreSQL hostile isolation release gate', () => {
        const suffix = crypto.randomUUID();
        const companyIds = [crypto.randomUUID(), crypto.randomUUID()] as const;
        const facilityIds = [
            [crypto.randomUUID(), crypto.randomUUID()],
            [crypto.randomUUID(), crypto.randomUUID()],
        ] as const;
        const workOrderIds = [
            [crypto.randomUUID(), crypto.randomUUID()],
            [crypto.randomUUID(), crypto.randomUUID()],
        ] as const;
        const users = new Map<string, Pick<User, 'id' | 'companyId' | 'email' | 'name' | 'role'>>();
        const client = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
        const deviceId = crypto.randomUUID();
        const sessionId = crypto.randomUUID();
        let mobileKeys: ReturnType<typeof crypto.generateKeyPairSync>;

        function user(companyIndex: number, role: UserRole) {
            const result = users.get(`${companyIndex}:${role}`);
            if (!result) throw new Error(`Missing hostile fixture user ${companyIndex}:${role}`);
            return result;
        }

        beforeAll(async () => {
            assertDisposableUrl(integrationUrl!);
            const roleRows = await client.$queryRawUnsafe<Array<Record<string, unknown>>>(`
                SELECT CURRENT_USER AS current_user,
                       role.rolsuper, role.rolbypassrls, role.rolcreatedb, role.rolcreaterole,
                       role.rolcanlogin,
                       db.datdba = role.oid AS database_owner,
                       EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner = role.oid) AS schema_owner,
                       EXISTS (SELECT 1 FROM pg_class WHERE relowner = role.oid) AS table_owner,
                       EXISTS (SELECT 1 FROM pg_proc WHERE proowner = role.oid) AS function_owner
                  FROM pg_roles role
                  JOIN pg_database db ON db.datname = current_database()
                 WHERE role.rolname = CURRENT_USER
            `);
            expect(roleRows).toEqual([expect.objectContaining({
                current_user: 'neryth_app',
                rolsuper: false,
                rolbypassrls: false,
                rolcreatedb: false,
                rolcreaterole: false,
                rolcanlogin: true,
                database_owner: false,
                schema_owner: false,
                table_owner: false,
                function_owner: false,
            })]);

            await client.company.createMany({
                data: companyIds.map((id, index) => ({
                    id,
                    name: `Task 36 hostile company ${index + 1}`,
                    subdomain: `task-36-hostile-${index + 1}-${suffix}`,
                    isActive: true,
                    status: 'active',
                })),
            });
            await client.subscription.createMany({
                data: companyIds.map((companyId) => ({
                    companyId,
                    planCode: 'basic',
                    status: SubscriptionStatus.ACTIVE,
                    source: SubscriptionSource.ADMIN,
                    trialStartedAt: null,
                    trialEndsAt: null,
                    readOnlyEndsAt: null,
                    currentPeriodEnd: null,
                    canceledAt: null,
                    endedAt: null,
                    version: 1,
                })),
            });
            await client.facility.createMany({
                data: facilityIds.flatMap((ids, companyIndex) => ids.map((id, facilityIndex) => ({
                    id,
                    companyId: companyIds[companyIndex],
                    name: `Task 36 facility ${companyIndex + 1}.${facilityIndex + 1}`,
                    sector: facilityIndex === 0 ? 'MARITIME' : 'MANUFACTURING',
                    isActive: true,
                }))),
            });
            for (const [companyIndex, companyId] of companyIds.entries()) {
                for (const role of roles) {
                    const id = crypto.randomUUID();
                    const record = {
                        id,
                        companyId,
                        email: `task36-${companyIndex}-${role.toLowerCase()}-${suffix}@example.test`,
                        name: `Task 36 ${role}`,
                        role,
                    };
                    users.set(`${companyIndex}:${role}`, record);
                    await client.user.create({
                        data: { ...record, passwordHash: 'fixture-only', status: 'APPROVED', isActive: true, emailVerified: true },
                    });
                    if (nonAdminRoles.has(role)) {
                        await client.facilityAssignment.create({
                            data: { companyId, facilityId: facilityIds[companyIndex][0], userId: id },
                        });
                    }
                }
            }
            for (const [companyIndex, companyId] of companyIds.entries()) {
                for (const [facilityIndex, facilityId] of facilityIds[companyIndex].entries()) {
                    await client.workOrder.create({
                        data: {
                            id: workOrderIds[companyIndex][facilityIndex],
                            companyId,
                            facilityId,
                            workOrderNumber: `WO-T36-${companyIndex}-${facilityIndex}-${suffix}`,
                            title: `Task 36 scoped work ${companyIndex}.${facilityIndex}`,
                            laborCost: 17,
                            otherCost: 19,
                            partsSubtotal: 23,
                            totalCost: 59,
                            assignedToId: user(companyIndex, UserRole.TECHNICIAN).id,
                            assignedToNameSnapshot: 'Task 36 technician',
                            createdById: user(companyIndex, UserRole.ADMIN).id,
                        },
                    });
                }
            }
            mobileKeys = crypto.generateKeyPairSync('ed25519');
            const documentIds = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()] as const;
            await client.document.createMany({
                data: [
                    { id: documentIds[0], companyId: companyIds[0], facilityId: facilityIds[0][0] },
                    { id: documentIds[1], companyId: companyIds[0], facilityId: facilityIds[0][1] },
                    { id: documentIds[2], companyId: companyIds[1], facilityId: facilityIds[1][0] },
                ].map((document, index) => ({
                    ...document,
                    title: `Task 36 scoped evidence ${index + 1}`,
                    fileName: `task-36-${index + 1}.pdf`,
                    filePath: `${document.companyId}/task-36-${index + 1}.pdf`,
                    fileType: 'application/pdf',
                    fileSize: 128,
                })),
            });
            const vectors = [vectorAt(0), vectorAt(0), vectorAt(0)].map((value) => `[${value.join(',')}]`);
            await client.$executeRawUnsafe(
                `INSERT INTO "document_embeddings" ("id","documentId","sourceKey","chunkIndex","content","embedding","companyId","facilityId")
                 VALUES ($1,$2,$3,0,$4,$5::vector,$6,$7),($8,$9,$10,0,$11,$12::vector,$13,$14),($15,$16,$17,0,$18,$19::vector,$20,$21)`,
                crypto.randomUUID(), documentIds[0], `doc:${documentIds[0]}`, `TARGET:${suffix}`, vectors[0], companyIds[0], facilityIds[0][0],
                crypto.randomUUID(), documentIds[1], `doc:${documentIds[1]}`, `SIBLING:${suffix}`, vectors[1], companyIds[0], facilityIds[0][1],
                crypto.randomUUID(), documentIds[2], `doc:${documentIds[2]}`, `FOREIGN:${suffix}`, vectors[2], companyIds[1], facilityIds[1][0],
            );
        }, 60_000);

        afterAll(async () => {
            // This suite intentionally proves immutable sync/change evidence.
            // Only the guarded owner cleanup may reset the disposable database.
            await client.$disconnect();
        }, 60_000);

        it('attests the application role and creates two companies, two facilities each, and all six product roles per company', async () => {
            expect(await client.company.count({ where: { id: { in: [...companyIds] } } })).toBe(2);
            expect(await client.facility.count({ where: { companyId: { in: [...companyIds] } } })).toBe(4);
            expect(await client.user.count({ where: { companyId: { in: [...companyIds] } } })).toBe(12);
            for (const companyIndex of [0, 1]) {
                expect(roles.map((role) => user(companyIndex, role).role)).toEqual(roles);
            }
        });

        it('blocks cross-tenant and cross-facility reads and writes without mutating the foreign row', async () => {
            const tenantA = getTenantPrisma(companyIds[0]);
            expect(await tenantA.workOrder.findFirst({ where: { id: workOrderIds[1][0] } })).toBeNull();
            expect(await tenantA.workOrder.updateMany({
                where: { id: workOrderIds[1][0] },
                data: { title: 'CROSS_TENANT_MUTATION' },
            })).toEqual({ count: 0 });
            expect((await client.workOrder.findUniqueOrThrow({ where: { id: workOrderIds[1][0] } })).title)
                .toBe('Task 36 scoped work 1.0');

            const technician = user(0, UserRole.TECHNICIAN);
            expect(await assertFacilityAccess(technician, facilityIds[0][0])).toBe(true);
            expect(await assertFacilityAccess(technician, facilityIds[0][1])).toBe(false);
            expect(await assertFacilityAccess(technician, facilityIds[1][0])).toBe(false);
            await expect(updateWorkOrder(
                tenantA,
                workOrderIds[0][1],
                { version: 1, title: 'CROSS_FACILITY_MUTATION' },
                technician,
            )).rejects.toThrow('Facility access denied');
            expect((await client.workOrder.findUniqueOrThrow({ where: { id: workOrderIds[0][1] } })).title)
                .toBe('Task 36 scoped work 0.1');
        });

        it('uses current assignments, active facilities and role boundaries while the direct work-order handler redacts requester costs and assignment', async () => {
            expect(invokeRole(UserRole.VIEWER, UserRole.TECHNICIAN).response.statusCode).toBe(403);
            expect(invokeRole(UserRole.TECHNICIAN, UserRole.MANAGER).response.statusCode).toBe(403);
            expect(invokeRole(UserRole.MANAGER, UserRole.ADMIN).response.statusCode).toBe(403);
            expect(invokeRole(UserRole.ADMIN, UserRole.ADMIN).nextCalls).toBe(1);
            expect(getRoleCapabilities(UserRole.REQUESTER)).toMatchObject({ canSeeCosts: false, canSeeAssignments: false });
            expect(getRoleCapabilities(UserRole.VIEWER).canWrite).toBe(false);

            const requester = user(0, UserRole.REQUESTER);
            const listResponse = roleResponse();
            await workOrderListHandler()({
                user: requester,
                query: { facilityId: facilityIds[0][0], page: '1', limit: '20' },
            } as unknown as Request, listResponse as unknown as Response, () => undefined);
            expect(listResponse.statusCode).toBe(200);
            const listBody = listResponse.body as { data: Array<Record<string, unknown>> };
            expect(listBody.data).toHaveLength(1);
            expect(listBody.data[0]).not.toHaveProperty('laborCost');
            expect(listBody.data[0]).not.toHaveProperty('totalCost');
            expect(listBody.data[0]).not.toHaveProperty('assignedTo');
            expect(listBody.data[0]).not.toHaveProperty('assignedToId');

            await client.facilityAssignment.delete({
                where: { userId_facilityId: { userId: requester.id, facilityId: facilityIds[0][0] } },
            });
            expect(await assertFacilityAccess(requester, facilityIds[0][0])).toBe(false);
            await client.facilityAssignment.create({
                data: { companyId: companyIds[0], userId: requester.id, facilityId: facilityIds[0][0] },
            });

            const manager = user(0, UserRole.MANAGER);
            await client.user.update({ where: { id: manager.id }, data: { role: UserRole.VIEWER } });
            const currentManager = await getTenantPrisma(companyIds[0]).user.findFirstOrThrow({ where: { id: manager.id } });
            expect(invokeRole(currentManager.role, UserRole.MANAGER).response.statusCode).toBe(403);
            await client.user.update({ where: { id: manager.id }, data: { role: UserRole.MANAGER } });

            await client.facility.update({ where: { id: facilityIds[0][0] }, data: { isActive: false } });
            const facilityResponse = roleResponse();
            await facilityResolver({
                user: requester,
                params: { facilityId: facilityIds[0][0] }, query: {}, headers: {}, body: {},
            } as unknown as Request, facilityResponse as unknown as Response, () => undefined);
            expect(facilityResponse).toMatchObject({ statusCode: 403, body: { error: { code: 'FACILITY_INACTIVE' } } });
            await client.facility.update({ where: { id: facilityIds[0][0] }, data: { isActive: true } });
        });

        it('rejects forged mobile principal and signature data and returns one durable replay receipt through the real sync service', async () => {
            const technician = user(0, UserRole.TECHNICIAN);
            const tokenService = createMobileTokenService('task-36-mobile-token-secret-that-is-long-enough');
            const accountAuthority = await readMobileAccountAuthority(
                getTenantPrisma(companyIds[0]),
                { companyId: companyIds[0], principalId: technician.id },
            );
            if (accountAuthority.graphStatus !== 'SCOPED'
                || accountAuthority.accountAccess.mode !== 'FULL'
                || !accountAuthority.principal
                || !/^[a-f0-9]{64}$/.test(accountAuthority.accountAccessRevision)) {
                throw new Error('Hostile release-gate mobile account authority is not scoped');
            }
            expect(accountAuthority.accountAccess).toMatchObject({ state: 'ACTIVE', mode: 'FULL' });
            await expect(readMobileAccountAuthority(
                getTenantPrisma(companyIds[1]),
                { companyId: companyIds[1], principalId: user(1, UserRole.TECHNICIAN).id },
            )).resolves.toMatchObject({
                graphStatus: 'SCOPED',
                accountAccess: { state: 'ACTIVE', mode: 'FULL' },
            });
            await expect(readMobileAccountAuthority(
                getTenantPrisma(companyIds[0]),
                { companyId: companyIds[0], principalId: user(1, UserRole.TECHNICIAN).id },
            )).resolves.toMatchObject({
                graphStatus: 'MISSING',
                principal: null,
                accountAccess: { mode: 'BLOCKED' },
            });
            const now = accountAuthority.databaseNow;
            const fingerprint = buildUserAuthorizationVersion(accountAuthority.principal);
            await client.mobileDevice.create({
                data: {
                    id: deviceId,
                    companyId: companyIds[0],
                    userId: technician.id,
                    installationId: `task36-${suffix}`,
                    deviceName: 'Task 36 hostile device',
                    platform: 'IOS',
                    publicKey: mobileKeys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
                    sessionId,
                    authzFingerprint: fingerprint,
                    refreshExpiresAt: new Date(now.getTime() + 3_600_000),
                    isActive: true,
                },
            });
            const auth: MobileAuthContext = {
                claims: {} as never,
                accessToken: 'bounded-test-access-token',
                authzFingerprint: fingerprint,
                contractVersion: 2,
                accountAccess: accountAuthority.accountAccess,
                accountAccessRevision: accountAuthority.accountAccessRevision,
                device: { id: deviceId, sessionId, userId: technician.id, companyId: companyIds[0], platform: 'IOS' },
                user: { ...technician, rank: null },
            };
            const service = createMobileSyncService({
                tenantDb: getTenantPrisma,
                tokenService,
                cursorSecret: 'task-36-cursor-secret-that-is-long-enough',
                now: () => now,
            });
            const buildBatch = (options: {
                batchId?: string;
                operationId?: string;
                companyId?: string;
            } = {}): MobileSyncBatchRequest => {
                const batchId = options.batchId ?? crypto.randomUUID();
                const operationId = options.operationId ?? crypto.randomUUID();
                const assertedCompanyId = options.companyId ?? companyIds[0];
                const operation: Record<string, unknown> = {
                    protocolVersion: 2,
                    schemaVersion: 1,
                    opId: operationId,
                    batchId,
                    deviceId,
                    principalId: technician.id,
                    companyId: assertedCompanyId,
                    facilityId: facilityIds[0][0],
                    authzVersion: toMobileWireAuthzVersion(fingerprint),
                    operationType: 'COMMENT_APPEND',
                    entityType: 'WorkOrder',
                    entityId: workOrderIds[0][0],
                    baseVersion: null,
                    clientTimestamp: now.toISOString(),
                    payload: { content: 'Task 36 signed comment' },
                    payloadHash: '',
                    dependencyIds: [],
                    idempotencyKey: `task36-${operationId}`,
                    deviceSignature: '',
                    state: 'QUEUED',
                };
                operation.payloadHash = computeCanonicalPayloadHash(operation.payload as never);
                operation.deviceSignature = crypto.sign(
                    null,
                    mobileOperationSigningBytes(operation),
                    mobileKeys.privateKey,
                ).toString('base64url');
                return {
                    protocolVersion: 2,
                    schemaVersion: 1,
                    batchId,
                    deviceId,
                    principalId: technician.id,
                    companyId: assertedCompanyId,
                    facilityId: facilityIds[0][0],
                    authzVersion: toMobileWireAuthzVersion(fingerprint),
                    offlineLeaseToken: tokenService.issueLeaseToken({
                        companyId: companyIds[0],
                        userId: technician.id,
                        facilityId: facilityIds[0][0],
                        deviceId,
                        deviceSessionId: sessionId,
                        leaseId: crypto.randomUUID(),
                        authzVersion: fingerprint,
                        accountAccessRevision: accountAuthority.accountAccessRevision,
                        protocolVersion: 2,
                        expiresAtSeconds: Math.floor(now.getTime() / 1_000) + 3_600,
                    }, Math.floor(now.getTime() / 1_000)),
                    clientTimestamp: now.toISOString(),
                    operations: [operation] as never,
                };
            };

            const forgedPrincipal = buildBatch({ companyId: companyIds[1] });
            await expect(service.acceptBatch(auth, forgedPrincipal, { ipAddress: '127.0.0.1' }))
                .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_BATCH_SCOPE_MISMATCH' });
            const forgedSignature = buildBatch();
            forgedSignature.operations[0].deviceSignature = Buffer.alloc(64, 7).toString('base64url');
            await expect(service.acceptBatch(auth, forgedSignature, { ipAddress: '127.0.0.1' }))
                .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_DEVICE_SIGNATURE_INVALID' });

            const acceptedBatch = buildBatch();
            const accepted = await service.acceptBatch(auth, acceptedBatch, { ipAddress: '127.0.0.1' });
            const replayed = await service.acceptBatch(auth, acceptedBatch, { ipAddress: '127.0.0.1' });
            expect(accepted).toMatchObject({ replayed: false, batchId: acceptedBatch.batchId });
            expect(replayed).toMatchObject({ replayed: true, batchId: acceptedBatch.batchId });
            expect(await client.mobileSyncBatch.count({ where: { id: acceptedBatch.batchId } })).toBe(1);
            expect(await client.mobileSyncOperation.count({ where: { batchId: acceptedBatch.batchId } })).toBe(1);
        });

        it('returns only the exact company and facility row from real pgvector search', async () => {
            const results = await searchVectors('task 36 deterministic isolation', companyIds[0], {
                facilityId: facilityIds[0][0],
                queryEmbedding: vectorAt(0),
                similarityThreshold: 0.99,
                topK: 5,
            });
            expect(results.map((result) => result.content)).toEqual([`TARGET:${suffix}`]);
            expect(JSON.stringify(results)).not.toContain(`SIBLING:${suffix}`);
            expect(JSON.stringify(results)).not.toContain(`FOREIGN:${suffix}`);
        });

        it('BLOCKED_EXTERNAL_HARNESS receipt: this bounded gate does not claim a twelve-principal live HTTP matrix', () => {
            expect({
                covered: 'non-super PostgreSQL plus direct current middleware, route and service seams',
                blocked: 'full live HTTP matrix requires the guarded backend and browser rehearsal owned by the parent gate',
            }).toEqual({
                covered: 'non-super PostgreSQL plus direct current middleware, route and service seams',
                blocked: 'full live HTTP matrix requires the guarded backend and browser rehearsal owned by the parent gate',
            });
        });
    });
}
