import express from 'express';
import type { AddressInfo } from 'node:net';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(),
}));

vi.mock('../config/logger', () => ({
    default: {
        error: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
    },
}));

vi.mock('../middleware', () => ({
    authenticate: (req: any, _res: any, next: any) => {
        req.user = {
            id: 'actor-1',
            companyId: 'company-1',
            name: 'Admin',
            email: 'admin@example.com',
            role: 'ADMIN',
            rank: null,
        };
        next();
    },
    canManagePersonnelMiddleware: (_req: any, _res: any, next: any) => next(),
    checkUserLimit: (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../middleware/auth', () => ({
    invalidateUserCache: vi.fn(),
}));

vi.mock('../services/emailService', () => ({
    sendPasswordResetEmail: vi.fn(),
    sendVerificationEmail: vi.fn(),
}));

vi.mock('../socket/socketServer', () => ({
    disconnectPersonnelSockets: vi.fn(),
}));

import { getTenantPrisma } from '../config/tenantPrisma';
import personnelRouter from './personnel';

type Method = 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface ValidationCase {
    name: string;
    payload: Record<string, unknown>;
    expectedPaths: string[];
}

function uuid(index: number): string {
    return `00000000-0000-4000-8000-${index.toString().padStart(12, '0')}`;
}

async function requestPersonnel(
    method: Method,
    path: string,
    payload: Record<string, unknown>,
) {
    const app = express();
    app.use(express.json());
    app.use('/personnel', personnelRouter);

    const server = app.listen(0);
    await new Promise<void>((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
    });

    try {
        const { port } = server.address() as AddressInfo;
        const response = await fetch(`http://127.0.0.1:${port}${path}`, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });

        return {
            status: response.status,
            body: await response.json() as any,
        };
    } finally {
        await new Promise<void>((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
        });
    }
}

const validationCases: ValidationCase[] = [
    {
        name: 'more than 100 facility IDs',
        payload: { facilityIds: Array.from({ length: 101 }, (_, index) => uuid(index + 1)) },
        expectedPaths: ['facilityIds'],
    },
    {
        name: 'more than 500 part IDs',
        payload: { partIds: Array.from({ length: 501 }, (_, index) => uuid(index + 1)) },
        expectedPaths: ['partIds'],
    },
    {
        name: 'duplicate facility and part IDs',
        payload: {
            facilityIds: [uuid(1), uuid(1)],
            partIds: [uuid(2), uuid(2)],
        },
        expectedPaths: ['facilityIds', 'partIds'],
    },
    {
        name: 'non-UUID facility and part IDs',
        payload: {
            facilityIds: ['not-a-uuid'],
            partIds: ['also-not-a-uuid'],
        },
        expectedPaths: ['facilityIds[0]', 'partIds[0]'],
    },
];

describe(`PUT /personnel/:id assignment validation`, () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it.each(validationCases)('rejects $name before any tenant DB access', async ({
        payload,
        expectedPaths,
    }) => {
        const result = await requestPersonnel('PUT', `/personnel/${uuid(999)}`, {
            ...payload,
        });

        expect(result.status).toBe(400);
        expect(result.body.error).toEqual({
            code: 'VALIDATION_ERROR',
            message: 'Validation failed',
        });
        expect(result.body.details).toEqual(expect.any(Array));

        const paths = result.body.details.map((detail: { path: string }) => detail.path);
        expect(paths).toEqual(expect.arrayContaining(expectedPaths));
        expect(getTenantPrisma).not.toHaveBeenCalled();
    });
});

describe('legacy tenant-access fields on personnel', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('rejects mixed {name,email} PUT payload atomically before any DB access', async () => {
        const result = await requestPersonnel('PUT', `/personnel/${uuid(998)}`, {
            name: 'Renamed',
            email: 'new@example.com',
        });

        expect(result.status).toBe(400);
        expect(result.body.error).toEqual({
            code: 'FIELD_MOVED_TO_TENANT_ACCESS',
            message: expect.any(String),
        });
        expect(getTenantPrisma).not.toHaveBeenCalled();
    });

    it('retires canonical create/invite endpoint before validators or DB access', async () => {
        const result = await requestPersonnel('POST', '/personnel', {
            name: 'New User',
            email: 'new@example.com',
        });

        expect(result.status).toBe(400);
        expect(result.body.error).toEqual({
            code: 'FIELD_MOVED_TO_TENANT_ACCESS',
            message: expect.any(String),
        });
        expect(getTenantPrisma).not.toHaveBeenCalled();
    });

    it('rejects inline email mutation before any DB access', async () => {
        const result = await requestPersonnel('PATCH', `/personnel/${uuid(997)}/inline`, {
            field: 'email',
            value: 'new@example.com',
        });

        expect(result.status).toBe(400);
        expect(result.body.error).toEqual({
            code: 'FIELD_MOVED_TO_TENANT_ACCESS',
            message: expect.any(String),
        });
        expect(getTenantPrisma).not.toHaveBeenCalled();
    });

    it.each([
        ['PATCH', `/personnel/${uuid(996)}/approve`],
        ['POST', '/personnel/bulk-approve'],
        ['POST', `/personnel/${uuid(995)}/reset-password`],
        ['POST', `/personnel/${uuid(994)}/resend-confirmation`],
        ['DELETE', `/personnel/${uuid(993)}`],
        ['POST', '/personnel/bulk-delete'],
        ['POST', '/personnel/restore'],
    ] as const)('retires canonical lifecycle endpoint %s %s before any DB access', async (method, path) => {
        const result = await requestPersonnel(method, path, {});

        expect(result.status).toBe(400);
        expect(result.body.error).toEqual({
            code: 'FIELD_MOVED_TO_TENANT_ACCESS',
            message: expect.any(String),
        });
        expect(getTenantPrisma).not.toHaveBeenCalled();
    });
});
