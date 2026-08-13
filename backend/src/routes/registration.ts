import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { Prisma, UserRole, UserStatus } from '@prisma/client';
import { prisma } from '../config/database';
import { buildErrorResponse } from '../utils/errors';
import { canonicalizeEmail } from '../utils/emailCanonicalization';
import { isValidOrganizationCode, normalizeOrganizationCode } from '../utils/organizationCode';
import { PASSWORD_POLICY_MESSAGE, satisfiesPasswordPolicy } from '../utils/passwordPolicy';
import { queueInvitationIntent } from '../services/tenantAccessInvitationDelivery';

const router = Router();

export interface RegistrationTransaction {
    company: Pick<Prisma.TransactionClient['company'], 'findUnique' | 'create'>;
    user: Pick<Prisma.TransactionClient['user'], 'create' | 'updateMany'>;
    notificationOutbox: Pick<
        Prisma.TransactionClient['notificationOutbox'],
        'findFirst' | 'create' | 'updateMany'
    >;
}

function hasErrorCode(error: unknown, code: string): boolean {
    return typeof error === 'object' && error !== null
        && 'code' in error && error.code === code;
}

function betaAllowlist(): Set<string> {
    return new Set(
        String(process.env.SELF_REGISTRATION_BETA_ALLOWLIST || '')
            .split(',')
            .map((value) => canonicalizeEmail(value))
            .filter((value): value is string => Boolean(value)),
    );
}

/**
 * Self-registration is deliberately fail-closed. An operator must enable the
 * server-side flag and name the exact beta mailboxes; a VITE/client flag alone
 * can never open this endpoint.
 */
export function isSelfRegistrationAllowed(email: string): boolean {
    return process.env.ENABLE_SELF_REGISTRATION === 'true' && betaAllowlist().has(email);
}

router.post('/', async (req: Request, res: Response) => {
    const email = canonicalizeEmail(req.body?.email);
    if (!email || !isSelfRegistrationAllowed(email)) {
        res.status(403).json(buildErrorResponse(
            'REGISTRATION_DISABLED',
            'Registration is invite-only. Contact your administrator for access.',
        ));
        return;
    }

    const companyName = typeof req.body?.companyName === 'string' ? req.body.companyName.trim() : '';
    const name = typeof req.body?.name === 'string'
        ? req.body.name.trim()
        : typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
    const subdomain = normalizeOrganizationCode(req.body?.subdomain);
    const password = req.body?.password;

    if (companyName.length < 2 || companyName.length > 160 || name.length < 2 || name.length > 160) {
        res.status(400).json(buildErrorResponse('INVALID_REGISTRATION', 'Company and name are required.'));
        return;
    }
    if (!isValidOrganizationCode(subdomain)) {
        res.status(400).json(buildErrorResponse('INVALID_ORGANIZATION_CODE', 'Choose a valid workspace code.'));
        return;
    }
    if (!satisfiesPasswordPolicy(password)) {
        res.status(400).json(buildErrorResponse('INVALID_PASSWORD_POLICY', PASSWORD_POLICY_MESSAGE));
        return;
    }

    try {
        const result = await prisma.$transaction(async (tx: RegistrationTransaction) => {
            const existingCompany = await tx.company.findUnique({ where: { subdomain }, select: { id: true } });
            if (existingCompany) {
                throw Object.assign(new Error('Workspace code already exists'), { code: 'SUBDOMAIN_TAKEN' });
            }
            const company = await tx.company.create({
                data: {
                    name: companyName,
                    subdomain,
                    status: 'pending',
                    isActive: true,
                    plan: 'basic',
                },
            });
            const passwordHash = await bcrypt.hash(password, 12);
            const user = await tx.user.create({
                data: {
                    companyId: company.id,
                    email,
                    name,
                    passwordHash,
                    role: UserRole.ADMIN,
                    status: UserStatus.PENDING,
                    isActive: true,
                    emailVerified: false,
                },
            });
            const invitation = await queueInvitationIntent(tx, {
                companyId: company.id,
                user,
                mutation: {},
                enforceCooldown: false,
                reason: 'CREATE',
            });
            return { company, user, invitation };
        });

        res.status(202).json({
            success: true,
            data: {
                companyId: result.company.id,
                userId: result.user.id,
                workspace: result.company.subdomain,
                delivery: {
                    outboxId: result.invitation.outboxId,
                    status: 'QUEUED',
                    accepted: false,
                    delivered: false,
                },
            },
            message: 'Registration received. Check your email to verify the account.',
        });
    } catch (error: unknown) {
        if (hasErrorCode(error, 'SUBDOMAIN_TAKEN') || hasErrorCode(error, 'P2002')) {
            res.status(409).json(buildErrorResponse('REGISTRATION_CONFLICT', 'The workspace or email is already registered.'));
            return;
        }
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            res.status(409).json(buildErrorResponse('REGISTRATION_CONFLICT', 'The workspace or email is already registered.'));
            return;
        }
        res.status(500).json(buildErrorResponse('REGISTRATION_FAILED', 'Registration could not be completed.'));
    }
});

export default router;
