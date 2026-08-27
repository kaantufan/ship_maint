import { HttpAttachmentTransport } from '@/runtime/attachmentTransport';

const part = {
  partNumber: 1,
  url: 'https://uploads.example.test/opaque-part',
  headers: { 'Content-Type': 'application/octet-stream' },
};

function response(status: number, etag: string | null = null): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(etag ? { ETag: etag } : {}),
  } as Response;
}

describe('bounded attachment transport', () => {
  it('passes the caller AbortSignal to init and completion requests', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const api = {
      attachmentInit: jest.fn(async (_request, signal?: AbortSignal) => {
        signals.push(signal);
        return {} as never;
      }),
      attachmentComplete: jest.fn(async (_request, signal?: AbortSignal) => {
        signals.push(signal);
        return {
          attachmentId: '00000000-0000-4000-8000-000000000001',
          state: 'AVAILABLE' as const,
          scannerStatus: 'CLEAN' as const,
          available: true,
        };
      }),
    };
    const transport = new HttpAttachmentTransport(api);
    const controller = new AbortController();

    await transport.init({} as never, controller.signal);
    await transport.complete({} as never, controller.signal);

    expect(signals).toHaveLength(2);
    expect(signals[0]).toBe(controller.signal);
    expect(signals[1]).toBe(controller.signal);
  });

  it('retries one transient PUT failure and keeps the same total deadline signal', async () => {
    const signals: AbortSignal[] = [];
    const fetcher = jest.fn(async (_url, init) => {
      signals.push(init!.signal as AbortSignal);
      if (signals.length === 1) throw new Error('network reset');
      return response(200, '"etag-1"');
    });
    const transport = new HttpAttachmentTransport({} as never, fetcher as typeof fetch, {
      requestTimeoutMs: 1_000,
      maxUploadAttempts: 2,
    });

    await expect(transport.uploadPart(part, new Uint8Array([1]))).resolves.toBe('"etag-1"');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(signals[0]).toBe(signals[1]);
  });

  it('passes the exact caller slice and rejects a range-length mismatch before PUT', async () => {
    const fetcher = jest.fn(async (_url, init) => {
      expect(init?.body).toEqual(new Uint8Array([3, 4]));
      return response(200, 'etag-slice');
    });
    const transport = new HttpAttachmentTransport({} as never, fetcher as typeof fetch);
    const rangedPart = { ...part, byteStart: 2, byteEndExclusive: 4, byteLength: 2 };

    await expect(transport.uploadPart(rangedPart, new Uint8Array([3, 4]))).resolves.toBe('etag-slice');
    await expect(transport.uploadPart(rangedPart, new Uint8Array([2, 3, 4])))
      .rejects.toThrow('ATTACHMENT_UPLOAD_RANGE_MISMATCH');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('never retries a non-transient provider rejection', async () => {
    const fetcher = jest.fn(async () => response(403));
    const transport = new HttpAttachmentTransport({} as never, fetcher as typeof fetch, {
      requestTimeoutMs: 1_000,
      maxUploadAttempts: 2,
    });

    await expect(transport.uploadPart(part, new Uint8Array([1]))).rejects.toThrow('ATTACHMENT_UPLOAD_FAILED');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('aborts a hanging PUT at the total timeout without starting another attempt', async () => {
    let observedSignal: AbortSignal | undefined;
    const fetcher = jest.fn((_url, init) => {
      observedSignal = init!.signal as AbortSignal;
      return new Promise<Response>(() => undefined);
    });
    const transport = new HttpAttachmentTransport({} as never, fetcher as typeof fetch, {
      requestTimeoutMs: 20,
      maxUploadAttempts: 2,
    });

    await expect(transport.uploadPart(part, new Uint8Array([1]))).rejects.toThrow('ATTACHMENT_UPLOAD_TIMEOUT');
    expect(observedSignal?.aborted).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('honors caller cancellation and does not retry it', async () => {
    const controller = new AbortController();
    const fetcher = jest.fn((_url, init) => new Promise<Response>(() => {
      controller.abort();
      expect((init!.signal as AbortSignal).aborted).toBe(true);
    }));
    const transport = new HttpAttachmentTransport({} as never, fetcher as typeof fetch, {
      requestTimeoutMs: 1_000,
      maxUploadAttempts: 2,
    });

    await expect(transport.uploadPart(part, new Uint8Array([1]), controller.signal))
      .rejects.toThrow('ATTACHMENT_UPLOAD_ABORTED');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
