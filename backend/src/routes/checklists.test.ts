import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

vi.mock('../middleware', () => ({
  authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../services/checklistService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/checklistService')>();
  return {
    ...actual,
    listTemplates: vi.fn(),
    getTemplate: vi.fn(),
    createTemplate: vi.fn(),
    updateTemplate: vi.fn(),
    cloneTemplate: vi.fn(),
    submitResponse: vi.fn(),
    getResponses: vi.fn(),
  };
});

import router from './checklists';
import * as checklistService from '../services/checklistService';
import { FacilityScopeError } from '../services/facilityScopeService';

type RouteLayer = {
  route?: {
    path: string;
    methods: Record<string, boolean>;
    stack: Array<{ handle: (...args: unknown[]) => unknown }>;
  };
};

function handler(method: string, path: string) {
  const layer = (router as unknown as { stack: RouteLayer[] }).stack.find((entry) =>
    entry.route?.path === path && entry.route.methods[method]
  );
  if (!layer) throw new Error(`Missing route ${method} ${path}`);
  return layer.route!.stack.at(-1)!.handle;
}

describe('checklist route contracts', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['get', '/', 'listTemplates', { query: { facilityId: 'facility-1' } }],
    ['get', '/:id', 'getTemplate', { params: { id: 'template-1' } }],
    ['post', '/', 'createTemplate', { body: { name: 'Departure' } }],
    ['put', '/:id', 'updateTemplate', { params: { id: 'template-1' }, body: { name: 'Arrival' } }],
    ['post', '/:id/clone', 'cloneTemplate', { params: { id: 'template-1' }, body: { name: 'Copy' } }],
    ['post', '/:id/responses', 'submitResponse', { params: { id: 'template-1' }, body: { answers: [] } }],
    ['get', '/work-orders/:woId/responses', 'getResponses', { params: { woId: 'work-order-1' } }],
  ] as const)('%s %s returns the service result', async (method, path, serviceName, request) => {
    const result = { id: `${serviceName}-result` };
    vi.mocked(checklistService[serviceName]).mockResolvedValue(result as never);
    const req = createMockReq({ user: createMockUser(), ...(request as unknown as Record<string, unknown>) });
    const res = createMockRes();

    await handler(method, path)(req, res);

    expect(res.body).toMatchObject({ success: true, data: result });
    expect(res.statusCode).toBe(method === 'post' ? 201 : 200);
  });

  it('returns a typed service error without leaking internals', async () => {
    vi.mocked(checklistService.createTemplate).mockRejectedValue(
      new checklistService.ChecklistContractError(403, 'FACILITY_FORBIDDEN', 'No access'),
    );
    const req = createMockReq({ body: { name: 'Foreign' } });
    const res = createMockRes();

    await handler('post', '/')(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: { code: 'FACILITY_FORBIDDEN', message: 'No access' } });
  });

  it('answers a facility scope refusal with its own 404 instead of 500', async () => {
    vi.mocked(checklistService.getResponses).mockRejectedValue(
      new FacilityScopeError(404, 'WORK_ORDER_NOT_FOUND', 'Work order not found'),
    );
    const req = createMockReq({ params: { woId: 'work-order-1' } });
    const res = createMockRes();

    await handler('get', '/work-orders/:woId/responses')(req, res);

    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: { code: 'WORK_ORDER_NOT_FOUND', message: 'Work order not found' } });
  });

  it('uses the bounded fallback for unknown service failures', async () => {
    vi.mocked(checklistService.getResponses).mockRejectedValue(new Error('database detail'));
    const req = createMockReq({ params: { woId: 'work-order-1' } });
    const res = createMockRes();

    await handler('get', '/work-orders/:woId/responses')(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body.error).toEqual({
      code: 'CHECKLIST_OPERATION_FAILED', message: 'Failed to fetch checklist responses',
    });
  });
});
