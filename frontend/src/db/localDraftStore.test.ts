import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    clearExpiredLocalDrafts,
    clearLocalDraft,
    clearLocalDrafts,
    loadLocalDraft,
    saveLocalDraft,
    type OfflineScope,
} from './localDraftStore';

const scopeA: OfflineScope = { companyId: 'company-a', userId: 'user-a', facilityId: 'facility-a' };

beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    clearLocalDrafts();
});

describe('safe local drafts', () => {
    it('stores bounded non-sensitive fields by principal, facility, and draft id', () => {
        expect(saveLocalDraft('work-order-create', scopeA, {
            title: 'Inspect pump',
            status: 'DRAFT',
            priority: 'MEDIUM',
            facilityId: scopeA.facilityId,
        })).toBe(true);
        expect(loadLocalDraft('work-order-create', scopeA)).toMatchObject({
            title: 'Inspect pump',
            status: 'DRAFT',
            priority: 'MEDIUM',
        });
        expect(loadLocalDraft('work-order-create', { ...scopeA, facilityId: 'facility-other' })).toBeNull();
    });

    it('rejects password/token/email verification/cost/private document/evidence data', () => {
        for (const field of ['password', 'token', 'emailVerificationSecret', 'cost', 'privateDocument', 'evidenceBinary']) {
            expect(() => saveLocalDraft('unsafe', scopeA, { [field]: 'secret' })).toThrow('OFFLINE_DRAFT_FIELD_NOT_ALLOWED');
        }
        expect(() => saveLocalDraft('unsafe', scopeA, { title: new Uint8Array([1]) })).toThrow('OFFLINE_DRAFT_VALUE_NOT_ALLOWED');
    });

    it('expires drafts and supports clearing one draft or all drafts', () => {
        saveLocalDraft('expiring', scopeA, { title: 'Short lived' }, { nowMs: 1_000, ttlMs: 1_000 });
        expect(loadLocalDraft('expiring', scopeA, { nowMs: 2_001 })).toBeNull();

        saveLocalDraft('keep-a', scopeA, { title: 'A' });
        saveLocalDraft('keep-b', scopeA, { title: 'B' });
        clearLocalDraft('keep-a', scopeA);
        expect(loadLocalDraft('keep-a', scopeA)).toBeNull();
        expect(loadLocalDraft('keep-b', scopeA)).toEqual({ title: 'B' });
        clearLocalDrafts();
        expect(loadLocalDraft('keep-b', scopeA)).toBeNull();
    });

    it('rejects malformed ids, bounded-array violations, and invalid clocks', () => {
        expect(saveLocalDraft('bad id', scopeA, { title: 'A' })).toBe(false);
        expect(() => saveLocalDraft('array', scopeA, { value: Array.from({ length: 101 }, () => null) })).toThrow('OFFLINE_DRAFT_VALUE_TOO_LARGE');
        expect(() => saveLocalDraft('clock', scopeA, { title: 'A' }, { nowMs: Number.NaN })).toThrow('OFFLINE_DRAFT_CLOCK_INVALID');
        expect(() => saveLocalDraft('ttl', scopeA, { title: 'A' }, { ttlMs: 0 })).toThrow('OFFLINE_DRAFT_TTL_INVALID');
    });

    it('removes malformed and policy-invalid persisted records on read', () => {
        saveLocalDraft('corrupt', scopeA, { title: 'A' });
        const corruptKey = Object.keys(localStorage)[0];
        localStorage.setItem(corruptKey, '{not-json');
        expect(loadLocalDraft('corrupt', scopeA)).toBeNull();
        expect(localStorage.getItem(corruptKey)).toBeNull();

        saveLocalDraft('stale', scopeA, { title: 'A' });
        const staleKey = Object.keys(localStorage)[0];
        const stale = JSON.parse(localStorage.getItem(staleKey)!);
        stale.data = { token: 'forbidden' };
        localStorage.setItem(staleKey, JSON.stringify(stale));
        expect(loadLocalDraft('stale', scopeA)).toBeNull();
        expect(localStorage.getItem(staleKey)).toBeNull();
    });

    it('returns false when browser persistence rejects a write', () => {
        vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
            throw new Error('quota exceeded');
        });
        expect(saveLocalDraft('quota', scopeA, { title: 'A' })).toBe(false);
    });

    it('clears only matching principal drafts and prunes expired or malformed entries', () => {
        const scopeB: OfflineScope = { companyId: 'company-b', userId: 'user-b', facilityId: 'facility-b' };
        saveLocalDraft('scope-a', scopeA, { title: 'A' });
        saveLocalDraft('scope-b', scopeB, { title: 'B' });
        clearLocalDrafts(scopeA);
        expect(loadLocalDraft('scope-a', scopeA)).toBeNull();
        expect(loadLocalDraft('scope-b', scopeB)).toEqual({ title: 'B' });

        saveLocalDraft('expired', scopeA, { title: 'Old' }, { nowMs: 100, ttlMs: 100 });
        const malformedKey = Object.keys(localStorage).find((key) => key.includes('scope-b'))!;
        localStorage.setItem(malformedKey, '{broken');
        clearExpiredLocalDrafts(201);
        expect(loadLocalDraft('expired', scopeA, { nowMs: 201 })).toBeNull();
        expect(localStorage.getItem(malformedKey)).toBeNull();
    });
});
