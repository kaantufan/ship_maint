import logger from '../../config/logger';
import { Worker } from 'node:worker_threads';

export const DOCUMENT_EXTRACTION_ERROR_CODES = {
  EMPTY_DOCUMENT: 'EMPTY_DOCUMENT',
  PDF_EXTRACTION_FAILED: 'PDF_EXTRACTION_FAILED',
  PDF_LIMIT_EXCEEDED: 'PDF_LIMIT_EXCEEDED',
} as const;

export type DocumentExtractionErrorCode =
  typeof DOCUMENT_EXTRACTION_ERROR_CODES[keyof typeof DOCUMENT_EXTRACTION_ERROR_CODES];

export class DocumentExtractionError extends Error {
  constructor(
    public readonly code: DocumentExtractionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DocumentExtractionError';
  }
}

export interface DocumentMetadata {
  documentId?: string;
  companyId: string;
  facilityId?: string;
}

export interface ProcessedPage {
  pageNumber: number;
  content: string;
}

export interface ProcessedChunk {
  chunkIndex: number;
  content: string;
  metadata: DocumentMetadata & {
    totalChunks: number;
    pageNumber?: number;
    pageStart?: number;
    pageEnd?: number;
  };
}

export interface ProcessedDocument {
  content: string;
  chunks: ProcessedChunk[];
  pages?: ProcessedPage[];
  pageCount?: number;
}

interface ChunkOptions {
  targetSize?: number;
  overlap?: number;
}

interface PdfTextItem {
  str?: unknown;
  transform?: unknown;
}

interface PdfPage {
  getTextContent(options?: {
    normalizeWhitespace?: boolean;
    disableCombineTextItems?: boolean;
  }): Promise<{ items?: unknown }>;
}

interface PdfParseOptions {
  max?: number;
  pagerender?(page: PdfPage): Promise<string>;
}

interface PdfParseResult {
  numpages?: unknown;
  text?: unknown;
}

const PDF_HARD_LIMITS = {
  pages: 500,
  textItems: 250_000,
  characters: 8 * 1024 * 1024,
  chunks: 20_000,
  timeoutMs: 30_000,
  maxOldGenerationSizeMb: 192,
} as const;

function boundedPositiveInteger(name: string, hardMaximum: number): number {
  const configured = Number(process.env[name]);
  if (!Number.isSafeInteger(configured) || configured <= 0) return hardMaximum;
  return Math.min(configured, hardMaximum);
}

function pdfLimits() {
  return {
    pages: boundedPositiveInteger('PDF_EXTRACTION_MAX_PAGES', PDF_HARD_LIMITS.pages),
    textItems: boundedPositiveInteger('PDF_EXTRACTION_MAX_TEXT_ITEMS', PDF_HARD_LIMITS.textItems),
    characters: boundedPositiveInteger('PDF_EXTRACTION_MAX_CHARACTERS', PDF_HARD_LIMITS.characters),
    chunks: boundedPositiveInteger('PDF_EXTRACTION_MAX_CHUNKS', PDF_HARD_LIMITS.chunks),
    timeoutMs: boundedPositiveInteger('PDF_EXTRACTION_TIMEOUT_MS', PDF_HARD_LIMITS.timeoutMs),
  };
}

type PdfWorkerMessage =
  | {
    ok: true;
    value: { content: string; pages: ProcessedPage[]; pageCount: number };
  }
  | {
    ok: false;
    code: typeof DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED
      | typeof DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED
      | typeof DOCUMENT_EXTRACTION_ERROR_CODES.EMPTY_DOCUMENT;
    message: string;
  };

const PDF_EXTRACTION_WORKER_SOURCE = String.raw`
  const { parentPort, workerData } = require('node:worker_threads');

  const normalize = (value) => value
    .split('\u0000')
    .join('')
    .replace(/\r\n?/g, '\n')
    .trim();
  const fail = (code, message) => Object.assign(new Error(message), { code });
  let limitMessage = null;
  const limit = (message) => {
    limitMessage = message;
    return fail('PDF_LIMIT_EXCEEDED', message);
  };

  (async () => {
    const imported = require(workerData.pdfParsePath);
    const pdfParse = imported.default || imported;
    const pages = [];
    let pagerenderCalls = 0;
    let totalItems = 0;
    let totalCharacters = 0;

    const result = await pdfParse(Buffer.from(workerData.content), {
      max: workerData.limits.pages + 1,
      pagerender: async (page) => {
        const pageIndex = pagerenderCalls;
        pagerenderCalls += 1;
        if (pagerenderCalls > workerData.limits.pages) {
          throw limit('PDF page limit exceeded');
        }
        if (!page || typeof page.getTextContent !== 'function') {
          throw fail('PDF_EXTRACTION_FAILED', 'PDF page renderer is unavailable');
        }
        const textContent = await page.getTextContent({
          normalizeWhitespace: false,
          disableCombineTextItems: false,
        });
        if (!textContent || !Array.isArray(textContent.items)) {
          throw fail('PDF_EXTRACTION_FAILED', 'PDF page text content is unavailable');
        }
        totalItems += textContent.items.length;
        if (totalItems > workerData.limits.textItems) {
          throw limit('PDF text-item limit exceeded');
        }

        let lastY;
        let rendered = '';
        for (const rawItem of textContent.items) {
          if (!rawItem || typeof rawItem !== 'object') continue;
          const text = typeof rawItem.str === 'string' ? rawItem.str : '';
          const transform = Array.isArray(rawItem.transform) ? rawItem.transform : [];
          const y = typeof transform[5] === 'number' ? transform[5] : undefined;
          const separator = rendered
            ? (lastY !== undefined && y !== undefined && y !== lastY ? '\n' : ' ')
            : '';
          totalCharacters += separator.length + text.length;
          if (totalCharacters > workerData.limits.characters) {
            throw limit('PDF extracted-character limit exceeded');
          }
          rendered += separator + text;
          lastY = y;
        }
        pages[pageIndex] = normalize(rendered);
        return pages[pageIndex];
      },
    });

    if (limitMessage) throw limit(limitMessage);
    const pageCount = result.numpages;
    if (!Number.isInteger(pageCount) || pageCount <= 0) {
      throw fail('PDF_EXTRACTION_FAILED', 'PDF page count is invalid');
    }
    if (pageCount > workerData.limits.pages) {
      throw limit('PDF page limit exceeded');
    }
    if (pagerenderCalls !== pageCount || pages.length !== pageCount || pages.some(page => page === undefined)) {
      throw fail('PDF_EXTRACTION_FAILED', 'PDF page extraction did not cover every physical page');
    }

    const processedPages = pages.map((content, index) => ({ pageNumber: index + 1, content }));
    const content = processedPages.map(page => page.content).filter(Boolean).join('\n\n');
    if (!content.trim()) throw fail('EMPTY_DOCUMENT', 'PDF contains no indexable text');
    parentPort.postMessage({ ok: true, value: { content, pages: processedPages, pageCount } });
  })().catch((error) => {
    const supportedCodes = new Set(['PDF_LIMIT_EXCEEDED', 'PDF_EXTRACTION_FAILED', 'EMPTY_DOCUMENT']);
    parentPort.postMessage({
      ok: false,
      code: limitMessage
        ? 'PDF_LIMIT_EXCEEDED'
        : (supportedCodes.has(error && error.code) ? error.code : 'PDF_EXTRACTION_FAILED'),
      message: limitMessage || (error && error.message ? error.message : 'Failed to extract PDF text'),
    });
  });
`;

function extractionError(
  code: DocumentExtractionErrorCode,
  message: string,
): DocumentExtractionError {
  return new DocumentExtractionError(code, message);
}

function normalizeExtractedText(value: string): string {
  return value
    .split('\u0000')
    .join('')
    .replace(/\r\n?/g, '\n')
    .trim();
}

async function renderPdfPage(page: PdfPage): Promise<string> {
  if (!page || typeof page.getTextContent !== 'function') {
    throw extractionError(
      DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED,
      'PDF page renderer is unavailable',
    );
  }

  const textContent = await page.getTextContent({
    normalizeWhitespace: false,
    disableCombineTextItems: false,
  });
  if (!textContent || !Array.isArray(textContent.items)) {
    throw extractionError(
      DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED,
      'PDF page text content is unavailable',
    );
  }

  let lastY: number | undefined;
  let rendered = '';
  for (const rawItem of textContent.items) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as PdfTextItem;
    const text = typeof item.str === 'string' ? item.str : '';
    const transform = Array.isArray(item.transform) ? item.transform : [];
    const y = typeof transform[5] === 'number' ? transform[5] : undefined;

    if (rendered && lastY !== undefined && y !== undefined && y !== lastY) {
      rendered += '\n';
    } else if (rendered && !rendered.endsWith('\n')) {
      rendered += ' ';
    }
    rendered += text;
    lastY = y;
  }

  return normalizeExtractedText(rendered);
}

async function extractPdf(content: Buffer): Promise<{
  content: string;
  pages: ProcessedPage[];
  pageCount: number;
}> {
  const renderedPages: Array<string | undefined> = [];
  let pagerenderCalls = 0;

  try {
    const pdfParse = (await import(/* webpackIgnore: true */ 'pdf-parse' as string)).default as (
      buffer: Buffer,
      options?: PdfParseOptions,
    ) => Promise<PdfParseResult>;

    const result = await pdfParse(content, {
      pagerender: async (page) => {
        const pageIndex = pagerenderCalls;
        pagerenderCalls += 1;
        const rendered = await renderPdfPage(page);
        renderedPages[pageIndex] = rendered;
        return rendered;
      },
    });

    const pageCount = result.numpages;
    if (
      typeof pageCount !== 'number'
      || !Number.isInteger(pageCount)
      || pageCount <= 0
      || pagerenderCalls !== pageCount
      || renderedPages.length !== pageCount
      || renderedPages.some(page => page === undefined)
    ) {
      throw extractionError(
        DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED,
        'PDF page extraction did not cover every physical page',
      );
    }

    const pages = renderedPages.map((page, index) => ({
      pageNumber: index + 1,
      content: page ?? '',
    }));
    const extractedContent = pages
      .map(page => page.content)
      .filter(Boolean)
      .join('\n\n');

    if (!extractedContent.trim()) {
      throw extractionError(
        DOCUMENT_EXTRACTION_ERROR_CODES.EMPTY_DOCUMENT,
        'PDF contains no indexable text',
      );
    }

    return {
      content: extractedContent,
      pages,
      pageCount,
    };
  } catch (error) {
    if (error instanceof DocumentExtractionError) throw error;
    logger.warn('PDF text extraction failed', {
      event: 'AI_PDF_EXTRACTION_FAILED',
      error: error instanceof Error ? error.message : String(error),
    });
    throw extractionError(
      DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED,
      'Failed to extract PDF text',
    );
  }
}

async function extractPdfInResourceBoundary(content: Buffer): Promise<{
  content: string;
  pages: ProcessedPage[];
  pageCount: number;
}> {
  const limits = pdfLimits();
  const pdfParsePath = require.resolve('pdf-parse');

  return new Promise((resolve, reject) => {
    let settled = false;
    const worker = new Worker(PDF_EXTRACTION_WORKER_SOURCE, {
      eval: true,
      workerData: {
        content,
        limits,
        pdfParsePath,
      },
      resourceLimits: {
        maxOldGenerationSizeMb: PDF_HARD_LIMITS.maxOldGenerationSizeMb,
        maxYoungGenerationSizeMb: 32,
        stackSizeMb: 4,
      },
    });

    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      callback();
    };

    const timer = setTimeout(() => {
      finish(() => reject(extractionError(
        DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED,
        'PDF extraction time limit exceeded',
      )));
    }, limits.timeoutMs);

    worker.once('message', (message: PdfWorkerMessage) => {
      if (message.ok) {
        finish(() => resolve(message.value));
        return;
      }
      finish(() => reject(extractionError(message.code, message.message)));
    });
    worker.once('error', (error) => {
      const isResourceLimit = (error as NodeJS.ErrnoException).code === 'ERR_WORKER_OUT_OF_MEMORY';
      finish(() => reject(extractionError(
        isResourceLimit
          ? DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED
          : DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED,
        isResourceLimit ? 'PDF extraction memory limit exceeded' : 'Failed to extract PDF text',
      )));
    });
    worker.once('exit', (code) => {
      if (code === 0 || settled) return;
      finish(() => reject(extractionError(
        DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED,
        'PDF extraction resource boundary terminated',
      )));
    });
  });
}

async function extractPdfSafely(content: Buffer) {
  // Unit tests use an injected parser to cover physical-page semantics. Every
  // production call crosses the worker-thread heap/time resource boundary.
  return process.env.NODE_ENV === 'test'
    ? extractPdf(content)
    : extractPdfInResourceBoundary(content);
}

// --- Text extraction ---

export async function extractText(content: Buffer, mimeType: string): Promise<string> {
  if (mimeType === 'application/pdf') {
    return (await extractPdfSafely(content)).content;
  }

  if (mimeType === 'text/plain' || mimeType === 'text/markdown') {
    return normalizeExtractedText(content.toString('utf-8'));
  }

  logger.warn('Unsupported mime type for text extraction', { mimeType });
  return '';
}

// --- Semantic chunking ---

function splitBySentences(text: string): string[] {
  const parts: string[] = [];
  let remaining = text;
  const sentencePattern = /([.!?])\s+/;
  let match: RegExpExecArray | null;

  while ((match = sentencePattern.exec(remaining)) !== null) {
    const end = match.index + match[1].length;
    parts.push(remaining.slice(0, end).trim());
    remaining = remaining.slice(end).trim();
  }

  if (remaining.trim()) parts.push(remaining.trim());
  return parts.filter(part => part.length > 0);
}

function splitByWords(text: string, targetSize: number): string[] {
  const chunks: string[] = [];
  let current = '';

  for (const word of text.split(/\s+/)) {
    if (current.length + word.length + 1 > targetSize && current.length > 0) {
      chunks.push(current.trim());
      current = word;
    } else {
      current += (current ? ' ' : '') + word;
    }
  }

  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

function chunkWithoutOverlap(text: string, targetSize: number): string[] {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map(paragraph => paragraph.trim())
    .filter(paragraph => paragraph.length > 0);
  const rawChunks: string[] = [];

  for (const paragraph of paragraphs) {
    if (paragraph.length <= targetSize) {
      rawChunks.push(paragraph);
      continue;
    }
    for (const sentence of splitBySentences(paragraph)) {
      if (sentence.length <= targetSize) rawChunks.push(sentence);
      else rawChunks.push(...splitByWords(sentence, targetSize));
    }
  }

  const mergedChunks: string[] = [];
  const minSize = Math.floor(targetSize / 3);
  for (const rawChunk of rawChunks) {
    if (
      mergedChunks.length > 0
      && mergedChunks[mergedChunks.length - 1].length < minSize
      && mergedChunks[mergedChunks.length - 1].length + rawChunk.length + 2 <= targetSize
    ) {
      mergedChunks[mergedChunks.length - 1] += `\n\n${rawChunk}`;
    } else {
      mergedChunks.push(rawChunk);
    }
  }
  return mergedChunks;
}

export function chunkText(text: string, options?: ChunkOptions): string[] {
  const targetSize = Math.max(1, options?.targetSize ?? 800);
  const overlap = Math.max(0, options?.overlap ?? 120);
  if (!text || text.trim().length === 0) return [];

  const coreChunks = chunkWithoutOverlap(text, targetSize);
  return coreChunks.map((chunk, index) => {
    if (index === 0 || overlap === 0) return chunk;
    const previous = coreChunks[index - 1];
    const overlapText = previous.slice(-Math.min(overlap, previous.length));
    return `${overlapText} ${chunk}`.trim();
  });
}

function buildPageAwareChunks(
  pages: ProcessedPage[],
  metadata: DocumentMetadata,
  options?: ChunkOptions,
): ProcessedChunk[] {
  const targetSize = Math.max(1, options?.targetSize ?? 800);
  const overlap = Math.max(0, options?.overlap ?? 120);
  const coreChunks = pages.flatMap(page => (
    chunkWithoutOverlap(page.content, targetSize).map(content => ({
      content,
      pageStart: page.pageNumber,
      pageEnd: page.pageNumber,
    }))
  ));

  const chunks = coreChunks.map((chunk, index) => {
    if (index === 0 || overlap === 0) return chunk;
    const previous = coreChunks[index - 1];
    const overlapText = previous.content.slice(-Math.min(overlap, previous.content.length));
    return {
      content: `${overlapText} ${chunk.content}`.trim(),
      pageStart: Math.min(previous.pageStart, chunk.pageStart),
      pageEnd: Math.max(previous.pageEnd, chunk.pageEnd),
    };
  });

  return chunks.map((chunk, chunkIndex) => ({
    chunkIndex,
    content: chunk.content,
    metadata: {
      ...metadata,
      totalChunks: chunks.length,
      pageStart: chunk.pageStart,
      pageEnd: chunk.pageEnd,
      ...(chunk.pageStart === chunk.pageEnd ? { pageNumber: chunk.pageStart } : {}),
    },
  }));
}

// --- Document processing ---

export async function processDocument(
  content: Buffer,
  mimeType: string,
  metadata: DocumentMetadata,
  options?: ChunkOptions,
): Promise<ProcessedDocument> {
  if (mimeType === 'application/pdf') {
    const extracted = await extractPdfSafely(content);
    const chunks = buildPageAwareChunks(extracted.pages, metadata, options);
    if (chunks.length === 0) {
      throw extractionError(
        DOCUMENT_EXTRACTION_ERROR_CODES.EMPTY_DOCUMENT,
        'PDF contains no indexable chunks',
      );
    }
    if (chunks.length > pdfLimits().chunks) {
      throw extractionError(
        DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED,
        'PDF chunk limit exceeded',
      );
    }
    return {
      content: extracted.content,
      chunks,
      pages: extracted.pages,
      pageCount: extracted.pageCount,
    };
  }

  const text = await extractText(content, mimeType);
  if (!text.trim()) {
    throw extractionError(
      DOCUMENT_EXTRACTION_ERROR_CODES.EMPTY_DOCUMENT,
      'Document contains no indexable text',
    );
  }
  const contents = chunkText(text, options);
  if (contents.length === 0) {
    throw extractionError(
      DOCUMENT_EXTRACTION_ERROR_CODES.EMPTY_DOCUMENT,
      'Document contains no indexable chunks',
    );
  }

  const chunks = contents.map((chunkContent, chunkIndex) => ({
    chunkIndex,
    content: chunkContent,
    metadata: {
      ...metadata,
      totalChunks: contents.length,
    },
  }));

  return {
    content: text,
    chunks,
  };
}
