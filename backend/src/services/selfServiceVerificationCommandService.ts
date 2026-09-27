import crypto from 'node:crypto';
import {
    Prisma,
    SelfServiceEnrollmentStatus,
    SelfServiceVerificationCommandStatus,
    UserRole,
    UserStatus,
} from '@prisma/client';
import { prisma } from '../config/database';
import { canonicalRegistrationWorkspaceDigest } from '../config/selfRegistration';
import { HttpError } from '../utils/errors';
import { queueInvitationIntent } from './tenantAccessInvitationDelivery';

const COMMAND_BATCH_SIZE = 25;
const COMMAND_LEASE_MS = 2 * 60 * 1000;
const COMMAND_MAX_ATTEMPTS = 5;
const COMMAND_RETRY_BASE_MS = 5_000;
const COMMAND_TERMINAL_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const TERMINAL_INVITATION_CODES = new Set([
    'INVITATION_TARGET_CHANGED',
    'INVITATION_TARGET_INELIGIBLE',
    'INVITATION_COMPLAINT_RECONSENT_REQUIRED',
    'INVITATION_RESEND_COOLDOWN',
    'INVITATION_ALREADY_QUEUED',
]);

interface DrainOptions {
    workspaceDigest?: (workspace: string, secret: string) => string;
}

interface ClaimedCommand {
    id: string;
    emailHash: string;
    workspaceHash: string;
    attemptCount: number;
    expiresAt: Date;
    lockToken: string;
}

export interface VerificationCommandDrainResult {
    claimed: number;
    completed: number;
    retried: number;
    failed: number;
}

function digestMatches(expected: string, actual: string): boolean {
    const expectedBytes = Buffer.from(expected, 'utf8');
    const actualBytes = Buffer.from(actual, 'utf8');
    return expectedBytes.length === actualBytes.length
        && crypto.timingSafeEqual(expectedBytes, actualBytes);
}

async function claimCommands(now: Date): Promise<ClaimedCommand[]> {
    const candidates = await prisma.selfServiceVerificationCommand.findMany({
        where: {
            expiresAt: { gt: now },
            OR: [
                {
                    status: SelfServiceVerificationCommandStatus.PENDING,
                    nextAttemptAt: { lte: now },
                },
                {
                    status: SelfServiceVerificationCommandStatus.PROCESSING,
                    lockExpiresAt: { lte: now },
                },
            ],
        },
        orderBy: [{ nextAttemptAt: 'asc' }, { createdAt: 'asc' }],
        take: COMMAND_BATCH_SIZE,
    });
    const claimed: ClaimedCommand[] = [];
    for (const candidate of candidates) {
        const lockToken = crypto.randomBytes(32).toString('hex');
        const updated = await prisma.selfServiceVerificationCommand.updateMany({
            where: {
                id: candidate.id,
                expiresAt: { gt: now },
                OR: [
                    {
                        status: SelfServiceVerificationCommandStatus.PENDING,
                        nextAttemptAt: { lte: now },
                    },
                    {
                        status: SelfServiceVerificationCommandStatus.PROCESSING,
                        lockExpiresAt: { lte: now },
                    },
                ],
            },
            data: {
                status: SelfServiceVerificationCommandStatus.PROCESSING,
                attemptCount: { increment: 1 },
                lockToken,
                lockExpiresAt: new Date(now.getTime() + COMMAND_LEASE_MS),
            },
        });
        if (updated.count === 1) {
            claimed.push({
                id: candidate.id,
                emailHash: candidate.emailHash,
                workspaceHash: candidate.workspaceHash,
                attemptCount: candidate.attemptCount + 1,
                expiresAt: candidate.expiresAt,
                lockToken,
            });
        }
    }
    return claimed;
}

async function completeCommand(tx: Prisma.TransactionClient, command: ClaimedCommand, now: Date): Promise<void> {
    const completed = await tx.selfServiceVerificationCommand.updateMany({
        where: {
            id: command.id,
            status: SelfServiceVerificationCommandStatus.PROCESSING,
            lockToken: command.lockToken,
        },
        data: {
            status: SelfServiceVerificationCommandStatus.COMPLETED,
            completedAt: now,
            lockToken: null,
            lockExpiresAt: null,
        },
    });
    if (completed.count !== 1) throw new Error('VERIFICATION_COMMAND_LEASE_LOST');
}

async function processCommand(
    command: ClaimedCommand,
    now: Date,
    workspaceDigest: (workspace: string, secret: string) => string,
): Promise<void> {
    await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        const current = await tx.selfServiceVerificationCommand.findFirst({
            where: {
                id: command.id,
                status: SelfServiceVerificationCommandStatus.PROCESSING,
                lockToken: command.lockToken,
            },
            select: { id: true },
        });
        if (!current) throw new Error('VERIFICATION_COMMAND_LEASE_LOST');

        const enrollment = await tx.selfServiceEnrollment.findFirst({
            where: {
                emailHash: command.emailHash,
                status: SelfServiceEnrollmentStatus.PENDING_EMAIL_VERIFICATION,
                expiresAt: { gt: now },
            },
            select: {
                companyId: true,
                ownerUserId: true,
                expiresAt: true,
                company: {
                    select: { id: true, subdomain: true, status: true, isActive: true },
                },
            },
        });
        if (
            !enrollment
            || enrollment.expiresAt <= now
            || enrollment.company.status !== 'pending'
            || enrollment.company.isActive !== false
        ) {
            await completeCommand(tx, command, now);
            return;
        }

        const secret = process.env.SELF_REGISTRATION_HMAC_SECRET || '';
        const actualWorkspaceHash = workspaceDigest(enrollment.company.subdomain, secret);
        if (!digestMatches(command.workspaceHash, actualWorkspaceHash)) {
            await completeCommand(tx, command, now);
            return;
        }

        const lockedCompany = await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "companies"
            WHERE "id" = ${enrollment.companyId}
              AND "status" = 'pending'
              AND "isActive" = false
            FOR UPDATE
        `) as Array<{ id: string }>;
        if (lockedCompany.length !== 1) {
            await completeCommand(tx, command, now);
            return;
        }

        const lockedUser = await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "users"
            WHERE "companyId" = ${enrollment.companyId}
              AND "id" = ${enrollment.ownerUserId}
            FOR UPDATE
        `) as Array<{ id: string }>;
        if (lockedUser.length !== 1) {
            await completeCommand(tx, command, now);
            return;
        }
        const user = await tx.user.findFirst({
            where: {
                id: enrollment.ownerUserId,
                companyId: enrollment.companyId,
                role: UserRole.ADMIN,
                status: UserStatus.PENDING,
                emailVerified: false,
                isActive: false,
                deletedAt: null,
                invitedById: null,
            },
        });
        if (!user) {
            await completeCommand(tx, command, now);
            return;
        }

        try {
            await queueInvitationIntent(tx, {
                companyId: enrollment.companyId,
                user,
                mutation: {},
                enforceCooldown: true,
                reason: 'RESEND',
                now,
            });
        } catch (error) {
            if (!(error instanceof HttpError) || !TERMINAL_INVITATION_CODES.has(error.code)) throw error;
        }
        await completeCommand(tx, command, now);
    });
}

async function releaseForRetry(command: ClaimedCommand, now: Date): Promise<'retried' | 'failed'> {
    const retryDelay = Math.min(5 * 60_000, COMMAND_RETRY_BASE_MS * (2 ** Math.max(0, command.attemptCount - 1)));
    const nextAttemptAt = new Date(now.getTime() + retryDelay);
    const failed = command.attemptCount >= COMMAND_MAX_ATTEMPTS || nextAttemptAt >= command.expiresAt;
    await prisma.selfServiceVerificationCommand.updateMany({
        where: {
            id: command.id,
            status: SelfServiceVerificationCommandStatus.PROCESSING,
            lockToken: command.lockToken,
        },
        data: failed ? {
            status: SelfServiceVerificationCommandStatus.FAILED,
            completedAt: now,
            lockToken: null,
            lockExpiresAt: null,
        } : {
            status: SelfServiceVerificationCommandStatus.PENDING,
            nextAttemptAt,
            lockToken: null,
            lockExpiresAt: null,
        },
    });
    return failed ? 'failed' : 'retried';
}

export async function drainSelfServiceVerificationCommands(
    now = new Date(),
    options: DrainOptions = {},
): Promise<VerificationCommandDrainResult> {
    const result: VerificationCommandDrainResult = { claimed: 0, completed: 0, retried: 0, failed: 0 };
    const expired = await prisma.selfServiceVerificationCommand.updateMany({
        where: {
            status: {
                in: [
                    SelfServiceVerificationCommandStatus.PENDING,
                    SelfServiceVerificationCommandStatus.PROCESSING,
                ],
            },
            expiresAt: { lte: now },
        },
        data: {
            status: SelfServiceVerificationCommandStatus.FAILED,
            completedAt: now,
            lockToken: null,
            lockExpiresAt: null,
        },
    });
    result.failed = expired.count;
    const commands = await claimCommands(now);
    result.claimed = commands.length;
    const workspaceDigest = options.workspaceDigest ?? canonicalRegistrationWorkspaceDigest;
    for (const command of commands) {
        try {
            await processCommand(command, now, workspaceDigest);
            result.completed += 1;
        } catch {
            const outcome = await releaseForRetry(command, now);
            result[outcome] += 1;
        }
    }
    await prisma.selfServiceVerificationCommand.deleteMany({
        where: {
            status: {
                in: [
                    SelfServiceVerificationCommandStatus.COMPLETED,
                    SelfServiceVerificationCommandStatus.FAILED,
                ],
            },
            completedAt: { lt: new Date(now.getTime() - COMMAND_TERMINAL_RETENTION_MS) },
        },
    });
    return result;
}
