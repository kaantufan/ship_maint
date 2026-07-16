import { request as sendHttpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { PrismaClient } from '@prisma/client';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import {
    DISABLED_SECURITY_LAB_ADAPTERS,
    NerythApplicationSecurityAuthAdapter,
    PrismaSecurityLabStore,
    createSecurityLab,
    createSecurityLocalListenerPreflight,
    type SecurityLabFixture,
} from './securityLab';

interface HttpResult {
    readonly body: Record<string, unknown>;
    readonly status: number;
}

function closeServer(server: Server): Promise<void> {
    if (!server.listening) return Promise.resolve();
    return new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
    });
}

function requestSecurityBoundary(
    port: number,
    host: string,
    path: string,
    authorization: string,
): Promise<HttpResult> {
    return new Promise((resolve, reject) => {
        const request = sendHttpRequest({
            headers: {
                authorization,
                connection: 'close',
                host,
            },
            host: '127.0.0.1',
            method: 'GET',
            path,
            port,
        }, (response) => {
            const chunks: Buffer[] = [];
            let receivedBytes = 0;
            response.on('data', (chunk: Buffer) => {
                receivedBytes += chunk.length;
                if (receivedBytes > 64 * 1_024) {
                    request.destroy(new Error('Security boundary response exceeded the test limit.'));
                    return;
                }
                chunks.push(chunk);
            });
            response.on('end', () => {
                try {
                    const raw = Buffer.concat(chunks).toString('utf8');
                    const body = raw ? JSON.parse(raw) as Record<string, unknown> : {};
                    resolve({ body, status: response.statusCode ?? 0 });
                } catch {
                    reject(new Error('Security boundary returned invalid JSON.'));
                }
            });
        });
        request.setTimeout(5_000, () => request.destroy(new Error('Security boundary request timed out.')));
        request.once('error', reject);
        request.end();
    });
}

const realHttpIt =
    process.env.SECURITY_REAL_DB_TEST === '1' && process.env.SECURITY_REAL_HTTP_TEST === '1' ? it : it.skip;

describe('real HTTP tenant, facility and role isolation', () => {
    let applicationPrisma: PrismaClient | undefined;
    let fixturePrisma: PrismaClient | undefined;
    let fixture: SecurityLabFixture | undefined;
    let server: Server | undefined;

    afterEach(async () => {
        if (fixture) await fixture.teardown().catch(() => undefined);
        if (server) await closeServer(server).catch(() => undefined);
        if (fixturePrisma) await fixturePrisma.$disconnect();
        if (applicationPrisma) await applicationPrisma.$disconnect();
        fixture = undefined;
        server = undefined;
        fixturePrisma = undefined;
        applicationPrisma = undefined;
    });

    realHttpIt('denies cross-company, cross-facility and insufficient-role requests over a live listener', async () => {
        const databaseUrl = process.env.SECURITY_DATABASE_URL;
        if (!databaseUrl) throw new Error('SECURITY_DATABASE_URL is required for the real HTTP security test.');
        if (process.env.APP_DOMAIN !== 'security.local') {
            throw new Error('APP_DOMAIN=security.local is required for the real HTTP security test.');
        }

        const [
            { PrismaClient: RuntimePrismaClient },
            { resolveTenant },
            { authenticate, _clearUserCacheForTesting },
            { facilityResolver },
            { requireRole },
            { prisma: runtimeApplicationPrisma },
        ] = await Promise.all([
            import('@prisma/client'),
            import('../../middleware/tenantResolver'),
            import('../../middleware/auth'),
            import('../../middleware/facilityResolver'),
            import('../../middleware/requireRole'),
            import('../../config/database'),
        ]);
        applicationPrisma = runtimeApplicationPrisma;
        fixturePrisma = new RuntimePrismaClient({ datasources: { db: { url: databaseUrl } } });

        const app = express();
        app.disable('x-powered-by');
        app.use(express.json({ limit: '16kb' }));
        app.get(
            '/api/security/facilities/:facilityId',
            resolveTenant,
            authenticate,
            facilityResolver,
            requireRole('VIEWER'),
            (request, response) => response.json({
                companyId: request.user!.companyId,
                facilityId: request.facility!.id,
                role: request.user!.role,
            }),
        );
        app.get(
            '/api/security/manager/:facilityId',
            resolveTenant,
            authenticate,
            facilityResolver,
            requireRole('MANAGER'),
            (_request, response) => response.json({ allowed: true }),
        );

        server = app.listen(0, '127.0.0.1');
        await new Promise<void>((resolve, reject) => {
            server!.once('listening', resolve);
            server!.once('error', reject);
        });
        const address = server.address() as AddressInfo;
        const target = `http://127.0.0.1:${address.port}`;
        fixture = await createSecurityLab({
            adapters: DISABLED_SECURITY_LAB_ADAPTERS,
            authAdapter: new NerythApplicationSecurityAuthAdapter(databaseUrl),
            databaseUrl,
            preflight: createSecurityLocalListenerPreflight(server),
            store: new PrismaSecurityLabStore(fixturePrisma, databaseUrl),
            target,
        });

        const companies = await fixturePrisma.company.findMany({
            where: { id: { in: [fixture.companies.companyA.id, fixture.companies.companyB.id] } },
            select: { id: true, subdomain: true },
        });
        const subdomainByCompany = new Map(companies.map((company) => [company.id, company.subdomain]));
        const subdomainA = subdomainByCompany.get(fixture.companies.companyA.id);
        const subdomainB = subdomainByCompany.get(fixture.companies.companyB.id);
        if (!subdomainA || !subdomainB) throw new Error('Disposable tenant subdomains were not materialized.');
        const hostA = `${subdomainA}.security.local`;
        const hostB = `${subdomainB}.security.local`;
        const companyIds = [fixture.companies.companyA.id, fixture.companies.companyB.id];
        const authorizationFor = (identityId: string): string =>
            fixture!.requestContext(identityId).withHeaders((headers) => headers.authorization);
        const adminA = fixture.roles.companyA.ADMIN;
        const managerA = fixture.roles.companyA.MANAGER;
        const technicianA = fixture.roles.companyA.TECHNICIAN;
        const requesterA = fixture.roles.companyA.REQUESTER;

        _clearUserCacheForTesting();
        const acceptedAdmin = await requestSecurityBoundary(
            address.port,
            hostA,
            `/api/security/facilities/${fixture.facilities.facilityA1.id}`,
            authorizationFor(adminA.id),
        );
        expect(acceptedAdmin).toEqual({
            body: {
                companyId: fixture.companies.companyA.id,
                facilityId: fixture.facilities.facilityA1.id,
                role: 'ADMIN',
            },
            status: 200,
        });

        const crossCompanyHost = await requestSecurityBoundary(
            address.port,
            hostB,
            `/api/security/facilities/${fixture.facilities.facilityB1.id}`,
            authorizationFor(adminA.id),
        );
        expect(crossCompanyHost.status).toBe(403);
        expect(crossCompanyHost.body).toMatchObject({ error: { code: 'TENANT_TOKEN_MISMATCH' } });

        const foreignFacilityIdor = await requestSecurityBoundary(
            address.port,
            hostA,
            `/api/security/facilities/${fixture.facilities.facilityB1.id}`,
            authorizationFor(adminA.id),
        );
        expect(foreignFacilityIdor.status).toBe(404);
        expect(foreignFacilityIdor.body).toMatchObject({ error: { code: 'FACILITY_NOT_FOUND' } });

        const acceptedTechnician = await requestSecurityBoundary(
            address.port,
            hostA,
            `/api/security/facilities/${fixture.facilities.facilityA1.id}`,
            authorizationFor(technicianA.id),
        );
        expect(acceptedTechnician.status).toBe(200);

        const unassignedFacility = await requestSecurityBoundary(
            address.port,
            hostA,
            `/api/security/facilities/${fixture.facilities.facilityA2.id}`,
            authorizationFor(technicianA.id),
        );
        expect(unassignedFacility.status).toBe(403);
        expect(unassignedFacility.body).toMatchObject({ error: { code: 'NO_FACILITY_ACCESS' } });

        const insufficientRole = await requestSecurityBoundary(
            address.port,
            hostA,
            `/api/security/manager/${fixture.facilities.facilityA1.id}`,
            authorizationFor(requesterA.id),
        );
        expect(insufficientRole.status).toBe(403);
        expect(insufficientRole.body).toMatchObject({ error: { code: 'INSUFFICIENT_ROLE' } });

        const acceptedManager = await requestSecurityBoundary(
            address.port,
            hostA,
            `/api/security/manager/${fixture.facilities.facilityA2.id}`,
            authorizationFor(managerA.id),
        );
        expect(acceptedManager).toEqual({ body: { allowed: true }, status: 200 });

        expect(await fixture.teardown()).toEqual({ deletedRows: 96, remainingRows: 0 });
        fixture = undefined;
        expect(await fixturePrisma.company.count({
            where: { id: { in: companyIds } },
        })).toBe(0);
    }, 30_000);
});
