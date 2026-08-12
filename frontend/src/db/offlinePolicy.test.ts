import { describe, expect, it } from 'vitest';
import {
    assertOnlineForMutation,
    isMutationAllowed,
    isOfflineMutationError,
    offlineMutationMessage,
    offlineMutationOutcome,
    OFFLINE_MOBILE_HANDOFF,
    OfflineMutationError,
    ONLINE_REQUIRED,
} from './offlinePolicy';

describe('offline mutation policy', () => {
    it('rejects every offline mutation with a stable code', () => {
        expect(() => assertOnlineForMutation(false)).toThrow(ONLINE_REQUIRED);
        try {
            assertOnlineForMutation(false);
        } catch (error) {
            expect(error).toBeInstanceOf(OfflineMutationError);
            expect((error as OfflineMutationError).code).toBe(ONLINE_REQUIRED);
        }
    });

    it('allows only online mutations', () => {
        expect(isMutationAllowed(true)).toBe(true);
        expect(isMutationAllowed(false)).toBe(false);
        expect(() => assertOnlineForMutation(true)).not.toThrow();
    });

    it('recognizes transport-shaped policy errors and returns a translated label', () => {
        expect(isOfflineMutationError(new OfflineMutationError())).toBe(true);
        expect(isOfflineMutationError({ response: { data: { error: { code: ONLINE_REQUIRED } } } })).toBe(true);
        expect(offlineMutationMessage(new OfflineMutationError(), (key, fallback) => `${key}:${fallback}`))
            .toBe('offline.onlineRequired:An internet connection is required to make changes.');
        expect(offlineMutationMessage(new Error('server'), (key) => key)).toBeNull();
        expect(offlineMutationOutcome(new OfflineMutationError())).toEqual({
            code: ONLINE_REQUIRED,
            mobileHandoff: OFFLINE_MOBILE_HANDOFF,
        });
        expect(offlineMutationOutcome(new Error('server'))).toBeNull();
    });
});
