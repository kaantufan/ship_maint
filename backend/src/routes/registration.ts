import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { Prisma, UserRole, UserStatus } from '@prisma/client';
import { prisma } from '../config/database';
import { buildErrorResponse } from '../utils/errors';
import { canonicalizeEmail } from '../utils/emailCanonicalization';
import { isValidOrganizationCode, normalizeOrganizationCode } from '../utils/organizationCode';
import { queueInvitationIntent } from '../services/tenantAccessInvitationDelivery';
import { verifyTurnstile } from '../services/turnstileService';
import {
    canonicalRegistrationEmailDigest,
    exactRegistrationEmailDigest,
    canonicalRegistrationWorkspaceDigest,
    isReservedSelfRegistrationWorkspace,
    isSelfRegistrationEnabled,
    resolveSelfRegistrationMaxPerHour,
    resolveSelfRegistrationMode,
    selfRegistrationPlanForMode,
    validateSelfRegistrationConsent,
} from '../config/selfRegistration';
import { createPendingEvaluation } from '../services/subscriptionLifecycleService';
import { PLAN_DEFINITIONS } from '../services/planDefinitions';
import { checkEmailDeliverability } from '../utils/emailDeliverability';

const router = Router();
const PUBLIC_RESEND_MINIMUM_MS = 300;
const PUBLIC_RESEND_JITTER_MAX_MS = 50;
const PUBLIC_RESEND_COMMAND_TTL_MS = 15 * 60 * 1000;
const REGISTRATION_CEILING_WINDOW_MS = 60 * 60 * 1000;

export async function enforcePublicResendTimingBoundary(
    startedAtMs: number,
    now: () => number = Date.now,
    sleep: (delayMs: number) => Promise<void> = (delayMs) => (
        new Promise((resolve) => setTimeout(resolve, delayMs))
    ),
    jitterMs = crypto.randomInt(0, PUBLIC_RESEND_JITTER_MAX_MS + 1),
): Promise<void> {
    const targetDuration = PUBLIC_RESEND_MINIMUM_MS + jitterMs;
    const remaining = targetDuration - Math.max(0, now() - startedAtMs);
    if (remaining > 0) await sleep(remaining);
}

export interface RegistrationTransaction {
    company: Pick<
        Prisma.TransactionClient['company'],
        'findUnique' | 'findFirst' | 'create' | 'updateMany'
    >;
    user: Pick<Prisma.TransactionClient['user'], 'create' | 'updateMany'>;
    notificationOutbox: Pick<
        Prisma.TransactionClient['notificationOutbox'],
        'findFirst' | 'create' | 'updateMany'
    >;
    subscription: Pick<
        Prisma.TransactionClient['subscription'],
        'findFirst' | 'create' | 'updateMany'
    >;
    subscriptionEvent: Pick<
        Prisma.TransactionClient['subscriptionEvent'],
        'findFirst' | 'create'
    >;
    selfServiceEnrollment: Pick<
        Prisma.TransactionClient['selfServiceEnrollment'],
        'findFirst' | 'create' | 'updateMany'
    >;
}

function hasErrorCode(error: unknown, code: string): boolean {
    return typeof error === 'object' && error !== null
        && 'code' in error && error.code === code;
}

const REGISTRATION_KEYS = new Set([
    'acceptedPrivacy',
    'acceptedTerms',
    'companyName',
    'email',
    'marketingConsent',
    'name',
    // Accepted from older clients and ignored: the owner sets the password from the verification link.
    'password',
    'privacyVersion',
    'subdomain',
    'termsVersion',
    'turnstileToken',
]);
const RESEND_KEYS = new Set(['email', 'subdomain', 'turnstileToken']);

function hasExactRegistrationKeys(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object'
        && value !== null
        && !Array.isArray(value)
        && Object.keys(value).every((key) => REGISTRATION_KEYS.has(key));
}

export function isSelfRegistrationAllowed(_email?: string): boolean {
    return isSelfRegistrationEnabled();
}

function sendAccepted(res: Response): void {
    res.status(202).json({
        success: true,
        data: {
            status: 'PENDING_EMAIL_VERIFICATION',
            delivery: {
                status: 'QUEUED',
                accepted: false,
                delivered: false,
                inboxPlacement: 'UNKNOWN',
            },
        },
        message: 'Registration received. Check your email to verify the account.',
    });
}

function sendResendAccepted(res: Response): void {
    res.status(202).json({
        success: true,
        data: { status: 'QUEUED_IF_ELIGIBLE' },
        message: 'If a pending registration is eligible, a verification email will be queued.',
    });
}

// Public, unauthenticated: tells the sign-up page which copy to show. Nothing else.
router.get('/config', (_req: Request, res: Response) => {
    const mode = resolveSelfRegistrationMode();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: { mode, plan: selfRegistrationPlanForMode(mode) } });
});

router.post('/', async (req: Request, res: Response) => {
    const email = canonicalizeEmail(req.body?.email);
    if (!isSelfRegistrationAllowed()) {
        res.status(403).json(buildErrorResponse(
            'REGISTRATION_DISABLED',
            'Registration is currently unavailable.',
        ));
        return;
    }

    if (!hasExactRegistrationKeys(req.body) || !email) {
        res.status(400).json(buildErrorResponse('INVALID_REGISTRATION', 'Registration details are invalid.'));
        return;
    }

    const turnstile = await verifyTurnstile(req.body.turnstileToken as string | undefined, req.ip, 'self-registration');
    if (!turnstile.success) {
        res.status(400).json(buildErrorResponse('TURNSTILE_FAILED', 'Security verification failed. Please try again.'));
        return;
    }

    const companyName = typeof req.body?.companyName === 'string' ? req.body.companyName.trim() : '';
    const name = typeof req.body?.name === 'string'
        ? req.body.name.trim()
        : typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
    const subdomain = normalizeOrganizationCode(req.body?.subdomain);

    if (companyName.length < 2 || companyName.length > 160 || name.length < 2 || name.length > 160) {
        res.status(400).json(buildErrorResponse('INVALID_REGISTRATION', 'Company and name are required.'));
        return;
    }
    if (!isValidOrganizationCode(subdomain) || isReservedSelfRegistrationWorkspace(subdomain)) {
        res.status(400).json(buildErrorResponse('INVALID_ORGANIZATION_CODE', 'Choose a valid workspace code.'));
        return;
    }
    const consent = validateSelfRegistrationConsent(req.body);
    if (!consent.accepted) {
        res.status(400).json(buildErrorResponse('LEGAL_CONSENT_REQUIRED', 'Accept the current Terms and Privacy Notice to continue.'));
        return;
    }

    const planCode = resolveSelfRegistrationMode() === 'open' ? 'free' : 'evaluation';
    try {
        // Global ceiling, counted in the database so it holds across processes and restarts.
        const recentEnrollments = await prisma.selfServiceEnrollment.count({
            where: { createdAt: { gte: new Date(Date.now() - REGISTRATION_CEILING_WINDOW_MS) } },
        });
        if (recentEnrollments >= resolveSelfRegistrationMaxPerHour()) {
            res.status(429).json(buildErrorResponse(
                'REGISTRATION_TEMPORARILY_LIMITED',
                'Registration is temporarily limited. Please try again later.',
            ));
            return;
        }
        const deliverability = await checkEmailDeliverability(email);
        if (!deliverability.ok) {
            res.status(400).json(buildErrorResponse(
                'EMAIL_UNDELIVERABLE',
                'This email address cannot receive mail. Check it and try again.',
                { reason: deliverability.reason },
            ));
            return;
        }
        const emailHash = canonicalRegistrationEmailDigest(
            email,
            process.env.SELF_REGISTRATION_HMAC_SECRET || '',
        );
        const exactEmailHash = exactRegistrationEmailDigest(email, process.env.SELF_REGISTRATION_HMAC_SECRET || '');
        // Keep the public conflict path computationally indistinguishable from
        // a fresh enrollment and avoid holding a database transaction during
        // the deliberately expensive hash. Nobody knows this random secret, so
        // the owner cannot sign in until a password is set after verification.
        const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString('base64url'), 12);
        await prisma.$transaction(async (tx: RegistrationTransaction) => {
            const existingCompany = await tx.company.findUnique({ where: { subdomain }, select: { id: true } });
            if (existingCompany) {
                throw Object.assign(new Error('Workspace code already exists'), { code: 'SUBDOMAIN_TAKEN' });
            }
            const company = await tx.company.create({
                data: {
                    name: companyName,
                    subdomain,
                    status: 'pending',
                    isActive: false,
                    plan: planCode,
                    maxUsers: PLAN_DEFINITIONS[planCode].maxUsers,
                    maxFacilities: PLAN_DEFINITIONS[planCode].maxFacilities,
                    billingEmail: email,
                },
            });
            const user = await tx.user.create({
                data: {
                    companyId: company.id,
                    email,
                    name,
                    passwordHash,
                    role: UserRole.ADMIN,
                    status: UserStatus.PENDING,
                    isActive: false,
                    emailVerified: false,
                },
            });
            const now = new Date();
            const invitation = await queueInvitationIntent(tx, {
                companyId: company.id,
                user,
                mutation: {},
                enforceCooldown: false,
                reason: 'CREATE',
                now,
            });
            await createPendingEvaluation(tx, {
                companyId: company.id,
                ownerUserId: user.id,
                emailHash,
                exactEmailHash,
                termsVersion: req.body.termsVersion,
                privacyVersion: req.body.privacyVersion,
                marketingConsent: consent.marketingConsent,
                now,
                enrollmentExpiresAt: invitation.expiresAt,
                planCode,
            });
            return { invitation };
        });
        sendAccepted(res);
    } catch (error: unknown) {
        // Same generic 202 as every other duplicate: no enumeration oracle.
        if (
            hasErrorCode(error, 'SUBDOMAIN_TAKEN')
            || hasErrorCode(error, 'P2002')
            || hasErrorCode(error, 'EVALUATION_ALREADY_CLAIMED')
        ) {
            sendAccepted(res);
            return;
        }
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            sendAccepted(res);
            return;
        }
        res.status(500).json(buildErrorResponse('REGISTRATION_FAILED', 'Registration could not be completed.'));
    }
});

router.post('/resend-verification', async (req: Request, res: Response) => {
    if (!isSelfRegistrationAllowed()) {
        res.status(403).json(buildErrorResponse('REGISTRATION_DISABLED', 'Registration is currently unavailable.'));
        return;
    }
    if (
        typeof req.body !== 'object'
        || req.body === null
        || Array.isArray(req.body)
        || !Object.keys(req.body).every((key) => RESEND_KEYS.has(key))
    ) {
        res.status(400).json(buildErrorResponse('INVALID_REGISTRATION', 'Registration details are invalid.'));
        return;
    }
    const email = canonicalizeEmail(req.body.email);
    const subdomain = normalizeOrganizationCode(req.body.subdomain);
    if (!email || !isValidOrganizationCode(subdomain) || isReservedSelfRegistrationWorkspace(subdomain)) {
        res.status(400).json(buildErrorResponse('INVALID_REGISTRATION', 'Registration details are invalid.'));
        return;
    }
    const turnstile = await verifyTurnstile(req.body.turnstileToken, req.ip, 'self-registration');
    if (!turnstile.success) {
        res.status(400).json(buildErrorResponse('TURNSTILE_FAILED', 'Security verification failed. Please try again.'));
        return;
    }
    const timingBoundaryStartedAt = Date.now();

    try {
        const secret = process.env.SELF_REGISTRATION_HMAC_SECRET || '';
        const acceptedAt = new Date();
        await prisma.selfServiceVerificationCommand.create({
            data: {
                emailHash: canonicalRegistrationEmailDigest(email, secret),
                workspaceHash: canonicalRegistrationWorkspaceDigest(subdomain, secret),
                expiresAt: new Date(acceptedAt.getTime() + PUBLIC_RESEND_COMMAND_TTL_MS),
            },
            select: { id: true },
        });
    } catch {
        // This is deliberately target-independent: no tenant or user lookup has
        // occurred. A generic accepted envelope also avoids turning transient
        // command-store state into a new public oracle.
    }
    await enforcePublicResendTimingBoundary(timingBoundaryStartedAt);
    sendResendAccepted(res);
});

export default router;
