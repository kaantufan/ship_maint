import type {
  MobileAttachmentCompleteRequest,
  MobileAttachmentCompleteResponse,
  MobileAttachmentInitRequest,
  MobileAttachmentInitResponse,
  MobileMultipartIntent,
} from '@neryth/shared/mobile';
import type { MobileApiClient } from '@/api/client';
import type { AttachmentTransport } from '@/evidence/upload';

const ALLOWED_UPLOAD_HEADERS = new Set([
  'content-type',
  'content-range',
  'content-md5',
  'x-amz-checksum-sha256',
  'x-amz-content-sha256',
]);
const TRANSIENT_UPLOAD_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const DEFAULT_UPLOAD_TIMEOUT_MS = 30_000;
const DEFAULT_UPLOAD_ATTEMPTS = 2;

type AttachmentTransportOptions = {
  requestTimeoutMs?: number;
  maxUploadAttempts?: number;
};

export class HttpAttachmentTransport implements AttachmentTransport {
  constructor(
    private readonly api: Pick<MobileApiClient, 'attachmentInit' | 'attachmentComplete'>,
    private readonly fetcher: typeof fetch = fetch,
    private readonly options: AttachmentTransportOptions = {},
  ) {
    const timeout = options.requestTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
    const attempts = options.maxUploadAttempts ?? DEFAULT_UPLOAD_ATTEMPTS;
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 300_000) {
      throw new Error('ATTACHMENT_UPLOAD_TIMEOUT_INVALID');
    }
    if (!Number.isInteger(attempts) || attempts < 1 || attempts > 3) {
      throw new Error('ATTACHMENT_UPLOAD_RETRY_LIMIT_INVALID');
    }
  }

  init(request: MobileAttachmentInitRequest, signal?: AbortSignal): Promise<MobileAttachmentInitResponse> {
    return this.api.attachmentInit(request, signal);
  }

  async uploadPart(
    intent: MobileMultipartIntent['parts'][number],
    plaintext: Uint8Array,
    callerSignal?: AbortSignal,
  ): Promise<string> {
    const rangeValues = [intent.byteStart, intent.byteEndExclusive, intent.byteLength];
    const rangeCount = rangeValues.filter((value) => value !== undefined).length;
    if (rangeCount !== 0 && (rangeCount !== rangeValues.length
      || intent.byteEndExclusive! - intent.byteStart! !== intent.byteLength
      || plaintext.byteLength !== intent.byteLength)) {
      throw new Error('ATTACHMENT_UPLOAD_RANGE_MISMATCH');
    }
    const url = new URL(intent.url);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('ATTACHMENT_UPLOAD_URL_INVALID');
    const headers = new Headers();
    const normalizedHeaderNames = new Set<string>();
    for (const [name, value] of Object.entries(intent.headers ?? {})) {
      const normalizedName = name.toLowerCase();
      if (!ALLOWED_UPLOAD_HEADERS.has(normalizedName)
        || normalizedHeaderNames.has(normalizedName)
        || /[\r\n]/.test(name)
        || /[\r\n]/.test(value)) {
        throw new Error('ATTACHMENT_UPLOAD_HEADER_INVALID');
      }
      normalizedHeaderNames.add(normalizedName);
      headers.set(name, value);
    }
    const contentRange = headers.get('content-range');
    if (rangeCount === rangeValues.length && contentRange !== null) {
      const match = contentRange?.match(/^bytes (0|[1-9]\d*)-(0|[1-9]\d*)\/(0|[1-9]\d*)$/);
      const start = match ? Number(match[1]) : Number.NaN;
      const inclusiveEnd = match ? Number(match[2]) : Number.NaN;
      const total = match ? Number(match[3]) : Number.NaN;
      if (!match
        || !Number.isSafeInteger(start)
        || !Number.isSafeInteger(inclusiveEnd)
        || !Number.isSafeInteger(total)
        || start !== intent.byteStart
        || inclusiveEnd !== intent.byteEndExclusive! - 1
        || total < intent.byteEndExclusive!) {
        throw new Error('ATTACHMENT_UPLOAD_HEADER_INVALID');
      }
    } else if (contentRange !== null) {
      throw new Error('ATTACHMENT_UPLOAD_HEADER_INVALID');
    }
    const timeoutMs = this.options.requestTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
    const maxAttempts = this.options.maxUploadAttempts ?? DEFAULT_UPLOAD_ATTEMPTS;
    const deadline = new AbortController();
    let timedOut = false;
    const onCallerAbort = () => deadline.abort();
    if (callerSignal?.aborted) onCallerAbort();
    else callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      deadline.abort();
    }, timeoutMs);
    let onDeadlineAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      onDeadlineAbort = () => reject(new Error(timedOut ? 'ATTACHMENT_UPLOAD_TIMEOUT' : 'ATTACHMENT_UPLOAD_ABORTED'));
      if (deadline.signal.aborted) onDeadlineAbort();
      else deadline.signal.addEventListener('abort', onDeadlineAbort, { once: true });
    });
    try {
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (deadline.signal.aborted) {
          throw new Error(timedOut ? 'ATTACHMENT_UPLOAD_TIMEOUT' : 'ATTACHMENT_UPLOAD_ABORTED');
        }
        let response: Response;
        try {
          response = await Promise.race([
            this.fetcher(intent.url, {
              method: 'PUT',
              headers,
              body: plaintext as unknown as BodyInit,
              signal: deadline.signal,
            }),
            aborted,
          ]);
        } catch (error) {
          if (deadline.signal.aborted) throw error;
          if (attempt + 1 < maxAttempts) continue;
          throw new Error('ATTACHMENT_UPLOAD_TRANSPORT_UNAVAILABLE');
        }
        if (!response.ok) {
          if (TRANSIENT_UPLOAD_STATUSES.has(response.status) && attempt + 1 < maxAttempts) continue;
          throw new Error(TRANSIENT_UPLOAD_STATUSES.has(response.status)
            ? 'ATTACHMENT_UPLOAD_TRANSPORT_UNAVAILABLE'
            : 'ATTACHMENT_UPLOAD_FAILED');
        }
        const etag = response.headers.get('ETag')?.trim();
        if (!etag || etag.length > 1_024 || /[\r\n]/.test(etag)) throw new Error('ATTACHMENT_UPLOAD_ETAG_INVALID');
        return etag;
      }
      throw new Error('ATTACHMENT_UPLOAD_TRANSPORT_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
      if (onDeadlineAbort) deadline.signal.removeEventListener('abort', onDeadlineAbort);
    }
  }

  complete(request: MobileAttachmentCompleteRequest, signal?: AbortSignal): Promise<MobileAttachmentCompleteResponse> {
    return this.api.attachmentComplete(request, signal);
  }
}
