import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
    prisma: { selfServiceEnrollment: { findMany: vi.fn() }, $disconnect: vi.fn() },
    getTenantPrisma: vi.fn(),
}));
// Only the CLI entry loads these; every other test passes its own fakes.
vi.mock('../config/database', () => ({ prisma: db.prisma }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: db.getTenantPrisma }));
vi.mock('./subscriptionLifecycleService', () => ({ ownerPasswordChoiceProof: vi.fn(async () => null), unusablePasswordHash: vi.fn(async () => '$2a$12$x') }));
vi.mock('./securityEventOutboxService', () => ({ expireSecurityEventIntentsInTransaction: vi.fn() }));

const loadScript = () => import(
    /* @vite-ignore */ `${process.cwd()}/scripts/retire-sign-up-passwords.ts`
);

const OWNER = { email: 'owner@example.test', passwordHash: '$2a$12$signup', deletedAt: null, isActive: true, pendingEmailChangeIntentId: null };
type Flags = { emailChange?: boolean; signedInChange?: boolean; signIn?: boolean };

function tenantDb(user: Record<string, unknown> | null = OWNER, lockedUser: Record<string, unknown> | null = user, flags: Flags = {}) {
    const tx = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        user: { findFirst: vi.fn().mockResolvedValue(lockedUser), update: vi.fn() },
        refreshToken: { updateMany: vi.fn() },
        deviceSession: { updateMany: vi.fn() },
        activityLog: { create: vi.fn() },
    };
    return {
        tx,
        user: { findFirst: vi.fn().mockResolvedValue(user) },
        notificationOutbox: { findFirst: vi.fn().mockResolvedValue(flags.emailChange ? { id: 'n' } : null) },
        activityLog: {
            findFirst: vi.fn(async ({ where }: { where: { eventCode?: string; action?: string } }) => (
                (where.eventCode === 'PASSWORD_CHANGED' && flags.signedInChange) || (where.action === 'LOGIN' && flags.signIn) ? { id: 'a' } : null
            )),
        },
        $transaction: vi.fn(async (work: (client: typeof tx) => unknown) => work(tx)),
    };
}

function deps(proofs: Array<string | null> | string | null = null) {
    const answers = Array.isArray(proofs) ? [...proofs] : null;
    return {
        ownerPasswordChoiceProof: vi.fn(async (_db: unknown, _owner: { companyId: string }) => (answers ? answers.shift() ?? null : proofs) as never),
        unusablePasswordHash: vi.fn().mockResolvedValue('$2a$12$unknowable'),
        expireSecurityEventIntentsInTransaction: vi.fn(),
        registrationEmailDigests: vi.fn((email: string) => [`mailbox:${email}`, `exact:${email}`]),
    };
}

const cutoff = new Date('2026-12-01T00:00:00.000Z');
const verifiedAt = new Date('2026-11-01T00:00:00.000Z');
const candidate = { companyId: 'company-1', userId: 'owner-1', enrollmentStatus: 'APPROVED', verifiedAt, emailHash: 'mailbox:owner@example.test' };
const apply = { apply: true, verifiedBefore: cutoff };

describe('retire-sign-up-passwords argument parsing', () => {
    it('is a dry run unless --apply is given, and needs the deploy time', async () => {
        const { parseRetireArgs } = await loadScript();
        expect(parseRetireArgs(['--verified-before', cutoff.toISOString()])).toEqual({ apply: false, verifiedBefore: cutoff });
        expect(parseRetireArgs(['--verified-before', cutoff.toISOString(), '--apply']).apply).toBe(true);
    });

    it.each([
        [[]],
        [['--apply']],
        [['--verified-before', 'yesterday']],
        [['--verified-before', '2999-01-01T00:00:00Z']],
        [['--verified-before', cutoff.toISOString(), '--apply', '--apply']],
        [['--company-id', 'x']],
    ])('refuses %j', async (args) => {
        const { parseRetireArgs } = await loadScript();
        expect(() => parseRetireArgs(args)).toThrow();
    });
});

describe('retire-sign-up-passwords selection', () => {
    it('selects enrollment owners verified before the cutoff, with status and time', async () => {
        const { listVerifiedOwners } = await loadScript();
        const store = { selfServiceEnrollment: { findMany: vi.fn().mockResolvedValue([
            { companyId: 'company-1', ownerUserId: 'owner-1', status: 'APPROVED', verifiedAt, emailHash: 'mailbox:owner@example.test' },
        ]) } };
        await expect(listVerifiedOwners(store, { apply: false, verifiedBefore: cutoff })).resolves.toEqual([candidate]);
        expect(store.selfServiceEnrollment.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { verifiedAt: { not: null, lt: cutoff } },
        }));
    });

    it.each([
        ['MISSING', null],
        ['DELETED', { ...OWNER, deletedAt: new Date() }],
        ['NO_PASSWORD', { ...OWNER, passwordHash: '' }],
    ])('skips with reason %s', async (reason, user) => {
        const { retireOne } = await loadScript();
        const store = tenantDb(user);
        await expect(retireOne(store, candidate, apply, deps())).resolves.toEqual({ outcome: 'SKIPPED', reason });
        expect(store.$transaction).not.toHaveBeenCalled();
    });

    it('Y-2: does not skip an owner whose role was lowered or who is inactive', async () => {
        const { retireOne } = await loadScript();
        const store = tenantDb({ ...OWNER, role: 'VIEWER', invitedById: 'someone', isActive: false });
        await expect(retireOne(store, candidate, apply, deps())).resolves.toMatchObject({ outcome: 'RETIRED', active: false });
    });

    it('leaves an owner with mailbox-backed proof alone and says which proof', async () => {
        const { retireOne } = await loadScript();
        const store = tenantDb();
        await expect(retireOne(store, candidate, apply, deps('initial-setup'))).resolves.toMatchObject({ outcome: 'CHOSEN', proof: 'initial-setup' });
        expect(store.$transaction).not.toHaveBeenCalled();
    });

    it.each([
        ['the address still digests to the enrolled mailbox', OWNER, candidate.emailHash, false],
        ['the enrollment holds the older exact digest', OWNER, 'exact:owner@example.test', false],
        ['the address moved to another mailbox', { ...OWNER, email: 'elsewhere@example.test' }, candidate.emailHash, true],
    ])('Y-8: mailboxMoved when %s is %s', async (_label, user, emailHash, moved) => {
        const { retireOne } = await loadScript();
        const decision = await retireOne(tenantDb(user), { ...candidate, emailHash }, { apply: false, verifiedBefore: cutoff }, deps());
        expect(decision).toMatchObject({ review: { mailboxMoved: moved, confirmedEmailChange: false } });
    });

    it('Y-8: an address that cannot be digested counts as moved instead of failing the account', async () => {
        const { retireOne } = await loadScript();
        const injected = deps();
        injected.registrationEmailDigests.mockImplementation(() => { throw new Error('Registration email is invalid.'); });
        await expect(retireOne(tenantDb(), candidate, { apply: false, verifiedBefore: cutoff }, injected))
            .resolves.toMatchObject({ outcome: 'WOULD_RETIRE', review: { mailboxMoved: true } });
    });

    it('writes nothing in a dry run', async () => {
        const { retireOne } = await loadScript();
        const store = tenantDb();
        await expect(retireOne(store, candidate, { apply: false, verifiedBefore: cutoff }, deps())).resolves.toMatchObject({ outcome: 'WOULD_RETIRE' });
        expect(store.$transaction).not.toHaveBeenCalled();
    });
});

describe('retire-sign-up-passwords per-account transaction', () => {
    it('replaces the hash, bumps securityVersion, clears a pending email change, ends sessions and leaves a trace', async () => {
        const { retireOne } = await loadScript();
        const store = tenantDb({ ...OWNER, pendingEmailChangeIntentId: 'intent-1' });
        const injected = deps();
        await expect(retireOne(store, candidate, apply, injected)).resolves.toMatchObject({ outcome: 'RETIRED' });
        const { tx } = store;
        expect(tx.$queryRaw).toHaveBeenCalledOnce();
        expect(tx.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'owner-1', companyId: 'company-1' }) }));
        expect(tx.user.update).toHaveBeenCalledWith({
            where: { id: 'owner-1' },
            data: {
                passwordHash: '$2a$12$unknowable', securityVersion: { increment: 1 },
                pendingEmail: null, pendingEmailChangeToken: null, pendingEmailChangeExpires: null, pendingEmailChangeIntentId: null,
            },
        });
        expect(injected.expireSecurityEventIntentsInTransaction).toHaveBeenCalledWith(tx, expect.objectContaining({
            companyId: 'company-1', recipientId: 'owner-1', intentId: 'intent-1', reason: 'IDENTITY_LIFECYCLE_INVALIDATED',
        }));
        expect(tx.refreshToken.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'owner-1', companyId: 'company-1', revokedAt: null } }));
        expect(tx.deviceSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'owner-1', companyId: 'company-1', isActive: true } }));
        expect(tx.activityLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
            companyId: 'company-1', userId: null, entityId: 'owner-1', eventCode: 'PASSWORD_RESET', outcome: 'SUCCESS',
            metadata: { flow: 'sign-up-password-retired' },
        }) });
    });

    it('expires no email-change intent when none is pending', async () => {
        const { retireOne } = await loadScript();
        const injected = deps();
        await retireOne(tenantDb(), candidate, apply, injected);
        expect(injected.expireSecurityEventIntentsInTransaction).not.toHaveBeenCalled();
    });

    it('backs off when the password changed between the read and the lock', async () => {
        const { retireOne } = await loadScript();
        const store = tenantDb(OWNER, { ...OWNER, passwordHash: '$2a$12$fresh' });
        await expect(retireOne(store, candidate, apply, deps())).resolves.toMatchObject({ outcome: 'CHANGED' });
        expect(store.tx.user.update).not.toHaveBeenCalled();
    });

    it('backs off when a set-password or reset landed under the lock', async () => {
        const { retireOne } = await loadScript();
        const store = tenantDb();
        await expect(retireOne(store, candidate, apply, deps([null, 'reset']))).resolves.toMatchObject({ outcome: 'CHOSEN', proof: 'reset' });
        expect(store.tx.user.update).not.toHaveBeenCalled();
        expect(store.tx.activityLog.create).not.toHaveBeenCalled();
    });
});

describe('retire-sign-up-passwords totals', () => {
    const enrollment = (companyId: string, status = 'APPROVED') => ({ companyId, ownerUserId: `owner-${companyId}`, status, verifiedAt, emailHash: 'mailbox:owner@example.test' });

    it('Y-5: prints the breakdown, counts only, and carries on past a failing account', async () => {
        const { executeRetireSignUpPasswords } = await loadScript();
        const store = { selfServiceEnrollment: { findMany: vi.fn().mockResolvedValue([
            enrollment('c1'), enrollment('c2', 'PENDING_ADMIN_APPROVAL'), enrollment('c3'), enrollment('c4'), enrollment('c5'),
        ]) } };
        const broken = tenantDb();
        broken.user.findFirst.mockRejectedValue(new Error('row owner-c4 secret detail'));
        const tenants: Record<string, ReturnType<typeof tenantDb>> = {
            c1: tenantDb(OWNER, OWNER, { signedInChange: true, signIn: true }),
            c2: tenantDb({ ...OWNER, isActive: false }),
            c3: tenantDb({ ...OWNER, email: 'elsewhere@example.test' }, undefined, { emailChange: true }),
            c4: broken,
            c5: tenantDb({ ...OWNER, deletedAt: new Date() }),
        };
        const proofs: Record<string, string | null> = { c1: null, c2: null, c3: 'reset' };
        const injected = deps();
        injected.ownerPasswordChoiceProof.mockImplementation(async (_db: unknown, owner: { companyId: string }) => (proofs[owner.companyId] ?? null) as never);
        const output: string[] = [];

        const counts = await executeRetireSignUpPasswords(
            { apply: false, verifiedBefore: cutoff }, store, (companyId: string) => tenants[companyId], injected, (line: string) => output.push(line),
        );

        expect(counts).toEqual({
            verifiedOwners: { total: 5, pendingApproval: 1, active: 2, other: 0 },
            retire: 2,
            chosen: { 'initial-setup': 0, reset: 1, 'reset-notice': 0, retired: 0 },
            changedUnderLock: 0,
            skipped: { MISSING: 0, DELETED: 1, NO_PASSWORD: 0 },
            review: { mailboxMoved: 1, confirmedEmailChange: 1, signedInPasswordChange: 1, signedInSinceVerification: 1 },
            failed: 1,
        });
        expect(JSON.parse(output[0])).toMatchObject({ mode: 'DRY_RUN', counts });
        expect(output.join('\n')).not.toMatch(/owner-|c[1-5]"|secret|example\.test|mailbox:/);
    });
});

describe('retire-sign-up-passwords CLI entry', () => {
    beforeEach(() => {
        vi.stubEnv('SELF_REGISTRATION_HMAC_SECRET', 's'.repeat(32));
    });

    afterEach(() => {
        process.exitCode = undefined;
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it('Y-8: refuses to run without the registration digest secret', async () => {
        vi.stubEnv('SELF_REGISTRATION_HMAC_SECRET', '');
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { runRetireCli } = await loadScript();

        await runRetireCli(['--verified-before', cutoff.toISOString()]);

        expect(process.exitCode).toBe(1);
        expect(errors).toHaveBeenCalledWith('SELF_REGISTRATION_HMAC_SECRET is not set.');
        expect(db.prisma.selfServiceEnrollment.findMany).not.toHaveBeenCalled();
    });

    it('shows an argument error and touches no database', async () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { runRetireCli } = await loadScript();

        await runRetireCli(['--apply']);

        expect(process.exitCode).toBe(1);
        expect(errors).toHaveBeenCalledOnce();
        expect(db.prisma.selfServiceEnrollment.findMany).not.toHaveBeenCalled();
    });

    it('runs a dry run, prints counts and disconnects', async () => {
        db.prisma.selfServiceEnrollment.findMany.mockResolvedValueOnce([]);
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const { runRetireCli } = await loadScript();

        await runRetireCli(['--verified-before', cutoff.toISOString()]);

        expect(process.exitCode).toBeUndefined();
        expect(JSON.parse(out.mock.calls[0][0] as string)).toMatchObject({ mode: 'DRY_RUN', counts: { verifiedOwners: { total: 0 }, failed: 0 } });
        expect(db.prisma.$disconnect).toHaveBeenCalled();
    });

    it('Y-5: still prints totals but exits non-zero when an account failed', async () => {
        db.prisma.selfServiceEnrollment.findMany.mockResolvedValueOnce([{ companyId: 'c1', ownerUserId: 'o1', status: 'APPROVED', verifiedAt }]);
        db.getTenantPrisma.mockReturnValueOnce({ user: { findFirst: vi.fn().mockRejectedValue(new Error('boom')) } });
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const { runRetireCli } = await loadScript();

        await runRetireCli(['--verified-before', cutoff.toISOString(), '--apply']);

        expect(process.exitCode).toBe(1);
        expect(JSON.parse(out.mock.calls[0][0] as string)).toMatchObject({ mode: 'APPLY', counts: { failed: 1 } });
    });

    it('keeps a database error generic and still disconnects', async () => {
        db.prisma.$disconnect.mockClear();
        db.prisma.selfServiceEnrollment.findMany.mockRejectedValueOnce(new Error('row owner@example.test violates constraint'));
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { runRetireCli } = await loadScript();

        await runRetireCli(['--verified-before', cutoff.toISOString()]);

        expect(process.exitCode).toBe(1);
        expect(errors).toHaveBeenCalledWith('Sign-up password retirement failed.');
        expect(JSON.stringify(errors.mock.calls)).not.toContain('example.test');
        expect(db.prisma.$disconnect).toHaveBeenCalled();
    });
});
