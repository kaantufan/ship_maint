import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockRateLimit,
  mockChat,
  mockStreamChat,
  mockCheckChatHealth,
  mockAssertAiQuotaAvailable,
  mockAssertFacilityAccess,
  mockGetAssignedFacilityIds,
  mockResolveWorkOrderCopilotFacility,
  mockGetTenantPrisma,
  mockConversationFindMany,
  mockConversationFindFirst,
  mockConversationDelete,
  mockLogger,
} = vi.hoisted(() => ({
  mockRateLimit: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
  mockChat: vi.fn(),
  mockStreamChat: vi.fn(),
  mockCheckChatHealth: vi.fn(),
  mockAssertAiQuotaAvailable: vi.fn(),
  mockAssertFacilityAccess: vi.fn(),
  mockGetAssignedFacilityIds: vi.fn(),
  mockResolveWorkOrderCopilotFacility: vi.fn(),
  mockGetTenantPrisma: vi.fn(),
  mockConversationFindMany: vi.fn(),
  mockConversationFindFirst: vi.fn(),
  mockConversationDelete: vi.fn(),
  mockLogger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock('../middleware', () => ({
  authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../middleware/requireRole', () => ({
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../middleware/facilityAccess', () => ({
  assertFacilityAccess: mockAssertFacilityAccess,
  getAssignedFacilityIds: mockGetAssignedFacilityIds,
}));
vi.mock('../services/ai/chatService', () => ({
  chat: mockChat,
  streamChat: mockStreamChat,
  checkChatHealth: mockCheckChatHealth,
}));
vi.mock('../services/ai/workOrderCopilotService', () => ({
  resolveWorkOrderCopilotFacility: mockResolveWorkOrderCopilotFacility,
  WorkOrderCopilotError: class WorkOrderCopilotError extends Error {
    statusCode: number;
    code: string;

    constructor(statusCode: number, code: string, message: string) {
      super(message);
      this.statusCode = statusCode;
      this.code = code;
    }
  },
}));
vi.mock('../services/ai/quotaService', () => ({
  assertAiQuotaAvailable: mockAssertAiQuotaAvailable,
}));
vi.mock('../services/ai/costTracker', () => ({
  estimateCost: vi.fn().mockReturnValue(0),
}));
vi.mock('../config/aiConfig', () => ({
  getModelInfo: vi.fn(() => ({ provider: 'openai', chatModel: 'gpt-4o-mini' })),
}));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../queues', () => ({ scheduleDocumentProcessing: vi.fn() }));
vi.mock('../services/facilityScopeService', () => ({
  DOCUMENT_FACILITY_INCLUDE: {},
  FacilityScopeError: class FacilityScopeError extends Error {},
  assertDocumentFacilityAccess: vi.fn(),
}));
vi.mock('../config/logger', () => ({ default: mockLogger }));
vi.mock('express-rate-limit', () => ({ default: mockRateLimit }));

import aiRouter from './ai';
import { requireAIRuntimeEnabled } from '../middleware/aiRuntimeAvailability';
import { ForbiddenError } from '../utils/errors';
import { WorkOrderCopilotError } from '../services/ai/workOrderCopilotService';

function routeHandler(method: 'delete' | 'get' | 'post', path: string) {
  const layer = (aiRouter as any).stack.find(
    (entry: any) => entry.route?.path === path && entry.route.methods[method],
  );
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function request(body: Record<string, unknown> = {}, role = 'VIEWER') {
  return {
    user: {
      id: 'user-1',
      companyId: 'company-1',
      role,
      name: 'User',
      email: 'user@example.com',
    },
    body,
    ip: '127.0.0.1',
  } as any;
}

function jsonResponse() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = vi.fn((statusCode: number) => {
    res.statusCode = statusCode;
    return res;
  });
  res.json = vi.fn((body: unknown) => {
    res.body = body;
    return res;
  });
  return res;
}

function streamResponse() {
  const res: any = new EventEmitter();
  res.writableEnded = false;
  res.headersSent = false;
  res.statusCode = 200;
  res.body = undefined;
  res.setHeader = vi.fn();
  res.flushHeaders = vi.fn();
  res.write = vi.fn().mockReturnValue(true);
  res.status = vi.fn((statusCode: number) => {
    res.statusCode = statusCode;
    return res;
  });
  res.json = vi.fn((body: unknown) => {
    res.body = body;
    return res;
  });
  res.end = vi.fn(() => {
    res.writableEnded = true;
  });
  return res;
}

const statusLimiterOptions = (mockRateLimit.mock.calls as unknown as Array<[any]>)
  .map(call => call[0] as any)
  .find(options => options?.message?.error?.code === 'AI_STATUS_LIMIT');

describe('AI status and streaming route hardening', () => {
  beforeEach(() => {
    mockStreamChat.mockReset();
    mockChat.mockReset();
    mockCheckChatHealth.mockReset();
    mockAssertAiQuotaAvailable.mockReset();
    mockAssertFacilityAccess.mockReset();
    mockGetAssignedFacilityIds.mockReset();
    mockResolveWorkOrderCopilotFacility.mockReset();
    mockGetTenantPrisma.mockReset();
    mockConversationFindMany.mockReset();
    mockConversationFindFirst.mockReset();
    mockConversationDelete.mockReset();
    mockLogger.error.mockClear();
    mockCheckChatHealth.mockResolvedValue({
      healthy: true,
      provider: 'openai',
      embeddingModel: 'text-embedding-3-small',
      chatModel: 'gpt-4o-mini',
    });
    mockAssertAiQuotaAvailable.mockResolvedValue(null);
    mockAssertFacilityAccess.mockResolvedValue(true);
    mockGetAssignedFacilityIds.mockResolvedValue(['facility-1']);
    mockResolveWorkOrderCopilotFacility.mockResolvedValue('facility-from-work-order');
    mockGetTenantPrisma.mockReturnValue({
      ragConversation: {
        findMany: mockConversationFindMany,
        findFirst: mockConversationFindFirst,
        delete: mockConversationDelete,
      },
    });
    mockConversationFindMany.mockResolvedValue([]);
    mockConversationFindFirst.mockResolvedValue(null);
    mockConversationDelete.mockResolvedValue({ id: 'conversation-1' });
  });

  it('uses an authenticated per-user limiter for status polling', () => {
    expect(statusLimiterOptions).toMatchObject({
      windowMs: 60_000,
      max: 12,
      message: {
        error: {
          code: 'AI_STATUS_LIMIT',
        },
      },
      standardHeaders: true,
      legacyHeaders: false,
      validate: false,
    });
    expect(statusLimiterOptions.keyGenerator(request())).toBe('user-1');

    const statusRoute = (aiRouter as any).stack.find(
      (entry: any) => entry.route?.path === '/status' && entry.route.methods.get,
    );
    expect(statusRoute.route.stack).toHaveLength(4);
    expect(statusRoute.route.stack[1].handle).toBe(requireAIRuntimeEnabled);
  });

  it('returns cached provider metadata without tenant or user data', async () => {
    const res = jsonResponse();
    await routeHandler('get', '/status')(request(), res);

    expect(res.body).toEqual({
      success: true,
      data: {
        available: true,
        provider: 'openai',
        models: {
          embedding: 'text-embedding-3-small',
          chat: 'gpt-4o-mini',
        },
        error: undefined,
      },
    });
    expect(JSON.stringify(res.body)).not.toContain('company-1');
    expect(JSON.stringify(res.body)).not.toContain('user-1');
  });

  it('preserves the error contract when the status service fails', async () => {
    mockCheckChatHealth.mockRejectedValue(new Error('private upstream failure'));
    const res = jsonResponse();

    await routeHandler('get', '/status')(request(), res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      error: { code: 'STATUS_ERROR', message: 'Failed to check AI status' },
    });
    expect(JSON.stringify(mockLogger.error.mock.calls)).not.toContain('private upstream failure');
  });

  it('lists only current assigned-facility or unscoped conversations for a non-admin', async () => {
    const conversations = [{ id: 'conversation-1' }];
    mockConversationFindMany.mockResolvedValue(conversations);
    const res = jsonResponse();

    await routeHandler('get', '/conversations')(request(), res);

    expect(mockGetTenantPrisma).toHaveBeenCalledWith('company-1');
    expect(mockGetAssignedFacilityIds).toHaveBeenCalledWith(expect.objectContaining({
      id: 'user-1',
      companyId: 'company-1',
      role: 'VIEWER',
    }));
    expect(mockConversationFindMany).toHaveBeenCalledWith({
      where: {
        userId: 'user-1',
        OR: [
          { facilityId: null },
          { facilityId: { in: ['facility-1'] } },
        ],
      },
      orderBy: { updatedAt: 'desc' },
      take: 20,
    });
    expect(res.body).toEqual({ success: true, data: conversations });
  });

  it.each(['ADMIN', 'SUPER_ADMIN'])('preserves tenant-wide conversation reads for %s', async (role) => {
    const conversations = [{ id: 'conversation-1', facilityId: 'facility-2' }];
    mockConversationFindMany.mockResolvedValue(conversations);
    const res = jsonResponse();

    await routeHandler('get', '/conversations')(request({}, role), res);

    expect(mockGetAssignedFacilityIds).not.toHaveBeenCalled();
    expect(mockConversationFindMany).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      orderBy: { updatedAt: 'desc' },
      take: 20,
    });
    expect(res.body).toEqual({ success: true, data: conversations });
  });

  it('keeps conversation detail reads user-scoped and returns not found safely', async () => {
    const req = request();
    req.params = { id: 'conversation-1' };
    const res = jsonResponse();

    await routeHandler('get', '/conversations/:id')(req, res);
    expect(mockConversationFindFirst).toHaveBeenCalledWith({
      where: { id: 'conversation-1', userId: 'user-1' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'NOT_FOUND', message: 'Conversation not found' },
    });

    mockConversationFindFirst.mockResolvedValue({ id: 'conversation-1' });
    const found = jsonResponse();
    await routeHandler('get', '/conversations/:id')(req, found);
    expect(found.body).toEqual({
      success: true,
      data: { id: 'conversation-1' },
    });
  });

  it('hides facility-bound conversation detail after a non-admin assignment is revoked', async () => {
    mockConversationFindFirst.mockResolvedValue({
      id: 'conversation-1',
      facilityId: 'facility-revoked',
      messages: [{ role: 'assistant', content: 'facility-sensitive answer' }],
    });
    mockAssertFacilityAccess.mockResolvedValue(false);
    const req = request();
    req.params = { id: 'conversation-1' };
    const res = jsonResponse();

    await routeHandler('get', '/conversations/:id')(req, res);

    expect(mockAssertFacilityAccess).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user-1', companyId: 'company-1', role: 'VIEWER' }),
      'facility-revoked',
    );
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'NOT_FOUND', message: 'Conversation not found' },
    });
    expect(JSON.stringify(res.body)).not.toContain('facility-sensitive answer');
  });

  it('preserves tenant-wide facility conversation detail for admins', async () => {
    const conversation = { id: 'conversation-1', facilityId: 'facility-2' };
    mockConversationFindFirst.mockResolvedValue(conversation);
    mockAssertFacilityAccess.mockResolvedValue(false);
    const req = request({}, 'ADMIN');
    req.params = { id: 'conversation-1' };
    const res = jsonResponse();

    await routeHandler('get', '/conversations/:id')(req, res);

    expect(mockAssertFacilityAccess).not.toHaveBeenCalled();
    expect(res.body).toEqual({ success: true, data: conversation });
  });

  it('deletes only a conversation owned by the authenticated user', async () => {
    const req = request();
    req.params = { id: 'conversation-1' };
    mockConversationFindFirst.mockResolvedValue({ id: 'conversation-1' });
    const res = jsonResponse();

    await routeHandler('delete', '/conversations/:id')(req, res);

    expect(mockConversationFindFirst).toHaveBeenCalledWith({
      where: { id: 'conversation-1', userId: 'user-1' },
    });
    expect(mockConversationDelete).toHaveBeenCalledWith({
      where: { id: 'conversation-1' },
    });
    expect(res.body).toEqual({ success: true });
  });

  it('refuses to delete a facility conversation after non-admin assignment revocation', async () => {
    const req = request();
    req.params = { id: 'conversation-1' };
    mockConversationFindFirst.mockResolvedValue({
      id: 'conversation-1',
      facilityId: 'facility-revoked',
    });
    mockAssertFacilityAccess.mockResolvedValue(false);
    const res = jsonResponse();

    await routeHandler('delete', '/conversations/:id')(req, res);

    expect(mockAssertFacilityAccess).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user-1', companyId: 'company-1', role: 'VIEWER' }),
      'facility-revoked',
    );
    expect(mockConversationDelete).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'NOT_FOUND', message: 'Conversation not found' },
    });
  });

  it('allows an assigned non-admin to delete their facility conversation', async () => {
    const req = request();
    req.params = { id: 'conversation-1' };
    mockConversationFindFirst.mockResolvedValue({
      id: 'conversation-1',
      facilityId: 'facility-assigned',
    });
    mockAssertFacilityAccess.mockResolvedValue(true);
    const res = jsonResponse();

    await routeHandler('delete', '/conversations/:id')(req, res);

    expect(mockAssertFacilityAccess).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user-1', companyId: 'company-1', role: 'VIEWER' }),
      'facility-assigned',
    );
    expect(mockConversationDelete).toHaveBeenCalledWith({ where: { id: 'conversation-1' } });
    expect(res.body).toEqual({ success: true });
  });

  it.each(['ADMIN', 'SUPER_ADMIN'])('preserves tenant-admin deletion of owned facility conversations for %s', async (role) => {
    const req = request({}, role);
    req.params = { id: 'conversation-1' };
    mockConversationFindFirst.mockResolvedValue({
      id: 'conversation-1',
      facilityId: 'facility-2',
    });
    const res = jsonResponse();

    await routeHandler('delete', '/conversations/:id')(req, res);

    expect(mockAssertFacilityAccess).not.toHaveBeenCalled();
    expect(mockConversationDelete).toHaveBeenCalledWith({ where: { id: 'conversation-1' } });
    expect(res.body).toEqual({ success: true });
  });

  it.each([
    ['get', '/conversations', mockConversationFindMany, 'LIST_ERROR', 'Failed to list conversations'],
    ['get', '/conversations/:id', mockConversationFindFirst, 'FETCH_ERROR', 'Failed to fetch conversation'],
    ['delete', '/conversations/:id', mockConversationFindFirst, 'DELETE_ERROR', 'Failed to delete conversation'],
  ] as const)(
    'preserves the error contract when %s %s fails',
    async (method, path, failingCall, code, message) => {
      failingCall.mockRejectedValueOnce(new Error('private database failure'));
      const req = request();
      req.params = { id: 'conversation-1' };
      const res = jsonResponse();

      await routeHandler(method, path)(req, res);

      expect(res.statusCode).toBe(500);
      expect(res.body).toEqual({ error: { code, message } });
    },
  );

  it('propagates machine-readable insufficient evidence in non-streaming responses', async () => {
    mockChat.mockResolvedValue({
      content: 'There is not enough relevant facility evidence to answer this question.',
      sources: [],
      confidence: 0,
      code: 'INSUFFICIENT_EVIDENCE',
      conversationId: 'conversation-1',
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
    });
    const res = jsonResponse();

    await routeHandler('post', '/chat')(
      request({ message: 'Question?', chatbotType: 'MANUAL', facilityId: 'facility-1' }),
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      data: {
        code: 'INSUFFICIENT_EVIDENCE',
        sources: [],
        confidence: 0,
        tokensUsed: { prompt: 0, completion: 0, total: 0 },
      },
    });
  });

  it('derives work-order copilot RAG scope from the tenant-scoped work order, never from the client', async () => {
    mockChat.mockResolvedValue({
      content: 'Cited maintenance guidance.',
      sources: [{ sourceType: 'SYSTEM_KB', version: '2026.08.12' }],
      confidence: 0.9,
      conversationId: 'conversation-1',
      tokensUsed: { prompt: 1, completion: 1, total: 2 },
    });
    const res = jsonResponse();

    await routeHandler('post', '/work-order-copilot')(
      request({
        workOrderId: 'work-order-1',
        message: 'What is the safe next step?',
        facilityId: 'attacker-controlled-facility',
      }),
      res,
    );

    expect(mockResolveWorkOrderCopilotFacility).toHaveBeenCalledWith(
      expect.objectContaining({ companyId: 'company-1', id: 'user-1' }),
      'work-order-1',
    );
    expect(mockChat).toHaveBeenCalledWith(
      'What is the safe next step?',
      'MAINTENANCE',
      'company-1',
      'user-1',
      { facilityId: 'facility-from-work-order' },
    );
    expect(res.body).toMatchObject({
      success: true,
      data: { answer: 'Cited maintenance guidance.', sources: [{ sourceType: 'SYSTEM_KB' }] },
    });
  });

  it('rejects invalid work-order copilot input before lookup or AI work', async () => {
    const res = jsonResponse();

    await routeHandler('post', '/work-order-copilot')(
      request({ workOrderId: 'work-order-1', message: '   ' }),
      res,
    );

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      error: { code: 'INVALID_INPUT', message: 'message is required and must be a non-empty string' },
    });
    expect(mockResolveWorkOrderCopilotFacility).not.toHaveBeenCalled();
    expect(mockChat).not.toHaveBeenCalled();
  });

  it.each([
    [{ message: 42, chatbotType: 'HELP' }, 'message is required and must be a string'],
    [{ message: 'x'.repeat(4001), chatbotType: 'HELP' }, 'message must be 4000 characters or less'],
    [{ message: 'Question?', chatbotType: 'UNKNOWN' }, 'chatbotType must be one of: HELP, MANUAL, MAINTENANCE'],
  ])('rejects malformed non-streaming chat before facility or provider work', async (body, message) => {
    const res = jsonResponse();

    await routeHandler('post', '/chat')(request(body), res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: { code: 'INVALID_INPUT', message } });
    expect(mockAssertFacilityAccess).not.toHaveBeenCalled();
    expect(mockChat).not.toHaveBeenCalled();
  });

  it('maps chat authorization, quota, and opaque provider failures to stable error contracts', async () => {
    for (const [error, statusCode, code] of [
      [new ForbiddenError('AI access denied'), 403, 'FORBIDDEN'],
      [new Error('AI_QUOTA_UNAVAILABLE'), 503, 'AI_QUOTA_CHECK_FAILED'],
      [new Error('upstream secret'), 500, 'AI_CHAT_ERROR'],
    ] as const) {
      mockChat.mockRejectedValueOnce(error);
      const res = jsonResponse();

      await routeHandler('post', '/chat')(
        request({ message: 'Question?', chatbotType: 'HELP' }),
        res,
      );

      expect(res.statusCode).toBe(statusCode);
      expect(res.body.error.code).toBe(code);
    }
  });

  it('validates work-order identity and size before lookup', async () => {
    for (const body of [
      { message: 'Question?' },
      { workOrderId: 'work-order-1', message: 'x'.repeat(4001) },
    ]) {
      const res = jsonResponse();
      await routeHandler('post', '/work-order-copilot')(request(body), res);
      expect(res.statusCode).toBe(400);
    }
    expect(mockResolveWorkOrderCopilotFacility).not.toHaveBeenCalled();
  });

  it('preserves scoped copilot failures and hides unexpected service failures', async () => {
    mockResolveWorkOrderCopilotFacility
      .mockRejectedValueOnce(new WorkOrderCopilotError(404, 'WORK_ORDER_NOT_FOUND', 'Work order not found'))
      .mockRejectedValueOnce(new Error('database secret'));

    const scoped = jsonResponse();
    await routeHandler('post', '/work-order-copilot')(
      request({ workOrderId: 'missing', message: 'Question?' }),
      scoped,
    );
    expect(scoped.statusCode).toBe(404);
    expect(scoped.body).toEqual({
      error: { code: 'WORK_ORDER_NOT_FOUND', message: 'Work order not found' },
    });

    const opaque = jsonResponse();
    await routeHandler('post', '/work-order-copilot')(
      request({ workOrderId: 'work-order-1', message: 'Question?' }),
      opaque,
    );
    expect(opaque.statusCode).toBe(500);
    expect(opaque.body.error.code).toBe('AI_WORK_ORDER_COPILOT_ERROR');
  });

  it('forwards only an accepted System KB language to the chat service', async () => {
    mockChat.mockResolvedValue({
      content: 'Cited system guidance.',
      sources: [{ sourceType: 'SYSTEM_KB', version: '2026.08.12' }],
      confidence: 0.9,
      conversationId: 'conversation-1',
      tokensUsed: { prompt: 1, completion: 1, total: 2 },
    });
    const res = jsonResponse();

    await routeHandler('post', '/chat')(
      request({
        message: 'Question?',
        chatbotType: 'MANUAL',
        facilityId: 'facility-1',
        language: 'tr',
      }),
      res,
    );

    expect(mockChat).toHaveBeenCalledWith(
      'Question?',
      'MANUAL',
      'company-1',
      'user-1',
      expect.objectContaining({
        facilityId: 'facility-1',
        systemKbLanguage: 'tr',
      }),
    );
    expect(res.statusCode).toBe(200);
  });

  it.each(['/chat', '/chat/stream'] as const)(
    'rejects an invalid System KB language before AI work on %s',
    async (path) => {
      mockChat.mockResolvedValue({
        content: 'would have been called',
        sources: [],
        confidence: 0,
        conversationId: 'conversation-1',
        tokensUsed: { prompt: 0, completion: 0, total: 0 },
      });
      mockStreamChat.mockImplementation(async function* () {
        yield { content: '', done: true, sources: [] };
      });
      const res = path === '/chat' ? jsonResponse() : streamResponse();

      await routeHandler('post', path)(request({
        message: 'Question?',
        chatbotType: 'MANUAL',
        facilityId: 'facility-1',
        language: 'xx',
      }), res);

      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({
        error: { code: 'INVALID_INPUT', message: 'language must be a supported System KB language' },
      });
      expect(mockChat).not.toHaveBeenCalled();
      expect(mockStreamChat).not.toHaveBeenCalled();
      expect(mockAssertAiQuotaAvailable).not.toHaveBeenCalled();
    },
  );

  it.each([
    { message: '', chatbotType: 'HELP' },
    { message: 'Question?', chatbotType: 'UNKNOWN' },
  ])('rejects malformed streaming chat before quota reservation', async body => {
    const res = streamResponse();
    await routeHandler('post', '/chat/stream')(request(body), res);
    expect(res.statusCode).toBe(400);
    expect(mockAssertAiQuotaAvailable).not.toHaveBeenCalled();
  });

  it('maps streaming quota authorization and availability failures before SSE starts', async () => {
    mockAssertAiQuotaAvailable
      .mockRejectedValueOnce(new ForbiddenError('AI access denied'))
      .mockRejectedValueOnce(new Error('quota database unavailable'));

    const forbidden = streamResponse();
    await routeHandler('post', '/chat/stream')(
      request({ message: 'Question?', chatbotType: 'HELP' }),
      forbidden,
    );
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.body.error.code).toBe('FORBIDDEN');

    const unavailable = streamResponse();
    await routeHandler('post', '/chat/stream')(
      request({ message: 'Question?', chatbotType: 'HELP' }),
      unavailable,
    );
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.body.error.code).toBe('AI_QUOTA_CHECK_FAILED');
    expect(mockStreamChat).not.toHaveBeenCalled();
  });

  it('emits a bounded SSE error after the provider stream fails post-header', async () => {
    mockStreamChat.mockImplementation(async function* () {
      yield { content: 'first', done: false };
      throw new Error('provider secret');
    });
    const res = streamResponse();

    await routeHandler('post', '/chat/stream')(
      request({ message: 'Question?', chatbotType: 'HELP' }),
      res,
    );

    const output = res.write.mock.calls.flat().join('');
    expect(output).toContain('event: error');
    expect(output).toContain('Stream failed');
    expect(output).not.toContain('provider secret');
    expect(mockLogger.error).toHaveBeenCalledWith('AI stream failed', {
      companyId: 'company-1',
      event: 'AI_CHAT_STREAM_ROUTE_FAILED',
    });
  });

  it('rejects facility-less evidence-bound chat before service or quota work', async () => {
    for (const path of ['/chat', '/chat/stream'] as const) {
      for (const chatbotType of ['MANUAL', 'MAINTENANCE'] as const) {
        const res = path === '/chat' ? jsonResponse() : streamResponse();
        await routeHandler('post', path)(request({ message: 'Question?', chatbotType }), res);
        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
          error: {
            code: 'NO_FACILITY_CONTEXT',
            message: 'facilityId is required for facility-scoped RAG chat',
          },
        });
      }
    }
    expect(mockChat).not.toHaveBeenCalled();
    expect(mockStreamChat).not.toHaveBeenCalled();
    expect(mockAssertAiQuotaAvailable).not.toHaveBeenCalled();
  });

  it('rejects unauthorized evidence-bound facilities before service or quota work', async () => {
    mockAssertFacilityAccess.mockResolvedValue(false);
    for (const path of ['/chat', '/chat/stream'] as const) {
      for (const chatbotType of ['MANUAL', 'MAINTENANCE'] as const) {
        const res = path === '/chat' ? jsonResponse() : streamResponse();
        await routeHandler('post', path)(request({
          message: 'Question?', chatbotType, facilityId: 'facility-forbidden',
        }), res);
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({
          error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this facility' },
        });
      }
    }
    expect(mockChat).not.toHaveBeenCalled();
    expect(mockStreamChat).not.toHaveBeenCalled();
    expect(mockAssertAiQuotaAvailable).not.toHaveBeenCalled();
  });

  it('breaks on done and closes the service iterator', async () => {
    const release = vi.fn().mockResolvedValue(undefined);
    const providerClosed = vi.fn();
    mockAssertAiQuotaAvailable.mockResolvedValue({ release });
    mockStreamChat.mockImplementation(async function* (...args: any[]) {
      const options = args[4];
      try {
        yield { content: 'first', done: false };
        yield { content: '', done: true, sources: [], code: 'INSUFFICIENT_EVIDENCE' };
        yield { content: 'must not be written', done: false };
      } finally {
        providerClosed();
        await options.quotaReservation?.release();
      }
    });
    const res = streamResponse();

    await routeHandler('post', '/chat/stream')(
      request({ message: 'Question?', chatbotType: 'HELP' }),
      res,
    );

    const output = res.write.mock.calls.flat().join('');
    expect(output).toContain('"content":"first"');
    expect(output).toContain('"done":true');
    expect(output).toContain('"code":"INSUFFICIENT_EVIDENCE"');
    expect(output).not.toContain('must not be written');
    expect(output).toContain('event: end');
    expect(providerClosed).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });

  it('aborts and closes the service iterator after an early SSE disconnect', async () => {
    const release = vi.fn().mockResolvedValue(undefined);
    const providerClosed = vi.fn();
    let capturedSignal: AbortSignal | undefined;
    let resolveFirstWrite!: () => void;
    const firstWrite = new Promise<void>(resolve => {
      resolveFirstWrite = resolve;
    });
    mockAssertAiQuotaAvailable.mockResolvedValue({ release });
    mockStreamChat.mockImplementation(async function* (...args: any[]) {
      const options = args[4];
      capturedSignal = options.abortSignal;
      try {
        yield { content: 'first', done: false };
        await new Promise<void>(resolve => {
          if (capturedSignal?.aborted) resolve();
          else capturedSignal?.addEventListener('abort', () => resolve(), { once: true });
        });
      } finally {
        providerClosed();
        await options.quotaReservation?.release();
      }
    });
    const res = streamResponse();
    res.write.mockImplementation((payload: string) => {
      if (payload.includes('"content":"first"')) resolveFirstWrite();
      return true;
    });

    const handlerPromise = routeHandler('post', '/chat/stream')(
      request({ message: 'Question?', chatbotType: 'HELP' }),
      res,
    );
    await firstWrite;
    res.emit('close');
    await handlerPromise;

    expect(capturedSignal?.aborted).toBe(true);
    expect(providerClosed).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(res.write.mock.calls.flat().join('')).not.toContain('event: end');
  });

  it('releases an acquired reservation when the client disconnects during quota checking', async () => {
    let resolveQuota!: (reservation: { release: () => Promise<void> }) => void;
    const quotaResult = new Promise<{ release: () => Promise<void> }>(resolve => {
      resolveQuota = resolve;
    });
    const release = vi.fn().mockResolvedValue(undefined);
    mockAssertAiQuotaAvailable.mockReturnValue(quotaResult);
    const res = streamResponse();

    const handlerPromise = routeHandler('post', '/chat/stream')(
      request({ message: 'Question?', chatbotType: 'HELP' }),
      res,
    );
    await Promise.resolve();
    res.emit('close');
    resolveQuota({ release });
    await handlerPromise;

    expect(release).toHaveBeenCalledOnce();
    expect(mockStreamChat).not.toHaveBeenCalled();
    expect(res.setHeader).not.toHaveBeenCalled();
    expect(res.end).not.toHaveBeenCalled();
  });

  it.each(['setHeader', 'flushHeaders'] as const)(
    'releases an unhanded reservation exactly once when SSE %s fails',
    async failingMethod => {
      const release = vi.fn().mockResolvedValue(undefined);
      mockAssertAiQuotaAvailable.mockResolvedValue({ release });
      const res = streamResponse();
      res[failingMethod].mockImplementationOnce(() => {
        throw new Error('socket header setup failed');
      });

      await routeHandler('post', '/chat/stream')(
        request({ message: 'Question?', chatbotType: 'HELP' }),
        res,
      );

      expect(release).toHaveBeenCalledOnce();
      expect(mockStreamChat).not.toHaveBeenCalled();
      expect(JSON.stringify(mockLogger.error.mock.calls)).not.toContain('socket header setup failed');
    },
  );
});
