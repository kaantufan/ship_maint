import logger from '../../config/logger';

// --- Text extraction ---

export async function extractText(content: Buffer, mimeType: string): Promise<string> {
  try {
    if (mimeType === 'application/pdf') {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const pdfParse = (await import(/* webpackIgnore: true */ 'pdf-parse' as string)).default;
        const result = await pdfParse(content);
        return result.text;
      } catch {
        logger.warn('pdf-parse not available or failed, returning placeholder for PDF');
        return '[PDF content extraction unavailable]';
      }
    }

    if (mimeType === 'text/plain' || mimeType === 'text/markdown') {
      return content.toString('utf-8');
    }

    logger.warn('Unsupported mime type for text extraction', { mimeType });
    return '';
  } catch (error) {
    logger.warn('Text extraction failed', {
      mimeType,
      error: error instanceof Error ? error.message : String(error),
    });
    return '';
  }
}

// --- Semantic chunking ---

interface ChunkOptions {
  targetSize?: number;
  overlap?: number;
}

function splitBySentences(text: string): string[] {
  // Split on sentence-ending punctuation followed by a space
  const parts: string[] = [];
  let remaining = text;

  const sentencePattern = /([.!?])\s+/;
  let match: RegExpExecArray | null;

  while ((match = sentencePattern.exec(remaining)) !== null) {
    const end = match.index + match[1].length;
    parts.push(remaining.slice(0, end).trim());
    remaining = remaining.slice(end).trim();
  }

  if (remaining.trim()) {
    parts.push(remaining.trim());
  }

  return parts.filter(p => p.length > 0);
}

function splitByWords(text: string, targetSize: number): string[] {
  const chunks: string[] = [];
  let current = '';

  const words = text.split(/\s+/);
  for (const word of words) {
    if (current.length + word.length + 1 > targetSize && current.length > 0) {
      chunks.push(current.trim());
      current = word;
    } else {
      current += (current ? ' ' : '') + word;
    }
  }

  if (current.trim()) {
    chunks.push(current.trim());
  }

  return chunks;
}

export function chunkText(text: string, options?: ChunkOptions): string[] {
  const targetSize = options?.targetSize ?? 800;
  const overlap = options?.overlap ?? 120;

  if (!text || text.trim().length === 0) {
    return [];
  }

  // Step 1: Split by paragraphs (double newline)
  const paragraphs = text.split(/\n\s*\n/).map(p => p.trim()).filter(p => p.length > 0);

  // Step 2: Break large paragraphs into sentences, then words if needed
  let rawChunks: string[] = [];

  for (const paragraph of paragraphs) {
    if (paragraph.length <= targetSize) {
      rawChunks.push(paragraph);
    } else {
      // Split by sentences
      const sentences = splitBySentences(paragraph);
      for (const sentence of sentences) {
        if (sentence.length <= targetSize) {
          rawChunks.push(sentence);
        } else {
          // Split by words at targetSize boundaries
          rawChunks.push(...splitByWords(sentence, targetSize));
        }
      }
    }
  }

  // Step 3: Merge small chunks (< targetSize / 3) with next
  const mergedChunks: string[] = [];
  const minSize = Math.floor(targetSize / 3);

  for (let i = 0; i < rawChunks.length; i++) {
    if (mergedChunks.length > 0 && mergedChunks[mergedChunks.length - 1].length < minSize) {
      mergedChunks[mergedChunks.length - 1] += '\n\n' + rawChunks[i];
    } else if (rawChunks[i].length < minSize && i + 1 < rawChunks.length) {
      // Small chunk — merge with next on the next iteration
      mergedChunks.push(rawChunks[i]);
    } else {
      mergedChunks.push(rawChunks[i]);
    }
  }

  // Step 4: Apply overlap — prepend last `overlap` chars of previous chunk
  const finalChunks: string[] = [];

  for (let i = 0; i < mergedChunks.length; i++) {
    if (i === 0) {
      finalChunks.push(mergedChunks[i]);
    } else {
      const prevChunk = mergedChunks[i - 1];
      const overlapText = prevChunk.length > overlap
        ? prevChunk.slice(-overlap)
        : prevChunk;
      finalChunks.push(overlapText + ' ' + mergedChunks[i]);
    }
  }

  return finalChunks;
}

// --- Document processing ---

interface DocumentMetadata {
  documentId?: string;
  companyId: string;
  facilityId?: string;
}

interface ProcessedChunk {
  chunkIndex: number;
  content: string;
  metadata: Record<string, any>;
}

export async function processDocument(
  content: Buffer,
  mimeType: string,
  metadata: DocumentMetadata
): Promise<ProcessedChunk[]> {
  const text = await extractText(content, mimeType);

  if (!text || text.trim().length === 0) {
    logger.warn('No text extracted from document', {
      mimeType,
      documentId: metadata.documentId,
    });
    return [];
  }

  const chunks = chunkText(text);

  return chunks.map((chunkContent, index) => ({
    chunkIndex: index,
    content: chunkContent,
    metadata: {
      ...metadata,
      chunkCount: chunks.length,
    },
  }));
}
