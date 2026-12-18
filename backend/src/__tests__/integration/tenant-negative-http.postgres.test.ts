/**
 * Cross-tenant NEGATIVE suite, HTTP level. Boots the real `app` exported by index.ts
 * (real middleware chain, real routers, real tenant Prisma extension, real Postgres) with
 * only process-level side effects stubbed, then drives it as two synthetic tenants.
 *
 * Run (disposable loopback database only):
 *   RUN_POSTGRES_INTEGRATION=1 NERYTH_TENANT_NEGATIVE_DATABASE_URL=$DATABASE_URL \
 *   DATABASE_URL=... JWT_SECRET=... npx vitest run src/__tests__/integration/tenant-negative-http.postgres.test.ts
 */
import type { AddressInfo } from 'net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
    process.env.APP_DOMAIN = 'neryth.test';
    delete process.env.CUTOVER_WRITE_MODE;
    delete process.env.ALLOWED_ORIGINS;
    // Without it every /admin request answers 503 "not configured", which would make the platform-plane checks vacuous.
    process.env.ADMIN_JWT_SECRET = 'tn-admin-jwt-secret-0123456789abcdef0123456789';
});

const stubs = vi.hoisted(() => ({
    fakeHttpServer: { listen: () => undefined, on: () => undefined, close: () => undefined },
}));

// index.ts creates its own HTTP server and listens at import; only that server is replaced.
vi.mock('http', async (importOriginal) => {
    const actual = await importOriginal<typeof import('http')>();
    return { ...actual, default: { ...actual, createServer: () => stubs.fakeHttpServer }, createServer: () => stubs.fakeHttpServer };
});
vi.mock('../../services/jobQueue', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), initJobQueue: async () => undefined, stopJobQueue: async () => undefined,
}));
vi.mock('../../workers', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), initializeWorkers: async () => undefined, gracefulShutdown: async () => undefined,
}));
vi.mock('../../queues', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), checkRedisAvailability: async () => false, closeQueues: async () => undefined,
}));
// No Redis in the test environment: the revocation store is "empty", not "unavailable".
vi.mock('../../services/cacheInvalidator', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    initCacheInvalidator: async () => undefined, closeCacheInvalidator: async () => undefined,
    redisIsRevokedToken: async () => false, redisIsRevokedTokenStrict: async () => false,
    redisFindRevokedTokens: async () => new Set<string>(),
}));
vi.mock('../../socket/socketServer', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), initSocketServer: () => undefined,
}));
vi.mock('../../workers/mobileSyncWorker', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    startMobileSyncRecoveryRuntime: () => undefined, stopMobileSyncRecoveryRuntime: async () => undefined,
}));
vi.mock('../../services/usageMeteringService', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), startUsageMeteringFlush: () => undefined,
}));
// Synthetic addresses use domains that do not exist; keep this suite off the network.
vi.mock('../../utils/emailDeliverability', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../utils/emailDeliverability')>()),
    checkEmailDeliverability: vi.fn(async () => ({ ok: true as const })),
}));
vi.mock('../../utils/notifications', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), checkMaintenanceNotifications: async () => undefined,
}));
vi.mock('../../utils/workOrderScheduler', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), generatePlannedWorkOrders: async () => undefined,
}));

import { tenantNegativeConfigured } from './tenantNegativeGate';
import { bindPrisma, prisma } from './tenantNegativeDb';
import { addUser, addWorkOrder, makeClient, mintToken, seedTenant, uuid, type SeededTenant } from './tenantNegativeHarness';
import { resources, type Req, type Resource, type Verb } from './tenantNegativeResources';

if (!tenantNegativeConfigured) {
    describe('tenant negative HTTP suite configuration', () => {
        it('is skipped unless RUN_POSTGRES_INTEGRATION=1 and NERYTH_TENANT_NEGATIVE_DATABASE_URL are set', () => {
            expect(tenantNegativeConfigured).toBe(false);
        });
    });
} else {
    describe('cross-tenant negative suite (HTTP, real DB)', () => {
        const runId = uuid().slice(0, 8);
        let A: SeededTenant;
        let B: SeededTenant;
        let call: ReturnType<typeof makeClient>;
        let closeServer: () => Promise<void>;
        // Tokens are minted per request: many mutations (facility create, assignment changes)
        // legitimately bump the actor's authorization version and invalidate older tokens.
        const tenantOf = (who: 'A' | 'B') => (who === 'A' ? A : B);
        const as = async (who: 'A' | 'B', role: string, method: string, path: string, body?: unknown, headers?: Record<string, string>) => {
            const t = tenantOf(who);
            return call(await mintToken(t.companyId, t.users[role as keyof SeededTenant['users']]), method, path, body, headers);
        };

        beforeAll(async () => {
            // Lazy: an unconfigured run (no JWT_SECRET/DATABASE_URL) must never import the app.
            bindPrisma((await import('../../config/database')).prisma);
            const { default: app } = await import('../../index');
            const server = app.listen(0, '127.0.0.1');
            await new Promise<void>((resolve) => server.once('listening', () => resolve()));
            call = makeClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
            closeServer = () => new Promise<void>((resolve) => server.close(() => resolve()));
            A = await seedTenant('A', runId);
            B = await seedTenant('B', runId);
        }, 120_000);

        afterAll(async () => { await closeServer?.(); await prisma.$disconnect(); });

        const is2xx = (status: number) => status >= 200 && status < 300;
        // Positive control: a refusal only proves something if the owner's identical request works.
        const ownerOk = (res: { status: number; text: string }, req: Req, r?: Resource) => {
            if (r?.ownerControl === 'authorized') {
                expect([401, 403, 404], `owner ${req.method} ${req.path} -> ${res.status}`).not.toContain(res.status);
                return;
            }
            expect(is2xx(res.status), `owner control ${req.method} ${req.path} -> ${res.status} ${res.text.slice(0, 300)}`).toBe(true);
        };
        const DENIED = [400, 403, 404, 409, 422];
        const send = (who: 'A' | 'B', role: string, req: Req) => as(who, role, req.method, req.path, req.body, req.headers);
        // Marker check on every refusal. Ids are only asserted absent from LISTS: an error body
        // may legitimately echo the id the attacker itself sent.
        const noLeak = (text: string, ids?: Record<string, string>) => {
            expect(text).not.toContain(A.marker);
            for (const value of Object.values(ids ?? {})) expect(text).not.toContain(value);
        };

        describe('TEN-01: facilityTypeId must belong to the caller tenant', () => {
            it('POST /facilities with another tenant facilityTypeId is refused and creates nothing', async () => {
                const foreignType = uuid();
                await prisma.facilityType.create({ data: { id: foreignType, companyId: A.companyId, name: `${A.marker} ft ${foreignType.slice(0, 6)}` } });
                const name = `${B.marker} should-not-exist ${foreignType.slice(0, 6)}`;
                const res = await as('B', 'ADMIN', 'POST', '/api/v1/facilities', { name, facilityTypeId: foreignType, sector: 'MARITIME' });
                expect(res.status).toBe(400);
                expect(res.text).not.toContain(A.marker);
                expect(await prisma.facility.count({ where: { name } })).toBe(0);
            });

            it('PUT /facilities/:id with another tenant facilityTypeId is refused and leaves the facility untouched', async () => {
                const foreignType = uuid();
                await prisma.facilityType.create({ data: { id: foreignType, companyId: A.companyId, name: `${A.marker} ft ${foreignType.slice(0, 6)}` } });
                const res = await as('B', 'ADMIN', 'PUT', `/api/v1/facilities/${B.f1}`, { facilityTypeId: foreignType });
                expect(res.status).toBe(400);
                expect(res.text).not.toContain(A.marker);
                expect((await prisma.facility.findUnique({ where: { id: B.f1 } }))?.facilityTypeId).toBeNull();
            });

            it('an own-tenant facilityTypeId is still accepted on create and update', async () => {
                const ownType = uuid();
                await prisma.facilityType.create({ data: { id: ownType, companyId: B.companyId, name: `${B.marker} ft ${ownType.slice(0, 6)}` } });
                const name = `${B.marker} typed ${ownType.slice(0, 6)}`;
                const created = await as('B', 'ADMIN', 'POST', '/api/v1/facilities', { name, facilityTypeId: ownType, sector: 'MARITIME' });
                expect(created.status).toBe(201);
                expect(created.body?.data.facilityTypeId).toBe(ownType);
                const updated = await as('B', 'ADMIN', 'PUT', `/api/v1/facilities/${created.body?.data.id}`, { facilityTypeId: ownType, name: `${name} v2` });
                expect(updated.status).toBe(200);
                expect(updated.body?.data.facilityTypeId).toBe(ownType);
            });
        });

        describe('RBAC-03: facility revocation also revokes reads of work orders assigned to the user', () => {
            const asUser = async (t: SeededTenant, userId: string, path: string) =>
                call(await mintToken(t.companyId, userId), 'GET', path);

            it.each(['TECHNICIAN', 'VIEWER'] as const)('%s unassigned from the facility loses list, detail and search of a WO still assigned to them', async (role) => {
                const kept = await addUser(A, role, [A.f1]);
                const revoked = await addUser(A, role, [A.f1]);
                const word = `rbac03${role.toLowerCase()}${uuid().slice(0, 6)}`;
                const woKept = await addWorkOrder(A, A.f1, { assignedToId: kept, title: `${A.marker} ${word} kept` });
                const woRevoked = await addWorkOrder(A, A.f1, { assignedToId: revoked, title: `${A.marker} ${word} revoked` });

                // Control: while assigned to F1 both users read their own WO through all three surfaces.
                for (const [userId, wo] of [[kept, woKept], [revoked, woRevoked]] as const) {
                    expect((await asUser(A, userId, `/api/v1/work-orders/${wo.id}`)).status).toBe(200);
                    expect((await asUser(A, userId, '/api/v1/work-orders?limit=100')).text).toContain(wo.id);
                    expect((await asUser(A, userId, `/api/v1/search?q=${word}`)).text).toContain(wo.id);
                }

                // Admin removes `revoked` from F1; the work order stays assigned to them.
                await prisma.facilityAssignment.deleteMany({ where: { userId: revoked, facilityId: A.f1 } });
                expect((await prisma.workOrder.findUnique({ where: { id: woRevoked.id } }))?.assignedToId).toBe(revoked);

                const detail = await asUser(A, revoked, `/api/v1/work-orders/${woRevoked.id}`);
                expect(detail.status).toBe(403);
                expect(detail.text).not.toContain(woRevoked.title);
                const list = await asUser(A, revoked, '/api/v1/work-orders?limit=100');
                expect(list.text).not.toContain(woRevoked.id);
                expect(list.text).not.toContain(woRevoked.title);
                const search = await asUser(A, revoked, `/api/v1/search?q=${word}`);
                expect(search.text).not.toContain(woRevoked.id);

                // A technician that is still assigned to the facility is unaffected.
                expect((await asUser(A, kept, `/api/v1/work-orders/${woKept.id}`)).status).toBe(200);
                expect((await asUser(A, kept, '/api/v1/work-orders?limit=100')).text).toContain(woKept.id);
                expect((await asUser(A, kept, `/api/v1/search?q=${word}`)).text).toContain(woKept.id);
            });
        });

        describe('REV-S-05: assignment-only and inactive-facility work orders stay consistent across list, detail and search', () => {
            const asUser = async (t: SeededTenant, userId: string, path: string) =>
                call(await mintToken(t.companyId, userId), 'GET', path);

            it.each(['TECHNICIAN', 'VIEWER'] as const)('%s keeps a work order without a facility that is assigned to them (and nobody else sees it)', async (role) => {
                const assignee = await addUser(A, role, [A.f1]);
                const other = await addUser(A, role, [A.f1]);
                const word = `revs05null${role.toLowerCase()}${uuid().slice(0, 6)}`;
                const id = uuid();
                const title = `${A.marker} ${word} orphan`;
                await prisma.workOrder.create({
                    data: {
                        id, companyId: A.companyId, facilityId: null, workOrderNumber: `WO-${id.slice(0, 12)}`, title,
                        assignedToId: assignee, createdById: A.users.ADMIN,
                    },
                });

                expect((await asUser(A, assignee, `/api/v1/work-orders/${id}`)).status).toBe(200);
                expect((await asUser(A, assignee, '/api/v1/work-orders?limit=100')).text).toContain(id);
                expect((await asUser(A, assignee, `/api/v1/search?q=${word}`)).text).toContain(id);

                // Control: an unrelated user of the same tenant and facility gets nothing.
                const detail = await asUser(A, other, `/api/v1/work-orders/${id}`);
                expect(detail.status).toBe(403);
                expect(detail.text).not.toContain(title);
                expect((await asUser(A, other, '/api/v1/work-orders?limit=100')).text).not.toContain(id);
                expect((await asUser(A, other, `/api/v1/search?q=${word}`)).text).not.toContain(id);
            });

            it.each(['TECHNICIAN', 'VIEWER'] as const)('%s: list, detail and search agree for a work order in a deactivated facility', async (role) => {
                const facilityId = uuid();
                await prisma.facility.create({ data: { id: facilityId, companyId: A.companyId, name: `${A.marker} fac ${facilityId.slice(0, 6)}`, sector: 'MARITIME', isActive: true } });
                const user = await addUser(A, role, [facilityId]);
                const word = `revs05off${role.toLowerCase()}${uuid().slice(0, 6)}`;
                const wo = await addWorkOrder(A, facilityId, { assignedToId: user, title: `${A.marker} ${word} offline` });

                // Control: while the facility is active all three surfaces show it.
                expect((await asUser(A, user, `/api/v1/work-orders/${wo.id}`)).status).toBe(200);
                expect((await asUser(A, user, '/api/v1/work-orders?limit=100')).text).toContain(wo.id);
                expect((await asUser(A, user, `/api/v1/search?q=${word}`)).text).toContain(wo.id);

                await prisma.facility.update({ where: { id: facilityId }, data: { isActive: false } });

                expect((await asUser(A, user, `/api/v1/work-orders/${wo.id}`)).status).toBe(403);
                expect((await asUser(A, user, '/api/v1/work-orders?limit=100')).text).not.toContain(wo.id);
                expect((await asUser(A, user, `/api/v1/search?q=${word}`)).text).not.toContain(wo.id);
            });
        });

        describe('TEN-07: client-supplied work-order id', () => {
            const create = (who: 'A' | 'B', body: Record<string, unknown>) =>
                as(who, 'ADMIN', 'POST', '/api/v1/work-orders', { title: 'ten07', facilityId: tenantOf(who).f1, ...body });

            it('rejects a non-UUID id with 400 and creates nothing', async () => {
                const title = `${B.marker} ten07 bad id ${uuid().slice(0, 6)}`;
                for (const id of ['not-a-uuid', '../../etc', 12345, { not: 'x' }, '']) {
                    const res = await create('B', { id, title });
                    expect(res.status, JSON.stringify(id)).toBe(400);
                }
                expect(await prisma.workOrder.count({ where: { title } })).toBe(0);
            });

            it('still accepts a valid client UUID (idempotent command boundary)', async () => {
                const id = uuid();
                const res = await create('B', { id });
                expect(res.status).toBe(201);
                expect(res.body?.data.id).toBe(id);
            });

            it('an id owned by another tenant answers exactly like an id owned by the caller, and is never overwritten', async () => {
                const victim = await addWorkOrder(A, A.f1);
                const before = await prisma.workOrder.findUnique({ where: { id: victim.id } });
                const foreign = await create('B', { id: victim.id, title: `${B.marker} takeover` });
                const own = await create('A', { id: victim.id, title: `${A.marker} duplicate` });
                expect(foreign.status).toBe(409);
                expect(own.status).toBe(409);
                expect(foreign.body).toEqual(own.body);
                expect(foreign.text).not.toContain(A.marker);
                expect(JSON.parse(JSON.stringify(await prisma.workOrder.findUnique({ where: { id: victim.id } })))).toEqual(JSON.parse(JSON.stringify(before)));
            });
        });

        describe.each(resources.map((r) => [r.name, r] as [string, Resource]))('%s', (_name, r) => {
            const role = r.as ?? 'ADMIN';

            if (r.read) {
                it('read-by-id: owner 2xx; foreign tenant ADMIN gets 403/404 with no data', async () => {
                    const ids = await r.seed(A);
                    ownerOk(await send('A', role, r.read!(ids, A)), r.read!(ids, A), r);
                    // The attacker credentials are valid: B reads B's own row through the same route.
                    const mine = await r.seed(B);
                    ownerOk(await send('B', role, r.read!(mine, B)), r.read!(mine, B), r);
                    const attack = await send('B', role, r.read!(ids, B));
                    expect([403, 404]).toContain(attack.status);
                    noLeak(attack.text);
                });
            }
            if (r.list) {
                it('list: owner sees the row; foreign tenant list never contains it', async () => {
                    const ids = await r.seed(A);
                    const own = await send('A', role, r.list!(ids, A));
                    ownerOk(own, r.list!(ids, A));
                    expect(own.text).toContain(ids.id);
                    const attack = await send('B', role, r.list!(ids, B));
                    // A list nested under a foreign parent is refused (403/404); a flat list is simply scoped (2xx).
                    expect([403, 404].includes(attack.status) || is2xx(attack.status)).toBe(true);
                    noLeak(attack.text, ids);
                });
            }
            if (r.update) {
                it('update: owner 2xx; foreign tenant refused and DB unchanged', async () => {
                    const victim = await r.seed(A);
                    const control = await r.seed(A);
                    const before = await r.fingerprint(victim);
                    const attack = await send('B', role, r.update!(victim, B));
                    expect(DENIED).toContain(attack.status);
                    noLeak(attack.text);
                    expect(await r.fingerprint(victim)).toEqual(before);
                    ownerOk(await send('A', role, r.update!(control, A)), r.update!(control, A), r);
                    if (r.selfControl !== false) {
                        const mine = await r.seed(B);
                        ownerOk(await send('B', role, r.update!(mine, B)), r.update!(mine, B));
                    }
                });
            }
            if (r.remove) {
                it('delete: owner 2xx; foreign tenant refused and row intact', async () => {
                    const victim = await r.seed(A);
                    const control = await r.seed(A);
                    const before = await r.fingerprint(victim);
                    const attack = await send('B', role, r.remove!(victim, B));
                    expect(DENIED).toContain(attack.status);
                    noLeak(attack.text);
                    expect(await r.fingerprint(victim)).toEqual(before);
                    ownerOk(await send('A', role, r.remove!(control, A)), r.remove!(control, A), r);
                    const mine = await r.seed(B);
                    ownerOk(await send('B', role, r.remove!(mine, B)), r.remove!(mine, B));
                });
            }
            if (r.child) {
                it('child-create under a foreign parent id: owner 2xx; foreign tenant refused and nothing created', async () => {
                    const victim = await r.seed(A);
                    const before = await r.child!.count(victim);
                    const attack = await send('B', role, r.child!.req(victim, B));
                    expect(DENIED).toContain(attack.status);
                    noLeak(attack.text);
                    expect(await r.child!.count(victim)).toBe(before);
                    const own = await send('A', role, r.child!.req(victim, A));
                    ownerOk(own, r.child!.req(victim, A));
                    expect(await r.child!.count(victim)).toBe(before + 1);
                    const mine = await r.seed(B);
                    ownerOk(await send('B', role, r.child!.req(mine, B)), r.child!.req(mine, B));
                });
            }
        });
        // Same tenant, different facility: a MANAGER assigned to F1 only must be able to use a row in F1
        // (positive control) and be refused the identical request against a row in F2.
        describe.each(resources.filter((r) => r.facilityScoped).map((r) => [r.name, r] as [string, Resource]))('facility isolation (same tenant): %s', (_name, r) => {
            const build = (verb: Verb, ids: Record<string, string>): Req => {
                const req = verb === 'child' ? r.child!.req(ids, A) : r[verb]!(ids, A);
                return req;
            };
            // A reproduced leak runs as `it.fails`: green while the bug exists, red the moment it is fixed (then drop knownLeak).
            const run = r.knownLeak ? it.fails.each(r.facilityScoped ?? []) : it.each(r.facilityScoped ?? []);
            run('%s: MANAGER(F1) succeeds on F1 row, is refused on F2 row', async (verb: Verb) => {
                const own = await r.seed(A, A.f1);
                const other = await r.seed(A, A.f2);
                const before = await r.fingerprint(other);
                const ok = await send('A', 'MANAGER', build(verb, own));
                if (r.ownerControl === 'authorized') {
                    expect([401, 403, 404], `MANAGER control ${verb} -> ${ok.status}`).not.toContain(ok.status);
                } else {
                    expect(is2xx(ok.status), `MANAGER control ${verb} ${build(verb, own).path} -> ${ok.status} ${ok.text.slice(0, 300)}`).toBe(true);
                }
                const childBefore = verb === 'child' ? await r.child!.count(other) : 0;
                const denied = await send('A', 'MANAGER', build(verb, other));
                if (verb === 'list') {
                    expect(is2xx(denied.status) || [403, 404].includes(denied.status)).toBe(true);
                    expect(denied.text).not.toContain(other.id);
                    expect(ok.text).toContain(own.id);
                } else {
                    expect(DENIED).toContain(denied.status);
                    // Quoted, so WORK_ORDER_EXECUTION_FORBIDDEN cannot satisfy WORK_ORDER_FORBIDDEN.
                    if (r.facilityDeniedCode) expect(denied.text).toContain(`"code":"${r.facilityDeniedCode}"`);
                }
                expect(await r.fingerprint(other)).toEqual(before);
                if (verb === 'child') expect(await r.child!.count(other)).toBe(childBefore);
            });
        });


        describe('platform plane: tenant tokens never reach /admin', () => {
            const adminPaths: Array<[string, string, unknown?]> = [
                ['GET', '/api/v1/admin/tenants'],
                ['GET', '/api/admin/tenants'],
                ['GET', '/api/v1/admin/tenants/__B__'],
                ['POST', '/api/v1/admin/tenants', { name: 'tn-planted', subdomain: 'tn-planted' }],
                ['PATCH', '/api/v1/admin/tenants/__A__', { name: 'tn-hijacked' }],
                ['POST', '/api/v1/admin/tenants/__A__/suspend', {}],
                ['GET', '/api/v1/admin/tenants/__A__/users'],
                ['GET', '/api/v1/admin/god/dashboard'],
                ['GET', '/api/v1/admin/god/company/__A__/users'],
                ['GET', '/api/v1/admin/analytics/overview'],
                ['GET', '/api/v1/admin/usage/overview'],
                ['GET', '/api/v1/admin/support'],
                ['GET', '/api/v1/admin/activity'],
                ['GET', '/api/health/detailed'],
            ];
            it.each(['ADMIN', 'SUPER_ADMIN'] as const)('a tenant %s token is rejected (401/403) on every platform-admin endpoint and nothing changes', async (role) => {
                const userId = role === 'ADMIN' ? B.users.ADMIN : await addUser(B, 'SUPER_ADMIN', []);
                const token = await mintToken(B.companyId, userId);
                const before = await prisma.company.findMany({ where: { id: { in: [A.companyId, B.companyId] } }, orderBy: { id: 'asc' } });
                for (const [method, rawPath, body] of adminPaths) {
                    const path = rawPath.replace('__A__', A.companyId).replace('__B__', B.companyId);
                    const res = await call(token, method, path, body);
                    expect([401, 403], `${method} ${path} -> ${res.status} ${res.text.slice(0, 120)}`).toContain(res.status);
                    expect(res.text).not.toContain(A.marker);
                }
                const after = await prisma.company.findMany({ where: { id: { in: [A.companyId, B.companyId] } }, orderBy: { id: 'asc' } });
                expect(JSON.parse(JSON.stringify(after))).toEqual(JSON.parse(JSON.stringify(before)));
                expect(await prisma.company.count({ where: { subdomain: 'tn-planted' } })).toBe(0);
            });
        });

        describe('mass assignment: a body companyId never moves a row into another tenant', () => {
            it('facility create/update and work-order create ignore companyId from the body', async () => {
                const name = `${B.marker} mass ${uuid().slice(0, 6)}`;
                const created = await as('B', 'ADMIN', 'POST', '/api/v1/facilities', { name, sector: 'MARITIME', companyId: A.companyId });
                expect(created.status).toBe(201);
                expect((await prisma.facility.findUnique({ where: { id: created.body!.data.id } }))?.companyId).toBe(B.companyId);

                const renamed = await as('B', 'ADMIN', 'PUT', `/api/v1/facilities/${B.f2}`, { name: `${name} v2`, companyId: A.companyId });
                expect(renamed.status).toBe(200);
                expect((await prisma.facility.findUnique({ where: { id: B.f2 } }))?.companyId).toBe(B.companyId);

                const title = `${B.marker} mass wo ${uuid().slice(0, 6)}`;
                const wo = await as('B', 'ADMIN', 'POST', '/api/v1/work-orders', { title, facilityId: B.f1, companyId: A.companyId });
                expect(wo.status).toBe(201);
                const row = await prisma.workOrder.findFirst({ where: { title } });
                expect(row?.companyId).toBe(B.companyId);
                expect(await prisma.workOrder.count({ where: { title, companyId: A.companyId } })).toBe(0);
            });
        });

        describe('foreign parents referenced from a tenant-B write are refused', () => {
            it('work-order create/update with facility, system, part or assignee of tenant A', async () => {
                const aSys = await prisma.system.create({ data: { id: uuid(), companyId: A.companyId, facilityId: A.f1, name: `${A.marker} refsys` } });
                const aPart = await prisma.part.create({ data: { id: uuid(), companyId: A.companyId, systemId: aSys.id, name: `${A.marker} refpart` } });
                const foreign: Array<Record<string, string>> = [
                    { facilityId: A.f1 },
                    { facilityId: B.f1, systemId: aSys.id },
                    { facilityId: B.f1, partId: aPart.id },
                    { facilityId: B.f1, assignedToId: A.users.TECHNICIAN },
                ];
                for (const refs of foreign) {
                    const title = `${B.marker} foreign-ref ${uuid().slice(0, 8)}`;
                    const res = await as('B', 'ADMIN', 'POST', '/api/v1/work-orders', { title, ...refs });
                    expect(DENIED, `POST ${JSON.stringify(refs)} -> ${res.status} ${res.text.slice(0, 160)}`).toContain(res.status);
                    expect(await prisma.workOrder.count({ where: { title } })).toBe(0);
                    expect(res.text).not.toContain(A.marker);
                }
                const own = await addWorkOrder(B, B.f1);
                const before = JSON.stringify(await prisma.workOrder.findUnique({ where: { id: own.id } }));
                for (const refs of [{ facilityId: A.f1 }, { systemId: aSys.id }, { partId: aPart.id }, { assignedToId: A.users.TECHNICIAN }]) {
                    const res = await as('B', 'ADMIN', 'PUT', `/api/v1/work-orders/${own.id}`, { ...refs, version: 1 });
                    expect(DENIED, `PUT ${JSON.stringify(refs)} -> ${res.status} ${res.text.slice(0, 160)}`).toContain(res.status);
                    expect(JSON.stringify(await prisma.workOrder.findUnique({ where: { id: own.id } }))).toBe(before);
                }
            });

            it('certificate and survey cannot be re-parented onto a facility of tenant A', async () => {
                const cert = uuid();
                await prisma.certificate.create({ data: { id: cert, companyId: B.companyId, facilityId: B.f1, name: `${B.marker} cert`, issuedBy: 'tn', issuedDate: new Date('2026-01-01'), expiryDate: new Date('2027-01-01') } });
                const survey = uuid();
                await prisma.survey.create({ data: { id: survey, companyId: B.companyId, facilityId: B.f1, surveyType: 'ANNUAL', classSociety: 'DNV', dueDate: new Date('2027-03-01') } });
                for (const [path, table] of [[`/api/v1/certificates/${cert}`, 'certificate'], [`/api/v1/surveys/${survey}`, 'survey']] as const) {
                    const res = await as('B', 'ADMIN', 'PUT', `${path}?facilityId=${B.f1}`, { facilityId: A.f1 });
                    // Either refused outright or the unknown field is ignored; what must hold is the DB row below.
                    expect(DENIED.concat([200]), `PUT ${path} -> ${res.status} ${res.text.slice(0, 160)}`).toContain(res.status);
                    expect(res.text).not.toContain(A.marker);
                    const row = table === 'certificate'
                        ? await prisma.certificate.findUnique({ where: { id: cert } })
                        : await prisma.survey.findUnique({ where: { id: survey } });
                    expect(row?.facilityId).toBe(B.f1);
                }
            });
        });

        describe('global search', () => {
            it('never returns another tenant record names; the owner finds its own', async () => {
                const word = `srch${uuid().slice(0, 8)}`;
                await addWorkOrder(A, A.f1, { title: `${A.marker} ${word} pump` });
                await prisma.facility.create({ data: { id: uuid(), companyId: A.companyId, name: `${A.marker} ${word} dock`, sector: 'MARITIME' } });
                const own = await as('A', 'ADMIN', 'GET', `/api/v1/search?q=${word}`);
                expect(own.status).toBe(200);
                expect(own.text).toContain(word);
                for (const role of ['ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER']) {
                    const res = await as('B', role, 'GET', `/api/v1/search?q=${word}`);
                    expect(res.status).toBe(200);
                    expect(res.text, role).not.toContain(word);
                    expect(res.text).not.toContain(A.marker);
                }
            });
        });

        // TEN-NEW-01 regression: same-tenant cross-facility read through the QR label endpoint.
        describe('TEN-NEW-01: QR facility labels for an unassigned facility of the same tenant', () => {
            it('MANAGER of F1 must not read the systems/parts/labels of F2', async () => {
                const sys = await prisma.system.create({ data: { id: uuid(), companyId: A.companyId, facilityId: A.f2, name: `${A.marker} f2-secret-system ${uuid().slice(0, 6)}` } });
                const res = await as('A', 'MANAGER', 'GET', `/api/v1/qr/labels/${A.f2}`);
                expect(res.status).toBe(404);
                expect(res.text).not.toContain(sys.name);
            });
        });

        describe('dashboard room status: GET /dashboard/systems-status', () => {
            type RoomResponse = { data: { systems: Array<{ id: string; kind: string | null; state: string; overdue: number; soon: number }> } };
            const room = (who: 'A' | 'B', role: string, facilityId: string) =>
                as(who, role, 'GET', `/api/v1/dashboard/systems-status?facilityId=${facilityId}`);
            const addSystem = (t: SeededTenant, facilityId: string, name: string, extra: { kind?: string; deletedAt?: Date } = {}) =>
                prisma.system.create({ data: { id: uuid(), companyId: t.companyId, facilityId, name: `${t.marker} ${name}`, ...extra } });
            const addOpenWorkOrder = (t: SeededTenant, facilityId: string, systemId: string, status: 'OPEN' | 'COMPLETED', dueDate: Date) => {
                const id = uuid();
                return prisma.workOrder.create({
                    data: { id, companyId: t.companyId, facilityId, systemId, workOrderNumber: `WO-${id.slice(0, 12)}`, title: `${t.marker} room wo`, status, dueDate, createdById: t.users.ADMIN },
                });
            };

            it('reports the status of a facility to everyone assigned to it, from live rows only', async () => {
                const sys = await addSystem(A, A.f1, 'room-engine', { kind: 'dizel' });
                const quiet = await addSystem(A, A.f1, 'room-quiet');
                const deleted = await addSystem(A, A.f1, 'room-deleted', { deletedAt: new Date() });
                await addOpenWorkOrder(A, A.f1, sys.id, 'OPEN', new Date(Date.now() - 2 * 86_400_000));
                await addOpenWorkOrder(A, A.f1, quiet.id, 'COMPLETED', new Date(Date.now() - 2 * 86_400_000));
                await addOpenWorkOrder(A, A.f1, deleted.id, 'OPEN', new Date(Date.now() - 2 * 86_400_000));

                for (const role of ['ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER']) {
                    const res = await room('A', role, A.f1);
                    expect(res.status, role).toBe(200);
                    const systems = (JSON.parse(res.text) as RoomResponse).data.systems;
                    expect(systems.find((entry) => entry.id === sys.id), role).toMatchObject({ kind: 'dizel', state: 'overdue', overdue: 1, soon: 0 });
                    // A completed work order is not open work; a deleted system is not listed.
                    expect(systems.find((entry) => entry.id === quiet.id), role).toMatchObject({ kind: null, state: 'ok' });
                    expect(systems.some((entry) => entry.id === deleted.id), role).toBe(false);
                    expect(res.text).not.toMatch(/assignedTo|cost/i);
                }
            });

            it('answers one 404 for a facility of another tenant, an unassigned facility and an unknown id, and leaks nothing', async () => {
                const secret = await addSystem(A, A.f2, 'room-f2-secret');
                // Control: the tenant admin sees it, so the refusals below are about access.
                const own = await room('A', 'ADMIN', A.f2);
                expect(own.status).toBe(200);
                expect(own.text).toContain(secret.id);

                const refusals: Array<['A' | 'B', string, string]> = [
                    ...['MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER'].map((role): ['A' | 'B', string, string] => ['A', role, A.f2]),
                    ...['ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER'].map((role): ['A' | 'B', string, string] => ['B', role, A.f1]),
                    ['B', 'ADMIN', A.f2],
                    ['A', 'ADMIN', uuid()],
                ];
                for (const [who, role, facilityId] of refusals) {
                    const res = await room(who, role, facilityId);
                    expect(res.status, `${who} ${role} ${facilityId}`).toBe(404);
                    expect(res.text).toContain('FACILITY_NOT_FOUND');
                    expect(res.text).not.toContain(secret.id);
                    expect(res.text).not.toContain(A.marker);
                }
            });

            it('requires a facility', async () => {
                const res = await as('A', 'ADMIN', 'GET', '/api/v1/dashboard/systems-status');
                expect(res.status).toBe(400);
            });
        });

        describe('personnel / invitations: foreign facility or rank ids are refused', () => {
            it('POST /tenant-access (invitation) with a facility or operational rank of tenant A', async () => {
                const aRank = uuid();
                await prisma.rank.create({ data: { id: aRank, companyId: A.companyId, name: `${A.marker} rank ${aRank.slice(0, 6)}`, level: 2 } });
                const mail = () => `${B.marker.toLowerCase()}-inv-${uuid().slice(0, 8)}@example.test`;
                for (const refs of [{ facilityIds: [A.f1] }, { facilityIds: [B.f1, A.f2] }, { operationalRankId: aRank }]) {
                    const email = mail();
                    const res = await as('B', 'ADMIN', 'POST', '/api/v1/tenant-access', { name: 'Planted User', email, accessRole: 'VIEWER', ...refs });
                    expect(DENIED, `${JSON.stringify(refs)} -> ${res.status} ${res.text.slice(0, 200)}`).toContain(res.status);
                    expect(await prisma.user.count({ where: { email } })).toBe(0);
                    expect(res.text).not.toContain(A.marker);
                }
                const email = mail();
                const own = await as('B', 'ADMIN', 'POST', '/api/v1/tenant-access', { name: 'Own Invite', email, accessRole: 'VIEWER', facilityIds: [B.f1] });
                expect(is2xx(own.status), `own invitation -> ${own.status} ${own.text.slice(0, 200)}`).toBe(true);
            });

            it('PATCH /tenant-access/:id/facilities and /operational-rank with ids of tenant A leave the user untouched', async () => {
                const target = await addUser(B, 'TECHNICIAN', [B.f1]);
                const aRank = uuid();
                await prisma.rank.create({ data: { id: aRank, companyId: A.companyId, name: `${A.marker} rank2 ${aRank.slice(0, 6)}`, level: 2 } });
                const state = async () => {
                    const row = await prisma.user.findUnique({ where: { id: target }, include: { facilityAssignments: true } });
                    return { row: JSON.parse(JSON.stringify(row)), version: row!.updatedAt.toISOString() };
                };
                const before = await state();
                const f = await as('B', 'ADMIN', 'PATCH', `/api/v1/tenant-access/${target}/facilities`, { expectedVersion: before.version, facilityIds: [A.f1] });
                expect(DENIED, `facilities -> ${f.status} ${f.text.slice(0, 200)}`).toContain(f.status);
                const r = await as('B', 'ADMIN', 'PATCH', `/api/v1/tenant-access/${target}/operational-rank`, { expectedVersion: before.version, operationalRankId: aRank });
                expect(DENIED, `rank -> ${r.status} ${r.text.slice(0, 200)}`).toContain(r.status);
                expect((await state()).row).toEqual(before.row);
                // control: the identical shape with tenant-B ids is accepted
                const ok = await as('B', 'ADMIN', 'PATCH', `/api/v1/tenant-access/${target}/facilities`, { expectedVersion: before.version, facilityIds: [B.f1, B.f2] });
                expect(is2xx(ok.status), `own facilities -> ${ok.status} ${ok.text.slice(0, 200)}`).toBe(true);
            });
        });

    });
}
