import type { MobileAttachmentCompleteRequest, MobileAttachmentInitRequest } from '@neryth/shared/mobile';
import type { MobileApiClient } from '@/api/client';
import type { AttachmentTransport, EphemeralMultipartIntent } from '@/evidence/upload';

const ALLOWED_UPLOAD_HEADERS = new Set([
  'content-type',
  'content-md5',
  'x-amz-checksum-sha256',
  'x-amz-content-sha256',
]);

export class HttpAttachmentTransport implements AttachmentTransport {
  constructor(
    private readonly api: Pick<MobileApiClient, 'attachmentInit' | 'attachmentComplete'>,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  init(request: MobileAttachmentInitRequest) {
    return this.api.attachmentInit(request);
  }

  async uploadPart(
    intent: EphemeralMultipartIntent['parts'][number],
    plaintext: Uint8Array,
  ): Promise<string> {
    const url = new URL(intent.url);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('ATTACHMENT_UPLOAD_URL_INVALID');
    const headers = new Headers();
    for (const [name, value] of Object.entries(intent.headers ?? {})) {
      if (!ALLOWED_UPLOAD_HEADERS.has(name.toLowerCase()) || /[\r\n]/.test(name) || /[\r\n]/.test(value)) {
        throw new Error('ATTACHMENT_UPLOAD_HEADER_INVALID');
      }
      headers.set(name, value);
    }
    let response: Response;
    try {
      response = await this.fetcher(intent.url, {
        method: 'PUT',
        headers,
        body: plaintext as unknown as BodyInit,
      });
    } catch {
      throw new Error('ATTACHMENT_UPLOAD_TRANSPORT_UNAVAILABLE');
    }
    if (!response.ok) throw new Error('ATTACHMENT_UPLOAD_FAILED');
    const etag = response.headers.get('ETag')?.trim();
    if (!etag || etag.length > 1_024 || /[\r\n]/.test(etag)) throw new Error('ATTACHMENT_UPLOAD_ETAG_INVALID');
    return etag;
  }

  complete(request: MobileAttachmentCompleteRequest): Promise<unknown> {
    return this.api.attachmentComplete(request);
  }
}
