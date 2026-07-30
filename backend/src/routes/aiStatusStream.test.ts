import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockRateLimit,
  mockChat,
  mockStreamChat,
  mockCheckChatHealth,
  mockAssertAiQuotaAvailable,
  mockAssertFacilityAccess,
  mockGetTenantPrisma,
  mockConversationFindMany,
  mockConversationFindFirst,
  mockConversationDelete,
  mockIsGroundedChatEnabled,
  mockLimiterInvoke,
  mockLimiterStoreConsume,
  mockLogger,
} = vi.hoisted(() => {
  const limiterInvoke = vi.fn();
  const limiterStoreConsume = vi.fn();
  return {
  mockRateLimit: vi.fn((options: unknown) => (
    _req: unknown,
    _res: unknown,
    next: () => void,
  ) => {
    const code = (options as {
      message?: { error?: { code?: string } };
    })?.message?.error?.code;
    limiterInvoke(code);
    limiterStoreConsume(code);
    next();
  }),
  mockChat: vi.fn(),
  mockStreamChat: vi.fn(),
  mockCheckChatHealth: vi.fn(),
  mockAssertAiQuotaAvailable: vi.fn(),
  mockAssertFacilityAccess: vi.fn(),
  mockGetTenantPrisma: vi.fn(),
  mockConversationFindMany: vi.fn(),
  mockConversationFindFirst: vi.fn(),
  mockConversationDelete: vi.fn(),
  mockIsGroundedChatEnabled: vi.fn(),
  mockLimiterInvoke: limiterInvoke,
  mockLimiterStoreConsume: limiterStoreConsume,
  mockLogger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
  };
});

vi.mock('../middleware', () => ({
  authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../middleware/requireRole', () => ({
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../middleware/facilityAccess', () => ({ assertFacilityAccess: mockAssertFacilityAccess }));
vi.mock('../services/ai/chatService', () => ({
  chat: mockChat,
  streamChat: mockStreamChat,
  checkChatHealth: mockCheckChatHealth,
}));
vi.mock('../services/ai/quotaService', () => ({
  assertAiQuotaAvailable: mockAssertAiQuotaAvailable,
}));
vi.mock('../services/ai/costTracker', () => ({
  estimateCost: vi.fn().mockReturnValue(0),
}));
vi.mock('../config/aiConfig', () => ({
  getModelInfo: vi.fn(() => ({ provider: 'openai', chatModel: 'gpt-4o-mini' })),
  isGroundedChatEnabled: mockIsGroundedChatEnabled,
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

import aiRouter, { rejectDisabledGroundedChat } from './ai';
import { aiRateLimitBurst, aiRateLimitDaily } from '../middleware/aiRateLimits';

function routeHandler(method: 'delete' | 'get' | 'post', path: string) {
  const layer = (aiRouter as any).stack.find(
    (entry: any) => entry.route?.path === path && entry.route.methods[method],
  );
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function routeStack(method: 'delete' | 'get' | 'post', path: string) {
  type TestMiddleware = (
    req: unknown,
    res: unknown,
    next: (error?: unknown) => Promise<void>,
  ) => unknown;
  interface TestRouteLayer {
    route?: {
      path: string;
      methods: Record<string, boolean>;
      stack: Array<{ handle: TestMiddleware }>;
    };
  }
  const layers = (aiRouter as unknown as { stack: TestRouteLayer[] }).stack;
  const layer = layers.find(
    entry => entry.route?.path === path && entry.route.methods[method],
  );
  if (!layer?.route) throw new Error(`Missing ${method.toUpperCase()} ${path} route`);
  return layer.route.stack.map(entry => entry.handle);
}

async function dispatchRouteStack(
  method: 'delete' | 'get' | 'post',
  path: string,
  req: unknown,
  res: unknown,
): Promise<void> {
  const stack = routeStack(method, path);
  let index = 0;
  const next = async (error?: unknown): Promise<void> => {
    if (error) throw error;
    const middleware = stack[index++];
    if (middleware) await middleware(req, res, next);
  };
  await next();
}

function request(body: Record<string, unknown> = {}) {
  return {
    user: {
      id: 'user-1',
      companyId: 'company-1',
      role: 'VIEWER',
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
const GROUNDED_CHAT_DISABLED_RESPONSE = {
  error: {
    code: 'AI_GROUNDED_CHAT_DISABLED',
    message: 'Grounded AI chat is temporarily unavailable.',
  },
};

describe('AI status and streaming route hardening', () => {
  beforeEach(() => {
    mockStreamChat.mockReset();
    mockChat.mockReset();
    mockCheckChatHealth.mockReset();
    mockAssertAiQuotaAvailable.mockReset();
    mockAssertFacilityAccess.mockReset();
    mockGetTenantPrisma.mockReset();
    mockConversationFindMany.mockReset();
    mockConversationFindFirst.mockReset();
    mockConversationDelete.mockReset();
    mockIsGroundedChatEnabled.mockReset();
    mockLimiterInvoke.mockClear();
    mockLimiterStoreConsume.mockClear();
    mockLogger.error.mockClear();
    mockCheckChatHealth.mockResolvedValue({
      healthy: true,
      provider: 'openai',
      embeddingModel: 'text-embedding-3-small',
      chatModel: 'gpt-4o-mini',
    });
    mockAssertAiQuotaAvailable.mockResolvedValue(null);
    mockAssertFacilityAccess.mockResolvedValue(true);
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
    mockIsGroundedChatEnabled.mockReturnValue(true);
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
    expect(statusRoute.route.stack).toHaveLength(3);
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
        capabilities: {
          groundedChat: true,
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

  it('lists only the authenticated user conversations in recency order', async () => {
    const conversations = [{ id: 'conversation-1' }];
    mockConversationFindMany.mockResolvedValue(conversations);
    const res = jsonResponse();

    await routeHandler('get', '/conversations')(request(), res);

    expect(mockGetTenantPrisma).toHaveBeenCalledWith('company-1');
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

  it.each(['/chat', '/chat/stream'] as const)(
    'fails grounded %s closed before facility, quota, provider, DB, conversation, or SSE work',
    async path => {
      mockIsGroundedChatEnabled.mockReturnValue(false);
      const res = path === '/chat' ? jsonResponse() : streamResponse();

      await dispatchRouteStack('post', path,
        request({
          message: 'Question?',
          chatbotType: 'MANUAL',
          facilityId: 'facility-1',
          conversationId: 'conversation-private',
        }),
        res,
      );

      expect(res.statusCode).toBe(503);
      expect(res.body).toEqual({
        error: {
          code: 'AI_GROUNDED_CHAT_DISABLED',
          message: 'Grounded AI chat is temporarily unavailable.',
        },
      });
      expect(mockAssertFacilityAccess).not.toHaveBeenCalled();
      expect(mockAssertAiQuotaAvailable).not.toHaveBeenCalled();
      expect(mockChat).not.toHaveBeenCalled();
      expect(mockStreamChat).not.toHaveBeenCalled();
      expect(mockGetTenantPrisma).not.toHaveBeenCalled();
      if (path === '/chat/stream') {
        expect(res.setHeader).not.toHaveBeenCalled();
        expect(res.flushHeaders).not.toHaveBeenCalled();
        expect(res.write).not.toHaveBeenCalled();
      }
    },
  );

  it.each(['/chat', '/chat/stream'] as const)(
    'places the grounded kill-switch before both cost-bearing limiters on %s',
    path => {
      const stack = routeStack('post', path);
      type StackEntry = (typeof stack)[number];
      expect(stack.indexOf(rejectDisabledGroundedChat as unknown as StackEntry)).toBe(2);
      expect(stack.indexOf(aiRateLimitBurst as unknown as StackEntry)).toBe(3);
      expect(stack.indexOf(aiRateLimitDaily as unknown as StackEntry)).toBe(4);
    },
  );

  it('repeated disabled grounded requests never invoke or consume either limiter', async () => {
    mockIsGroundedChatEnabled.mockReturnValue(false);

    for (const path of ['/chat', '/chat/stream'] as const) {
      for (const chatbotType of ['MANUAL', 'MAINTENANCE'] as const) {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const res = path === '/chat' ? jsonResponse() : streamResponse();
          await dispatchRouteStack(
            'post',
            path,
            request({
              message: 'Question?',
              chatbotType,
              facilityId: 'facility-1',
            }),
            res,
          );
          expect(res.statusCode).toBe(503);
          expect(res.body).toEqual(GROUNDED_CHAT_DISABLED_RESPONSE);
          if (path === '/chat/stream') {
            expect(res.setHeader).not.toHaveBeenCalled();
            expect(res.flushHeaders).not.toHaveBeenCalled();
          }
        }
      }
    }

    expect(mockLimiterInvoke).not.toHaveBeenCalled();
    expect(mockLimiterStoreConsume).not.toHaveBeenCalled();
    expect(mockAssertFacilityAccess).not.toHaveBeenCalled();
    expect(mockAssertAiQuotaAvailable).not.toHaveBeenCalled();
    expect(mockChat).not.toHaveBeenCalled();
    expect(mockStreamChat).not.toHaveBeenCalled();
  });

  it('keeps HELP chat available and routes normal and SSE calls through both limiters', async () => {
    mockIsGroundedChatEnabled.mockReturnValue(false);
    mockChat.mockResolvedValue({
      content: 'Help answer',
      sources: [],
      confidence: 1,
      conversationId: 'conversation-1',
      tokensUsed: { prompt: 1, completion: 1, total: 2 },
    });
    mockAssertAiQuotaAvailable.mockResolvedValue({
      release: vi.fn().mockResolvedValue(undefined),
      retainUntilExpiry: vi.fn(),
    });
    mockStreamChat.mockImplementation(async function* () {
      yield {
        content: '',
        done: true,
        sources: [],
        confidence: 1,
        conversationId: 'conversation-1',
      };
    });

    const normalRes = jsonResponse();
    await dispatchRouteStack('post', '/chat',
      request({ message: 'How do I use Neryth?', chatbotType: 'HELP' }),
      normalRes,
    );
    const streamRes = streamResponse();
    await dispatchRouteStack('post', '/chat/stream',
      request({ message: 'How do I use Neryth?', chatbotType: 'HELP' }),
      streamRes,
    );

    expect(normalRes.statusCode).toBe(200);
    expect(mockChat).toHaveBeenCalledOnce();
    expect(mockStreamChat).toHaveBeenCalledOnce();
    expect(mockLimiterInvoke.mock.calls.map(call => call[0])).toEqual([
      'AI_BURST_LIMIT',
      'AI_DAILY_LIMIT',
      'AI_BURST_LIMIT',
      'AI_DAILY_LIMIT',
    ]);
    expect(mockLimiterStoreConsume.mock.calls.map(call => call[0])).toEqual([
      'AI_BURST_LIMIT',
      'AI_DAILY_LIMIT',
      'AI_BURST_LIMIT',
      'AI_DAILY_LIMIT',
    ]);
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
