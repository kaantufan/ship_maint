import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware';
import { requireRole } from '../middleware/requireRole';
import { chat } from '../services/ai/ragService';
import { processDocument } from '../services/ai/documentProcessor';
import { generateEmbedding, isOllamaAvailable } from '../services/ai/ollamaService';
import { prisma } from '../config/database';
import { getTenantPrisma } from '../config/tenantPrisma';
import { scheduleDocumentProcessing } from '../queues';
import rateLimit from 'express-rate-limit';
import logger from '../config/logger';

const router = Router();

// --- Rate limiter for AI endpoints ---

const aiRateLimit = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many AI requests. Please wait.' } },
  standardHeaders: true,
  legacyHeaders: false,
});

// --- POST /chat ---

const VALID_CHATBOT_TYPES = ['HELP', 'MANUAL', 'MAINTENANCE'] as const;

router.post('/chat', authenticate, requireRole('VIEWER'), aiRateLimit, async (req: Request, res: Response) => {
  try {
    const { message, chatbotType, facilityId, conversationId } = req.body;

    if (!message || typeof message !== 'string') {
      return res.status(400).json({
        error: { code: 'INVALID_INPUT', message: 'message is required and must be a string' },
      });
    }

    if (message.length > 4000) {
      return res.status(400).json({
        error: { code: 'INVALID_INPUT', message: 'message must be 4000 characters or less' },
      });
    }

    if (!chatbotType || !VALID_CHATBOT_TYPES.includes(chatbotType)) {
      return res.status(400).json({
        error: { code: 'INVALID_INPUT', message: 'chatbotType must be one of: HELP, MANUAL, MAINTENANCE' },
      });
    }

    const result = await chat({
      message,
      chatbotType,
      companyId: req.user!.companyId,
      facilityId,
      userId: req.user!.id,
      conversationId,
    });

    res.json({
      success: true,
      data: {
        answer: result.answer,
        sources: result.sources,
        confidence: result.confidence,
        conversationId: result.conversationId,
      },
    });
  } catch (error) {
    logger.error('AI chat failed', { error: error instanceof Error ? error.message : String(error) });
    res.status(500).json({
      error: { code: 'AI_CHAT_ERROR', message: 'Failed to process AI chat request' },
    });
  }
});

// --- POST /embed-document ---

router.post('/embed-document', authenticate, requireRole('MANAGER'), aiRateLimit, async (req: Request, res: Response) => {
  try {
    const { documentId, facilityId } = req.body;

    if (!documentId || typeof documentId !== 'string') {
      return res.status(400).json({
        error: { code: 'INVALID_INPUT', message: 'documentId is required' },
      });
    }

    // Verify document belongs to the company
    const tenantDb = getTenantPrisma(req.user!.companyId);
    const document = await tenantDb.document.findFirst({
      where: { id: documentId },
    });

    if (!document) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Document not found' },
      });
    }

    // Queue the document for async embedding via BullMQ
    const job = await scheduleDocumentProcessing({
      documentId,
      companyId: req.user!.companyId,
      facilityId: (document as any).facilityId || undefined,
      filePath: (document as any).filePath || '',
      fileType: (document as any).fileType || 'unknown',
      fileName: document.name || 'untitled',
      uploadedById: req.user!.id,
      category: (document as any).category || undefined,
    });

    if (!job) {
      return res.status(503).json({
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Document processing queue is not available. Redis may be offline.' },
      });
    }

    logger.info('Document embedding job queued', { documentId, jobId: job.id });

    res.json({
      success: true,
      data: {
        status: 'queued',
        documentId,
        jobId: job.id,
        message: 'Document embedding will be processed asynchronously',
      },
    });
  } catch (error) {
    logger.error('Document embedding request failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    res.status(500).json({
      error: { code: 'EMBED_ERROR', message: 'Failed to queue document for embedding' },
    });
  }
});

// --- GET /conversations ---

router.get('/conversations', authenticate, async (req: Request, res: Response) => {
  try {
    const tenantDb = getTenantPrisma(req.user!.companyId);
    const conversations = await tenantDb.ragConversation.findMany({
      where: { userId: req.user!.id },
      orderBy: { updatedAt: 'desc' },
      take: 20,
    });

    res.json({ success: true, data: conversations });
  } catch (error) {
    logger.error('Failed to list conversations', {
      error: error instanceof Error ? error.message : String(error),
    });
    res.status(500).json({
      error: { code: 'LIST_ERROR', message: 'Failed to list conversations' },
    });
  }
});

// --- GET /conversations/:id ---

router.get('/conversations/:id', authenticate, async (req: Request, res: Response) => {
  try {
    const tenantDb = getTenantPrisma(req.user!.companyId);
    const conversation = await tenantDb.ragConversation.findFirst({
      where: { id: req.params.id, userId: req.user!.id },
    });

    if (!conversation) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Conversation not found' },
      });
    }

    res.json({ success: true, data: conversation });
  } catch (error) {
    logger.error('Failed to get conversation', {
      error: error instanceof Error ? error.message : String(error),
    });
    res.status(500).json({
      error: { code: 'GET_ERROR', message: 'Failed to get conversation' },
    });
  }
});

// --- DELETE /conversations/:id ---

router.delete('/conversations/:id', authenticate, async (req: Request, res: Response) => {
  try {
    const tenantDb = getTenantPrisma(req.user!.companyId);

    // Verify ownership before deleting
    const conversation = await tenantDb.ragConversation.findFirst({
      where: { id: req.params.id, userId: req.user!.id },
    });

    if (!conversation) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Conversation not found' },
      });
    }

    await tenantDb.ragConversation.delete({
      where: { id: req.params.id },
    });

    res.json({ success: true, data: { deleted: true } });
  } catch (error) {
    logger.error('Failed to delete conversation', {
      error: error instanceof Error ? error.message : String(error),
    });
    res.status(500).json({
      error: { code: 'DELETE_ERROR', message: 'Failed to delete conversation' },
    });
  }
});

// --- GET /status ---

router.get('/status', authenticate, async (req: Request, res: Response) => {
  try {
    const available = await isOllamaAvailable();

    res.json({
      success: true,
      data: {
        available,
        models: {
          embedding: process.env.OLLAMA_EMBEDDING_MODEL || 'qwen3-embedding:8b',
          chat: process.env.OLLAMA_CHAT_MODEL || 'llama3.3:8b',
        },
      },
    });
  } catch (error) {
    logger.error('AI status check failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    res.status(500).json({
      error: { code: 'STATUS_ERROR', message: 'Failed to check AI status' },
    });
  }
});

export default router;
