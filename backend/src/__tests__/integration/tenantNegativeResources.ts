/**
 * Resource descriptor table for the cross-tenant negative suite.
 *
 * Adding a resource = one entry: how to seed a victim row for a tenant, how to
 * fingerprint what must not change, and the requests that target it. The suite
 * (tenant-negative-http.postgres.test.ts) turns every populated verb into a
 * positive control (owner succeeds) plus a negative (foreign tenant ADMIN is
 * refused and the DB is unchanged).
 */
import { prisma } from './tenantNegativeDb';
import { addUser, addWorkOrder, uuid, type SeededTenant } from './tenantNegativeHarness';

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export interface Req { method: Method; path: string; body?: unknown; headers?: Record<string, string> }
export type Ids = Record<string, string>;
export type Role = keyof SeededTenant['users'];

export type Verb = 'read' | 'list' | 'update' | 'remove' | 'child';

export interface Resource {
    name: string;
    /** Role used by BOTH the owner control and the foreign attacker (default ADMIN). */
    as?: Role;
    /**
     * 'authorized' when the owner's own request cannot reach 2xx in a fixture (no stored blob): the owner must then
     * still get PAST authorization (not 401/403/404), so the foreign 403/404 is proven to come from tenant scoping.
     */
    ownerControl?: 'authorized';
    /**
     * Verbs a facility-scoped MANAGER (assigned to F1 only) can legitimately perform on an F1 row. Each is replayed
     * against an F2 row of the SAME tenant, which must be refused.
     */
    facilityScoped?: Verb[];
    /** Error code the same-tenant F2 refusal must carry, proving it came from facility scope and not another rule. */
    facilityDeniedCode?: string;
    /** Documented, reproduced leak: the facility-isolation checks of this resource run as `it.fails` until it is fixed. */
    knownLeak?: string;
    /** false when a route is hard-rate-limited so tightly (api-keys: 5/h) that the attacker's own-row control would trip it. */
    selfControl?: false;
    /** Create one victim row (set) owned by tenant `t`. Names/titles must embed `t.marker`. */
    seed(t: SeededTenant, facilityId?: string): Promise<Ids>;
    /** Everything that must be byte-identical after a refused request. */
    fingerprint(ids: Ids): Promise<unknown>;
    read?(ids: Ids, actor: SeededTenant): Req;
    list?(ids: Ids, actor: SeededTenant): Req;
    update?(ids: Ids, actor: SeededTenant): Req;
    remove?(ids: Ids, actor: SeededTenant): Req;
    child?: { req(ids: Ids, actor: SeededTenant): Req; count(ids: Ids): Promise<number> };
}

const snap = (row: unknown) => JSON.parse(JSON.stringify(row ?? null, (_key, value) => (typeof value === 'bigint' ? value.toString() : value)));
let timeEntryWindow = 0;
let shiftWindow = 0;
// documents_malware_scan_terminal_provenance_check: a CLEAN row needs the full scan provenance.
const SHA = 'a'.repeat(64);
const cleanScan = () => ({
    malwareScanStatus: 'CLEAN' as const, contentSha256: SHA, scannedSha256: SHA, malwareScanAttemptToken: uuid(),
    malwareScannedAt: new Date(), malwareScannerEngine: 'tn-engine', malwareScannerVersion: '1', malwareSignatureVersion: '1',
});

async function seedSystem(t: SeededTenant, facilityId = t.f1) {
    const id = uuid();
    await prisma.system.create({ data: { id, companyId: t.companyId, facilityId, name: `${t.marker} sys ${id.slice(0, 6)}` } });
    return id;
}
async function seedPart(t: SeededTenant, facilityId = t.f1) {
    const systemId = await seedSystem(t, facilityId);
    const id = uuid();
    await prisma.part.create({ data: { id, companyId: t.companyId, systemId, name: `${t.marker} part ${id.slice(0, 6)}` } });
    return { systemId, id };
}
async function seedWorkOrder(t: SeededTenant, f = t.f1) {
    const id = uuid();
    const wo = await addWorkOrder(t, f, { id, title: `${t.marker} wo ${id}` });
    return { id: wo.id };
}
/**
 * Checklist changes need the assignee or WORK_ORDER_MANAGE and the seeded manager has no rank, so every order is
 * assigned to them, in F2 too: a refusal there can then only come from facility scope, never from the assignee rule.
 */
async function seedManagerWorkOrder(t: SeededTenant, f = t.f1) {
    const id = uuid();
    const wo = await addWorkOrder(t, f, { id, title: `${t.marker} wo ${id}`, assignedToId: t.users.MANAGER });
    return { id: wo.id };
}

export const resources: Resource[] = [
    {
        name: 'facilities',
        // Detail of an unassigned facility answers like a missing one.
        facilityScoped: ['read'],
        facilityDeniedCode: 'FACILITY_NOT_FOUND',
        async seed(t, facilityId) {
            // The facility-isolation run passes the tenant's own F1/F2 (MANAGER is assigned to F1 only).
            if (facilityId) return { id: facilityId };
            const id = uuid();
            await prisma.facility.create({ data: { id, companyId: t.companyId, name: `${t.marker} fac ${id.slice(0, 6)}`, sector: 'MARITIME', isActive: true } });
            return { id };
        },
        fingerprint: async (v) => snap(await prisma.facility.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/facilities/${v.id}` }),
        list: () => ({ method: 'GET', path: '/api/v1/facilities' }),
        update: (v) => ({ method: 'PUT', path: `/api/v1/facilities/${v.id}`, body: { name: 'renamed-by-attacker', isActive: false } }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/facilities/${v.id}` }),
    },
    {
        name: 'facility-features',
        facilityScoped: ['read'],
        facilityDeniedCode: 'FACILITY_NOT_FOUND',
        async seed(t, facilityId) {
            if (facilityId) return { id: facilityId };
            const id = uuid();
            await prisma.facility.create({ data: { id, companyId: t.companyId, name: `${t.marker} feat ${id.slice(0, 6)}`, sector: 'MARITIME', isActive: true } });
            return { id };
        },
        fingerprint: async (v) => snap(await prisma.facility.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/facilities/${v.id}/features` }),
    },
    {
        name: 'facility-types',
        async seed(t) {
            const id = uuid();
            await prisma.facilityType.create({ data: { id, companyId: t.companyId, name: `${t.marker} type ${id.slice(0, 6)}` } });
            return { id };
        },
        fingerprint: async (v) => snap(await prisma.facilityType.findUnique({ where: { id: v.id } })),
        list: () => ({ method: 'GET', path: '/api/v1/facility-types' }),
        update: (v) => ({ method: 'PUT', path: `/api/v1/facility-types/${v.id}`, body: { name: 'renamed-by-attacker' } }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/facility-types/${v.id}` }),
    },
    // ─── Priority 1: work orders and everything hanging off them ────────────────
    {
        name: 'work-orders',
        facilityScoped: ['read', 'list', 'child'],
        facilityDeniedCode: 'WORK_ORDER_FORBIDDEN',
        seed: seedManagerWorkOrder,
        fingerprint: async (v) => snap(await prisma.workOrder.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/work-orders/${v.id}` }),
        list: (v) => ({ method: 'GET', path: `/api/v1/work-orders?limit=100&search=${v.id}` }),
        update: (v) => ({ method: 'PUT', path: `/api/v1/work-orders/${v.id}`, body: { title: 'renamed-by-attacker', version: 1 } }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/work-orders/${v.id}` }),
        child: {
            req: (v) => ({ method: 'POST', path: `/api/v1/work-orders/${v.id}/checklist`, body: { description: 'planted item' } }),
            count: (v) => prisma.workOrderChecklist.count({ where: { workOrderId: v.id } }),
        },
    },
    {
        name: 'work-order-comments',
        facilityScoped: ['read', 'child'],
        async seed(t, f = t.f1) {
            const wo = await seedWorkOrder(t, f);
            const id = uuid();
            await prisma.workOrderComment.create({ data: { id, companyId: t.companyId, workOrderId: wo.id, userId: t.users.ADMIN, content: `${t.marker} comment ${id}` } });
            return { id, workOrderId: wo.id };
        },
        fingerprint: async (v) => snap([await prisma.workOrderComment.findUnique({ where: { id: v.id } }), await prisma.workOrderComment.count({ where: { workOrderId: v.workOrderId } })]),
        read: (v) => ({ method: 'GET', path: `/api/v1/work-orders/${v.workOrderId}/comments` }),
        list: (v) => ({ method: 'GET', path: `/api/v1/work-orders/${v.workOrderId}/comments` }),
        update: (v) => ({ method: 'PUT', path: `/api/v1/work-orders/${v.workOrderId}/comments/${v.id}`, body: { content: 'edited-by-attacker' } }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/work-orders/${v.workOrderId}/comments/${v.id}` }),
        child: {
            req: (v) => ({ method: 'POST', path: `/api/v1/work-orders/${v.workOrderId}/comments`, body: { content: 'planted comment' } }),
            count: (v) => prisma.workOrderComment.count({ where: { workOrderId: v.workOrderId } }),
        },
    },
    {
        name: 'work-order-checklist-items',
        facilityScoped: ['update', 'remove'],
        facilityDeniedCode: 'WORK_ORDER_FORBIDDEN',
        async seed(t, f = t.f1) {
            const wo = await seedManagerWorkOrder(t, f);
            const id = uuid();
            await prisma.workOrderChecklist.create({ data: { id, companyId: t.companyId, workOrderId: wo.id, description: `${t.marker} step ${id}` } });
            return { id, workOrderId: wo.id };
        },
        fingerprint: async (v) => snap(await prisma.workOrderChecklist.findUnique({ where: { id: v.id } })),
        update: (v) => ({ method: 'PATCH', path: `/api/v1/work-orders/${v.workOrderId}/checklist/${v.id}` }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/work-orders/${v.workOrderId}/checklist/${v.id}` }),
    },
    {
        name: 'time-entries',
        facilityScoped: ['list', 'update', 'remove'],
        async seed(t, f = t.f1) {
            const wo = await seedWorkOrder(t, f);
            const id = uuid();
            // DB exclusion constraint: one user's entries may not overlap, so every seed gets its own past window.
            const start = new Date(Date.now() - 3_600_000 - (timeEntryWindow += 7_200_000));
            await prisma.timeEntry.create({
                data: { id, companyId: t.companyId, workOrderId: wo.id, userId: t.users.ADMIN, userNameSnapshot: `${t.marker} admin`, startTime: start, endTime: new Date(start.getTime() + 1_800_000), duration: 30 },
            });
            return { id, workOrderId: wo.id };
        },
        fingerprint: async (v) => snap(await prisma.timeEntry.findUnique({ where: { id: v.id } })),
        list: (v) => ({ method: 'GET', path: `/api/v1/time-entries/work-orders/${v.workOrderId}/time-entries` }),
        update: (v) => ({ method: 'PUT', path: `/api/v1/time-entries/time-entries/${v.id}`, body: { hourlyRate: 99 } }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/time-entries/time-entries/${v.id}` }),
        child: {
            req: (v) => ({ method: 'POST', path: `/api/v1/time-entries/work-orders/${v.workOrderId}/timer/start`, body: {} }),
            count: (v) => prisma.timeEntry.count({ where: { workOrderId: v.workOrderId } }),
        },
    },
    {
        name: 'work-order-materials',
        seed: seedWorkOrder,
        fingerprint: async (v) => snap(await prisma.workOrder.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/work-orders/${v.id}/materials` }),
    },
    // ─── Priority 2: maintenance records, systems, parts ────────────────────────
    {
        name: 'maintenance-records',
        facilityScoped: ['read', 'list'],
        async seed(t, f = t.f1) {
            const part = await seedPart(t, f);
            const id = uuid();
            await prisma.maintenanceRecord.create({
                data: { id, companyId: t.companyId, partId: part.id, performedDate: new Date(), workDescription: `${t.marker} maint ${id}`, performedById: t.users.ADMIN, performedByNameSnapshot: `${t.marker} admin` },
            });
            return { id, partId: part.id };
        },
        fingerprint: async (v) => snap(await prisma.maintenanceRecord.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/maintenance/${v.id}` }),
        list: (v) => ({ method: 'GET', path: `/api/v1/maintenance?partId=${v.partId}&limit=50` }),
        update: (v) => ({ method: 'PUT', path: `/api/v1/maintenance/${v.id}`, body: { workDescription: 'edited-by-attacker' } }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/maintenance/${v.id}` }),
        child: {
            req: (v) => ({ method: 'POST', path: '/api/v1/maintenance', body: { partId: v.partId, performedDate: new Date().toISOString(), workDescription: 'planted record' } }),
            count: (v) => prisma.maintenanceRecord.count({ where: { partId: v.partId } }),
        },
    },
    {
        name: 'systems',
        facilityScoped: ['read', 'list'],
        async seed(t, f = t.f1) { return { id: await seedSystem(t, f) }; },
        fingerprint: async (v) => snap(await prisma.system.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/systems/${v.id}` }),
        list: () => ({ method: 'GET', path: '/api/v1/systems' }),
        update: (v) => ({ method: 'PUT', path: `/api/v1/systems/${v.id}`, body: { name: 'renamed-by-attacker' } }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/systems/${v.id}` }),
        child: {
            req: (v) => ({ method: 'POST', path: '/api/v1/parts', body: { name: 'planted part', systemId: v.id } }),
            count: (v) => prisma.part.count({ where: { systemId: v.id } }),
        },
    },
    {
        name: 'parts',
        facilityScoped: ['read', 'list'],
        async seed(t, f = t.f1) { const p = await seedPart(t, f); return { id: p.id, systemId: p.systemId }; },
        fingerprint: async (v) => snap(await prisma.part.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/parts/${v.id}` }),
        list: () => ({ method: 'GET', path: '/api/v1/parts' }),
        update: (v) => ({ method: 'PUT', path: `/api/v1/parts/${v.id}`, body: { name: 'renamed-by-attacker', expectedVersion: 1 } }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/parts/${v.id}` }),
    },
    // ─── Priority 3: inventory, stock movements, suppliers, procurement ─────────
    {
        name: 'inventory-items',
        facilityScoped: ['read', 'list'],
        seed: async (t, f = t.f1) => ({ id: await seedInventoryItem(t, f) }),
        fingerprint: async (v) => snap(await prisma.inventoryItem.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/inventory/${v.id}` }),
        list: () => ({ method: 'GET', path: '/api/v1/inventory?limit=500' }),
        update: (v) => ({ method: 'PUT', path: `/api/v1/inventory/${v.id}`, body: { name: 'renamed-by-attacker', expectedVersion: 1 } }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/inventory/${v.id}`, body: { expectedVersion: 1 } }),
        child: {
            req: (v) => ({ method: 'POST', path: `/api/v1/inventory/${v.id}/movements`, body: { type: 'RESTOCK', quantity: '5', expectedVersion: 1, idempotencyKey: uuid() } }),
            count: (v) => prisma.stockMovement.count({ where: { inventoryItemId: v.id } }),
        },
    },
    {
        name: 'stock-movements',
        facilityScoped: ['read'],
        async seed(t, f = t.f1) {
            const itemId = await seedInventoryItem(t, f);
            const id = uuid();
            await prisma.stockMovement.create({
                data: { id, companyId: t.companyId, inventoryItemId: itemId, facilityId: f, type: 'IN', source: 'LEGACY', quantity: 1, previousStock: 0, newStock: 1, reason: `${t.marker} movement ${id}` },
            });
            return { id, itemId };
        },
        fingerprint: async (v) => snap(await prisma.stockMovement.findMany({ where: { inventoryItemId: v.itemId } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/inventory/${v.itemId}/movements` }),
        list: (v) => ({ method: 'GET', path: `/api/v1/inventory/${v.itemId}/movements` }),
    },
    {
        name: 'suppliers',
        async seed(t) {
            const id = uuid();
            await prisma.supplier.create({ data: { id, companyId: t.companyId, name: `${t.marker} supplier ${id.slice(0, 6)}` } });
            return { id };
        },
        fingerprint: async (v) => snap(await prisma.supplier.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/suppliers/${v.id}` }),
        list: () => ({ method: 'GET', path: '/api/v1/suppliers' }),
        update: (v) => ({ method: 'PUT', path: `/api/v1/suppliers/${v.id}`, body: { name: 'renamed-by-attacker' } }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/suppliers/${v.id}` }),
    },
    {
        name: 'purchase-orders',
        facilityScoped: ['read', 'list', 'update'],
        seed: async (t, f = t.f1) => ({ id: await seedPurchaseOrder(t, f) }),
        fingerprint: async (v) => snap(await prisma.purchaseOrder.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/purchase-orders/${v.id}` }),
        list: (v) => ({ method: 'GET', path: `/api/v1/purchase-orders?search=${v.id}&limit=100` }),
        update: (v) => ({ method: 'PUT', path: `/api/v1/purchase-orders/${v.id}`, body: { expectedVersion: 1, notes: 'edited-by-attacker' }, headers: { 'Idempotency-Key': uuid() } }),
    },
    {
        name: 'purchase-order-cancel',
        as: 'MANAGER',
        seed: async (t, f = t.f1) => ({ id: await seedPurchaseOrder(t, f) }),
        fingerprint: async (v) => snap(await prisma.purchaseOrder.findUnique({ where: { id: v.id } })),
        update: (v) => ({ method: 'POST', path: `/api/v1/purchase-orders/${v.id}/cancel`, body: { expectedVersion: 1 }, headers: { 'Idempotency-Key': uuid() } }),
    },
    {
        name: 'material-requests',
        facilityScoped: ['read', 'list'],
        async seed(t, f = t.f1) {
            const id = uuid();
            await prisma.materialRequest.create({ data: { id, companyId: t.companyId, facilityId: f, requestedById: t.users.TECHNICIAN, reason: `${t.marker} need ${id}` } });
            return { id };
        },
        fingerprint: async (v) => snap(await prisma.materialRequest.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/material-requests/${v.id}` }),
        list: () => ({ method: 'GET', path: '/api/v1/material-requests' }),
        update: (v) => ({ method: 'POST', path: `/api/v1/material-requests/${v.id}/cancel`, body: { expectedVersion: 1 }, headers: { 'Idempotency-Key': uuid() } }),
    },
    // ─── Priority 4: documents, certificates, surveys, QR ───────────────────────
    {
        name: 'documents',
        facilityScoped: ['read'],
        ownerControl: 'authorized',
        async seed(t, f = t.f1) {
            const id = uuid();
            await prisma.document.create({
                data: { id, companyId: t.companyId, facilityId: f, title: `${t.marker} doc ${id}`, fileName: `doc-${id}.pdf`, filePath: `${t.companyId}/documents/${id}.pdf`, fileType: 'application/pdf', fileSize: 64, uploadedById: t.users.ADMIN, category: 'GENERAL', ...cleanScan() },
            });
            return { id };
        },
        fingerprint: async (v) => snap(await prisma.document.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/documents/${v.id}` }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/documents/${v.id}` }),
    },
    {
        name: 'document-download',
        async seed(t, f = t.f1) {
            const id = uuid();
            await prisma.document.create({
                data: { id, companyId: t.companyId, facilityId: f, title: `${t.marker} dl ${id}`, fileName: `dl-${id}.pdf`, filePath: `${t.companyId}/documents/${id}.pdf`, fileType: 'application/pdf', fileSize: 64, uploadedById: t.users.ADMIN, ...cleanScan() },
            });
            return { id };
        },
        fingerprint: async (v) => snap(await prisma.document.findUnique({ where: { id: v.id } })),
        // No stored object exists, so the owner is answered with a 4xx/5xx for the missing blob: this entry only
        // asserts the foreign tenant never reaches the document (read = 403/404, no marker).
        read: (v) => ({ method: 'GET', path: `/api/v1/documents/${v.id}/download` }),
        ownerControl: 'authorized',
    },
    {
        name: 'manuals',
        facilityScoped: ['read', 'list'],
        async seed(t, f = t.f1) {
            const id = uuid();
            await prisma.document.create({
                data: { id, companyId: t.companyId, facilityId: f, title: `${t.marker} manual ${id}`, fileName: `manual-${id}.pdf`, filePath: `${t.companyId}/manuals/${id}.pdf`, fileType: 'application/pdf', fileSize: 64, uploadedById: t.users.ADMIN, category: 'TECHNICAL_MANUAL', ...cleanScan() },
            });
            return { id };
        },
        fingerprint: async (v) => snap(await prisma.document.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/manuals/${v.id}` }),
        list: () => ({ method: 'GET', path: '/api/v1/manuals' }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/manuals/${v.id}` }),
    },
    {
        name: 'certificates',
        facilityScoped: ['read', 'list'],
        async seed(t, f = t.f1) {
            const id = uuid();
            await prisma.certificate.create({
                data: { id, companyId: t.companyId, facilityId: f, name: `${t.marker} cert ${id}`, issuedBy: 'tn-issuer', issuedDate: new Date('2026-01-01'), expiryDate: new Date('2027-01-01') },
            });
            return { id, facilityId: f };
        },
        fingerprint: async (v) => snap(await prisma.certificate.findUnique({ where: { id: v.id } })),
        // The facility selector is the ATTACKER'S OWN facility, so the facility feature gate passes: only tenant scoping can refuse.
        read: (v, actor) => ({ method: 'GET', path: `/api/v1/certificates/${v.id}?facilityId=${actor.f1}` }),
        list: (_v, actor) => ({ method: 'GET', path: `/api/v1/certificates?facilityId=${actor.f1}` }),
        update: (v, actor) => ({ method: 'PUT', path: `/api/v1/certificates/${v.id}?facilityId=${actor.f1}`, body: { name: 'renamed-by-attacker' } }),
        remove: (v, actor) => ({ method: 'DELETE', path: `/api/v1/certificates/${v.id}?facilityId=${actor.f1}` }),
    },
    {
        name: 'surveys',
        facilityScoped: ['read', 'list'],
        async seed(t, f = t.f1) {
            const id = uuid();
            await prisma.survey.create({
                data: { id, companyId: t.companyId, facilityId: f, surveyType: 'ANNUAL', classSociety: 'DNV', description: `${t.marker} survey ${id}`, dueDate: new Date('2027-03-01') },
            });
            return { id, facilityId: f };
        },
        fingerprint: async (v) => snap(await prisma.survey.findUnique({ where: { id: v.id } })),
        read: (v, actor) => ({ method: 'GET', path: `/api/v1/surveys/${v.id}?facilityId=${actor.f1}` }),
        list: (_v, actor) => ({ method: 'GET', path: `/api/v1/surveys?facilityId=${actor.f1}` }),
        update: (v, actor) => ({ method: 'PUT', path: `/api/v1/surveys/${v.id}?facilityId=${actor.f1}`, body: { notes: 'edited-by-attacker' } }),
        remove: (v, actor) => ({ method: 'DELETE', path: `/api/v1/surveys/${v.id}?facilityId=${actor.f1}` }),
    },
    {
        name: 'qr-codes-part',
        facilityScoped: ['read'],
        async seed(t, f = t.f1) { return { id: (await seedPart(t, f)).id }; },
        fingerprint: async () => null,
        read: (v) => ({ method: 'GET', path: `/api/v1/qr/part/${v.id}` }),
    },
    {
        name: 'qr-codes-system',
        async seed(t, f = t.f1) { return { id: await seedSystem(t, f) }; },
        fingerprint: async () => null,
        read: (v) => ({ method: 'GET', path: `/api/v1/qr/system/${v.id}` }),
    },
    {
        name: 'qr-facility-labels',
        facilityScoped: ['read'],
        async seed(t, f = t.f1) { return { id: f }; },
        fingerprint: async () => null,
        read: (v) => ({ method: 'GET', path: `/api/v1/qr/labels/${v.id}` }),
    },
    // ─── Priority 5: people, ranks ──────────────────────────────────────────────
    {
        name: 'users (tenant-access)',
        async seed(t) {
            const id = await addUser(t, 'TECHNICIAN', [t.f1]);
            const row = await prisma.user.findUnique({ where: { id }, select: { updatedAt: true } });
            return { id, version: row!.updatedAt.toISOString() };
        },
        fingerprint: async (v) => snap(await prisma.user.findUnique({ where: { id: v.id }, include: { facilityAssignments: true } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/tenant-access/${v.id}` }),
        list: () => ({ method: 'GET', path: '/api/v1/tenant-access' }),
        update: (v) => ({ method: 'PATCH', path: `/api/v1/tenant-access/${v.id}/role`, body: { expectedVersion: v.version, accessRole: 'VIEWER' } }),
    },
    {
        name: 'users (personnel directory)',
        async seed(t) { return { id: await addUser(t, 'TECHNICIAN', [t.f1]) }; },
        fingerprint: async (v) => snap(await prisma.user.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/personnel/${v.id}` }),
        list: () => ({ method: 'GET', path: '/api/v1/personnel' }),
    },
    {
        name: 'ranks',
        async seed(t) {
            const id = uuid();
            await prisma.rank.create({ data: { id, companyId: t.companyId, name: `${t.marker} rank ${id.slice(0, 8)}`, level: 3 } });
            return { id };
        },
        fingerprint: async (v) => snap(await prisma.rank.findUnique({ where: { id: v.id } })),
        list: () => ({ method: 'GET', path: '/api/v1/ranks' }),
        update: (v) => ({ method: 'PUT', path: `/api/v1/ranks/${v.id}`, body: { name: 'renamed-by-attacker' } }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/ranks/${v.id}` }),
    },
    // ─── Priority 6: integrations, notifications, reports, devices ──────────────
    {
        name: 'api-keys',
        async seed(t) {
            const id = uuid();
            await prisma.apiKey.create({
                data: { id, companyId: t.companyId, name: `${t.marker} key ${id.slice(0, 8)}`, keyHash: `fixture-${id}`, prefix: `tn${id.slice(0, 10)}`, permissions: { version: 1, permissions: ['read:work-orders'], facilityIds: [t.f1] } },
            });
            return { id, facilityId: t.f1 };
        },
        fingerprint: async (v) => snap(await prisma.apiKey.findUnique({ where: { id: v.id } })),
        list: () => ({ method: 'GET', path: '/api/v1/api-keys' }),
        update: (v) => ({ method: 'PUT', path: `/api/v1/api-keys/${v.id}`, body: { name: 'renamed-by-attacker' } }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/api-keys/${v.id}` }),
        child: {
            req: (v) => ({ method: 'POST', path: '/api/v1/api-keys', body: { name: `planted-${v.id}`, permissions: ['read:work-orders'], facilityIds: [v.facilityId], expiresAt: new Date(Date.now() + 86_400_000 * 30).toISOString() } }),
            count: (v) => prisma.apiKey.count({ where: { name: `planted-${v.id}` } }),
        },
    },
    {
        name: 'api-key-rotate',
        selfControl: false,
        async seed(t) {
            const id = uuid();
            await prisma.apiKey.create({
                data: { id, companyId: t.companyId, name: `${t.marker} rkey ${id.slice(0, 8)}`, keyHash: `fixture-${id}`, prefix: `tr${id.slice(0, 10)}`, permissions: { version: 1, permissions: ['read:work-orders'], facilityIds: [t.f1] } },
            });
            return { id };
        },
        fingerprint: async (v) => snap(await prisma.apiKey.findUnique({ where: { id: v.id } })),
        update: (v) => ({ method: 'POST', path: `/api/v1/api-keys/${v.id}/rotate` }),
    },
    {
        name: 'webhooks',
        async seed(t) {
            const id = uuid();
            await prisma.webhookSubscription.create({
                data: { id, companyId: t.companyId, url: `https://hooks.example.com/${t.marker}/${id}`, events: ['work_order.created'], secret: 'fixture-only' },
            });
            return { id };
        },
        fingerprint: async (v) => snap(await prisma.webhookSubscription.findUnique({ where: { id: v.id } })),
        list: () => ({ method: 'GET', path: '/api/v1/webhooks' }),
        update: (v) => ({ method: 'PUT', path: `/api/v1/webhooks/${v.id}`, body: { isActive: false } }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/webhooks/${v.id}` }),
    },
    {
        name: 'integrations',
        async seed(t) {
            const id = uuid();
            await prisma.externalIntegration.create({ data: { id, companyId: t.companyId, facilityId: t.f1, systemName: `${t.marker} erp ${id.slice(0, 8)}`, secretHash: 'fixture-only' } });
            return { id, facilityId: t.f1 };
        },
        fingerprint: async (v) => snap(await prisma.externalIntegration.findUnique({ where: { id: v.id } })),
        list: (v) => ({ method: 'GET', path: `/api/v1/integrations/facilities/${v.facilityId}/integrations` }),
        update: (v) => ({ method: 'PUT', path: `/api/v1/integrations/${v.id}`, body: { enabled: false } }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/integrations/${v.id}` }),
        child: {
            req: (v) => ({ method: 'POST', path: `/api/v1/integrations/facilities/${v.facilityId}/integrations`, body: { systemName: `planted-${v.id}` } }),
            count: (v) => prisma.externalIntegration.count({ where: { systemName: `planted-${v.id}` } }),
        },
    },
    {
        name: 'notifications',
        async seed(t) {
            const id = uuid();
            await prisma.notification.create({ data: { id, companyId: t.companyId, userId: t.users.ADMIN, type: 'MAINTENANCE_DUE', title: `${t.marker} notice ${id}`, message: `${t.marker} message` } });
            return { id };
        },
        fingerprint: async (v) => snap(await prisma.notification.findUnique({ where: { id: v.id } })),
        list: () => ({ method: 'GET', path: '/api/v1/notifications?limit=100' }),
        update: (v) => ({ method: 'PATCH', path: `/api/v1/notifications/${v.id}/read` }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/notifications/${v.id}` }),
    },
    {
        name: 'reports',
        async seed(t) {
            const id = uuid();
            await prisma.report.create({ data: { id, companyId: t.companyId, generatedById: t.users.ADMIN, reportType: 'WO_SUMMARY', title: `${t.marker} report ${id}`, format: 'PDF', filters: {} } });
            return { id };
        },
        fingerprint: async (v) => snap(await prisma.report.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/reports/${v.id}` }),
        list: () => ({ method: 'GET', path: '/api/v1/reports' }),
        remove: (v) => ({ method: 'DELETE', path: `/api/v1/reports/${v.id}` }),
    },
    {
        name: 'report-export',
        async seed(t) {
            const id = uuid();
            await prisma.report.create({ data: { id, companyId: t.companyId, generatedById: t.users.ADMIN, reportType: 'WO_SUMMARY', title: `${t.marker} export ${id}`, format: 'PDF', filters: {} } });
            return { id };
        },
        fingerprint: async (v) => snap(await prisma.report.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/reports/${v.id}/export/csv` }),
        ownerControl: 'authorized',
    },
    {
        name: 'devices',
        async seed(t) {
            const id = uuid();
            await prisma.deviceSession.create({
                data: { id, companyId: t.companyId, userId: t.users.ADMIN, deviceName: `${t.marker} laptop ${id.slice(0, 6)}`, deviceType: 'desktop', ipAddress: '203.0.113.7', lastIpAddress: '203.0.113.7', userAgent: 'tn-test' },
            });
            return { id };
        },
        fingerprint: async (v) => snap(await prisma.deviceSession.findUnique({ where: { id: v.id } })),
        list: () => ({ method: 'GET', path: '/api/v1/devices' }),
        update: (v) => ({ method: 'POST', path: `/api/v1/devices/${v.id}/force-remove` }),
    },
    {
        name: 'shifts',
        as: 'MANAGER',
        facilityScoped: ['list', 'update', 'child'],
        async seed(t, f = t.f1) {
            const id = uuid();
            // Future, non-overlapping window per seed (a facility may not run overlapping shifts).
            const startsAt = new Date(Date.now() + 86_400_000 * 30 + (shiftWindow += 36_000_000));
            await prisma.shift.create({ data: { id, companyId: t.companyId, facilityId: f, startsAt, endsAt: new Date(startsAt.getTime() + 28_800_000), timezone: 'UTC', createdById: t.users.ADMIN } });
            return { id, facilityId: f };
        },
        fingerprint: async (v) => snap(await prisma.shift.findUnique({ where: { id: v.id } })),
        list: (v) => ({ method: 'GET', path: `/api/v1/shifts?facilityId=${v.facilityId}` }),
        update: (v) => ({ method: 'PATCH', path: `/api/v1/shifts/${v.id}/status`, body: { status: 'ACTIVE', expectedVersion: 1 } }),
        child: {
            req: (v) => {
                const startsAt = new Date(Date.now() + 86_400_000 * 400 + (shiftWindow += 36_000_000));
                return { method: 'POST', path: '/api/v1/shifts', body: { facilityId: v.facilityId, startsAt: startsAt.toISOString(), endsAt: new Date(startsAt.getTime() + 28_800_000).toISOString(), timezone: 'UTC' } };
            },
            count: (v) => prisma.shift.count({ where: { facilityId: v.facilityId } }),
        },
    },
    {
        name: 'maintenance-photos',
        facilityScoped: ['read', 'update'],
        async seed(t, f = t.f1) {
            const part = await seedPart(t, f);
            const recordId = uuid();
            await prisma.maintenanceRecord.create({
                data: { id: recordId, companyId: t.companyId, partId: part.id, performedDate: new Date(), workDescription: `${t.marker} photo parent ${recordId}`, performedById: t.users.MANAGER, performedByNameSnapshot: `${t.marker} manager` },
            });
            const id = uuid();
            await prisma.photo.create({ data: { id, companyId: t.companyId, maintenanceRecordId: recordId, fileName: `${t.marker}-${id}.jpg`, filePath: `${t.companyId}/photos/${id}.jpg`, fileSize: 10 } });
            return { id, recordId };
        },
        fingerprint: async (v) => snap(await prisma.photo.findUnique({ where: { id: v.id } })),
        read: (v) => ({ method: 'GET', path: `/api/v1/maintenance/${v.recordId}/photos` }),
        list: (v) => ({ method: 'GET', path: `/api/v1/maintenance/${v.recordId}/photos` }),
        update: (v) => ({ method: 'PATCH', path: `/api/v1/maintenance/${v.recordId}/photos/${v.id}`, body: { caption: 'edited-by-attacker' } }),
    },
    // Read-only maintenance plan and equipment history: a scheduled part (the plan lists only those).
    {
        name: 'maintenance-plan',
        facilityScoped: ['read', 'list'],
        async seed(t, f = t.f1) {
            const p = await seedPart(t, f);
            await prisma.part.update({ where: { id: p.id }, data: { nextMaintenanceDate: new Date(Date.now() + 86_400_000 * 30) } });
            return { id: p.id, systemId: p.systemId };
        },
        fingerprint: async (v) => snap(await prisma.part.findUnique({ where: { id: v.id } })),
        // The part name embeds the first six id characters; searching by them keeps the row on page one.
        list: (v) => ({ method: 'GET', path: `/api/v1/maintenance-plan?q=${v.id.slice(0, 6)}` }),
        read: (v) => ({ method: 'GET', path: `/api/v1/maintenance-plan/history?partId=${v.id}` }),
    },
];

async function seedInventoryItem(t: SeededTenant, f = t.f1): Promise<string> {
    const id = uuid();
    await prisma.inventoryItem.create({ data: { id, companyId: t.companyId, facilityId: f, name: `${t.marker} item ${id.slice(0, 8)}`, unit: 'adet' } });
    return id;
}
async function seedPurchaseOrder(t: SeededTenant, f = t.f1): Promise<string> {
    const id = uuid();
    await prisma.purchaseOrder.create({
        data: { id, companyId: t.companyId, facilityId: f, poNumber: `PO-${id}`, vendorName: `${t.marker} vendor ${id}`, createdById: t.users.ADMIN, createdByNameSnapshot: `${t.marker} admin` },
    });
    return id;
}