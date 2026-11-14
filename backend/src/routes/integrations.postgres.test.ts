/**
 * Inbound webhook idempotency against a REAL PostgreSQL database (INT-04 / DB-06).
 *
 * Opt-in: set NERYTH_FUNCTIONAL_TEST_DATABASE_URL to a disposable, migrated database and point
 * DATABASE_URL at the same one.
 *   U=postgresql://...; NERYTH_FUNCTIONAL_TEST_DATABASE_URL=$U DATABASE_URL=$U vitest run <this file>
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import type { Request } from 'express';
import { UserRole } from '@prisma/client';

vi.mock('../queues', () => ({ getRedisConnection: () => null }));
vi.mock('../utils/encryption', () => ({ encryptSecret: (v: string) => v, decryptSecret: (v: string) => v }));

const testUrl = process.env.NERYTH_FUNCTIONAL_TEST_DATABASE_URL;
const dbDescribe = testUrl ? describe : describe.skip;

type Res = { statusCode: number; body?: { success?: boolean; data?: { workOrderId?: string; workOrderNumber?: string } }; status(c: number): Res; json(b: Res['body']): Res };

dbDescribe('incoming webhook on real PostgreSQL', () => {
    const suffix = `int04-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const secret = 'integration-secret';
    const companyId = crypto.randomUUID();
    const facilityId = crypto.randomUUID();
    const integrationId = crypto.randomUUID();

    let prisma: typeof import('../config/database').prisma;
    let handler: (req: Partial<Request>, res: Res) => Promise<void>;
    let sequence = 0;

    beforeAll(async () => {
        if (process.env.DATABASE_URL !== testUrl) {
            throw new Error('NERYTH_FUNCTIONAL_TEST_DATABASE_URL must exactly match DATABASE_URL');
        }
        ({ prisma } = await import('../config/database'));
        const router = (await import('./integrations')).default as unknown as {
            stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: typeof handler }> } }>;
        };
        handler = router.stack.find((l) => l.route?.path === '/webhook/receive' && l.route.methods.post)!.route!.stack.at(-1)!.handle;

        await prisma.company.create({ data: { id: companyId, name: suffix, subdomain: suffix } });
        await prisma.facility.create({ data: { id: facilityId, companyId, name: `F ${suffix}` } });
        await prisma.user.create({
            data: { id: crypto.randomUUID(), companyId, email: `${suffix}@example.test`, passwordHash: 'x', name: 'Admin', role: UserRole.ADMIN, status: 'APPROVED' },
        });
        await prisma.externalIntegration.create({
            data: { id: integrationId, companyId, facilityId, systemName: 'ERP', secretHash: secret },
        });
    });

    afterAll(async () => {
        if (!prisma) return;
        await prisma.externalWorkOrderMapping.deleteMany({ where: { companyId } }).catch(() => undefined);
        await prisma.workOrder.deleteMany({ where: { companyId } }).catch(() => undefined);
        await prisma.externalIntegration.deleteMany({ where: { companyId } }).catch(() => undefined);
        await prisma.company.deleteMany({ where: { id: companyId } }).catch(() => undefined);
        await prisma.$disconnect();
    });

    /** A correctly signed delivery; every call gets a distinct timestamp, hence a distinct signature. */
    function deliver(externalWOId: string, extra: Record<string, unknown> = {}): Promise<Res> {
        const body = {
            facilityId, externalSystemId: 'ERP', action: 'CREATE_WORK_ORDER',
            data: { title: 'Pump leak', externalWOId, ...extra },
            timestamp: new Date(Date.now() + ++sequence).toISOString(),
        };
        const signature = crypto.createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex');
        const res: Res = {
            statusCode: 200,
            status(c) { this.statusCode = c; return this; },
            json(b) { this.body = b; return this; },
        };
        return handler({ headers: { 'x-neryth-signature': signature }, body }, res).then(() => res);
    }

    const count = (externalWOId: string) => Promise.all([
        prisma.externalWorkOrderMapping.count({ where: { integrationId, externalWOId } }),
        prisma.externalWorkOrderMapping.findFirst({ where: { integrationId, externalWOId } })
            .then((m) => (m ? prisma.workOrder.count({ where: { id: m.nerythWOId } }) : 0)),
    ]);

    it('a re-delivered event (new signature, same external id) returns the same order and creates no second one', async () => {
        const first = await deliver('EXT-redeliver');
        const second = await deliver('EXT-redeliver');

        expect(first.statusCode).toBe(201);
        expect(second.statusCode).toBe(201);
        expect(second.body).toEqual(first.body);
        expect(await prisma.workOrder.count({ where: { companyId, title: 'Pump leak', id: first.body!.data!.workOrderId } })).toBe(1);
        expect(await count('EXT-redeliver')).toEqual([1, 1]);
    });

    it('the same event delivered concurrently creates exactly one work order and one mapping', async () => {
        const before = await prisma.workOrder.count({ where: { companyId } });

        const results = await Promise.all(Array.from({ length: 8 }, () => deliver('EXT-concurrent')));

        expect(results.map((r) => r.statusCode)).toEqual(Array(8).fill(201));
        expect(new Set(results.map((r) => r.body!.data!.workOrderId)).size).toBe(1);
        expect(await prisma.workOrder.count({ where: { companyId } })).toBe(before + 1);
        expect(await count('EXT-concurrent')).toEqual([1, 1]);
    });

    it('answers a delivery whose external id is already mapped with the mapped order, without creating another', async () => {
        const before = await prisma.workOrder.count({ where: { companyId } });
        const owner = await prisma.workOrder.create({
            data: { workOrderNumber: `WO-${suffix}-owner`, title: 'owner', type: 'CORRECTIVE', status: 'OPEN', companyId, facilityId },
        });
        await prisma.externalWorkOrderMapping.create({
            data: { nerythWOId: owner.id, externalSystemId: 'ERP', externalWOId: 'EXT-owned', integrationId, facilityId, companyId },
        });

        const res = await deliver('EXT-owned');

        expect(res.statusCode).toBe(201);
        expect(res.body!.data!.workOrderId).toBe(owner.id);
        expect(await prisma.workOrder.count({ where: { companyId } })).toBe(before + 1); // only the owner we inserted
    });
});
