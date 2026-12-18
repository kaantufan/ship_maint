/**
 * One-off (AUTHN-16, review findings O-1, Y-1, Y-2, Y-5): self-registered owners who
 * verified their mailbox before the sign-up password stopped counting still hold
 * that password, and whoever registered the address knows it. This replaces it with
 * an unknowable hash, bumps securityVersion, clears a pending email change and ends
 * every session, one transaction per account.
 *
 * Scope, as far as the columns can tell (there is no "password set at" column):
 *   - the owner of a self_service_enrollments row (a self-registered account, whatever
 *     its role is today) whose verifiedAt is before --verified-before;
 *   - the user row exists, is not deleted and has a password hash;
 *   - no proof that the mailbox owner chose the password since (ownerPasswordChoiceProof):
 *     set-password's initial-setup row, a reset-link row, a confirmed reset notice, or
 *     this script's own row. A change made while signed in is NOT proof: the sign-up
 *     password is enough to make it (review Y-1). So an owner who only changed the
 *     password while signed in, or reset it with a pre-release reset link (which left
 *     no row), is selected and has to reset once more.
 *
 * The affected owner's sessions end; signing in with the old password fails; the
 * forgot-password link (which goes to the account's mailbox) sets a new one. Owners
 * still awaiting approval do this after approval, as forgot-password needs an
 * active account; approval sends no email.
 *
 * What it does NOT undo on an account that really was taken over: users the attacker
 * invited (users.invitedById = the owner), API keys and webhook subscriptions of the
 * tenant (api_keys / webhook_subscriptions have no creator column: list the tenant's
 * rows created after the owner's verifiedAt), work the attacker did (activity_logs
 * with userId = the owner), and an email change the attacker confirmed to a mailbox
 * of their own (then the reset link goes to them). The dry run counts the accounts
 * worth that review (mailboxMoved, confirmedEmailChange, signedInPasswordChange,
 * signedInSinceVerification); an operator lists and reviews those tenants by hand
 * (docs/runbooks/musteri-paket-ayari.md). mailboxMoved compares the account's
 * address today with the enrollment's digest, so it also catches changes confirmed
 * through pre-outbox links, which leave no confirmed outbox row.
 *
 * Sends no email: every account counted under "retire" needs to be told to use
 * "forgot password". Needs SELF_REGISTRATION_HMAC_SECRET (the one in use at sign-up).
 *
 * Dry run by default: prints counts only, no ids, emails or names. --apply writes.
 * One failing account does not stop the rest; totals always print; the exit code is
 * non-zero if any account failed. Re-running is a no-op for accounts already done.
 *
 * Usage:  npx ts-node --transpile-only scripts/retire-sign-up-passwords.ts --verified-before <ISO time of the deploy> [--apply]
 */
import { LogAction, Prisma } from '@prisma/client';
import { ACTOR_ACTIVITY_WHERE } from '../src/config/activityEventRegistry';

type LifecycleModule = typeof import('../src/services/subscriptionLifecycleService');
type PasswordChoiceProof = NonNullable<Awaited<ReturnType<LifecycleModule['ownerPasswordChoiceProof']>>>;

export type RetireOptions = { apply: boolean; verifiedBefore: Date };
export type Candidate = { companyId: string; userId: string; enrollmentStatus: string; verifiedAt: Date; emailHash: string };
export type SkipReason = 'MISSING' | 'DELETED' | 'NO_PASSWORD';
export type RetireDecision =
    | { outcome: 'RETIRED' | 'WOULD_RETIRE'; active: boolean; review: ReviewFlags }
    | { outcome: 'CHOSEN'; active: boolean; proof: PasswordChoiceProof; review: ReviewFlags }
    | { outcome: 'CHANGED'; active: boolean; review: ReviewFlags }
    | { outcome: 'SKIPPED'; reason: SkipReason };
type ReviewFlags = { mailboxMoved: boolean; confirmedEmailChange: boolean; signedInPasswordChange: boolean; signedInSinceVerification: boolean };

export type RetireCounts = {
    verifiedOwners: { total: number; pendingApproval: number; active: number; other: number };
    retire: number;
    chosen: Record<PasswordChoiceProof, number>;
    changedUnderLock: number;
    skipped: Record<SkipReason, number>;
    review: { mailboxMoved: number; confirmedEmailChange: number; signedInPasswordChange: number; signedInSinceVerification: number };
    failed: number;
};

/** Injected so the tests run without a database or the mail stack. */
export type RetireDeps = Pick<LifecycleModule, 'ownerPasswordChoiceProof' | 'unusablePasswordHash'>
    & Pick<typeof import('../src/services/securityEventOutboxService'), 'expireSecurityEventIntentsInTransaction'>
    & { /** Every digest an enrollment may hold for this address (mailbox-folded, and the older exact form). */ registrationEmailDigests(email: string): string[] };

export function parseRetireArgs(args: readonly string[]): RetireOptions {
    let apply = false;
    let verifiedBefore: Date | undefined;
    for (let index = 0; index < args.length; index += 1) {
        const argument = args[index];
        if (argument === '--apply' && !apply) {
            apply = true;
        } else if (argument === '--verified-before' && !verifiedBefore) {
            const value = args[index + 1] ?? '';
            verifiedBefore = new Date(value);
            if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || Number.isNaN(verifiedBefore.getTime())) {
                throw new Error('--verified-before needs an ISO timestamp (the deploy time).');
            }
            index += 1;
        } else {
            throw new Error(`Unknown or repeated option: ${argument}`);
        }
    }
    // Required: a later verification already gets an unknowable hash, and its owner may since have set a real one.
    if (!verifiedBefore) throw new Error('--verified-before is required.');
    if (verifiedBefore.getTime() > Date.now()) throw new Error('--verified-before cannot be in the future.');
    return { apply, verifiedBefore };
}

/** Verified self-registered owners before the cutoff; read across tenants, decided per tenant. */
export async function listVerifiedOwners(db: any, options: RetireOptions): Promise<Candidate[]> {
    const rows: Array<{ companyId: string; ownerUserId: string; status: string; verifiedAt: Date; emailHash: string }> = await db.selfServiceEnrollment.findMany({
        where: { verifiedAt: { not: null, lt: options.verifiedBefore } },
        select: { companyId: true, ownerUserId: true, status: true, verifiedAt: true, emailHash: true },
        orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => ({
        companyId: row.companyId, userId: row.ownerUserId, enrollmentStatus: row.status, verifiedAt: row.verifiedAt, emailHash: row.emailHash,
    }));
}

const OWNER_STATE = { email: true, passwordHash: true, deletedAt: true, isActive: true, pendingEmailChangeIntentId: true } as const;
type OwnerState = { email: string; passwordHash: string; deletedAt: Date | null; isActive: boolean; pendingEmailChangeIntentId: string | null };

// The enrollment row already says "self-registered owner"; role and inviter may have changed since (review Y-2).
function skipReason(user: OwnerState | null): SkipReason | null {
    if (!user) return 'MISSING';
    if (user.deletedAt) return 'DELETED';
    return user.passwordHash ? null : 'NO_PASSWORD';
}

/** The address today is not the mailbox that verified the enrollment (an unparsable address counts as moved). */
function mailboxMoved(deps: RetireDeps, email: string, enrolledDigest: string): boolean {
    try {
        return !deps.registrationEmailDigests(email).includes(enrolledDigest);
    } catch {
        return true;
    }
}

/** Read-only signals for the operator's manual review; they do not change the decision. */
async function reviewFlags(db: any, candidate: Candidate, owner: OwnerState, deps: RetireDeps): Promise<ReviewFlags> {
    const [emailChange, signedInChange, signIn] = await Promise.all([
        db.notificationOutbox.findFirst({
            where: { companyId: candidate.companyId, recipientId: candidate.userId, eventType: 'SECURITY_EMAIL_CHANGE_NEW', deliveryStatus: 'CONFIRMED' },
            select: { id: true },
        }),
        db.activityLog.findFirst({
            where: { companyId: candidate.companyId, entityType: 'User', entityId: candidate.userId, eventCode: 'PASSWORD_CHANGED', outcome: 'SUCCESS' },
            select: { id: true },
        }),
        db.activityLog.findFirst({
            where: { companyId: candidate.companyId, userId: candidate.userId, action: LogAction.LOGIN, createdAt: { gt: candidate.verifiedAt }, AND: [ACTOR_ACTIVITY_WHERE] },
            select: { id: true },
        }),
    ]);
    return {
        mailboxMoved: mailboxMoved(deps, owner.email, candidate.emailHash),
        confirmedEmailChange: Boolean(emailChange),
        signedInPasswordChange: Boolean(signedInChange), signedInSinceVerification: Boolean(signIn),
    };
}

/** Decides one account read-only; on apply, rotates it in a transaction that re-checks everything under the row lock. */
export async function retireOne(
    tenantDb: any,
    candidate: Candidate,
    options: RetireOptions,
    deps: RetireDeps,
): Promise<RetireDecision> {
    const owner = { companyId: candidate.companyId, userId: candidate.userId };
    const where = { id: candidate.userId, companyId: candidate.companyId, _includeDeleted: true };
    const seen: OwnerState | null = await tenantDb.user.findFirst({ where, select: OWNER_STATE });
    const skip = skipReason(seen);
    if (skip || !seen) return { outcome: 'SKIPPED', reason: skip ?? 'MISSING' };
    const review = await reviewFlags(tenantDb, candidate, seen, deps);
    const active = seen.isActive;
    const proof = await deps.ownerPasswordChoiceProof(tenantDb, owner);
    if (proof) return { outcome: 'CHOSEN', active, proof, review };
    if (!options.apply) return { outcome: 'WOULD_RETIRE', active, review };

    const passwordHash = await deps.unusablePasswordHash();
    return tenantDb.$transaction(async (tx: any): Promise<RetireDecision> => {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "users"
            WHERE "companyId" = ${candidate.companyId} AND "id" = ${candidate.userId}
            FOR UPDATE
        `);
        const current: OwnerState | null = await tx.user.findFirst({ where, select: OWNER_STATE });
        const lockedSkip = skipReason(current);
        if (lockedSkip || !current) return { outcome: 'SKIPPED', reason: lockedSkip ?? 'MISSING' };
        // Changed since the read above (a reset or set-password just landed): leave it.
        if (current.passwordHash !== seen.passwordHash) return { outcome: 'CHANGED', active, review };
        const lockedProof = await deps.ownerPasswordChoiceProof(tx, owner);
        if (lockedProof) return { outcome: 'CHOSEN', active, proof: lockedProof, review };

        const now = new Date();
        await tx.user.update({
            where: { id: candidate.userId },
            data: {
                passwordHash,
                securityVersion: { increment: 1 },
                // As a password reset does: an email change started with the old password must not complete.
                pendingEmail: null,
                pendingEmailChangeToken: null,
                pendingEmailChangeExpires: null,
                pendingEmailChangeIntentId: null,
            },
        });
        if (current.pendingEmailChangeIntentId) {
            await deps.expireSecurityEventIntentsInTransaction(tx, {
                companyId: candidate.companyId,
                recipientId: candidate.userId,
                eventTypes: ['SECURITY_EMAIL_CHANGE_NEW', 'SECURITY_EMAIL_CHANGE_OLD'],
                intentId: current.pendingEmailChangeIntentId,
                reason: 'IDENTITY_LIFECYCLE_INVALIDATED',
            });
        }
        await tx.refreshToken.updateMany({
            where: { userId: candidate.userId, companyId: candidate.companyId, revokedAt: null },
            data: { revokedAt: now },
        });
        await tx.deviceSession.updateMany({
            where: { userId: candidate.userId, companyId: candidate.companyId, isActive: true },
            data: { isActive: false },
        });
        // Shown to the tenant as a reset by Neryth, and the proof that makes a re-run skip this account.
        await tx.activityLog.create({
            data: {
                companyId: candidate.companyId,
                userId: null,
                userNameSnapshot: 'Neryth',
                action: LogAction.UPDATE,
                entityType: 'User',
                entityId: candidate.userId,
                description: 'PASSWORD_RESET',
                eventCode: 'PASSWORD_RESET',
                category: 'USER_SESSION',
                outcome: 'SUCCESS',
                metadata: { flow: 'sign-up-password-retired' },
            },
        });
        return { outcome: 'RETIRED', active, review };
    });
}

export function emptyCounts(): RetireCounts {
    return {
        verifiedOwners: { total: 0, pendingApproval: 0, active: 0, other: 0 },
        retire: 0,
        chosen: { 'initial-setup': 0, reset: 0, 'reset-notice': 0, retired: 0 },
        changedUnderLock: 0,
        skipped: { MISSING: 0, DELETED: 0, NO_PASSWORD: 0 },
        review: { mailboxMoved: 0, confirmedEmailChange: 0, signedInPasswordChange: 0, signedInSinceVerification: 0 },
        failed: 0,
    };
}

function tally(counts: RetireCounts, candidate: Candidate, decision: RetireDecision): void {
    if (decision.outcome === 'SKIPPED') {
        counts.skipped[decision.reason] += 1;
        return;
    }
    if (candidate.enrollmentStatus === 'PENDING_ADMIN_APPROVAL') counts.verifiedOwners.pendingApproval += 1;
    else if (decision.active) counts.verifiedOwners.active += 1;
    else counts.verifiedOwners.other += 1;
    if (decision.outcome === 'CHOSEN') counts.chosen[decision.proof] += 1;
    else if (decision.outcome === 'CHANGED') counts.changedUnderLock += 1;
    else counts.retire += 1;
    // An email moved to another mailbox matters whatever the decision; the sign-in signals matter for accounts being reset.
    if (decision.review.mailboxMoved) counts.review.mailboxMoved += 1;
    if (decision.review.confirmedEmailChange) counts.review.confirmedEmailChange += 1;
    if (decision.outcome === 'RETIRED' || decision.outcome === 'WOULD_RETIRE') {
        if (decision.review.signedInPasswordChange) counts.review.signedInPasswordChange += 1;
        if (decision.review.signedInSinceVerification) counts.review.signedInSinceVerification += 1;
    }
}

export async function executeRetireSignUpPasswords(
    options: RetireOptions,
    db: any,
    tenantDb: (companyId: string) => any,
    deps: RetireDeps,
    stdout: (value: string) => void,
): Promise<RetireCounts> {
    const owners = await listVerifiedOwners(db, options);
    const counts = emptyCounts();
    counts.verifiedOwners.total = owners.length;
    for (const owner of owners) {
        try {
            tally(counts, owner, await retireOne(tenantDb(owner.companyId), owner, options, deps));
        } catch {
            // Its transaction rolled back; the others stand. Error text can echo row content, so only the count leaves.
            counts.failed += 1;
        }
    }
    // Counts only: no ids, emails or names in operator output.
    stdout(JSON.stringify({ mode: options.apply ? 'APPLY' : 'DRY_RUN', verifiedBefore: options.verifiedBefore.toISOString(), counts }, null, 2));
    return counts;
}

async function main(options: RetireOptions): Promise<void> {
    const [{ getTenantPrisma }, { prisma }, lifecycle, outbox, registration] = await Promise.all([
        import('../src/config/tenantPrisma'),
        import('../src/config/database'),
        import('../src/services/subscriptionLifecycleService'),
        import('../src/services/securityEventOutboxService'),
        import('../src/config/selfRegistration'),
    ]);
    const secret = process.env.SELF_REGISTRATION_HMAC_SECRET || '';
    const deps: RetireDeps = {
        ownerPasswordChoiceProof: lifecycle.ownerPasswordChoiceProof,
        unusablePasswordHash: lifecycle.unusablePasswordHash,
        expireSecurityEventIntentsInTransaction: outbox.expireSecurityEventIntentsInTransaction,
        registrationEmailDigests: (email) => [
            registration.canonicalRegistrationEmailDigest(email, secret),
            registration.exactRegistrationEmailDigest(email, secret),
        ],
    };
    try {
        const counts = await executeRetireSignUpPasswords(options, prisma, getTenantPrisma, deps, (value) => console.log(value));
        if (counts.failed > 0) process.exitCode = 1;
    } finally {
        await prisma.$disconnect();
    }
}

/** CLI entry: argument errors are shown, database errors stay generic (they can echo row content). */
export async function runRetireCli(argv: string[]): Promise<void> {
    let options: RetireOptions;
    try {
        options = parseRetireArgs(argv);
    } catch (error) {
        console.error(error instanceof Error ? error.message : 'Invalid arguments.');
        process.exitCode = 1;
        return;
    }
    // Without it every account would read as "mailbox moved".
    if ((process.env.SELF_REGISTRATION_HMAC_SECRET ?? '').length < 32) {
        console.error('SELF_REGISTRATION_HMAC_SECRET is not set.');
        process.exitCode = 1;
        return;
    }
    try {
        await main(options);
    } catch {
        console.error('Sign-up password retirement failed.');
        process.exitCode = 1;
    }
}

if (typeof require !== 'undefined' && require.main === module) {
    void runRetireCli(process.argv.slice(2));
}
