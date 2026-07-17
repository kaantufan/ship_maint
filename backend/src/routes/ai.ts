import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware';
import { requireRole } from '../middleware/requireRole';
import { assertFacilityAccess } from '../middleware/facilityAccess';
import { chat, streamChat as streamChatSvc, checkChatHealth } from '../services/ai/chatService';
import { getTenantPrisma } from '../config/tenantPrisma';
import { scheduleDocumentProcessing } from '../queues';
import rateLimit from 'express-rate-limit';
import logger from '../config/logger';
import { ForbiddenError } from '../utils/errors';
import { assertAiQuotaAvailable, type AiQuotaReservation } from '../services/ai/quotaService';
import { estimateCost } from '../services/ai/costTracker';
import { getModelInfo } from '../config/aiConfig';
import {
  DOCUMENT_FACILITY_INCLUDE,
  FacilityScopeError,
  assertDocumentFacilityAccess,
} from '../services/facilityScopeService';
import { RedisRateLimitStore, criticalRateLimitFailureMode } from '../middleware/redisRateLimitStore';

const router = Router();
const AI_STREAM_PROVIDER_TIMEOUT_MS = 60_000;
const AI_HEALTH_CACHE_TTL_MS = 30_000;
const AI_HEALTH_PROVIDER_TIMEOUT_MS = 5_000;

type AiHealth = Awaited<ReturnType<typeof checkChatHealth>>;
let cachedAiHealth: { value: AiHealth; expiresAt: number } | null = null;
let aiHealthInFlight: Promise<AiHealth> | null = null;

async function getCachedAiHealth(): Promise<AiHealth> {
  if (cachedAiHealth && cachedAiHealth.expiresAt > Date.now()) return cachedAiHealth.value;
  if (aiHealthInFlight) return aiHealthInFlight;
  let timeout: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => reject(new Error('AI health provider timeout')), AI_HEALTH_PROVIDER_TIMEOUT_MS);
    timeout.unref?.();
  });
  aiHealthInFlight = Promise.race([checkChatHealth(), deadline])
    .then((value) => {
      cachedAiHealth = { value, expiresAt: Date.now() + AI_HEALTH_CACHE_TTL_MS };
      return value;
    })
    .finally(() => {
      if (timeout) clearTimeout(timeout);
      aiHealthInFlight = null;
    });
  return aiHealthInFlight;
}

// --- Rate limiter for AI endpoints ---

// Per-user key — rate-limit kullanici bazli (default IP yerine)
const aiUserKey = (req: Request) => (req as any).user?.id || req.ip || 'anon';

// Anti-burst: kullanici dakikada en fazla 5 AI sorgusu
// P3-05 hardening (12 May 2026): validate:false added for parity with other
// limiters in index.ts — silences express-rate-limit's IP-validation warning
// at boot when running behind a CF→Caddy proxy chain.
const aiRateLimitBurst = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  keyGenerator: aiUserKey,
  store: new RedisRateLimitStore({
    limiterName: 'ai-burst',
    windowMs: 60 * 1000,
    failureMode: criticalRateLimitFailureMode(),
  }),
  message: { error: { code: 'AI_BURST_LIMIT', message: 'Cok hizli istek atiyorsunuz. Lutfen biraz bekleyin.' } },
  standardHeaders: true,
  legacyHeaders: false,
  validate: false});

// Daily cap: kullanici basina gunluk 100 AI sorgusu (anti-abuse + butce kontrolu)
const aiRateLimitDaily = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: 100,
  keyGenerator: aiUserKey,
  store: new RedisRateLimitStore({
    limiterName: 'ai-daily',
    windowMs: 24 * 60 * 60 * 1000,
    failureMode: criticalRateLimitFailureMode(),
  }),
  message: { error: { code: 'AI_DAILY_LIMIT', message: 'Gunluk AI sorgu limitiniz (100) doldu. Yarin tekrar deneyin.' } },
  standardHeaders: true,
  legacyHeaders: false,
  validate: false});

// --- POST /chat ---

const VALID_CHATBOT_TYPES = ['HELP', 'MANUAL', 'MAINTENANCE'] as const;

router.post('/chat', authenticate, requireRole('VIEWER'), aiRateLimitBurst, aiRateLimitDaily, async (req: Request, res: Response) => {
  try {
    const { message, chatbotType, facilityId, conversationId } = req.body;

    if (!message || typeof message !== 'string') {
      return res.status(400).json({
        error: { code: 'INVALID_INPUT', message: 'message is required and must be a string' }});
    }

    if (message.length > 4000) {
      return res.status(400).json({
        error: { code: 'INVALID_INPUT', message: 'message must be 4000 characters or less' }});
    }

    if (!chatbotType || !VALID_CHATBOT_TYPES.includes(chatbotType)) {
      return res.status(400).json({
        error: { code: 'INVALID_INPUT', message: 'chatbotType must be one of: HELP, MANUAL, MAINTENANCE' }});
    }

    if ((chatbotType === 'MANUAL' || chatbotType === 'MAINTENANCE') && !facilityId) {
      return res.status(400).json({
        error: { code: 'NO_FACILITY_CONTEXT', message: 'facilityId is required for facility-scoped RAG chat' }});
    }

    // SB1 fix — facility isolation: a user must not receive RAG context for a
    // facility they cannot access. Reject any client-supplied facilityId the
    // authenticated user is not assigned to (admins may use any facility in their company).
    if (facilityId) {
      const allowed = await assertFacilityAccess(req.user!, facilityId);
      if (!allowed) {
        return res.status(403).json({
          error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this facility' }});
      }
    }

    // Use provider-aware chatService.chat (positional args)
    const result = await chat(
      message,
      chatbotType,
      req.user!.companyId,
      req.user!.id,
      {
        facilityId,
        conversationId}
    );

    res.json({
      success: true,
      data: {
        // chatService returns `content`, but legacy clients expect `answer` — alias both
        answer: result.content,
        content: result.content,
        sources: result.sources,
        confidence: result.confidence,
        conversationId: result.conversationId,
        tokensUsed: result.tokensUsed}});
  } catch (error) {
    logger.error('AI chat failed', { error: error instanceof Error ? error.message : String(error) });
    if (error instanceof ForbiddenError) {
      return res.status(error.statusCode).json({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof Error && error.message === 'AI_QUOTA_UNAVAILABLE') {
      return res.status(503).json({ error: { code: 'AI_QUOTA_CHECK_FAILED', message: 'AI quota could not be checked.' } });
    }
    res.status(500).json({
      error: { code: 'AI_CHAT_ERROR', message: 'Failed to process AI chat request' }});
  }
});

// --- POST /chat/stream — SSE streaming variant of /chat (B-10) ---
router.post('/chat/stream', authenticate, requireRole('VIEWER'), aiRateLimitBurst, aiRateLimitDaily, async (req: Request, res: Response) => {
  const { message, chatbotType, facilityId, conversationId } = req.body;

  if (!message || typeof message !== 'string' || message.length > 4000) {
    return res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'message required (≤4000 chars)' } });
  }
  if (!chatbotType || !VALID_CHATBOT_TYPES.includes(chatbotType)) {
    return res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'chatbotType invalid' } });
  }
  if ((chatbotType === 'MANUAL' || chatbotType === 'MAINTENANCE') && !facilityId) {
    return res.status(400).json({
      error: { code: 'NO_FACILITY_CONTEXT', message: 'facilityId is required for facility-scoped RAG chat' }
    });
  }

  // SB1 fix — facility isolation (must run before SSE headers are flushed)
  if (facilityId) {
    const allowed = await assertFacilityAccess(req.user!, facilityId);
    if (!allowed) {
      return res.status(403).json({ error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this facility' } });
    }
  }

  let quotaReservation: AiQuotaReservation | null;
  try {
    const modelInfo = getModelInfo();
    const estimatedTokens = message.length / 4 + 1500;
    quotaReservation = await assertAiQuotaAvailable(
      req.user!.companyId,
      req.user!.id,
      estimatedTokens,
      estimateCost(modelInfo.provider, modelInfo.chatModel, Math.ceil(estimatedTokens * 0.75), Math.ceil(estimatedTokens * 0.25)),
    );
  } catch (error) {
    if (error instanceof ForbiddenError) return res.status(error.statusCode).json({ error: { code: error.code, message: error.message } });
    return res.status(503).json({ error: { code: 'AI_QUOTA_CHECK_FAILED', message: 'AI quota could not be checked.' } });
  }

  // SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // nginx/caddy: disable buffering
  res.flushHeaders?.();

  // Heartbeat to keep connection alive on proxies
  const heartbeat = setInterval(() => {
    res.write(': ping\n\n');
  }, 15000);

  const providerAbortController = new AbortController();
  const abortProvider = () => {
    if (!providerAbortController.signal.aborted) providerAbortController.abort();
  };
  const providerTimeout = setTimeout(abortProvider, AI_STREAM_PROVIDER_TIMEOUT_MS);
  providerTimeout.unref?.();
  const clearStreamingResources = () => {
    clearInterval(heartbeat);
    clearTimeout(providerTimeout);
    req.off('aborted', handleRequestAbort);
    res.off('close', handleResponseClose);
  };
  function handleRequestAbort() {
    abortProvider();
    clearStreamingResources();
  }
  function handleResponseClose() {
    abortProvider();
    clearStreamingResources();
  }
  req.once('aborted', handleRequestAbort);
  res.once('close', handleResponseClose);

  const cleanup = () => {
    clearStreamingResources();
    if (!res.writableEnded) {
      try { res.end(); } catch { /* connection already closed */ }
    }
  };

  try {
    for await (const chunk of streamChatSvc(
      message,
      chatbotType,
      req.user!.companyId,
      req.user!.id,
      {
        facilityId,
        conversationId,
        quotaReservation: quotaReservation ?? undefined,
        signal: providerAbortController.signal,
      }
    )) {
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      if (chunk.done) break;
    }
    res.write('event: end\ndata: {}\n\n');
  } catch (error) {
    logger.error('AI stream failed', { error: error instanceof Error ? error.message : String(error) });
    res.write(`event: error\ndata: ${JSON.stringify({ message: 'Stream failed' })}\n\n`);
  } finally {
    cleanup();
  }
});

// --- POST /embed-document ---

router.post('/embed-document', authenticate, requireRole('MANAGER'), aiRateLimitBurst, aiRateLimitDaily, async (req: Request, res: Response) => {
  try {
    const { documentId } = req.body;

    if (!documentId || typeof documentId !== 'string') {
      return res.status(400).json({
        error: { code: 'INVALID_INPUT', message: 'documentId is required' }});
    }

    // Verify document belongs to the company
    const tenantDb = getTenantPrisma(req.user!.companyId);
    const document = await tenantDb.document.findFirst({
      where: { id: documentId },
      include: DOCUMENT_FACILITY_INCLUDE});

    if (!document) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Document not found' }});
    }

    let docFacilityId: string | null;
    try {
      docFacilityId = await assertDocumentFacilityAccess(tenantDb, req.user!, document);
    } catch (error) {
      if (!(error instanceof FacilityScopeError)) throw error;
      return res.status(403).json({
        error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this facility' }});
    }
    // RAG reads are always facility-bound. A truly unlinked document may remain
    // downloadable, but it cannot create a globally visible NULL embedding.
    if (!docFacilityId) {
      return res.status(409).json({
        error: {
          code: 'FACILITY_REQUIRED_FOR_EMBEDDING',
          message: 'Document must belong to a facility before embedding',
        }});
    }

    // Queue the document for async embedding via BullMQ
    const job = await scheduleDocumentProcessing({
      documentId,
      companyId: req.user!.companyId,
      facilityId: docFacilityId,
      filePath: document.filePath,
      fileType: document.fileType,
      fileName: document.title || document.fileName || 'untitled',
      uploadedById: req.user!.id,
      category: document.category});

    if (!job) {
      return res.status(503).json({
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Document processing queue is not available. Redis may be offline.' }});
    }

    logger.info('Document embedding job queued', { documentId, jobId: job.id });

    res.json({
      success: true,
      data: {
        status: 'queued',
        documentId,
        jobId: job.id,
        message: 'Document embedding will be processed asynchronously'}});
  } catch (error) {
    logger.error('Document embedding request failed', {
      error: error instanceof Error ? error.message : String(error)});
    res.status(500).json({
      error: { code: 'EMBED_ERROR', message: 'Failed to queue document for embedding' }});
  }
});

// --- GET /conversations ---

router.get('/conversations', authenticate, async (req: Request, res: Response) => {
  try {
    const tenantDb = getTenantPrisma(req.user!.companyId);
    const conversations = await tenantDb.ragConversation.findMany({
      where: { userId: req.user!.id },
      orderBy: { updatedAt: 'desc' },
      take: 20});

    res.json({ success: true, data: conversations });
  } catch (error) {
    logger.error('Failed to list conversations', {
      error: error instanceof Error ? error.message : String(error)});
    res.status(500).json({
      error: { code: 'LIST_ERROR', message: 'Failed to list conversations' }});
  }
});

// --- GET /conversations/:id ---

router.get('/conversations/:id', authenticate, async (req: Request, res: Response) => {
  try {
    const tenantDb = getTenantPrisma(req.user!.companyId);
    const conversation = await tenantDb.ragConversation.findFirst({
      where: { id: req.params.id, userId: req.user!.id }});

    if (!conversation) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Conversation not found' }});
    }

    res.json({ success: true, data: conversation });
  } catch (error) {
    logger.error('Failed to get conversation', {
      error: error instanceof Error ? error.message : String(error)});
    res.status(500).json({
      error: { code: 'FETCH_ERROR', message: 'Failed to fetch conversation' }});
  }
});

// --- DELETE /conversations/:id ---
router.delete('/conversations/:id', authenticate, async (req: Request, res: Response) => {
  try {
    const db = getTenantPrisma(req.user!.companyId);
    const conversation = await db.ragConversation.findFirst({
      where: { id: req.params.id, userId: req.user!.id }});
    if (!conversation) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Conversation not found' }});
    }
    await db.ragConversation.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch (error) {
    logger.error('Failed to delete conversation', {
      error: error instanceof Error ? error.message : String(error)});
    res.status(500).json({
      error: { code: 'DELETE_ERROR', message: 'Failed to delete conversation' }});
  }
});

// --- GET /status — provider-aware health check ---
router.get('/status', authenticate, requireRole('VIEWER'), aiRateLimitBurst, aiRateLimitDaily, async (_req: Request, res: Response) => {
  try {
    const health = await getCachedAiHealth();
    res.json({
      success: true,
      data: {
        available: health.healthy,
        provider: health.provider,
        models: {
          embedding: process.env.OPENAI_EMBEDDING_MODEL || process.env.OLLAMA_EMBEDDING_MODEL || 'text-embedding-3-small',
          chat: health.chatModel},
        error: health.error}});
  } catch (error) {
    logger.error('AI status check failed', { error });
    res.status(500).json({
      error: { code: 'STATUS_ERROR', message: 'Failed to check AI status' }});
  }
});

export default router;
