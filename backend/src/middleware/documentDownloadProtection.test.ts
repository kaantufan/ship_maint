import express, { type Request, type Response } from 'express';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
    createDocumentDownloadConcurrencyGuard,
    createDocumentDownloadHandler,
    documentDownloadRateLimitKey,
    getDocumentDownloadAbortSignal,
    handleDocumentDownloadAbort,
    isMalwareScannedStorageKey,
    retireMalwareScannedSignedLinks,
} from './documentDownloadProtection';

function responseHarness() {
    const events = new EventEmitter();
    const response = Object.create(express.response) as Response;
    response.once = events.once.bind(events) as Response['once'];
    response.setHeader = vi.fn(() => response);
    response.status = vi.fn(() => response);
    response.json = vi.fn(() => response);
    response.destroy = vi.fn(() => {
        events.emit('close');
        return response;
    });
    return { response, events };
}

function requestHarness(
    query: Record<string, string> = {},
    user?: { id: string; companyId: string },
): Request {
    const request = Object.create(express.request) as Request;
    Object.defineProperty(request, 'query', { configurable: true, value: query });
    if (user) Object.defineProperty(request, 'user', { configurable: true, value: user });
    return request;
}

describe('document download protection', () => {
    it('keys the request quota to the authenticated tenant actor', () => {
        const request = {
            user: { id: 'user-1', companyId: 'company-1' },
        } as Request;
        expect(documentDownloadRateLimitKey(request)).toBe('company-1:user-1');
        expect(documentDownloadRateLimitKey({} as Request)).toBe('unauthenticated');
    });

    it('enforces both global capacity and per-tenant fairness before starting work', () => {
        const guard = createDocumentDownloadConcurrencyGuard({
            maxConcurrent: 3,
            maxPerTenant: 2,
        });
        const read = vi.fn();
        const first = responseHarness();
        const second = responseHarness();
        const sameTenantRejected = responseHarness();
        const otherTenant = responseHarness();
        const tenantA = { id: 'user-a', companyId: 'company-a' };
        const tenantB = { id: 'user-b', companyId: 'company-b' };

        guard(requestHarness({}, tenantA), first.response, read);
        guard(requestHarness({}, tenantA), second.response, read);
        guard(requestHarness({}, tenantA), sameTenantRejected.response, read);
        guard(requestHarness({}, tenantB), otherTenant.response, read);

        expect(read).toHaveBeenCalledTimes(3);
        expect(sameTenantRejected.response.setHeader).toHaveBeenCalledWith('Retry-After', '1');
        expect(sameTenantRejected.response.status).toHaveBeenCalledWith(503);
        expect(sameTenantRejected.response.json).toHaveBeenCalledWith({
            error: {
                code: 'DOCUMENT_DOWNLOAD_CAPACITY_EXCEEDED',
                message: 'Document download capacity is temporarily unavailable.',
            },
        });

        first.events.emit('finish');
        first.events.emit('close');
        const replacement = responseHarness();
        guard(requestHarness({}, tenantA), replacement.response, read);
        expect(read).toHaveBeenCalledTimes(4);
    });

    it('releases capacity when downstream throws synchronously', () => {
        const guard = createDocumentDownloadConcurrencyGuard({ maxConcurrent: 1, maxPerTenant: 1 });
        const first = responseHarness();
        const request = requestHarness({}, { id: 'user-1', companyId: 'company-1' });
        expect(() => guard(request, first.response, () => {
            throw new Error('route failed');
        })).toThrow('route failed');

        const replacement = responseHarness();
        const next = vi.fn();
        guard(request, replacement.response, next);
        expect(next).toHaveBeenCalledOnce();
    });

    it('terminates a slow download at the deadline and releases its slot without downstream cooperation', () => {
        vi.useFakeTimers();
        try {
            const guard = createDocumentDownloadConcurrencyGuard({
                maxConcurrent: 1,
                maxPerTenant: 1,
                deadlineMs: 1_000,
            });
            const request = requestHarness({}, { id: 'user-1', companyId: 'company-1' });
            const slow = responseHarness();
            guard(request, slow.response, vi.fn());
            const signal = getDocumentDownloadAbortSignal(request);
            expect(signal?.aborted).toBe(false);

            vi.advanceTimersByTime(1_000);
            expect(signal?.aborted).toBe(true);
            expect(slow.response.setHeader).toHaveBeenCalledWith('Retry-After', '1');
            expect(slow.response.status).toHaveBeenCalledWith(503);
            expect(slow.response.json).toHaveBeenCalledWith({
                error: {
                    code: 'DOCUMENT_DOWNLOAD_DEADLINE_EXCEEDED',
                    message: 'Document download did not complete within the bounded deadline.',
                },
            });

            expect(handleDocumentDownloadAbort(request, slow.response)).toBe(true);
            const replacement = responseHarness();
            const next = vi.fn();
            guard(requestHarness({}, { id: 'user-2', companyId: 'company-1' }), replacement.response, next);
            expect(next).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });

    it('destroys a timed-out response whose headers were already sent and releases capacity', () => {
        vi.useFakeTimers();
        try {
            const guard = createDocumentDownloadConcurrencyGuard({
                maxConcurrent: 1,
                maxPerTenant: 1,
                deadlineMs: 1_000,
            });
            const slow = responseHarness();
            Object.defineProperty(slow.response, 'headersSent', { configurable: true, value: true });
            Object.defineProperty(slow.response, 'writableEnded', { configurable: true, value: false });
            guard(
                requestHarness({}, { id: 'user-1', companyId: 'company-1' }),
                slow.response,
                vi.fn(),
            );

            vi.advanceTimersByTime(1_000);
            expect(slow.response.destroy).toHaveBeenCalledOnce();

            const replacement = responseHarness();
            const next = vi.fn();
            guard(
                requestHarness({}, { id: 'user-2', companyId: 'company-1' }),
                replacement.response,
                next,
            );
            expect(next).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });

    it('contains a failed deadline response write and still releases untracked capacity', () => {
        vi.useFakeTimers();
        try {
            const guard = createDocumentDownloadConcurrencyGuard({
                maxConcurrent: 1,
                maxPerTenant: 1,
                deadlineMs: 1_000,
            });
            const slow = responseHarness();
            slow.response.json = vi.fn(() => {
                throw new Error('socket write failed');
            });
            guard(
                requestHarness({}, { id: 'user-1', companyId: 'company-1' }),
                slow.response,
                vi.fn(),
            );

            expect(() => vi.advanceTimersByTime(1_000)).not.toThrow();
            expect(slow.response.destroy).toHaveBeenCalledOnce();

            const replacement = responseHarness();
            const next = vi.fn();
            guard(
                requestHarness({}, { id: 'user-2', companyId: 'company-1' }),
                replacement.response,
                next,
            );
            expect(next).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps timed-out live work inside the global cap until the handler settles', async () => {
        vi.useFakeTimers();
        try {
            const guard = createDocumentDownloadConcurrencyGuard({
                maxConcurrent: 1,
                maxPerTenant: 1,
                deadlineMs: 1_000,
            });
            let settle!: () => void;
            const pending = new Promise<void>((resolve) => {
                settle = resolve;
            });
            const handler = createDocumentDownloadHandler(async () => pending);
            const firstRequest = requestHarness({}, { id: 'user-1', companyId: 'company-1' });
            const first = responseHarness();
            let work: void | Promise<void>;
            guard(firstRequest, first.response, () => {
                work = handler(firstRequest, first.response, vi.fn());
            });
            await vi.advanceTimersByTimeAsync(1_000);

            const blocked = responseHarness();
            const blockedNext = vi.fn();
            guard(
                requestHarness({}, { id: 'user-2', companyId: 'company-1' }),
                blocked.response,
                blockedNext,
            );
            expect(blockedNext).not.toHaveBeenCalled();
            expect(blocked.response.status).toHaveBeenCalledWith(503);

            settle();
            await work!;
            await Promise.resolve();
            first.events.emit('finish');

            const replacement = responseHarness();
            const replacementNext = vi.fn();
            guard(
                requestHarness({}, { id: 'user-3', companyId: 'company-1' }),
                replacement.response,
                replacementNext,
            );
            expect(replacementNext).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });

    it('holds the permit after handler completion until the response finishes', async () => {
        const guard = createDocumentDownloadConcurrencyGuard({ maxConcurrent: 1, maxPerTenant: 1 });
        const handler = createDocumentDownloadHandler(async () => undefined);
        const request = requestHarness({}, { id: 'user-1', companyId: 'company-1' });
        const first = responseHarness();
        let work: void | Promise<void>;
        guard(request, first.response, () => {
            work = handler(request, first.response, vi.fn());
        });
        await work!;

        const blocked = responseHarness();
        const blockedNext = vi.fn();
        guard(
            requestHarness({}, { id: 'user-2', companyId: 'company-1' }),
            blocked.response,
            blockedNext,
        );
        expect(blockedNext).not.toHaveBeenCalled();
        expect(blocked.response.status).toHaveBeenCalledWith(503);

        first.events.emit('finish');
        const replacement = responseHarness();
        const replacementNext = vi.fn();
        guard(
            requestHarness({}, { id: 'user-3', companyId: 'company-1' }),
            replacement.response,
            replacementNext,
        );
        expect(replacementNext).toHaveBeenCalledOnce();
    });

    it('rejects invalid capacity and identifies only malware-scanned storage categories', () => {
        expect(() => createDocumentDownloadConcurrencyGuard({ maxConcurrent: 0 })).toThrow(
            'DOCUMENT_DOWNLOAD_CONCURRENCY_INVALID',
        );
        expect(isMalwareScannedStorageKey('company-1/documents/a.pdf')).toBe(true);
        expect(isMalwareScannedStorageKey('company-1/manuals/a.pdf')).toBe(true);
        expect(isMalwareScannedStorageKey('company-1/branding/a.png')).toBe(false);
        expect(isMalwareScannedStorageKey('documents/a.pdf')).toBe(false);
        expect(isMalwareScannedStorageKey('company-1/documents/nested/a.pdf')).toBe(false);
    });

    it('retires old document links while preserving unrelated signed storage links', () => {
        const retired = responseHarness();
        const next = vi.fn();
        retireMalwareScannedSignedLinks(
            requestHarness({ key: 'company-1/documents/a.pdf' }),
            retired.response,
            next,
        );
        expect(retired.response.status).toHaveBeenCalledWith(410);
        expect(retired.response.json).toHaveBeenCalledWith({
            error: {
                code: 'DOCUMENT_SIGNED_LINK_RETIRED',
                message: 'This document link has been retired. Request a new authorized download.',
            },
        });
        expect(next).not.toHaveBeenCalled();

        const branding = responseHarness();
        retireMalwareScannedSignedLinks(
            requestHarness({ key: 'company-1/branding/logo.png' }),
            branding.response,
            next,
        );
        expect(next).toHaveBeenCalledOnce();
        expect(branding.response.status).not.toHaveBeenCalled();
    });
});
