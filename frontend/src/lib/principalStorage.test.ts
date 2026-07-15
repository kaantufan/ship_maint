import { beforeEach, describe, expect, it } from 'vitest';
import {
    clearActivePrincipal,
    getActivePrincipal,
    principalStorageKey,
    isPrincipalStorageKey,
    readPrincipalValue,
    setActivePrincipal,
    toStoragePrincipal,
    writePrincipalValue,
    cleanupLegacyUnscopedStorage,
} from './principalStorage';

const principalA = { companyId: 'tenant-a', userId: 'user-a' };
const principalB = { companyId: 'tenant-a', userId: 'user-b' };
const principalOtherTenant = { companyId: 'tenant-b', userId: 'user-a' };

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearActivePrincipal();
});

describe('principalStorage', () => {
    it('refuses ownerless keys and values', () => {
        expect(principalStorageKey('onboarding', null)).toBeNull();
        expect(readPrincipalValue('onboarding', null)).toBeNull();
        expect(writePrincipalValue('onboarding', null, { isComplete: true })).toBe(false);
        expect(localStorage.length).toBe(0);
    });

    it('accepts only the exact principal namespace shape', () => {
        const valid = principalStorageKey('onboarding', principalA);
        expect(valid).not.toBeNull();
        expect(isPrincipalStorageKey(valid!)).toBe(true);

        expect(isPrincipalStorageKey('neryth:principal:v1:foo')).toBe(false);
        expect(isPrincipalStorageKey('neryth:principal:v1:onboarding:tenant-a')).toBe(false);
        expect(isPrincipalStorageKey('neryth:principal:v1:onboarding::user-a')).toBe(false);
        expect(isPrincipalStorageKey('neryth:principal:v1:onboarding:tenant-a:user-a:extra')).toBe(false);
        expect(isPrincipalStorageKey('neryth:principal:v1:onboarding:%')).toBe(false);
    });

    it('isolates same-tenant users and cross-tenant principals', () => {
        writePrincipalValue('onboarding', principalA, { isComplete: true });
        expect(readPrincipalValue<{ isComplete: boolean }>('onboarding', principalA)).toEqual({ isComplete: true });
        expect(readPrincipalValue('onboarding', principalB)).toBeNull();
        expect(readPrincipalValue('onboarding', principalOtherTenant)).toBeNull();
    });

    it('keeps local and session namespaces separate', () => {
        writePrincipalValue('assistant', principalA, { skip: true });
        writePrincipalValue('assistant', principalA, { shown: true }, 'session');

        expect(readPrincipalValue('assistant', principalA)).toEqual({ skip: true });
        expect(readPrincipalValue('assistant', principalA, 'session')).toEqual({ shown: true });
    });

    it('drops corrupted values without falling back to an ownerless value', () => {
        const key = principalStorageKey('onboarding', principalA);
        expect(key).not.toBeNull();
        localStorage.setItem(key!, '{broken');
        localStorage.setItem('onboarding', JSON.stringify({ isComplete: true }));

        expect(readPrincipalValue('onboarding', principalA)).toBeNull();
        expect(localStorage.getItem(key!)).toBeNull();
        expect(localStorage.getItem('onboarding')).toBe(JSON.stringify({ isComplete: true }));
    });

    it('tracks active principal only in memory and clears it explicitly', () => {
        setActivePrincipal(principalA);
        expect(getActivePrincipal()).toEqual(principalA);
        setActivePrincipal(null);
        expect(getActivePrincipal()).toBeNull();
    });

    it('normalizes user-shaped values without accepting incomplete identity', () => {
        expect(toStoragePrincipal({ id: 'u-1', companyId: 'c-1' })).toEqual({
            userId: 'u-1',
            companyId: 'c-1',
        });
        expect(toStoragePrincipal({ id: 'u-1' })).toBeNull();
        expect(toStoragePrincipal({ companyId: 'c-1' })).toBeNull();
    });

    it('removes legacy unscoped preferred facility keys once without copying them', () => {
        localStorage.setItem('preferredFacility', JSON.stringify({ id: 'cross-tenant' }));
        localStorage.setItem('facilityId', 'cross-tenant');
        cleanupLegacyUnscopedStorage();
        expect(localStorage.getItem('preferredFacility')).toBeNull();
        expect(localStorage.getItem('facilityId')).toBeNull();
        expect(localStorage.getItem('neryth:legacy-storage-cleanup:v1')).toBe('1');

        localStorage.setItem('preferredFacility', JSON.stringify({ id: 'must-not-return' }));
        cleanupLegacyUnscopedStorage();
        expect(localStorage.getItem('preferredFacility')).toBe(JSON.stringify({ id: 'must-not-return' }));
    });
});
