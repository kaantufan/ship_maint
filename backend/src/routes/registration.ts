import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { prisma } from '../config/database';
import { config } from '../config';
import { UserRole, UserStatus, Department } from '@prisma/client';
import { authService } from '../services/authService';
import { verifyTurnstile } from '../services/turnstileService';
import logger from '../config/logger';

const router = Router();
const REFRESH_COOKIE_PATH = '/api';
const LEGACY_REFRESH_COOKIE_PATH = '/api/auth';

/**
 * Helper: set auth cookies on response (same as auth.ts).
 */
export function setRegistrationAuthCookies(res: Response, accessToken: string, refreshToken: string) {
    const baseOpts = {
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: 'strict' as const,
        domain: config.cookieDomain || undefined,
    };

    // Remove the legacy narrow cookie before issuing the v1-compatible one.
    res.clearCookie('refresh_token', { ...baseOpts, path: LEGACY_REFRESH_COOKIE_PATH });

    res.cookie('access_token', accessToken, {
        ...baseOpts,
        maxAge: 15 * 60 * 1000,
        path: '/'});
    res.cookie('refresh_token', refreshToken, {
        ...baseOpts,
        maxAge: 7 * 24 * 60 * 60 * 1000,
        path: REFRESH_COOKIE_PATH});
}

/**
 * Seed minimal default data for a new company.
 * V6: Sector-specific defaults are now seeded per facility via seedFacilityDefaults().
 * This only creates generic company-level defaults.
 */
async function seedCompanyDefaults(companyId: string) {
    // Generic facility types (sector-specific ones are added when facility is created)
    const defaultFacilityTypes = [
        { name: 'Building', description: 'General building' },
        { name: 'Office', description: 'Office facility' },
        { name: 'Warehouse', description: 'Storage warehouse' },
    ];
    for (const ft of defaultFacilityTypes) {
        try {
            await prisma.facilityType.create({
                data: { ...ft, companyId }});
        } catch {
            // Skip if already exists
        }
    }

    // Generic ranks
    const defaultRanks = [
        {
            name: 'Maintenance Manager',
            level: 1,
            canApprove: true,
            department: Department.TECHNICAL,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE', 'MAINTENANCE_APPROVE',
                'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE', 'WORK_ORDER_MANAGE',
                'INVENTORY_VIEW', 'INVENTORY_MANAGE', 'DOCUMENT_MANAGE',
            ],
            canManagePersonnel: true,
            maxManageableLevel: 3,
            canAssignPermissions: true,
            canCreateRanks: false},
        {
            name: 'Senior Technician',
            level: 2,
            canApprove: false,
            department: Department.TECHNICAL,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE',
                'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE',
                'INVENTORY_VIEW',
            ]},
        {
            name: 'Technician',
            level: 3,
            canApprove: false,
            department: Department.TECHNICAL,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE',
                'WORK_ORDER_VIEW',
                'INVENTORY_VIEW',
            ]},
    ];
    for (const rank of defaultRanks) {
        try {
            await prisma.rank.create({
                data: { ...rank, companyId }});
        } catch {
            // Skip if already exists
        }
    }

    // Generic maintenance types
    const defaultMaintenanceTypes = [
        { name: 'Preventive', description: 'Scheduled preventive maintenance', color: '#3B82F6' },
        { name: 'Corrective', description: 'Maintenance due to failure', color: '#EF4444' },
        { name: 'Emergency', description: 'Emergency repair', color: '#DC2626' },
    ];
    for (const mt of defaultMaintenanceTypes) {
        try {
            await prisma.maintenanceType.create({
                data: { ...mt, companyId }});
        } catch {
            // Skip if already exists
        }
    }
}

// ============================================
// CHECK SUBDOMAIN AVAILABILITY
// ============================================
router.get('/check-subdomain/:subdomain', async (req: Request, res: Response) => {
    try {
        const { subdomain } = req.params;
        const slug = subdomain.toLowerCase().trim();

        // Validate format
        if (!/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(slug)) {
            res.status(400).json({
                success: false,
                error: 'Subdomain must be 3-32 characters, containing only lowercase letters, digits, and hyphens.'});
            return;
        }

        // Reserved subdomains
        const reserved = ['www', 'api', 'app', 'admin', 'mail', 'ftp', 'demo', 'test', 'staging', 'dev', 'blog', 'docs', 'help', 'support', 'status'];
        if (reserved.includes(slug)) {
            res.json({ success: true, data: { available: false, reason: 'reserved' } });
            return;
        }

        // Check DB
        const existing = await prisma.company.findUnique({ where: { subdomain: slug } });
        res.json({
            success: true,
            data: { available: !existing }});
    } catch (error) {
        logger.error('Subdomain check error', { error });
        res.status(500).json({ success: false, error: 'Subdomain check failed.' });
    }
});

// ============================================
// REGISTER — Public endpoint
// ============================================
router.post('/', async (req: Request, res: Response) => {
    // ============================================
    // BETA LOCK — Self-serve registration disabled
    // Reason: Closed beta. New companies are onboarded by platform admin
    // via the God Dashboard. Frontend hides /register; this endpoint blocks
    // direct API hits (bot/script abuse).
    // To re-enable: remove this block.
    // ============================================
    logger.info('[Register] Blocked self-serve registration attempt', {
        ipAddress: req.ip || req.socket.remoteAddress || 'unknown',
        userAgent: req.headers['user-agent']});
    res.status(403).json({
        success: false,
        error: 'Registration is currently invite-only. Please contact sales@neryth.com for access.',
        code: 'REGISTRATION_DISABLED'});
    return;

    try {
        const { companyName, subdomain, email, password, fullName, turnstileToken } = req.body;

        // Cloudflare Turnstile bot protection
        const ipAddress = req.ip || req.socket.remoteAddress || 'unknown';
        const turnstileResult = await verifyTurnstile(turnstileToken, ipAddress, 'user-registration');
        if (!turnstileResult.success) {
            logger.warn('[Register] Turnstile verification failed', {
                email,
                ipAddress,
                reason: turnstileResult.reason});
            res.status(400).json({
                success: false,
                error: 'Bot doğrulaması başarısız. Lütfen sayfayı yenileyin ve tekrar deneyin.',
                code: 'TURNSTILE_FAILED'});
            return;
        }

        // --- Validation ---
        const errors: string[] = [];
        if (!companyName || companyName.trim().length < 2) errors.push('Company name must be at least 2 characters.');
        if (!subdomain || !/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(subdomain.toLowerCase().trim())) {
            errors.push('Invalid subdomain format.');
        }
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('Please enter a valid email address.');
        if (!password || password.length < 8) errors.push('Password must be at least 8 characters.');
        if (!fullName || fullName.trim().length < 2) errors.push('Full name must be at least 2 characters.');

        if (errors.length > 0) {
            res.status(400).json({ success: false, error: errors.join(' ') });
            return;
        }

        const slug = subdomain.toLowerCase().trim();
        const normalizedEmail = email.toLowerCase().trim();

        // Check reserved subdomains
        const reserved = ['www', 'api', 'app', 'admin', 'mail', 'ftp', 'demo', 'test', 'staging', 'dev', 'blog', 'docs', 'help', 'support', 'status'];
        if (reserved.includes(slug)) {
            res.status(409).json({ success: false, error: 'This subdomain is not available.' });
            return;
        }

        // Check if subdomain already taken
        const existingCompany = await prisma.company.findUnique({ where: { subdomain: slug } });
        if (existingCompany) {
            res.status(409).json({ success: false, error: 'This subdomain is already in use.' });
            return;
        }

        // Check if email already exists (global check across all companies for trial)
        const existingUser = await prisma.user.findFirst({ where: { email: normalizedEmail } });
        if (existingUser) {
            res.status(409).json({ success: false, error: 'This email address is already registered.' });
            return;
        }

        // --- Create company + admin user in a transaction ---
        const passwordHash = await bcrypt.hash(password, 12);
        const trialDays = 14;
        const trialEndsAt = new Date(Date.now() + trialDays * 24 * 60 * 60 * 1000);

        const result = await prisma.$transaction(async (tx) => {
            // Create company with trial status
            const company = await tx.company.create({
                data: {
                    name: companyName.trim(),
                    subdomain: slug,
                    isActive: true,
                    status: 'trial',
                    plan: 'pro', // Trial gets Pro features
                    trialEndsAt,
                    billingEmail: normalizedEmail,
                    maxUsers: 30,
                    maxFacilities: 10,
                    features: JSON.stringify({
                        certificates: true,
                        surveys: true,
                        fleet: true,
                        advancedReports: true,
                        apiAccess: false,
                        customDomain: false}),
                    terminology: JSON.stringify({}), // V6: terminology is now per-facility sector
                }});

            // Company-owner self-registration is the approval boundary. Mark
            // the owner consistently with the auto-login contract; invited
            // personnel continue through the separate PENDING verification flow.
            const user = await tx.user.create({
                data: {
                    email: normalizedEmail,
                    passwordHash,
                    name: fullName.trim(),
                    role: UserRole.ADMIN,
                    status: UserStatus.APPROVED,
                    emailVerified: true,
                    companyId: company.id,
                    onboardingCompleted: false},
                include: {
                    company: {
                        select: { id: true, name: true, isActive: true, terminology: true }}}});

            return { company, user };
        });

        // Seed default data outside transaction (non-critical)
        try {
            await seedCompanyDefaults(result.company.id);
        } catch (seedError) {
            logger.warn('Default data seeding failed (non-critical)', { companyId: result.company.id, error: seedError });
        }

        // Establish the initial owner session through the same atomic,
        // device-bound path as ordinary login. Registration must not create a
        // refresh token that device limits and force-removal cannot reach.
        const loginSession = await authService.generateLoginSession(
            result.user.id,
            result.company.id,
            password,
            req,
        );
        if (loginSession === null) {
            throw new Error('Registration session could not be established');
        }
        const accessToken = loginSession!.accessToken;
        const refreshToken = loginSession!.refreshToken;

        // Set cookies
        setRegistrationAuthCookies(res, accessToken, refreshToken);

        logger.info('New company registered', {
            companyId: result.company.id,
            subdomain: slug,
            email: normalizedEmail});

        res.status(201).json({
            success: true,
            data: {
                accessToken,
                refreshToken,
                user: {
                    id: result.user.id,
                    email: result.user.email,
                    name: result.user.name,
                    role: result.user.role,
                    companyId: result.company.id,
                    companyName: result.company.name,
                    onboardingCompleted: result.user.onboardingCompleted,
                    terminology: result.user.company.terminology},
                company: {
                    id: result.company.id,
                    name: result.company.name,
                    subdomain: result.company.subdomain,
                    plan: result.company.plan,
                    status: result.company.status,
                    trialEndsAt: result.company.trialEndsAt}}});
    } catch (error) {
        logger.error('Registration error', { error });
        res.status(500).json({ success: false, error: 'Registration failed. Please try again.' });
    }
});

export default router;
