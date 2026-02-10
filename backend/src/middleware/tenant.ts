import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/database';
import { config } from '../config';

// Extend Express Request type to include tenant info
declare global {
    namespace Express {
        interface Request {
            tenantId?: string;
            tenantSubdomain?: string;
        }
    }
}

/**
 * Tenant resolution middleware.
 * Resolves company from subdomain or custom domain.
 * 
 * Patterns supported:
 *  - {subdomain}.APP_DOMAIN  → subdomain-based tenant
 *  - customDomain exact match → custom domain tenant
 *  - localhost / direct IP    → skip tenant resolution (dev mode)
 */
export const resolveTenant = async (
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> => {
    try {
        const host = req.hostname; // e.g. "firma1.yourdomain.com" or "localhost"
        const appDomain = config.appDomain; // e.g. "yourdomain.com"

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

            company = await prisma.company.findUnique({
                where: { subdomain },
                select: { id: true, subdomain: true, isActive: true, status: true }
            });
        } else if (host !== appDomain) {
            // Try custom domain lookup
            company = await prisma.company.findUnique({
                where: { customDomain: host },
                select: { id: true, subdomain: true, isActive: true, status: true }
            });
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
            res.status(403).json({ success: false, error: 'Company account is inactive or suspended' });
            return;
        }

        req.tenantId = company.id;
        req.tenantSubdomain = company.subdomain;
        next();
    } catch (error) {
        console.error('Tenant resolution error:', error);
        res.status(500).json({ success: false, error: 'Tenant resolution failed' });
    }
};
