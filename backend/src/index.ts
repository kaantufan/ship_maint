import express, { Request, Response, NextFunction } from 'express';
import { createServer } from 'http';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import path from 'path';
import crypto from 'crypto';
import { config, validateConfig } from './config';
import { prisma } from './config/database';
import logger from './config/logger';
import { initSentry, flushSentry } from './config/sentry';
import { initJobQueue, stopJobQueue } from './services/jobQueue';
import routes from './routes';
import { errorHandler, errorTracker, notFoundHandler, resolveTenant, auditMiddleware, sanitizeInput, enforceJsonContentType, validatePayloadStructure } from './middleware';
import { normalizeErrorResponse } from './middleware/errorFormat';
import { csrfTokenSetter, csrfProtection } from './middleware/csrf';
import { checkMaintenanceNotifications } from './utils/notifications';
import { generatePlannedWorkOrders } from './utils/workOrderScheduler';
import { getStorageService, LocalStorageService } from './services/storageService';
import { initSocketServer } from './socket/socketServer';
import { initializeWorkers, gracefulShutdown as shutdownWorkers } from './workers';
import { mountBullBoardRoutes } from './utils/bullboard';
import { checkRedisAvailability, initializeRedisConnection, initializeQueues } from './queues';

// Validate configuration
validateConfig();

// Initialize Sentry BEFORE anything else
initSentry();

const app = express();

// Create HTTP server for Socket.io integration
const httpServer = createServer(app);

// SECURITY: disable Express default ETag generation.
// Weak ETag on JSON API responses leaks a deterministic content hash + creates
// a timing oracle (304 fast path vs full body) without giving us caching value
// — API content is mostly dynamic and tenant-scoped.
app.disable('etag');

// SECURITY: hide Express signature.
app.disable('x-powered-by');

// Trust proxy (required behind Caddy / Docker)
app.set('trust proxy', 1);

// Behind Cloudflare → Caddy → backend, req.ip ends up as a Cloudflare edge IP
// (172.69.x.x / 162.159.x.x) which then leaks into new-device alert emails,
// audit logs and login_attempts. Cloudflare passes the real client IP in
// CF-Connecting-IP. This middleware promotes that header onto req.ip so every
// downstream consumer (auth, mail, audit) sees the actual user IP.
app.use((req, _res, next) => {
    const cfIp = req.headers['cf-connecting-ip'];
    if (cfIp && typeof cfIp === 'string' && cfIp.length > 0) {
        Object.defineProperty(req, 'ip', { configurable: true, get: () => cfIp });
    }
    next();
});

// Security headers
app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
            fontSrc: ["'self'", "https://fonts.gstatic.com"],
            imgSrc: ["'self'", "data:", "https:"],
            connectSrc: ["'self'", "https:"],
            frameSrc: ["'none'"],
            objectSrc: ["'none'"],
            baseUri: ["'self'"],
            formAction: ["'self'"],
            upgradeInsecureRequests: [],
        },
    },
    // Prevent clickjacking
    frameguard: { action: 'deny' },
    // Prevent MIME type sniffing
    noSniff: true,
    // Referrer policy — only send origin for cross-origin requests
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    // HSTS — force HTTPS for 1 year including subdomains
    hsts: {
        maxAge: 31536000,
        includeSubDomains: true,
        preload: true,
    },
}));

// Permissions-Policy: disable dangerous browser features
app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    next();
});

// Rate limiting — per-tenant key generator
const tenantKeyGenerator = (req: express.Request): string => {
    // Use tenantId + IP for per-tenant isolation
    const tenantId = (req as any).tenantId || 'global';
    return `${tenantId}:${req.ip}`;
};

const generalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 500,
    message: { success: false, error: 'Too many requests, please try again later' },
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: tenantKeyGenerator,
    validate: false,
});

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: { success: false, error: 'Too many login attempts, please try again later' },
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: tenantKeyGenerator,
    validate: false,
});

// CORS — strict origin whitelist per tenant subdomain + verified custom domains
const corsOptions: cors.CorsOptions = {
    credentials: true,
    origin: async (origin, callback) => {
        // Block null origins (data: URLs, sandboxed iframes)
        if (origin === 'null') return callback(new Error('Origin not allowed'));

        // Allow requests with no origin (server-to-server, mobile apps, curl)
        if (!origin) return callback(null, true);

        // Allow all in development (localhost origins)
        if (config.nodeEnv !== 'production') {
            return callback(null, true);
        }

        const allowedOrigins = config.allowedOrigins
            ? config.allowedOrigins.split(',').map(o => o.trim())
            : [];

        // Check exact match or wildcard subdomain match
        const isAllowed = allowedOrigins.some(allowed => {
            if (allowed.startsWith('https://*.')) {
                const domain = allowed.replace('https://*.', '');
                return origin.endsWith(`.${domain}`) || origin === `https://${domain}`;
            }
            return origin === allowed;
        });

        if (isAllowed) {
            return callback(null, true);
        }

        // Check verified custom domains from database
        try {
            const customDomain = new URL(origin).hostname;
            const tenantDomain = await prisma.tenantDomain.findFirst({
                where: { domain: customDomain, verified: true },
            });
            if (tenantDomain) {
                return callback(null, true);
            }
        } catch {
            // Invalid URL — reject
        }

        // Reject all other origins
        callback(new Error('Origin not allowed by CORS'));
    }
};
app.use(cors(corsOptions));

// CORS rejection error handler — return clean 403 instead of unhandled 500.
// Catches BOTH variants thrown by the corsOptions origin callback above:
//   - Error('Origin not allowed by CORS')  → unknown origin
//   - Error('Origin not allowed')          → null/sandboxed-iframe origin
app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (err && typeof err.message === 'string' && (
        err.message.includes('not allowed by CORS') ||
        err.message.startsWith('Origin not allowed')
    )) {
        return res.status(403).json({
            success: false,
            error: { code: 'CORS_REJECTED', message: 'Origin not allowed' }
        });
    }
    return next(err);
});

// Ensure Vary: Origin is always set for proper CDN/proxy cache behavior
app.use((_req, res, next) => {
    res.setHeader('Vary', 'Origin');
    next();
});

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Input sanitization — after body parsers, before any route handling
app.use(enforceJsonContentType);
app.use(validatePayloadStructure);
app.use(sanitizeInput);

// Normalize all error responses to { success: false, error: { code, message } }
app.use(normalizeErrorResponse);

// Request ID for server-side log correlation only.
// We do NOT echo it back in the response header — that lets a third party
// fingerprint requests across domains and gives an attacker a stable handle
// for log-poisoning / correlation attacks. The ID is still attached to logs,
// Sentry events, and audit trails (via req.requestId).
app.use((req, _res, next) => {
    (req as any).requestId = crypto.randomUUID();
    next();
});

// Tenant resolution BEFORE rate limiting so tenantId is available for key generator
app.use(resolveTenant);

// CSRF protection — set token cookie and validate on state-changing requests
app.use(csrfTokenSetter);
app.use(csrfProtection);

// Audit middleware — logs all mutating requests
app.use(auditMiddleware);

// Sensitive auth limiter — very tight for password reset / forgot password
const sensitiveAuthLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: { success: false, error: 'Too many requests, please try again later' },
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: tenantKeyGenerator,
    validate: false,
});

// Token refresh limiter — moderate
const refreshLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    message: { success: false, error: 'Too many refresh attempts' },
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: tenantKeyGenerator,
    validate: false,
});

// Rate limiters (per-tenant scoped)
app.use('/api', generalLimiter);
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/admin/login', authLimiter);
app.use('/api/auth/forgot-password', sensitiveAuthLimiter);
app.use('/api/auth/reset-password', sensitiveAuthLimiter);
app.use('/api/auth/refresh', refreshLimiter);

// CSRF token endpoint — frontend pings this to get/refresh the cookie.
// csrfTokenSetter middleware (above) already sets the cookie on every request,
// so this endpoint just confirms with a clean 200 instead of falling through
// to the SPA static fallback (which 500s in API-only deployments).
app.get('/api/csrf-token', (_req: Request, res: Response) => {
    res.json({ success: true, message: 'CSRF token cookie set' });
});

// Signed URL file download for local storage (dev mode)
// In production with S3, files are served via pre-signed S3 URLs
app.get('/api/files/download', (req, res) => {
    const { key, expires, sig } = req.query;
    if (!key || !expires || !sig) {
        res.status(400).json({ success: false, error: 'Missing parameters' });
        return;
    }

    const storage = getStorageService();
    if (storage instanceof LocalStorageService) {
        const filePath = storage.verifyAndGetPath(
            key as string,
            expires as string,
            sig as string
        );

        if (!filePath) {
            res.status(403).json({ success: false, error: 'Invalid or expired download link' });
            return;
        }

        res.sendFile(filePath);
    } else {
        res.status(400).json({ success: false, error: 'Direct download not available for this storage backend' });
    }
});

// Serve uploaded photos statically
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// API routes
app.use('/api', routes);

// P0-BUG-001 fix: ensure unknown /api/* routes return 404 JSON,
// not the SPA index.html (and never bubble up as 500 INTERNAL_ERROR).
// Must come BEFORE express.static + SPA fallback so /api never leaks HTML.
app.use('/api', notFoundHandler);

// Bull Board Admin UI and API routes
mountBullBoardRoutes(app);

// Serve frontend in production (SPA fallback)
if (config.nodeEnv === 'production') {
    const frontendPath = path.join(__dirname, '..', '..', 'frontend', 'dist');
    app.use(express.static(frontendPath));
    // P0-BUG-001 fix: exclude /api from SPA fallback regex so backend
    // routes never accidentally serve HTML on unknown paths.
    app.get(/^(?!\/api(\/|$)).*/, (_req, res) => {
        res.sendFile(path.join(frontendPath, 'index.html'));
    });
}

// Error handling
app.use(notFoundHandler);
app.use(errorTracker);
app.use(errorHandler);

// Start server
const startServer = async () => {
    try {
        // Test database connection
        await prisma.$connect();
        logger.info('Database connected');

        httpServer.listen(config.port, () => {
            logger.info(`Server running on port ${config.port}`, { env: config.nodeEnv });
            if (config.appDomain) {
                logger.info(`Domain: ${config.appDomain}`);
            }
        });

        // Initialize Socket.io
        initSocketServer(httpServer);

        // Initialize pg-boss job queue for recurring background jobs
        // Replaces node-cron with persistent, reliable job scheduling
        await initJobQueue();

        // Check Redis availability before initializing BullMQ
        const redisOk = await checkRedisAvailability();
        if (redisOk) {
            initializeRedisConnection();
            initializeQueues();
            await initializeWorkers();
            logger.info('Redis + BullMQ workers initialized');
        } else {
            logger.warn('⚠ Redis is not running — async job processing (email, PDF, predictions, documents) is disabled. Core API will still function normally.');
        }

        // Defer maintenance checks — run 30 seconds after startup so the server
        // is responsive immediately and DB isn't hammered during boot
        setTimeout(async () => {
            try {
                await checkMaintenanceNotifications();
            } catch (err) {
                logger.warn('Notification check failed on startup', { error: err });
            }
            try {
                await generatePlannedWorkOrders();
            } catch (err) {
                logger.warn('Work order generation failed on startup', { error: err });
            }
        }, 30_000);

        // Login attempts cleanup: delete rows older than 1 hour every 30 minutes.
        // Beta-friendly: prevents account lockout from accumulating old failed attempts.
        const oneHourMs = 60 * 60 * 1000;
        setInterval(async () => {
            try {
                const result = await prisma.loginAttempt.deleteMany({
                    where: { createdAt: { lt: new Date(Date.now() - oneHourMs) } },
                });
                if (result.count > 0) {
                    logger.info("Cleaned up old login attempts", { deleted: result.count });
                }
            } catch (err) {
                logger.warn("Login attempts cleanup failed", { error: err });
            }
        }, 30 * 60 * 1000); // every 30 minutes

    } catch (error) {
        logger.error('Failed to start server', { error });
        process.exit(1);
    }
};

startServer();

// Graceful shutdown
process.on('SIGTERM', async () => {
    logger.info('SIGTERM received, shutting down...');
    await shutdownWorkers();
    await stopJobQueue();
    await flushSentry();
    await prisma.$disconnect();
    process.exit(0);
});

process.on('SIGINT', async () => {
    logger.info('SIGINT received, shutting down...');
    await shutdownWorkers();
    await stopJobQueue();
    await flushSentry();
    await prisma.$disconnect();
    process.exit(0);
});


export default app;
