import { describe, expect, it } from 'vitest';
import {
    USER_AUTHORIZATION_STATE_SELECT,
    isUserAuthenticationEligible,
} from './userAuthorizationVersion';

const eligibleState = {
    status: 'APPROVED',
    role: 'TECHNICIAN',
    invitedById: null,
    passwordHash: 'hashed-password',
    emailVerified: true,
    createdAt: new Date('2026-08-05T00:00:00.000Z'),
    isActive: true,
    deletedAt: null,
    mobileDeletionRequestedAt: null,
};

describe('user authentication eligibility', () => {
    it('requires an explicitly selected null deletion marker and denies pending or omitted state', () => {
        expect(USER_AUTHORIZATION_STATE_SELECT.mobileDeletionRequestedAt).toBe(true);
        expect(isUserAuthenticationEligible(eligibleState)).toBe(true);
        expect(isUserAuthenticationEligible({
            ...eligibleState,
            mobileDeletionRequestedAt: new Date('2026-08-05T01:00:00.000Z'),
        })).toBe(false);
        expect(isUserAuthenticationEligible({
            ...eligibleState,
            mobileDeletionRequestedAt: undefined,
        } as Parameters<typeof isUserAuthenticationEligible>[0])).toBe(false);
    });

    it('allows deletion-pending authentication only for the explicit privacy recovery override', () => {
        const pending = {
            ...eligibleState,
            mobileDeletionRequestedAt: new Date('2026-08-05T01:00:00.000Z'),
        };
        expect(isUserAuthenticationEligible(pending)).toBe(false);
        expect(isUserAuthenticationEligible(pending, { allowMobileDeletionPending: true })).toBe(true);
    });
});
