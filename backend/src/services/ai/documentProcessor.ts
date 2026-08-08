import logger from '../../config/logger';
import { execFile, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';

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

const PDF_HARD_LIMITS = {
  inputBytes: 10 * 1024 * 1024,
  pages: 500,
  textItems: 250_000,
  characters: 8 * 1024 * 1024,
  chunks: 20_000,
  timeoutMs: 30_000,
  rssMb: 256,
  virtualMemoryMb: 1536,
  stdoutBytes: 20 * 1024 * 1024,
  maxOldGenerationSizeMb: 192,
  maxYoungGenerationSizeMb: 32,
  rssPollMs: 25,
  missingRssSampleLimit: 2,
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
    rssMb: boundedPositiveInteger('PDF_EXTRACTION_MAX_RSS_MB', PDF_HARD_LIMITS.rssMb),
    virtualMemoryMb: boundedPositiveInteger(
      'PDF_EXTRACTION_MAX_VIRTUAL_MEMORY_MB',
      PDF_HARD_LIMITS.virtualMemoryMb,
    ),
  };
}

type PdfChildMessage =
  | {
    ok: true;
    value: ExtractedPdf;
  }
  | {
    ok: false;
    code: typeof DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED
      | typeof DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED
      | typeof DOCUMENT_EXTRACTION_ERROR_CODES.EMPTY_DOCUMENT;
    message: string;
  };

const PDF_EXTRACTION_CHILD_SOURCE = String.raw`
  const limits = JSON.parse(process.env.NERYTH_PDF_LIMITS);
  const pdfJsPath = process.env.NERYTH_PDFJS_PATH;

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

  const emit = (message) => {
    process.stdout.write(JSON.stringify(message));
  };

  const readInput = async () => {
    const chunks = [];
    let inputBytes = 0;
    for await (const chunk of process.stdin) {
      inputBytes += chunk.length;
      if (inputBytes > limits.inputBytes) {
        throw limit('PDF input byte limit exceeded');
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, inputBytes);
  };

  (async () => {
    const input = await readInput();
    const pdfJs = await import(pdfJsPath);
    const pages = [];
    let totalItems = 0;
    let totalCharacters = 0;
    let loadingTask;
    let pdfDocument;

    try {
      loadingTask = pdfJs.getDocument({
        data: new Uint8Array(input),
        isEvalSupported: false,
        useWorkerFetch: false,
        worker: null,
        disableAutoFetch: true,
        disableRange: true,
        disableStream: true,
        disableFontFace: true,
        useSystemFonts: false,
        useWasm: false,
        enableXfa: false,
        isOffscreenCanvasSupported: false,
        isImageDecoderSupported: false,
        stopAtErrors: true,
        verbosity: 0,
      });
      pdfDocument = await loadingTask.promise;
      const pageCount = pdfDocument.numPages;
      if (!Number.isInteger(pageCount) || pageCount <= 0) {
        throw fail('PDF_EXTRACTION_FAILED', 'PDF page count is invalid');
      }
      if (pageCount > limits.pages) {
        throw limit('PDF page limit exceeded');
      }

      for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
        const page = await pdfDocument.getPage(pageNumber);
        if (!page || typeof page.getTextContent !== 'function') {
          throw fail('PDF_EXTRACTION_FAILED', 'PDF page renderer is unavailable');
        }
        try {
          const textContent = await page.getTextContent({
            normalizeWhitespace: false,
            disableCombineTextItems: false,
          });
          if (!textContent || !Array.isArray(textContent.items)) {
            throw fail('PDF_EXTRACTION_FAILED', 'PDF page text content is unavailable');
          }
          totalItems += textContent.items.length;
          if (totalItems > limits.textItems) {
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
            if (totalCharacters > limits.characters) {
              throw limit('PDF extracted-character limit exceeded');
            }
            rendered += separator + text;
            lastY = y;
          }
          pages.push(normalize(rendered));
        } finally {
          page.cleanup();
        }
      }

      if (limitMessage) throw limit(limitMessage);
      if (pages.length !== pageCount) {
        throw fail('PDF_EXTRACTION_FAILED', 'PDF page extraction did not cover every physical page');
      }

      let title;
      let author;
      try {
        const metadata = await pdfDocument.getMetadata();
        const info = metadata && metadata.info;
        title = typeof info?.Title === 'string' ? info.Title.slice(0, 4096) : undefined;
        author = typeof info?.Author === 'string' ? info.Author.slice(0, 4096) : undefined;
      } catch {
        // Metadata is non-essential; text extraction remains fail-closed.
      }

      const processedPages = pages.map((content, index) => ({ pageNumber: index + 1, content }));
      const extractedContent = processedPages.map(page => page.content).filter(Boolean).join('\n\n');
      if (!extractedContent.trim()) throw fail('EMPTY_DOCUMENT', 'PDF contains no indexable text');
      return { content: extractedContent, pages: processedPages, pageCount, title, author };
    } finally {
      if (pdfDocument) {
        await pdfDocument.destroy();
      } else if (loadingTask) {
        await loadingTask.destroy();
      }
    }
  })().then((value) => emit({ ok: true, value })).catch((error) => {
    const supportedCodes = new Set(['PDF_LIMIT_EXCEEDED', 'PDF_EXTRACTION_FAILED', 'EMPTY_DOCUMENT']);
    const code = limitMessage
      ? 'PDF_LIMIT_EXCEEDED'
      : (supportedCodes.has(error && error.code) ? error.code : 'PDF_EXTRACTION_FAILED');
    const messages = {
      PDF_LIMIT_EXCEEDED: limitMessage || 'PDF extraction resource limit exceeded',
      PDF_EXTRACTION_FAILED: 'Failed to extract PDF text',
      EMPTY_DOCUMENT: 'PDF contains no indexable text',
    };
    emit({
      ok: false,
      code,
      message: messages[code],
    });
  });
`;

let pdfExtractionChildSource = PDF_EXTRACTION_CHILD_SOURCE;

export function setPdfExtractionChildSourceForTests(source?: string): void {
  if (!process.env.VITEST) {
    throw new Error('PDF extraction child source can only be changed by the test runner');
  }
  pdfExtractionChildSource = source ?? PDF_EXTRACTION_CHILD_SOURCE;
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

export type ExtractedPdf = {
  content: string;
  pages: ProcessedPage[];
  pageCount: number;
  title?: string;
  author?: string;
};

function fixedChildError(code: DocumentExtractionErrorCode): DocumentExtractionError {
  switch (code) {
    case DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED:
      return extractionError(code, 'PDF extraction resource limit exceeded');
    case DOCUMENT_EXTRACTION_ERROR_CODES.EMPTY_DOCUMENT:
      return extractionError(code, 'PDF contains no indexable text');
    default:
      return extractionError(
        DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED,
        'Failed to extract PDF text',
      );
  }
}

function validateChildResult(value: unknown, limits: ReturnType<typeof pdfLimits>): ExtractedPdf {
  if (!value || typeof value !== 'object') {
    throw fixedChildError(DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED);
  }
  const candidate = value as Partial<ExtractedPdf>;
  if (
    typeof candidate.content !== 'string'
    || !Array.isArray(candidate.pages)
    || !Number.isSafeInteger(candidate.pageCount)
    || (candidate.pageCount ?? 0) <= 0
    || candidate.pages.length !== candidate.pageCount
  ) {
    throw fixedChildError(DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED);
  }
  if ((candidate.pageCount ?? 0) > limits.pages) {
    throw fixedChildError(DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED);
  }
  for (const metadataValue of [candidate.title, candidate.author]) {
    if (
      metadataValue !== undefined
      && (typeof metadataValue !== 'string' || metadataValue.length > 4096)
    ) {
      throw fixedChildError(
        typeof metadataValue === 'string'
          ? DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED
          : DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED,
      );
    }
  }

  let pageCharacters = 0;
  for (let index = 0; index < candidate.pages.length; index += 1) {
    const page = candidate.pages[index];
    if (
      !page
      || typeof page !== 'object'
      || page.pageNumber !== index + 1
      || typeof page.content !== 'string'
    ) {
      throw fixedChildError(DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED);
    }
    pageCharacters += page.content.length;
    if (pageCharacters > limits.characters) {
      throw fixedChildError(DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED);
    }
  }
  const expectedContent = candidate.pages
    .map(page => page.content)
    .filter(Boolean)
    .join('\n\n');
  if (
    candidate.content !== expectedContent
    || candidate.content.length > limits.characters
    || !candidate.content.trim()
  ) {
    throw fixedChildError(
      candidate.content.length > limits.characters
        ? DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED
        : DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED,
    );
  }
  return candidate as ExtractedPdf;
}

function parseRssBytes(status: string): number | null {
  const match = status.match(/^VmRSS:\s+(\d+)\s+kB$/m);
  if (!match) return null;
  const kibibytes = Number(match[1]);
  return Number.isSafeInteger(kibibytes) ? kibibytes * 1024 : null;
}

export function parsePdfRssStatus(status: string): number | null {
  const rssBytes = parseRssBytes(status);
  if (rssBytes !== null) return rssBytes;
  // A zombie has already stopped executing but can remain in /proc until Node
  // observes the child exit. No other malformed/live state is accepted.
  return /^State:\s+[ZxX]\b/m.test(status) ? 0 : null;
}

export function classifyPdfRssReadError(error: unknown): number | null {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT' ? 0 : null;
}

async function readChildRssBytes(pid: number): Promise<number | null> {
  if (process.platform === 'linux') {
    try {
      const status = await readFile(`/proc/${pid}/status`, 'utf8');
      return parsePdfRssStatus(status);
    } catch (error) {
      return classifyPdfRssReadError(error);
    }
  }
  // Windows has no repository-approved, non-spoofable RSS source equivalent
  // to Linux /proc. Production extraction therefore fails closed there rather
  // than silently running without the memory policy.
  if (process.platform === 'win32') return null;
  return new Promise(resolve => {
    execFile(
      'ps',
      ['-o', 'rss=', '-p', String(pid)],
      { encoding: 'utf8', timeout: 1_000 },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        const kibibytes = Number(String(stdout).trim());
        resolve(Number.isSafeInteger(kibibytes) ? kibibytes * 1024 : null);
      },
    );
  });
}

let pdfExtractionRssReader = readChildRssBytes;

export function setPdfExtractionRssReaderForTests(
  reader?: (pid: number) => Promise<number | null>,
): void {
  if (!process.env.VITEST) {
    throw new Error('PDF extraction RSS reader can only be changed by the test runner');
  }
  pdfExtractionRssReader = reader ?? readChildRssBytes;
}

function terminateChildProcess(child: ReturnType<typeof spawn>): void {
  if (!child.pid) return;
  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, 'SIGKILL');
      return;
    } catch {
      // The process may have exited between the RSS/timeout check and kill.
    }
  }
  child.kill('SIGKILL');
}

async function extractPdfInResourceBoundary(content: Buffer): Promise<ExtractedPdf> {
  const limits = pdfLimits();
  if (content.length > PDF_HARD_LIMITS.inputBytes) {
    throw extractionError(
      DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED,
      'PDF input byte limit exceeded',
    );
  }
  const pdfJsPath = require.resolve('pdfjs-dist/legacy/build/pdf.mjs');

  return new Promise((resolve, reject) => {
    let settled = false;
    let childExitObserved = false;
    let forcedError: DocumentExtractionError | null = null;
    let rssSampleRunning = false;
    let missingRssSamples = 0;
    let outputBytes = 0;
    const output: Buffer[] = [];
    const nodeArguments = [
      `--max-old-space-size=${PDF_HARD_LIMITS.maxOldGenerationSizeMb}`,
      `--max-semi-space-size=${PDF_HARD_LIMITS.maxYoungGenerationSizeMb}`,
      '-e',
      pdfExtractionChildSource,
    ];
    const command = process.platform === 'linux' ? '/bin/sh' : process.execPath;
    const commandArguments = process.platform === 'linux'
      ? [
        '-c',
        'ulimit -v "$1" || exit 70; shift; exec "$@"',
        'neryth-pdf-extractor',
        String(limits.virtualMemoryMb * 1024),
        process.execPath,
        ...nodeArguments,
      ]
      : nodeArguments;
    const child = spawn(command, commandArguments, {
      detached: process.platform !== 'win32',
      env: {
        PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
        LANG: 'C.UTF-8',
        NODE_ENV: 'production',
        NERYTH_PDF_LIMITS: JSON.stringify({
          ...limits,
          inputBytes: PDF_HARD_LIMITS.inputBytes,
        }),
        NERYTH_PDFJS_PATH: pdfJsPath,
      },
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    child.once('exit', () => {
      childExitObserved = true;
    });

    const cleanup = () => {
      clearTimeout(timeout);
      clearInterval(rssTimer);
    };
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };
    const forceTermination = (error: DocumentExtractionError) => {
      if (settled || forcedError) return;
      forcedError = error;
      terminateChildProcess(child);
    };
    const registerMissingRssSample = () => {
      if (
        childExitObserved
        || child.exitCode !== null
        || child.signalCode !== null
      ) return;
      missingRssSamples += 1;
      // A single Linux sample can race with exec/exit state publication. Keep
      // the blind window bounded to two polls while RLIMIT_AS and V8 heap caps
      // remain active, then fail closed if monitoring is still unavailable.
      if (missingRssSamples < PDF_HARD_LIMITS.missingRssSampleLimit) return;
      forceTermination(extractionError(
        DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED,
        'PDF extraction RSS monitoring unavailable',
      ));
    };
    const timeout = setTimeout(() => {
      forceTermination(extractionError(
        DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED,
        'PDF extraction time limit exceeded',
      ));
    }, limits.timeoutMs);
    const rssTimer = setInterval(() => {
      if (settled || forcedError || rssSampleRunning || !child.pid) return;
      rssSampleRunning = true;
      void pdfExtractionRssReader(child.pid)
        .then(rssBytes => {
          rssSampleRunning = false;
          if (rssBytes === null) {
            registerMissingRssSample();
            return;
          }
          missingRssSamples = 0;
          if (rssBytes > limits.rssMb * 1024 * 1024) {
            forceTermination(extractionError(
              DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED,
              'PDF extraction RSS limit exceeded',
            ));
          }
        })
        .catch(() => {
          rssSampleRunning = false;
          registerMissingRssSample();
        });
    }, PDF_HARD_LIMITS.rssPollMs);

    child.stdout.on('data', (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > PDF_HARD_LIMITS.stdoutBytes) {
        forceTermination(extractionError(
          DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED,
          'PDF extraction output limit exceeded',
        ));
        return;
      }
      output.push(chunk);
    });
    child.once('error', () => {
      finish(() => reject(extractionError(
        DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED,
        'Failed to start isolated PDF extraction',
      )));
    });
    child.once('close', (code, signal) => {
      if (forcedError) {
        finish(() => reject(forcedError));
        return;
      }
      if (code !== 0 || signal) {
        finish(() => reject(extractionError(
          DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED,
          'PDF extraction resource boundary terminated',
        )));
        return;
      }
      try {
        const message = JSON.parse(Buffer.concat(output, outputBytes).toString('utf8')) as PdfChildMessage;
        if (message.ok) {
          const validated = validateChildResult(message.value, limits);
          finish(() => resolve(validated));
          return;
        }
        const supportedCodes = new Set<DocumentExtractionErrorCode>([
          DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED,
          DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED,
          DOCUMENT_EXTRACTION_ERROR_CODES.EMPTY_DOCUMENT,
        ]);
        const codeValue = supportedCodes.has(message.code)
          ? message.code
          : DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED;
        finish(() => reject(fixedChildError(codeValue)));
      } catch (error) {
        finish(() => reject(
          error instanceof DocumentExtractionError
            ? error
            : fixedChildError(DOCUMENT_EXTRACTION_ERROR_CODES.PDF_EXTRACTION_FAILED),
        ));
      }
    });
    child.stdin.on('error', () => {
      // EPIPE is expected when a crash/limit terminates the child while input
      // is still being delivered; close/error handlers own the public result.
    });
    child.stdin.end(content);
  });
}

export async function extractPdfDocument(content: Buffer): Promise<ExtractedPdf> {
  return extractPdfInResourceBoundary(content);
}

// --- Text extraction ---

export async function extractText(content: Buffer, mimeType: string): Promise<string> {
  if (mimeType === 'application/pdf') {
    return (await extractPdfDocument(content)).content;
  }

  if (mimeType === 'text/plain' || mimeType === 'text/markdown') {
    return normalizeExtractedText(content.toString('utf-8'));
  }

  logger.warn('Unsupported mime type for text extraction', { mimeType });
  return '';
}

// --- Semantic chunking ---

function throwChunkLimit(): never {
  throw extractionError(
    DOCUMENT_EXTRACTION_ERROR_CODES.PDF_LIMIT_EXCEEDED,
    'PDF chunk limit exceeded',
  );
}

function splitBySentences(text: string, maxParts = Number.MAX_SAFE_INTEGER): string[] {
  const parts: string[] = [];
  let remaining = text;
  const sentencePattern = /([.!?])\s+/;
  let match: RegExpExecArray | null;

  while ((match = sentencePattern.exec(remaining)) !== null) {
    const end = match.index + match[1].length;
    if (parts.length >= maxParts) throwChunkLimit();
    parts.push(remaining.slice(0, end).trim());
    remaining = remaining.slice(end).trim();
  }

  if (remaining.trim()) {
    if (parts.length >= maxParts) throwChunkLimit();
    parts.push(remaining.trim());
  }
  return parts.filter(part => part.length > 0);
}

function splitByWords(
  text: string,
  targetSize: number,
  maxChunks = Number.MAX_SAFE_INTEGER,
): string[] {
  const chunks: string[] = [];
  let current = '';

  for (const word of text.split(/\s+/)) {
    if (current.length + word.length + 1 > targetSize && current.length > 0) {
      if (chunks.length >= maxChunks) throwChunkLimit();
      chunks.push(current.trim());
      current = word;
    } else {
      current += (current ? ' ' : '') + word;
    }
  }

  if (current.trim()) {
    if (chunks.length >= maxChunks) throwChunkLimit();
    chunks.push(current.trim());
  }
  return chunks;
}

function chunkWithoutOverlap(
  text: string,
  targetSize: number,
  maxChunks = Number.MAX_SAFE_INTEGER,
): string[] {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map(paragraph => paragraph.trim())
    .filter(paragraph => paragraph.length > 0);
  const rawChunks: string[] = [];

  for (const paragraph of paragraphs) {
    if (paragraph.length <= targetSize) {
      if (rawChunks.length >= maxChunks) throwChunkLimit();
      rawChunks.push(paragraph);
      continue;
    }
    for (const sentence of splitBySentences(paragraph, maxChunks - rawChunks.length)) {
      if (sentence.length <= targetSize) {
        if (rawChunks.length >= maxChunks) throwChunkLimit();
        rawChunks.push(sentence);
      } else {
        rawChunks.push(...splitByWords(
          sentence,
          targetSize,
          maxChunks - rawChunks.length,
        ));
      }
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
  maxChunks = Number.MAX_SAFE_INTEGER,
): ProcessedChunk[] {
  const targetSize = Math.max(1, options?.targetSize ?? 800);
  const overlap = Math.max(0, options?.overlap ?? 120);
  const coreChunks: Array<{ content: string; pageStart: number; pageEnd: number }> = [];
  for (const page of pages) {
    const pageChunks = chunkWithoutOverlap(
      page.content,
      targetSize,
      maxChunks - coreChunks.length,
    );
    for (const content of pageChunks) {
      if (coreChunks.length >= maxChunks) throwChunkLimit();
      coreChunks.push({
        content,
        pageStart: page.pageNumber,
        pageEnd: page.pageNumber,
      });
    }
  }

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
    const extracted = await extractPdfDocument(content);
    const limits = pdfLimits();
    const chunks = buildPageAwareChunks(extracted.pages, metadata, options, limits.chunks);
    if (chunks.length === 0) {
      throw extractionError(
        DOCUMENT_EXTRACTION_ERROR_CODES.EMPTY_DOCUMENT,
        'PDF contains no indexable chunks',
      );
    }
    if (chunks.length > limits.chunks) {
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
