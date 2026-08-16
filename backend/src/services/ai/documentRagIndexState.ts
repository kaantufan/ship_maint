import crypto from 'crypto';
import path from 'path';
import type { DocumentCategory, DocumentRagStatus, Prisma } from '@prisma/client';
import type { getTenantPrisma } from '../../config/tenantPrisma';
import logger from '../../config/logger';
import { isAIRuntimeEnabled } from '../../config/aiConfig';
import {
    isDocumentMalwareResultTrusted,
    type DocumentMalwareTrustCandidate,
} from '../documentMalwareTrust';
import {
    isDocumentRagFileTypeSupported,
    scheduleDocumentProcessing,
} from '../../queues';

export const DOCUMENT_RAG_STATUS = {
    NOT_INDEXED: 'NOT_INDEXED',
    QUEUED: 'QUEUED',
    PROCESSING: 'PROCESSING',
    READY: 'READY',
    FAILED: 'FAILED',
} as const satisfies Record<string, DocumentRagStatus>;

export const DOCUMENT_RAG_ERROR_CODES = {
    AI_RUNTIME_DISABLED: 'AI_RUNTIME_DISABLED',
    EXTRACTION_EMPTY: 'EXTRACTION_EMPTY',
    FACILITY_REQUIRED: 'FACILITY_REQUIRED',
    LEGACY_CITATION_METADATA_INCOMPLETE: 'LEGACY_CITATION_METADATA_INCOMPLETE',
    MALWARE_SCAN_REQUIRED: 'MALWARE_SCAN_REQUIRED',
    PROCESSING_FAILED: 'PROCESSING_FAILED',
    QUEUE_ENQUEUE_FAILED: 'QUEUE_ENQUEUE_FAILED',
    QUEUE_UNAVAILABLE: 'QUEUE_UNAVAILABLE',
    UNSUPPORTED_FORMAT: 'UNSUPPORTED_FORMAT',
} as const;

const DEFAULT_DOCUMENT_RAG_STALE_AFTER_MS = 30 * 60 * 1000;
const MIN_DOCUMENT_RAG_STALE_AFTER_MS = 5 * 60 * 1000;

export function getDocumentRagStaleAfterMs(): number {
    const configured = Number(process.env.DOCUMENT_RAG_STALE_AFTER_MS);
    if (!Number.isFinite(configured) || configured <= 0) {
        return DEFAULT_DOCUMENT_RAG_STALE_AFTER_MS;
    }
    return Math.max(MIN_DOCUMENT_RAG_STALE_AFTER_MS, Math.floor(configured));
}

export type QueueableRagDocument = DocumentMalwareTrustCandidate & {
    id: string;
    fileName: string;
    filePath: string;
    fileType: string;
    category: DocumentCategory;
    ragChunkCount: number;
    ragIndexedAt: Date | null;
    ragStatus: DocumentRagStatus;
    ragQueuedAt: Date | null;
    ragStartedAt: Date | null;
    ragAttemptCount: number;
    title?: string | null;
};

export type DocumentRagPublicAttemptState = {
    ragStatus: DocumentRagStatus;
    ragLastAttemptErrorCode: string | null;
    ragQueuedAt: Date | null;
    ragStartedAt: Date | null;
    ragLastAttemptAt: Date;
    ragAttemptCount: number;
};

export type QueueDocumentRagResult =
    | {
        kind: 'queued';
        jobId: string | undefined;
        state: DocumentRagPublicAttemptState;
    }
    | { kind: 'already_active' }
    | {
        kind: 'blocked';
        errorCode:
            | typeof DOCUMENT_RAG_ERROR_CODES.AI_RUNTIME_DISABLED
            | typeof DOCUMENT_RAG_ERROR_CODES.MALWARE_SCAN_REQUIRED;
    }
    | {
        kind: 'unavailable';
        errorCode:
            | typeof DOCUMENT_RAG_ERROR_CODES.QUEUE_ENQUEUE_FAILED
            | typeof DOCUMENT_RAG_ERROR_CODES.QUEUE_UNAVAILABLE;
        state: DocumentRagPublicAttemptState;
    };

export function isDocumentRagEligible(fileName: string, fileType: string): boolean {
    if (!isDocumentRagFileTypeSupported(fileType)) return false;
    const extension = path.extname(fileName).toLowerCase();
    if (fileType === 'application/pdf') return extension === '.pdf';
    if (fileType === 'text/markdown') return extension === '.md';
    return fileType === 'text/plain' && (extension === '.txt' || extension === '.md');
}

export function isDocumentRagActiveStale(
    document: Pick<QueueableRagDocument, 'ragStatus' | 'ragQueuedAt' | 'ragStartedAt'>,
    now = new Date(),
): boolean {
    const cutoff = now.getTime() - getDocumentRagStaleAfterMs();
    if (document.ragStatus === DOCUMENT_RAG_STATUS.QUEUED) {
        return !document.ragQueuedAt || document.ragQueuedAt.getTime() < cutoff;
    }
    if (document.ragStatus === DOCUMENT_RAG_STATUS.PROCESSING) {
        return !document.ragStartedAt || document.ragStartedAt.getTime() < cutoff;
    }
    return false;
}

export function buildDocumentRagAttemptJobId(attemptToken: string): string {
    // UUID tokens are globally unique and keep the Redis/Bull key bounded to
    // 48 characters regardless of a legacy document id's length.
    return `doc-attempt-${attemptToken}`;
}

function queueFailureData(
    document: QueueableRagDocument,
    code: string,
): Prisma.DocumentUpdateManyMutationInput {
    const hasUsableIndex = document.ragChunkCount > 0 && document.ragIndexedAt !== null;
    return {
        ragStatus: hasUsableIndex
            ? DOCUMENT_RAG_STATUS.READY
            : DOCUMENT_RAG_STATUS.FAILED,
        ragLastAttemptErrorCode: code,
        ragQueuedAt: null,
        ragStartedAt: null,
        ...(hasUsableIndex
            ? {}
            : {
                ragChunkCount: 0,
                ragPageCount: null,
                ragIndexedAt: null,
            }),
    };
}

export async function queueDocumentRagIndex(input: {
    db: ReturnType<typeof getTenantPrisma>;
    document: QueueableRagDocument;
    companyId: string;
    facilityId: string;
    actorId: string;
}): Promise<QueueDocumentRagResult> {
    const { db, document, companyId, facilityId, actorId } = input;
    if (!isAIRuntimeEnabled()) {
        return {
            kind: 'blocked',
            errorCode: DOCUMENT_RAG_ERROR_CODES.AI_RUNTIME_DISABLED,
        };
    }
    if (
        !isDocumentMalwareResultTrusted(document)
        || document.scanFacilityId !== facilityId
    ) {
        return {
            kind: 'blocked',
            errorCode: DOCUMENT_RAG_ERROR_CODES.MALWARE_SCAN_REQUIRED,
        };
    }
    const attemptAt = new Date();
    const attemptToken = crypto.randomUUID();
    const staleBefore = new Date(attemptAt.getTime() - getDocumentRagStaleAfterMs());
    const queuedState: DocumentRagPublicAttemptState = {
        ragStatus: DOCUMENT_RAG_STATUS.QUEUED,
        ragLastAttemptErrorCode: null,
        ragQueuedAt: attemptAt,
        ragStartedAt: null,
        ragLastAttemptAt: attemptAt,
        ragAttemptCount: document.ragAttemptCount + 1,
    };
    const transition = await db.document.updateMany({
        where: {
            id: document.id,
            OR: [
                {
                    ragStatus: {
                        notIn: [DOCUMENT_RAG_STATUS.QUEUED, DOCUMENT_RAG_STATUS.PROCESSING],
                    },
                },
                {
                    ragStatus: DOCUMENT_RAG_STATUS.QUEUED,
                    OR: [
                        { ragQueuedAt: null },
                        { ragQueuedAt: { lt: staleBefore } },
                    ],
                },
                {
                    ragStatus: DOCUMENT_RAG_STATUS.PROCESSING,
                    OR: [
                        { ragStartedAt: null },
                        { ragStartedAt: { lt: staleBefore } },
                    ],
                },
            ],
        },
        data: {
            ragStatus: DOCUMENT_RAG_STATUS.QUEUED,
            ragLastAttemptErrorCode: null,
            ragQueuedAt: attemptAt,
            ragStartedAt: null,
            ragLastAttemptAt: attemptAt,
            ragAttemptCount: { increment: 1 },
            ragAttemptToken: attemptToken,
        },
    });
    if (transition.count === 0) return { kind: 'already_active' };

    let errorCode:
        | typeof DOCUMENT_RAG_ERROR_CODES.QUEUE_ENQUEUE_FAILED
        | typeof DOCUMENT_RAG_ERROR_CODES.QUEUE_UNAVAILABLE
        = DOCUMENT_RAG_ERROR_CODES.QUEUE_UNAVAILABLE;
    try {
        const job = await scheduleDocumentProcessing(
            {
                documentId: document.id,
                companyId,
                facilityId,
                filePath: document.filePath,
                fileType: document.fileType,
                fileName: document.title || document.fileName,
                uploadedById: actorId,
                category: document.category,
                ragAttemptToken: attemptToken,
            },
            { jobId: buildDocumentRagAttemptJobId(attemptToken) },
        );
        if (job) {
            logger.info('Document processing job queued', {
                documentId: document.id,
                jobId: job.id,
            });
            return { kind: 'queued', jobId: job.id, state: queuedState };
        }
    } catch (error) {
        errorCode = DOCUMENT_RAG_ERROR_CODES.QUEUE_ENQUEUE_FAILED;
        logger.error('Failed to enqueue document processing job', {
            documentId: document.id,
            companyId,
            error: error instanceof Error ? error.message : String(error),
        });
    }

    await db.document.updateMany({
        where: {
            id: document.id,
            ragStatus: DOCUMENT_RAG_STATUS.QUEUED,
            ragAttemptToken: attemptToken,
        },
        data: queueFailureData(document, errorCode),
    });
    const hasUsableIndex = document.ragChunkCount > 0 && document.ragIndexedAt !== null;
    return {
        kind: 'unavailable',
        errorCode,
        state: {
            ...queuedState,
            ragStatus: hasUsableIndex
                ? DOCUMENT_RAG_STATUS.READY
                : DOCUMENT_RAG_STATUS.FAILED,
            ragLastAttemptErrorCode: errorCode,
            ragQueuedAt: null,
            ragStartedAt: null,
        },
    };
}
