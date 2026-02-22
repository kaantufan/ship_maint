import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { prisma } from '../config/database';
import { config } from '../config';
import { UserRole, Department } from '@prisma/client';
import { authService } from '../services/authService';
import logger from '../config/logger';

const router = Router();

/**
 * Helper: set auth cookies on response (same as auth.ts).
 */
function setAuthCookies(res: Response, accessToken: string, refreshToken: string) {
    res.cookie('access_token', accessToken, {
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: 'strict',
        domain: config.cookieDomain || undefined,
        maxAge: 15 * 60 * 1000,
        path: '/',
    });
    res.cookie('refresh_token', refreshToken, {
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: 'strict',
        domain: config.cookieDomain || undefined,
        maxAge: 7 * 24 * 60 * 60 * 1000,
        path: '/api/auth',
    });
}

/**
 * Seed default data for a new company: facility types, ranks, maintenance types.
 */
async function seedCompanyDefaults(companyId: string) {
    // Facility types
    const defaultFacilityTypes = [
        { name: 'Vessel', description: 'Maritime vessels' },
        { name: 'Yacht', description: 'Yachts and boats' },
        { name: 'Workshop', description: 'Maintenance workshop' },
        { name: 'Facility', description: 'Shore facility / factory' },
    ];
    for (const ft of defaultFacilityTypes) {
        await prisma.facilityType.create({
            data: { ...ft, companyId },
        });
    }

    // Ranks
    const defaultRanks = [
        {
            name: 'Chief Engineer',
            level: 1,
            canApprove: true,
            department: Department.TECHNICAL,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE', 'MAINTENANCE_APPROVE',
                'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE', 'WORK_ORDER_MANAGE',
                'INVENTORY_VIEW', 'INVENTORY_MANAGE',
                'DOCUMENT_MANAGE',
            ],
        },
        {
            name: '2nd Engineer',
            level: 2,
            canApprove: false,
            department: Department.TECHNICAL,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE',
                'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE',
                'INVENTORY_VIEW',
            ],
        },
        {
            name: '3rd Engineer',
            level: 3,
            canApprove: false,
            department: Department.TECHNICAL,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE',
                'WORK_ORDER_VIEW',
                'INVENTORY_VIEW',
            ],
        },
        {
            name: 'ETO',
            level: 4,
            canApprove: false,
            department: Department.TECHNICAL,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE',
                'WORK_ORDER_VIEW',
                'INVENTORY_VIEW',
            ],
        },
    ];
    for (const rank of defaultRanks) {
        await prisma.rank.create({
            data: { ...rank, companyId },
        });
    }

    // Maintenance types
    const defaultMaintenanceTypes = [
        { name: 'Periodic Maintenance', description: 'Scheduled periodic maintenance', color: '#3B82F6' },
        { name: 'Corrective Maintenance', description: 'Maintenance due to failure', color: '#EF4444' },
        { name: 'Overhaul', description: 'Comprehensive overhaul', color: '#F59E0B' },
        { name: 'Emergency Repair', description: 'Emergency repair required', color: '#DC2626' },
        { name: 'Inspection', description: 'Class / flag state inspection preparation', color: '#8B5CF6' },
    ];
    for (const mt of defaultMaintenanceTypes) {
        await prisma.maintenanceType.create({
            data: { ...mt, companyId },
        });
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
                error: 'Subdomain must be 3-32 characters, containing only lowercase letters, digits, and hyphens.',
            });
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
            data: { available: !existing },
        });
    } catch (error) {
        logger.error('Subdomain check error', { error });
        res.status(500).json({ success: false, error: 'Subdomain check failed.' });
    }
});

// ============================================
// REGISTER — Public endpoint
// ============================================
router.post('/', async (req: Request, res: Response) => {
    try {
        const { companyName, subdomain, email, password, fullName } = req.body;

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
        const passwordHash = await bcrypt.hash(password, 10);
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
                        customDomain: false,
                    }),
                    terminology: JSON.stringify({
                        facility: 'Vessel',
                        system: 'System',
                        part: 'Equipment',
                    }),
                },
            });

            // Create admin user
            const user = await tx.user.create({
                data: {
                    email: normalizedEmail,
                    passwordHash,
                    name: fullName.trim(),
                    role: UserRole.SYSTEM_ADMIN,
                    companyId: company.id,
                    onboardingCompleted: false,
                },
                include: {
                    company: {
                        select: { id: true, name: true, isActive: true, terminology: true },
                    },
                },
            });

            return { company, user };
        });

        // Seed default data outside transaction (non-critical)
        try {
            await seedCompanyDefaults(result.company.id);
        } catch (seedError) {
            logger.warn('Default data seeding failed (non-critical)', { companyId: result.company.id, error: seedError });
        }

        // Generate tokens and auto-login
        const { accessToken, refreshToken } = await authService.generateTokenPair(
            result.user.id,
            result.user.email,
            result.user.role,
            result.company.id,
            req,
        );

        // Set cookies
        setAuthCookies(res, accessToken, refreshToken);

        logger.info('New company registered', {
            companyId: result.company.id,
            subdomain: slug,
            email: normalizedEmail,
        });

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
                    terminology: result.user.company.terminology,
                },
                company: {
                    id: result.company.id,
                    name: result.company.name,
                    subdomain: result.company.subdomain,
                    plan: result.company.plan,
                    status: result.company.status,
                    trialEndsAt: result.company.trialEndsAt,
                },
            },
        });
    } catch (error) {
        logger.error('Registration error', { error });
        res.status(500).json({ success: false, error: 'Registration failed. Please try again.' });
    }
});

export default router;
