import logger from '../../config/logger';

export const DOCUMENT_EXTRACTION_ERROR_CODES = {
  EMPTY_DOCUMENT: 'EMPTY_DOCUMENT',
  PDF_EXTRACTION_FAILED: 'PDF_EXTRACTION_FAILED',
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
  pagerender?(page: PdfPage): Promise<string>;
}

interface PdfParseResult {
  numpages?: unknown;
  text?: unknown;
}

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

// --- Text extraction ---

export async function extractText(content: Buffer, mimeType: string): Promise<string> {
  if (mimeType === 'application/pdf') {
    return (await extractPdf(content)).content;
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
    const extracted = await extractPdf(content);
    const chunks = buildPageAwareChunks(extracted.pages, metadata, options);
    if (chunks.length === 0) {
      throw extractionError(
        DOCUMENT_EXTRACTION_ERROR_CODES.EMPTY_DOCUMENT,
        'PDF contains no indexable chunks',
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
