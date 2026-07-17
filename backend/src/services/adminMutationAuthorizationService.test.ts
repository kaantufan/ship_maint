import { AdminAuthLevel, AdminRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import {
    lockAndRevalidateAdminMutationActor,
    preflightAdminMutationActor,
    revalidateLockedAdminMutationActor,
} from './adminMutationAuthorizationService';

const IDS = {
    actor: '00000000-0000-4000-8000-000000000101',
    session: '00000000-0000-4000-8000-000000000102',
};

function harness(overrides: { actor?: Record<string, unknown> | null; session?: Record<string, unknown> | null } = {}) {
    const actor = overrides.actor === null ? null : {
        id: IDS.actor,
        role: AdminRole.SUPER_ADMIN,
        isActive: true,
        securityVersion: 7,
        ...overrides.actor,
    };
    const session = overrides.session === null ? null : {
        authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        stepUpAt: new Date(),
        idleExpiresAt: new Date(Date.now() + 60_000),
        absoluteExpiresAt: new Date(Date.now() + 60_000),
        revokedAt: null,
        ...overrides.session,
    };
    return {
        $queryRaw: vi.fn().mockResolvedValue([]),
        adminUser: { findUnique: vi.fn().mockResolvedValue(actor) },
        adminSession: { findFirst: vi.fn().mockResolvedValue(session) },
    };
}

describe('lockAndRevalidateAdminMutationActor', () => {
    it.each([AdminRole.SUPER_ADMIN, AdminRole.PLATFORM_ADMIN])('accepts an active %s with exact fresh passkey session', async (role) => {
        const tx = harness({ actor: { role } });
        await expect(lockAndRevalidateAdminMutationActor(tx, {
            actorId: IDS.actor,
            sessionId: IDS.session,
            securityVersion: 7,
        }, 'tenant.manage')).resolves.toMatchObject({ id: IDS.actor, role, authLevel: 'PASSWORD_WEBAUTHN' });
        expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
        expect(tx.$queryRaw.mock.calls.map(([query]: any[]) => (query.strings || []).join('?'))).toEqual([
            expect.stringMatching(/admin_sessions[\s\S]*FOR UPDATE/),
            expect.stringMatching(/admin_users[\s\S]*FOR UPDATE/),
        ]);
        expect(tx.adminUser.findUnique.mock.invocationCallOrder[0])
            .toBeLessThan(tx.adminSession.findFirst.mock.invocationCallOrder[0]);
    });

    it.each([
        ['missing actor', { actor: null }],
        ['inactive actor', { actor: { isActive: false } }],
        ['support actor', { actor: { role: AdminRole.PLATFORM_SUPPORT } }],
        ['stale actor version', { actor: { securityVersion: 8 } }],
    ])('rejects %s before session authority can be trusted', async (_name, overrides) => {
        const tx = harness(overrides as any);
        await expect(lockAndRevalidateAdminMutationActor(tx, {
            actorId: IDS.actor,
            sessionId: IDS.session,
            securityVersion: 7,
        }, 'tenant.manage')).rejects.toMatchObject({ statusCode: 403, code: 'ADMIN_MUTATION_ACTOR_FORBIDDEN' });
        expect(tx.adminSession.findFirst).not.toHaveBeenCalled();
    });

    it.each([
        ['missing session', null],
        ['revoked session', { revokedAt: new Date() }],
        ['wrong auth level', { authLevel: AdminAuthLevel.PASSWORD_TOTP }],
        ['recovery auth level', { authLevel: AdminAuthLevel.RECOVERY }],
        ['stale step-up', { stepUpAt: new Date(Date.now() - 11 * 60_000) }],
        ['expired idle deadline', { idleExpiresAt: new Date(Date.now() - 1) }],
        ['expired absolute deadline', { absoluteExpiresAt: new Date(Date.now() - 1) }],
    ])('rejects %s after locked session revalidation', async (_name, session) => {
        const tx = harness({ session });
        await expect(lockAndRevalidateAdminMutationActor(tx, {
            actorId: IDS.actor,
            sessionId: IDS.session,
            securityVersion: 7,
        }, 'tenant.manage')).rejects.toMatchObject({ statusCode: 403, code: 'ADMIN_MUTATION_SESSION_INVALID' });
    });
});

describe('preflight and caller-locked admin mutation authorization', () => {
    it('performs the cheap preflight without acquiring row locks', async () => {
        const db = harness();
        await expect(preflightAdminMutationActor(db, {
            actorId: IDS.actor,
            sessionId: IDS.session,
            securityVersion: 7,
        }, 'adminUser.manage')).resolves.toMatchObject({ id: IDS.actor, role: AdminRole.SUPER_ADMIN });
        expect(db.$queryRaw).not.toHaveBeenCalled();
    });

    it('revalidates caller-held locks without adding a user-to-session lock path', async () => {
        const tx = harness();
        await expect(revalidateLockedAdminMutationActor(tx, {
            actorId: IDS.actor,
            sessionId: IDS.session,
            securityVersion: 7,
        }, 'adminUser.manage')).resolves.toMatchObject({ authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN });
        expect(tx.$queryRaw).not.toHaveBeenCalled();
        expect(tx.adminUser.findUnique.mock.invocationCallOrder[0])
            .toBeLessThan(tx.adminSession.findFirst.mock.invocationCallOrder[0]);
    });

    it.each([
        ['stale actor', { actor: { securityVersion: 8 } }],
        ['demoted actor', { actor: { role: AdminRole.PLATFORM_ADMIN } }],
        ['deactivated actor', { actor: { isActive: false } }],
        ['revoked session', { session: { revokedAt: new Date() } }],
    ])('fails the credential preflight for a %s', async (_case, overrides) => {
        const db = harness(overrides as any);
        await expect(preflightAdminMutationActor(db, {
            actorId: IDS.actor,
            sessionId: IDS.session,
            securityVersion: 7,
        }, 'adminUser.manage')).rejects.toMatchObject({ statusCode: 403 });
        expect(db.$queryRaw).not.toHaveBeenCalled();
    });
});
