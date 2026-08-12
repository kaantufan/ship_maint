import { beforeEach, describe, expect, it } from 'vitest';
import {
    clearLocalDraft,
    clearLocalDrafts,
    loadLocalDraft,
    saveLocalDraft,
    type OfflineScope,
} from './localDraftStore';

const scopeA: OfflineScope = { companyId: 'company-a', userId: 'user-a', facilityId: 'facility-a' };

beforeEach(() => {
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
});
