import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import {
    isCompanyAuthenticationEligible,
    isUserAuthenticationEligible,
} from '../utils/userAuthorizationVersion';
import { canonicalizeEmail } from '../utils/emailCanonicalization';

const WORKSPACE_SELECTION_TTL_SECONDS = 300;
const MAX_PASSWORD_COMPARISONS = 8;
const DUMMY_BCRYPT_HASH =
    '$2a$12$hiTnEPRq8F9zp0gIwMLFR.VtWRIIbd.MZ/6U0A4CPs4y3plPC7hi6';

interface WorkspaceCandidate {
    opaqueId: string;
    userId: string;
    companyId: string;
    passwordHashDigest: string;
    email: string;
    displayName: string;
    logoUrl: string | null;
}

export interface WorkspaceSelection {
    opaqueId: string;
    displayName: string;
    logoUrl: string | null;
}

export interface WorkspaceLoginCandidate {
    userId: string;
    companyId: string;
    passwordHashDigest: string;
    email: string;
}

export type WorkspaceLoginPreparation =
    | { kind: 'direct'; candidate: WorkspaceLoginCandidate }
    | { kind: 'invalid' }
    | { kind: 'company_inactive' }
    | {
        kind: 'selection_required';
        workspaceSelectionToken: string;
        workspaces: WorkspaceSelection[];
        expiresInSeconds: typeof WORKSPACE_SELECTION_TTL_SECONDS;
    };

function digest(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
}

function sameOpaqueId(left: string, right: string): boolean {
    const leftBytes = Buffer.from(left);
    const rightBytes = Buffer.from(right);
    return leftBytes.length === rightBytes.length && crypto.timingSafeEqual(leftBytes, rightBytes);
}

function workspaceCandidate(value: unknown): WorkspaceCandidate | null {
    if (!value || typeof value !== 'object') return null;
    const candidate = value as Partial<WorkspaceCandidate>;
    if (
        typeof candidate.opaqueId !== 'string'
        || typeof candidate.userId !== 'string'
        || typeof candidate.companyId !== 'string'
        || typeof candidate.passwordHashDigest !== 'string'
        || typeof candidate.email !== 'string'
        || typeof candidate.displayName !== 'string'
        || (candidate.logoUrl !== null && typeof candidate.logoUrl !== 'string')
    ) return null;
    return candidate as WorkspaceCandidate;
}

/**
 * The shared application host has no tenant context. This service is the
 * intentionally narrow pre-auth boundary that can locate same-email accounts
 * across tenants. It performs no tenant application reads/writes, emits no
 * identifiers, and does not create refresh/device state.
 */
export class WorkspaceLoginService {
    async prepare(
        email: string,
        password: string,
        sessionNonce: string,
    ): Promise<WorkspaceLoginPreparation | null> {
        const canonicalEmail = canonicalizeEmail(email);
        if (!canonicalEmail) return null;
        // A bounded + one row overflow query avoids an attacker making the
        // authentication cost grow with duplicate-email memberships.
        const discovered = await prisma.user.findMany({
            where: { email: canonicalEmail },
            take: MAX_PASSWORD_COMPARISONS + 1,
            orderBy: { id: 'asc' },
            select: {
                id: true,
                companyId: true,
                passwordHash: true,
                isActive: true,
                deletedAt: true,
                mobileDeletionRequestedAt: true,
                status: true,
                emailVerified: true,
                role: true,
                createdAt: true,
                invitedById: true,
                company: {
                    select: {
                        id: true,
                        name: true,
                        logoUrl: true,
                        isActive: true,
                        status: true,
                        subscriptionEndDate: true,
                        trialEndsAt: true,
                    },
                },
            },
        });

        const overflow = discovered.length > MAX_PASSWORD_COMPARISONS;
        const candidates = discovered.slice(0, MAX_PASSWORD_COMPARISONS);
        // One compare per candidate, at least one (dummy hash) so an unknown
        // email costs the same as a single-membership email. One after another, never stopping
        // early: bcryptjs blocks the event loop ~100 ms per chunk, and in parallel all 8 chunks ran back to back.
        const passwordMatches: boolean[] = [];
        for (let index = 0; index < Math.max(1, candidates.length); index += 1) {
            passwordMatches.push(await bcrypt.compare(password, candidates[index]?.passwordHash ?? DUMMY_BCRYPT_HASH));
        }

        // Do not allow an overflow condition to reveal that the account has
        // more memberships than the supported bounded authentication window.
        if (overflow) return { kind: 'invalid' };

        const valid = candidates.flatMap((candidate, index): WorkspaceCandidate[] => {
            if (
                !passwordMatches[index]
                || !candidate.isActive
                || candidate.deletedAt !== null
                || !isUserAuthenticationEligible(candidate)
                || !isCompanyAuthenticationEligible(candidate.company)
            ) return [];
            return [{
                opaqueId: crypto.randomBytes(24).toString('base64url'),
                userId: candidate.id,
                companyId: candidate.companyId,
                passwordHashDigest: digest(candidate.passwordHash),
                email: canonicalEmail,
                displayName: candidate.company.name,
                logoUrl: candidate.company.logoUrl,
            }];
        });

        if (valid.length === 0) {
            // Only a caller who knows the password can reach this distinction, after the same
            // compares: a matched, live, eligible user whose company is not active is told so.
            // A deactivated, deleted or otherwise ineligible user stays `invalid`.
            const companyInactive = candidates.some((candidate, index) => (
                passwordMatches[index]
                && candidate.isActive
                && candidate.deletedAt === null
                && isUserAuthenticationEligible(candidate)
                && !isCompanyAuthenticationEligible(candidate.company)
            ));
            return { kind: companyInactive ? 'company_inactive' : 'invalid' };
        }
        if (valid.length === 1) {
            const [{ userId, companyId, passwordHashDigest }] = valid;
            return { kind: 'direct', candidate: { userId, companyId, passwordHashDigest, email: canonicalEmail } };
        }

        const token = crypto.randomBytes(48).toString('base64url');
        await prisma.workspaceLoginChallenge.create({
            data: {
                tokenHash: digest(token),
                nonceHash: digest(sessionNonce),
                candidates: valid as unknown as Prisma.InputJsonValue,
                expiresAt: new Date(Date.now() + WORKSPACE_SELECTION_TTL_SECONDS * 1000),
            },
        });
        return {
            kind: 'selection_required',
            workspaceSelectionToken: token,
            workspaces: valid.map(({ opaqueId, displayName, logoUrl }) => ({ opaqueId, displayName, logoUrl })),
            expiresInSeconds: WORKSPACE_SELECTION_TTL_SECONDS,
        };
    }

    /** Atomically claim a valid one-use selection; never returns raw challenge data. */
    async consume(
        token: string,
        opaqueId: string,
        sessionNonce: string,
    ): Promise<WorkspaceLoginCandidate | null> {
        const tokenHash = digest(token);
        const challenge = await prisma.workspaceLoginChallenge.findUnique({
            where: { tokenHash },
            select: { id: true, nonceHash: true, candidates: true, expiresAt: true, usedAt: true, revokedAt: true },
        });
        const now = new Date();
        if (
            !challenge
            || challenge.usedAt
            || challenge.revokedAt
            || challenge.expiresAt <= now
            || !sameOpaqueId(challenge.nonceHash, digest(sessionNonce))
        ) return null;

        const selected = Array.isArray(challenge.candidates)
            ? challenge.candidates.map(workspaceCandidate).find((candidate): candidate is WorkspaceCandidate => (
                candidate !== null && sameOpaqueId(candidate.opaqueId, opaqueId)
            ))
            : undefined;
        if (!selected) return null;

        const claimed = await prisma.workspaceLoginChallenge.updateMany({
            where: {
                id: challenge.id,
                tokenHash,
                nonceHash: digest(sessionNonce),
                usedAt: null,
                revokedAt: null,
                expiresAt: { gt: now },
            },
            data: { usedAt: now },
        });
        if (claimed.count !== 1) return null;
        return {
            userId: selected.userId,
            companyId: selected.companyId,
            passwordHashDigest: selected.passwordHashDigest,
            email: selected.email,
        };
    }

    async revoke(token: string): Promise<void> {
        await prisma.workspaceLoginChallenge.updateMany({
            where: { tokenHash: digest(token), usedAt: null, revokedAt: null },
            data: { revokedAt: new Date() },
        });
    }
}

export const workspaceLoginService = new WorkspaceLoginService();
