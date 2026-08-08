/**
 * Document Loader Service
 *
 * Handles loading and text extraction from various document formats:
 * - PDF files
 * - TXT files
 * - DOCX files
 *
 * Provides content normalization for consistent processing.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import logger from '../../config/logger';
import { ErrorCode } from '../../utils/errors';
import { extractPdfDocument } from './documentProcessor';

/** Supported document types */
export type DocumentType = 'pdf' | 'txt' | 'docx' | 'unknown';

/** Document metadata extracted during loading */
export interface DocumentMetadata {
    filename: string;
    fileType: DocumentType;
    fileSize: number;
    pageCount?: number;
    title?: string;
    author?: string;
    createdAt?: Date;
    modifiedAt?: Date;
}

/** Loaded document with content and metadata */
export interface LoadedDocument {
    content: string;
    metadata: DocumentMetadata;
}

/** Custom error for document loading failures */
export class DocumentLoaderError extends Error {
    constructor(
        message: string,
        public readonly filePath: string,
        public readonly code: string = ErrorCode.VALIDATION_ERROR
    ) {
        super(message);
        this.name = 'DocumentLoaderError';
    }
}

/** Maximum file size (50MB) */
const MAX_FILE_SIZE = 50 * 1024 * 1024;

/** PDF extraction allocates a parent buffer before crossing the child boundary. */
const MAX_PDF_FILE_SIZE = 10 * 1024 * 1024;

/** Supported MIME type mappings */
const MIME_TYPE_MAP: Record<string, DocumentType> = {
    'application/pdf': 'pdf',
    'text/plain': 'txt',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/msword': 'docx',
};

/** File extension mappings */
const EXTENSION_MAP: Record<string, DocumentType> = {
    '.pdf': 'pdf',
    '.txt': 'txt',
    '.docx': 'docx',
    '.doc': 'docx',
};

/**
 * Detect document type from file path and optional MIME type.
 *
 * @param filePath - Path to the file
 * @param mimeType - Optional MIME type hint
 * @returns Detected document type
 */
export function detectDocumentType(filePath: string, mimeType?: string): DocumentType {
    // Check MIME type first if provided
    if (mimeType && MIME_TYPE_MAP[mimeType]) {
        return MIME_TYPE_MAP[mimeType];
    }

    // Fall back to extension
    const ext = path.extname(filePath).toLowerCase();
    return EXTENSION_MAP[ext] || 'unknown';
}

/**
 * Validate file before processing.
 *
 * @param filePath - Path to validate
 * @param maxSize - Maximum allowed file size
 */
async function validateFile(filePath: string, maxSize: number = MAX_FILE_SIZE): Promise<void> {
    try {
        const stats = await fs.stat(filePath);

        if (!stats.isFile()) {
            throw new DocumentLoaderError('Path is not a file', filePath);
        }

        if (stats.size === 0) {
            throw new DocumentLoaderError('File is empty', filePath);
        }

        if (stats.size > maxSize) {
            throw new DocumentLoaderError(
                `File size (${stats.size} bytes) exceeds maximum allowed (${maxSize} bytes)`,
                filePath,
                ErrorCode.BUSINESS_RULE
            );
        }
    } catch (error) {
        if (error instanceof DocumentLoaderError) {
            throw error;
        }
        throw new DocumentLoaderError(
            `Failed to access file: ${error instanceof Error ? error.message : String(error)}`,
            filePath
        );
    }
}

/**
 * Extract text from a PDF file.
 *
 * Uses the isolated, resource-bounded PDF.js extraction path.
 *
 * @param filePath - Path to PDF file
 * @returns Extracted text content
 */
async function extractPdfText(filePath: string): Promise<{ text: string; metadata: Partial<DocumentMetadata> }> {
    try {
        const buffer = await fs.readFile(filePath);
        const data = await extractPdfDocument(buffer);

        return {
            text: data.content,
            metadata: {
                pageCount: data.pageCount,
                title: data.title,
                author: data.author,
            },
        };
    } catch (error) {
        logger.error('PDF extraction failed', {
            filePath,
            error: error instanceof Error ? error.message : String(error),
        });
        throw new DocumentLoaderError(
            `Failed to extract PDF content: ${error instanceof Error ? error.message : String(error)}`,
            filePath
        );
    }
}

/**
 * Extract text from a TXT file.
 *
 * @param filePath - Path to TXT file
 * @returns Extracted text content
 */
async function extractTxtText(filePath: string): Promise<{ text: string; metadata: Partial<DocumentMetadata> }> {
    try {
        const content = await fs.readFile(filePath, 'utf-8');
        return {
            text: content,
            metadata: {},
        };
    } catch (error) {
        logger.error('TXT extraction failed', {
            filePath,
            error: error instanceof Error ? error.message : String(error),
        });
        throw new DocumentLoaderError(
            `Failed to read text file: ${error instanceof Error ? error.message : String(error)}`,
            filePath
        );
    }
}

/**
 * Extract text from a DOCX file.
 *
 * Uses dynamic import for mammoth to avoid bundling issues.
 *
 * @param filePath - Path to DOCX file
 * @returns Extracted text content
 */
async function extractDocxText(filePath: string): Promise<{ text: string; metadata: Partial<DocumentMetadata> }> {
    try {
        // Dynamic import to handle optional dependency
        const mammoth = await import('mammoth');
        const result = await mammoth.extractRawText({ path: filePath });

        return {
            text: result.value || '',
            metadata: {},
        };
    } catch (error) {
        logger.error('DOCX extraction failed', {
            filePath,
            error: error instanceof Error ? error.message : String(error),
        });
        throw new DocumentLoaderError(
            `Failed to extract DOCX content: ${error instanceof Error ? error.message : String(error)}`,
            filePath
        );
    }
}

/**
 * Normalize extracted text content.
 *
 * - Removes extra whitespace
    * - Normalizes line endings
 * - Removes null bytes
 * - Trims leading/trailing whitespace
 *
 * @param text - Raw text content
 * @returns Normalized text
 */
export function normalizeContent(text: string): string {
    if (!text) return '';

    return text
        // Remove null bytes
        // eslint-disable-next-line no-control-regex -- intentionally strip NUL bytes during sanitization
        .replace(/\x00/g, '')
        // Normalize line endings
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        // Remove excessive blank lines (more than 2 consecutive)
        .replace(/\n{3,}/g, '\n\n')
        // Remove excessive spaces
        .replace(/[ \t]+/g, ' ')
        // Trim whitespace
        .trim();
}

/**
 * Load a document and extract its text content.
 *
 * This is the main entry point for document loading.
 *
 * @param filePath - Path to the document file
 * @param mimeType - Optional MIME type hint
 * @returns Loaded document with content and metadata
 */
export async function loadDocument(
    filePath: string,
    mimeType?: string
): Promise<LoadedDocument> {
    // Detect before validation so PDFs are rejected from stat metadata before
    // the parent process allocates a buffer for isolated extraction.
    const fileType = detectDocumentType(filePath, mimeType);
    await validateFile(
        filePath,
        fileType === 'pdf' ? MAX_PDF_FILE_SIZE : MAX_FILE_SIZE
    );

    if (fileType === 'unknown') {
        throw new DocumentLoaderError(
            `Unsupported file type. Supported: PDF, TXT, DOCX`,
            filePath
        );
    }

    // Get file stats for metadata
    const stats = await fs.stat(filePath);
    const filename = path.basename(filePath);

    // Extract content based on file type
    let extractionResult: { text: string; metadata: Partial<DocumentMetadata> };

    switch (fileType) {
        case 'pdf':
            extractionResult = await extractPdfText(filePath);
            break;
        case 'txt':
            extractionResult = await extractTxtText(filePath);
            break;
        case 'docx':
            extractionResult = await extractDocxText(filePath);
            break;
        default:
            throw new DocumentLoaderError(
                `Handler not implemented for type: ${fileType}`,
                filePath
            );
    }

    // Normalize content
    const normalizedContent = normalizeContent(extractionResult.text);

    if (!normalizedContent) {
        logger.warn('Document loaded but no text content extracted', {
            filePath,
            fileType,
        });
    }

    // Build metadata
    const metadata: DocumentMetadata = {
        filename,
        fileType,
        fileSize: stats.size,
        modifiedAt: stats.mtime,
        createdAt: stats.birthtime,
        ...extractionResult.metadata,
    };

    logger.info('Document loaded successfully', {
        filePath,
        fileType,
        fileSize: stats.size,
        contentLength: normalizedContent.length,
        pageCount: metadata.pageCount,
    });

    return {
        content: normalizedContent,
        metadata,
    };
}

/**
 * Load multiple documents in batch.
 *
 * @param filePaths - Array of file paths
 * @returns Array of loaded documents (null for failed loads)
 */
export async function loadDocumentsBatch(
    filePaths: string[]
): Promise<(LoadedDocument | null)[]> {
    const results = await Promise.all(
        filePaths.map(async (filePath) => {
            try {
                return await loadDocument(filePath);
            } catch (error) {
                logger.error('Batch document load failed', {
                    filePath,
                    error: error instanceof Error ? error.message : String(error),
                });
                return null;
            }
        })
    );

    return results;
}

/**
 * Stream document content for large files.
 *
 * @param filePath - Path to the document
 * @param chunkSize - Size of each chunk in bytes
 * @yields Text chunks
 */
export async function* streamDocumentContent(
    filePath: string,
    chunkSize: number = 8192
): AsyncGenerator<string> {
    const fileType = detectDocumentType(filePath);

    if (fileType !== 'txt') {
        // For PDF/DOCX, we need to extract first then stream
        // This is a simplified approach - full streaming requires more complex handling
        const doc = await loadDocument(filePath);
        yield doc.content;
        return;
    }

    // For text files, we can truly stream
    const handle = await fs.open(filePath, 'r');
    const buffer = Buffer.alloc(chunkSize);

    try {
        let bytesRead: number;
        while ((bytesRead = (await handle.read(buffer, 0, chunkSize, null)).bytesRead) > 0) {
            yield buffer.toString('utf-8', 0, bytesRead);
        }
    } finally {
        await handle.close();
    }
}

/**
 * Get document metadata without loading full content.
 *
 * @param filePath - Path to the document
 * @returns Document metadata
 */
export async function getDocumentMetadata(filePath: string): Promise<DocumentMetadata> {
    await validateFile(filePath);

    const stats = await fs.stat(filePath);
    const filename = path.basename(filePath);
    const fileType = detectDocumentType(filePath);

    return {
        filename,
        fileType,
        fileSize: stats.size,
        modifiedAt: stats.mtime,
        createdAt: stats.birthtime,
    };
}

/**
 * Check if a file type is supported.
 *
 * @param filePath - Path to check
 * @param mimeType - Optional MIME type
 * @returns Whether the file type is supported
 */
export function isSupportedFileType(filePath: string, mimeType?: string): boolean {
    return detectDocumentType(filePath, mimeType) !== 'unknown';
}
