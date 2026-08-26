import { describe, expect, it } from 'vitest';
import {
    USER_AUTHORIZATION_STATE_SELECT,
    buildLegacyUserAuthorizationVersion,
    buildUserAuthorizationVersion,
    isUserAuthenticationEligible,
    resolveUserAuthorizationVersion,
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

const authorizationState = {
    id: 'user-1',
    companyId: 'company-1',
    email: 'crew@example.com',
    passwordHash: 'hashed-password',
    role: 'TECHNICIAN',
    invitedById: null,
    rankId: 'rank-1',
    status: 'APPROVED',
    isActive: true,
    securityVersion: 1,
    emailVerified: true,
    deletedAt: null,
    mobileDeletionRequestedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-08-05T00:00:00.000Z'),
    rank: {
        id: 'rank-1',
        level: 3,
        maxManageableLevel: 2,
        canManagePersonnel: true,
        permissions: ['work.write', 'work.read'],
        canApprove: false,
        canAssignPermissions: false,
        canCreateRanks: false,
        updatedAt: new Date('2026-08-04T00:00:00.000Z'),
    },
};

describe('user authorization fingerprint', () => {
    it('binds the canonical v2 fingerprint to securityVersion alone', () => {
        const first = buildUserAuthorizationVersion(authorizationState);
        const bumped = buildUserAuthorizationVersion({ ...authorizationState, securityVersion: 2 });

        expect(first).toMatch(/^v2:[a-f0-9]{64}$/);
        expect(bumped).toMatch(/^v2:[a-f0-9]{64}$/);
        expect(bumped).not.toBe(first);
    });

    it('does not collide across version prefixes or malformed representations', () => {
        const current = buildUserAuthorizationVersion(authorizationState);
        const digest = current.slice('v2:'.length);

        expect(resolveUserAuthorizationVersion(current, authorizationState)).toBe(current);
        expect(resolveUserAuthorizationVersion(digest, authorizationState)).toBeNull();
        expect(resolveUserAuthorizationVersion(`v2::${digest}`, authorizationState)).toBeNull();
        expect(resolveUserAuthorizationVersion(`V2:${digest}`, authorizationState)).toBeNull();
    });

    it('drains an exact legacy fingerprint only at the initial security version', () => {
        const legacy = buildLegacyUserAuthorizationVersion(authorizationState);

        expect(legacy).toMatch(/^[a-f0-9]{64}$/);
        expect(resolveUserAuthorizationVersion(legacy, authorizationState, {
            allowInitialSecurityVersionLegacy: true,
        })).toBe(legacy);
        expect(resolveUserAuthorizationVersion(legacy, {
            ...authorizationState,
            securityVersion: 2,
        }, {
            allowInitialSecurityVersionLegacy: true,
        })).toBeNull();
    });

    it('rejects malformed durable security versions instead of hashing ambiguous state', () => {
        expect(() => buildUserAuthorizationVersion({
            ...authorizationState,
            securityVersion: 0,
        })).toThrow('Invalid user security version');
        expect(() => buildUserAuthorizationVersion({
            ...authorizationState,
            securityVersion: 1.5,
        })).toThrow('Invalid user security version');
    });
});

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
