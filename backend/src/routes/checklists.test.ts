import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    db: { checklistTemplate: {} },
    service: {
        listTemplates: vi.fn(),
        getTemplate: vi.fn(),
        createTemplate: vi.fn(),
        updateTemplate: vi.fn(),
        cloneTemplate: vi.fn(),
        submitResponse: vi.fn(),
        getResponses: vi.fn(),
    },
}));

vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
    requireRole: () => (
        _req: unknown,
        _res: unknown,
        next: () => void,
    ) => next(),
}));
vi.mock('../services/checklistService', () => mocks.service);
vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(() => mocks.db),
}));

import router from './checklists';
import { FacilityScopeError } from '../services/facilityScopeService';

type Method = 'get' | 'post' | 'put';

function response() {
    return {
        statusCode: 200,
        body: undefined as unknown,
        status(code: number) {
            this.statusCode = code;
            return this;
        },
        json(body: unknown) {
            this.body = body;
            return this;
        },
    };
}

function request(overrides: Record<string, unknown> = {}) {
    return {
        user: { id: 'user-1', companyId: 'company-1', role: 'MANAGER' },
        params: {},
        query: {},
        body: {},
        ...overrides,
    };
}

function handler(method: Method, path: string) {
    const layer = (router as unknown as {
        stack: Array<{
            route?: {
                path: string;
                methods: Record<string, boolean>;
                stack: Array<{ handle: (...args: unknown[]) => unknown }>;
            };
        }>;
    }).stack.find((entry) => entry.route?.path === path && entry.route.methods[method]);
    if (!layer?.route) throw new Error(`${method.toUpperCase()} ${path} missing`);
    return layer.route.stack.at(-1)!.handle;
}

async function call(method: Method, path: string, req = request()) {
    const res = response();
    await handler(method, path)(req, res);
    return res;
}

describe('checklist routes', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.service.listTemplates.mockResolvedValue([{ id: 'template-1' }]);
        mocks.service.getTemplate.mockResolvedValue({ id: 'template-1' });
        mocks.service.createTemplate.mockResolvedValue({ id: 'template-1' });
        mocks.service.updateTemplate.mockResolvedValue({ id: 'template-1' });
        mocks.service.cloneTemplate.mockResolvedValue({ id: 'template-2' });
        mocks.service.submitResponse.mockResolvedValue({ id: 'response-1' });
        mocks.service.getResponses.mockResolvedValue([{ id: 'response-1' }]);
    });

    it('lists templates with optional facility scope', async () => {
        await call('get', '/', request({ query: { facilityId: 'facility-1' } }));
        expect(mocks.service.listTemplates).toHaveBeenCalledWith(
            mocks.db,
            expect.objectContaining({ companyId: 'company-1' }),
            'facility-1',
        );
        await call('get', '/');
        expect(mocks.service.listTemplates).toHaveBeenLastCalledWith(
            mocks.db,
            expect.objectContaining({ companyId: 'company-1' }),
            undefined,
        );
    });

    it('preserves typed facility and transaction conflicts', async () => {
        mocks.service.createTemplate.mockRejectedValueOnce(
            new FacilityScopeError(409, 'CHECKLIST_TRANSACTION_CONFLICT', 'retry'),
        );
        const res = await call('post', '/', request({ body: { name: 'Safety' } }));
        expect(res.statusCode).toBe(409);
        expect(res.body).toEqual({
            error: { code: 'CHECKLIST_TRANSACTION_CONFLICT', message: 'retry' },
        });
    });

    it.each([
        ['get', '/', 'listTemplates', 'Failed to fetch checklist templates'],
        ['get', '/:id', 'getTemplate', 'Failed to fetch checklist template'],
        ['post', '/', 'createTemplate', 'Failed to create checklist template'],
        ['put', '/:id', 'updateTemplate', 'Failed to update checklist template'],
        ['post', '/:id/clone', 'cloneTemplate', 'Failed to clone checklist template'],
        ['post', '/:id/responses', 'submitResponse', 'Failed to submit checklist response'],
        ['get', '/work-orders/:woId/responses', 'getResponses', 'Failed to fetch checklist responses'],
    ] as const)('maps %s %s service failure', async (
        method,
        path,
        service,
        message,
    ) => {
        mocks.service[service].mockRejectedValueOnce(new Error('database down'));
        const res = await call(method, path, request({
            params: { id: 'template-1', woId: 'wo-1' },
        }));
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: {
                code: expect.any(String),
                message,
            },
        });
    });

    it('returns single template success and not-found', async () => {
        let res = await call('get', '/:id', request({ params: { id: 'template-1' } }));
        expect(res.body).toEqual({ success: true, data: { id: 'template-1' } });
        mocks.service.getTemplate.mockResolvedValueOnce(null);
        res = await call('get', '/:id', request({ params: { id: 'missing' } }));
        expect(res.statusCode).toBe(404);
    });

    it('creates and updates templates including update not-found', async () => {
        let res = await call('post', '/', request({ body: { name: 'Safety' } }));
        expect(res.statusCode).toBe(201);
        expect(mocks.service.createTemplate).toHaveBeenCalledWith(
            mocks.db,
            expect.objectContaining({ companyId: 'company-1' }),
            { name: 'Safety' },
        );

        res = await call('put', '/:id', request({
            params: { id: 'template-1' },
            body: { name: 'Updated' },
        }));
        expect(mocks.service.updateTemplate).toHaveBeenCalledWith(
            mocks.db,
            expect.objectContaining({ companyId: 'company-1' }),
            'template-1',
            { name: 'Updated' },
        );
        expect(res.statusCode).toBe(200);

        mocks.service.updateTemplate.mockResolvedValueOnce(null);
        res = await call('put', '/:id', request({
            params: { id: 'missing' },
        }));
        expect(res.statusCode).toBe(404);
    });

    it('clones with explicit and default names and handles missing templates', async () => {
        let res = await call('post', '/:id/clone', request({
            params: { id: 'template-1' },
            body: { name: 'Copy 2' },
        }));
        expect(res.statusCode).toBe(201);
        expect(mocks.service.cloneTemplate).toHaveBeenCalledWith(
            mocks.db,
            expect.objectContaining({ companyId: 'company-1' }),
            'template-1',
            'Copy 2',
        );

        await call('post', '/:id/clone', request({
            params: { id: 'template-1' },
        }));
        expect(mocks.service.cloneTemplate).toHaveBeenLastCalledWith(
            mocks.db,
            expect.objectContaining({ companyId: 'company-1' }),
            'template-1',
            'Copy',
        );

        mocks.service.cloneTemplate.mockResolvedValueOnce(null);
        res = await call('post', '/:id/clone', request({
            params: { id: 'missing' },
        }));
        expect(res.statusCode).toBe(404);
    });

    it('submits user-attributed responses and lists work-order responses', async () => {
        let res = await call('post', '/:id/responses', request({
            params: { id: 'template-1' },
            body: { answers: [{ value: true }] },
        }));
        expect(res.statusCode).toBe(201);
        expect(mocks.service.submitResponse).toHaveBeenCalledWith(
            mocks.db,
            expect.objectContaining({ companyId: 'company-1' }),
            {
                answers: [{ value: true }],
                templateId: 'template-1',
                submittedById: 'user-1',
            },
        );

        res = await call('get', '/work-orders/:woId/responses', request({
            params: { woId: 'wo-1' },
        }));
        expect(mocks.service.getResponses).toHaveBeenCalledWith(
            mocks.db,
            expect.objectContaining({ companyId: 'company-1' }),
            'wo-1',
        );
        expect(res.body).toEqual({
            success: true,
            data: [{ id: 'response-1' }],
        });
    });
});
