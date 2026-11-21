import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware';
import { requireRole } from '../middleware/requireRole';
import { assertFacilityAccess, getAssignedFacilityIds } from '../middleware/facilityAccess';
import { chat, streamChat as streamChatSvc, checkChatHealth } from '../services/ai/chatService';
import { getTenantPrisma } from '../config/tenantPrisma';
import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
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
import {
  isDocumentRagEligible,
  queueDocumentRagIndex,
} from '../services/ai/documentRagIndexState';
import {
  aiRateLimitBurst,
  aiRateLimitDaily,
  aiUserRateLimitKey,
} from '../middleware/aiRateLimits';
import {
  SYSTEM_KB_LANGUAGES,
  type SystemKbLanguage,
} from '../services/ai/systemKbIngestionService';
import {
  WorkOrderCopilotError,
  resolveWorkOrderCopilotFacility,
} from '../services/ai/workOrderCopilotService';
import { requireAIRuntimeEnabled } from '../middleware/aiRuntimeAvailability';

const router = Router();

// --- Rate limiter for AI endpoints ---

// Status polling is cheaper than chat but still reaches the provider when the
// short service cache expires. Keep it user-scoped and bounded independently.
const aiStatusRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 12,
  keyGenerator: aiUserRateLimitKey,
  store: createRateLimitStore('ai-status'),
  message: { error: { code: 'AI_STATUS_LIMIT', message: 'Too many AI status checks. Please try again shortly.' } },
  standardHeaders: true,
  legacyHeaders: false,
  validate: false});

// --- POST /chat ---

const VALID_CHATBOT_TYPES = ['HELP', 'MANUAL', 'MAINTENANCE'] as const;

function isSystemKbLanguage(value: unknown): value is SystemKbLanguage {
  return typeof value === 'string'
    && SYSTEM_KB_LANGUAGES.includes(value as SystemKbLanguage);
}

function isTenantAdmin(role: string): boolean {
  return role === 'ADMIN' || role === 'SUPER_ADMIN';
}

router.post('/chat', authenticate, requireAIRuntimeEnabled, requireRole('VIEWER'), aiRateLimitBurst, aiRateLimitDaily, async (req: Request, res: Response) => {
  try {
    const { message, chatbotType, facilityId, conversationId, language } = req.body;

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

    if (language !== undefined && !isSystemKbLanguage(language)) {
      return res.status(400).json({
        error: { code: 'INVALID_INPUT', message: 'language must be a supported System KB language' },
      });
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
        conversationId,
        ...(language === undefined ? {} : { systemKbLanguage: language }),
      }
    );

    res.json({
      success: true,
      data: {
        // chatService returns `content`, but legacy clients expect `answer` — alias both
        answer: result.content,
        content: result.content,
        sources: result.sources,
        confidence: result.confidence,
        code: result.code,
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

// --- POST /work-order-copilot ---
// This deliberately accepts no facilityId. The work order is fetched through
// the tenant client first, then its facility is independently authorized.
router.post('/work-order-copilot', authenticate, requireAIRuntimeEnabled, requireRole('VIEWER'), aiRateLimitBurst, aiRateLimitDaily, async (req: Request, res: Response) => {
  try {
    const { workOrderId, message } = req.body;

    if (!workOrderId || typeof workOrderId !== 'string') {
      return res.status(400).json({
        error: { code: 'INVALID_INPUT', message: 'workOrderId is required and must be a string' },
      });
    }

    if (!message || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({
        error: { code: 'INVALID_INPUT', message: 'message is required and must be a non-empty string' },
      });
    }

    if (message.length > 4000) {
      return res.status(400).json({
        error: { code: 'INVALID_INPUT', message: 'message must be 4000 characters or less' },
      });
    }

    const facilityId = await resolveWorkOrderCopilotFacility(req.user!, workOrderId);
    const result = await chat(
      message,
      'MAINTENANCE',
      req.user!.companyId,
      req.user!.id,
      { facilityId },
    );

    return res.json({
      success: true,
      data: {
        answer: result.content,
        content: result.content,
        sources: result.sources,
        confidence: result.confidence,
        code: result.code,
        conversationId: result.conversationId,
        tokensUsed: result.tokensUsed,
      },
    });
  } catch (error) {
    if (error instanceof WorkOrderCopilotError) {
      return res.status(error.statusCode).json({
        error: { code: error.code, message: error.message },
      });
    }

    logger.error('Work-order copilot request failed', {
      event: 'AI_WORK_ORDER_COPILOT_FAILED',
      companyId: req.user?.companyId,
    });
    return res.status(500).json({
      error: { code: 'AI_WORK_ORDER_COPILOT_ERROR', message: 'Failed to process work-order copilot request' },
    });
  }
});

// --- POST /chat/stream — SSE streaming variant of /chat (B-10) ---
router.post('/chat/stream', authenticate, requireAIRuntimeEnabled, requireRole('VIEWER'), aiRateLimitBurst, aiRateLimitDaily, async (req: Request, res: Response) => {
  const { message, chatbotType, facilityId, conversationId, language } = req.body;

  if (!message || typeof message !== 'string' || message.length > 4000) {
    return res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'message required (≤4000 chars)' } });
  }
  if (!chatbotType || !VALID_CHATBOT_TYPES.includes(chatbotType)) {
    return res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'chatbotType invalid' } });
  }
  if (language !== undefined && !isSystemKbLanguage(language)) {
    return res.status(400).json({
      error: { code: 'INVALID_INPUT', message: 'language must be a supported System KB language' },
    });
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

  const abortController = new AbortController();
  let quotaReservation: AiQuotaReservation | null = null;
  let reservationHandedOff = false;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let sseStarted = false;
  let streamCompleted = false;
  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (heartbeat) clearInterval(heartbeat);
    res.off('close', handleConnectionClose);
    if (!res.writableEnded && !abortController.signal.aborted) {
      try { res.end(); } catch { /* connection already closed */ }
    }
  };
  const handleConnectionClose = () => {
    if (!streamCompleted) abortController.abort();
    cleanup();
  };

  res.on('close', handleConnectionClose);

  try {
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
      if (abortController.signal.aborted) return;
      if (error instanceof ForbiddenError) {
        return res.status(error.statusCode).json({ error: { code: error.code, message: error.message } });
      }
      return res.status(503).json({ error: { code: 'AI_QUOTA_CHECK_FAILED', message: 'AI quota could not be checked.' } });
    }

    // A close can race with quota acquisition. Do not flush headers or hand
    // ownership to a generator after the client has already disconnected.
    if (abortController.signal.aborted) return;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // nginx/caddy: disable buffering
    sseStarted = true;
    res.flushHeaders?.();

    heartbeat = setInterval(() => {
      res.write(': ping\n\n');
    }, 15000);

    const serviceStream = streamChatSvc(
      message,
      chatbotType,
      req.user!.companyId,
      req.user!.id,
      {
        facilityId,
        conversationId,
        ...(language === undefined ? {} : { systemKbLanguage: language }),
        quotaReservation: quotaReservation ?? undefined,
        abortSignal: abortController.signal,
      }
    );
    // streamChat owns release/retention from its first iteration onward. Set
    // the flag only after constructing the service iterable successfully.
    reservationHandedOff = true;

    for await (const chunk of serviceStream) {
      if (abortController.signal.aborted) break;
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      if (chunk.done) break;
    }
    if (!abortController.signal.aborted) {
      res.write('event: end\ndata: {}\n\n');
    }
  } catch {
    if (!abortController.signal.aborted) {
      logger.error('AI stream failed', {
        companyId: req.user!.companyId,
        event: 'AI_CHAT_STREAM_ROUTE_FAILED',
      });
      if (sseStarted || res.headersSent) {
        res.write(`event: error\ndata: ${JSON.stringify({ message: 'Stream failed' })}\n\n`);
      } else {
        res.status(500).json({ error: { code: 'AI_STREAM_ERROR', message: 'Failed to start AI stream' } });
      }
    }
  } finally {
    streamCompleted = true;
    if (quotaReservation && !reservationHandedOff) {
      await quotaReservation.release();
    }
    cleanup();
  }
});

// --- POST /embed-document ---

router.post('/embed-document', authenticate, requireAIRuntimeEnabled, requireRole('MANAGER'), aiRateLimitBurst, aiRateLimitDaily, async (req: Request, res: Response) => {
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
    if (!isDocumentRagEligible(document.fileName, document.fileType)) {
      return res.status(409).json({
        error: {
          code: 'UNSUPPORTED_DOCUMENT_FORMAT',
          message: 'Document format is not supported for indexing',
        }});
    }

    const queueResult = await queueDocumentRagIndex({
      db: tenantDb,
      document,
      companyId: req.user!.companyId,
      facilityId: docFacilityId,
      actorId: req.user!.id,
    });
    if (queueResult.kind === 'blocked') {
      if (queueResult.errorCode === 'AI_RUNTIME_DISABLED') {
        return res.status(503).json({
          error: {
            code: 'AI_RUNTIME_DISABLED',
            message: 'AI services are not enabled for this deployment',
          }});
      }
      return res.status(409).json({
        error: {
          code: 'DOCUMENT_MALWARE_SCAN_REQUIRED',
          message: 'Document must pass malware scanning before embedding',
        }});
    }
    if (queueResult.kind === 'already_active') {
      return res.status(409).json({
        error: {
          code: 'RAG_INDEX_ALREADY_ACTIVE',
          message: 'Document indexing is already queued or processing',
        }});
    }
    if (queueResult.kind === 'unavailable') {
      return res.status(503).json({
        error: {
          code: queueResult.errorCode,
          message: 'Document processing queue is not available',
        }});
    }

    logger.info('Document embedding job queued', {
      documentId,
      jobId: queueResult.jobId,
    });

    res.json({
      success: true,
      data: {
        status: 'queued',
        documentId,
        jobId: queueResult.jobId,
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
    const user = req.user!;
    const tenantDb = getTenantPrisma(user.companyId);
    const facilityScope = isTenantAdmin(user.role)
      ? {}
      : {
          OR: [
            { facilityId: null },
            { facilityId: { in: await getAssignedFacilityIds(user) } },
          ],
        };
    const conversations = await tenantDb.ragConversation.findMany({
      where: { userId: user.id, ...facilityScope },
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
    const user = req.user!;
    const tenantDb = getTenantPrisma(user.companyId);
    const conversation = await tenantDb.ragConversation.findFirst({
      where: { id: req.params.id, userId: user.id }});

    if (
      !conversation
      || (
        conversation.facilityId
        && !isTenantAdmin(user.role)
        && !(await assertFacilityAccess(user, conversation.facilityId))
      )
    ) {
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
    const user = req.user!;
    const db = getTenantPrisma(user.companyId);
    const conversation = await db.ragConversation.findFirst({
      where: { id: req.params.id, userId: user.id }});
    if (
      !conversation
      || (
        conversation.facilityId
        && !isTenantAdmin(user.role)
        && !(await assertFacilityAccess(user, conversation.facilityId))
      )
    ) {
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
router.get('/status', authenticate, requireAIRuntimeEnabled, aiStatusRateLimit, async (_req: Request, res: Response) => {
  try {
    const health = await checkChatHealth();
    res.json({
      success: true,
      data: {
        available: health.healthy,
        provider: health.provider,
        models: {
          embedding: health.embeddingModel,
          chat: health.chatModel},
        error: health.error}});
  } catch {
    logger.error('AI status check failed', { event: 'AI_STATUS_CHECK_FAILED' });
    res.status(500).json({
      error: { code: 'STATUS_ERROR', message: 'Failed to check AI status' }});
  }
});

export default router;
