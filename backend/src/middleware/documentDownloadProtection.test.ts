import express, { type Request, type Response } from 'express';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
    createDocumentDownloadConcurrencyGuard,
    documentDownloadRateLimitKey,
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
    return { response, events };
}

function requestHarness(query: Record<string, string> = {}): Request {
    const request = Object.create(express.request) as Request;
    Object.defineProperty(request, 'query', { configurable: true, value: query });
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

    it('starts only N reads, rejects N+1 before work, and releases exactly once', () => {
        const guard = createDocumentDownloadConcurrencyGuard(2);
        const read = vi.fn();
        const first = responseHarness();
        const second = responseHarness();
        const rejected = responseHarness();

        guard({} as Request, first.response, read);
        guard({} as Request, second.response, read);
        guard({} as Request, rejected.response, read);

        expect(read).toHaveBeenCalledTimes(2);
        expect(rejected.response.setHeader).toHaveBeenCalledWith('Retry-After', '1');
        expect(rejected.response.status).toHaveBeenCalledWith(503);
        expect(rejected.response.json).toHaveBeenCalledWith({
            error: {
                code: 'DOCUMENT_DOWNLOAD_CAPACITY_EXCEEDED',
                message: 'Document download capacity is temporarily unavailable.',
            },
        });

        first.events.emit('finish');
        first.events.emit('close');
        const replacement = responseHarness();
        guard({} as Request, replacement.response, read);
        expect(read).toHaveBeenCalledTimes(3);
    });

    it('releases capacity when downstream throws synchronously', () => {
        const guard = createDocumentDownloadConcurrencyGuard(1);
        const first = responseHarness();
        expect(() => guard({} as Request, first.response, () => {
            throw new Error('route failed');
        })).toThrow('route failed');

        const replacement = responseHarness();
        const next = vi.fn();
        guard({} as Request, replacement.response, next);
        expect(next).toHaveBeenCalledOnce();
    });

    it('rejects invalid capacity and identifies only malware-scanned storage categories', () => {
        expect(() => createDocumentDownloadConcurrencyGuard(0)).toThrow(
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
