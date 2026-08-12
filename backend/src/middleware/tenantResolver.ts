import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/database';
import { config } from '../config';
import logger from '../config/logger';
import { isAttestedReleaseRehearsalAdminLoopback } from './releaseRehearsalAdmin';

// Extend Express Request type to include tenant info
declare global {
    namespace Express {
        interface Request {
            tenantId?: string;
            tenantSubdomain?: string;
            isAdminDomain?: boolean;
        }
    }
}

/**
 * Tenant resolution middleware.
 * Resolves company from subdomain, custom domain, or TenantDomain table.
 * 
 * Patterns supported:
 *  - admin.APP_DOMAIN           → admin panel (no tenant, isAdminDomain=true)
 *  - {subdomain}.APP_DOMAIN     → subdomain-based tenant
 *  - customDomain exact match   → custom domain tenant (Company.customDomain)
 *  - TenantDomain table lookup  → verified custom domains
 *  - localhost / direct IP      → skip tenant resolution (dev mode)
 */
export const resolveTenant = async (
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> => {
    try {
        const host = req.hostname; // e.g. "firma1.yourdomain.com" or "localhost"
        const appDomain = config.appDomain; // e.g. "yourdomain.com"

        if (isAttestedReleaseRehearsalAdminLoopback({
            nodeEnv: config.nodeEnv,
            hostname: host,
            localPort: req.socket?.localPort,
            configuredPort: config.port,
            fixtureSentinel: process.env.ALLOW_RELEASE_REHEARSAL_FIXTURE,
            guardedBackendPort: process.env.GUARDED_BACKEND_PORT,
            expectedSha: process.env.NERYTH_RELEASE_EXPECTED_SHA,
        })) {
            req.isAdminDomain = true;
            next();
            return;
        }

        // Skip tenant resolution in development or if no domain configured
        if (!appDomain || host === 'localhost' || host === '127.0.0.1' || host.startsWith('192.168.')) {
            next();
            return;
        }

        let company = null;

        // Check if it's a subdomain of the app domain
        if (host.endsWith(`.${appDomain}`)) {
            const subdomain = host.replace(`.${appDomain}`, '');

            if (!subdomain || subdomain.includes('.')) {
                res.status(400).json({ success: false, error: 'Invalid subdomain' });
                return;
            }

            // Admin subdomain — no tenant, platform admin panel
            if (subdomain === 'admin') {
                req.isAdminDomain = true;
                next();
                return;
            }

            // SPRINT-C1: 'app' subdomain is the default app shell shared across tenants
            //   (tenant create flow makes subdomains optional — Cloudflare wildcard not configured).
            //   Tenant scoping for these requests comes from JWT user.companyId in route handlers.
            //   Skip host-based tenant resolution to avoid auth.ts cross-validation false-403.
            if (subdomain === 'app') {
                req.tenantSubdomain = 'app';
                next();
                return;
            }

            company = await prisma.company.findUnique({
                where: { subdomain },
                select: { id: true, subdomain: true, isActive: true, status: true, plan: true, subscriptionEndDate: true, trialEndsAt: true }
            });
        } else if (host !== appDomain) {
            // Try Company.customDomain lookup first
            company = await prisma.company.findUnique({
                where: { customDomain: host },
                select: { id: true, subdomain: true, isActive: true, status: true, plan: true, subscriptionEndDate: true, trialEndsAt: true }
            });

            // If not found, try TenantDomain table (verified custom domains)
            if (!company) {
                const tenantDomain = await prisma.tenantDomain.findUnique({
                    where: { domain: host },
                    include: {
                        company: {
                            select: { id: true, subdomain: true, isActive: true, status: true, plan: true, subscriptionEndDate: true, trialEndsAt: true }
                        }
                    }
                });

                if (tenantDomain) {
                    if (!tenantDomain.verified) {
                        res.status(404).json({ success: false, error: 'Domain not yet verified' });
                        return;
                    }
                    company = tenantDomain.company;
                }
            }
        } else {
            // Bare domain (e.g. yourdomain.com) — landing page, no tenant
            next();
            return;
        }

        if (!company) {
            res.status(404).json({ success: false, error: 'Company not found' });
            return;
        }

        if (!company.isActive || company.status === 'suspended') {
            res.status(403).json({ 
                success: false, 
                error: 'Company account is inactive or suspended',
                code: 'TENANT_SUSPENDED'
            });
            return;
        }

        // Check subscription expiry
        if (company.subscriptionEndDate && new Date(company.subscriptionEndDate) < new Date()) {
            res.status(403).json({ 
                success: false, 
                error: 'Subscription has expired. Please contact support.',
                code: 'SUBSCRIPTION_EXPIRED'
            });
            return;
        }

        // Check trial expiry
        if (company.status === 'trial' && company.trialEndsAt && new Date(company.trialEndsAt) < new Date()) {
            res.status(403).json({ 
                success: false, 
                error: 'Trial period has ended. Please upgrade your plan.',
                code: 'TRIAL_EXPIRED'
            });
            return;
        }

        req.tenantId = company.id;
        req.tenantSubdomain = company.subdomain;
        next();
    } catch (error) {
        logger.error('Tenant resolution error', { error });
        res.status(500).json({ success: false, error: 'Tenant resolution failed' });
    }
};
