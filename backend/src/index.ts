import express, { Request, Response, NextFunction } from 'express';
import { createServer } from 'http';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { registrationEmailLimiter, registrationIpLimiter } from './middleware/registrationRateLimit';
import { createRateLimitStore } from './middleware/redisRateLimitStore';
import { clientIpKey, forgotPasswordEmailLimiter, generalKeyGenerator, tenantKeyGenerator } from './middleware/rateLimitHelpers';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { config, validateConfig } from './config';
import { prisma } from './config/database';
import logger from './config/logger';
import { initSentry, flushSentry } from './config/sentry';
import { initJobQueue, stopJobQueue } from './services/jobQueue';
import routes from './routes';
import { cutoverWriteGuard, errorHandler, errorTracker, notFoundHandler, resolveTenant, auditMiddleware, usageMeteringMiddleware, sanitizeInput, enforceJsonContentType, validatePayloadStructure } from './middleware';
import { JSON_BODY_LIMIT, rejectOversizedJsonBody } from './middleware/sanitize';
import { normalizeErrorResponse } from './middleware/errorFormat';
import { csrfTokenSetter, csrfProtection } from './middleware/csrf';
import { apiRateLimitHandler, mobileMutationLimiter } from './middleware/mobileMutationRateLimit';
import { mobileJsonBody, mobileResponseBoundary } from './middleware/mobileBoundary';
import { cspNonce, injectNonceIntoHtml } from './middleware/cspNonce';
import { checkMaintenanceNotifications } from './utils/notifications';
import { generatePlannedWorkOrders } from './utils/workOrderScheduler';
import { getStorageService, LocalStorageService } from './services/storageService';
import { initSocketServer, type SocketOriginPolicy } from './socket/socketServer';
import { initializeWorkers, gracefulShutdown as shutdownWorkers } from './workers';
import { mountBullBoardRoutes } from './utils/bullboard';
import { checkRedisAvailability, closeQueues, initializeRedisConnection, initializeQueues } from './queues';
import { initCacheInvalidator, closeCacheInvalidator } from './services/cacheInvalidator';
import { startUsageMeteringFlush } from './services/usageMeteringService';
import { denyLegacyUploadAccess, protectedSignedFileHeaders } from './middleware/protectedUploads';
import { mountEmailDeliveryWebhook } from './routes/emailDeliveryWebhook';
import { mountSendGridEventWebhook } from './routes/sendgridEventWebhook';
import { getTenantPrisma } from './config/tenantPrisma';
import { releaseLoadProfile } from './config/releaseLoadProfile';
import { startMobileSyncRecoveryRuntime, stopMobileSyncRecoveryRuntime } from './workers/mobileSyncWorker';
import { isAttestedReleaseRehearsalAdminLoopback } from './middleware/releaseRehearsalAdmin';
import { retireMalwareScannedSignedLinks } from './middleware/documentDownloadProtection';
import { mountMobilePrivateUploads } from './routes/mobilePrivateUploads';
import { checkDomainHandler } from './routes/admin';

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
// CSP — P2-06 / P2-07 hardening (12 May 2026):
//   connectSrc and imgSrc tightened from broad `https:` to explicit origins.
//   This shrinks the XSS-exfiltration surface: a hypothetical injected payload
//   can only POST to allow-listed endpoints, not any HTTPS host on the internet.
//   Extra origins can be added through env vars (CSP_EXTRA_CONNECT_SRC,
//   CSP_EXTRA_IMG_SRC) without a code change.
const cspExtraConnect = (process.env.CSP_EXTRA_CONNECT_SRC || '')
    .split(',').map(s => s.trim()).filter(Boolean);
const cspExtraImg = (process.env.CSP_EXTRA_IMG_SRC || '')
    .split(',').map(s => s.trim()).filter(Boolean);

const cspConnectSrc = ["'self'",
    'https://*.sentry.io',                      // Sentry ingest
    'https://api.openai.com',                   // AI provider
    'https://*.r2.cloudflarestorage.com',       // S3-compatible object storage
    'https://*.your-objectstorage.com',         // Hetzner Object Storage
    ...cspExtraConnect,
];
const cspImgSrc = ["'self'", 'data:',
    'https://*.r2.cloudflarestorage.com',
    'https://*.your-objectstorage.com',
    'https://www.gravatar.com',
    ...cspExtraImg,
];

// Generate the nonce before Helmet evaluates its function-valued directives.
// Keeping this middleware ahead of Helmet is required for every response,
// including API errors and the development server's HTML fallback.
app.use(cspNonce);

app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            // P3-02 placeholder: scriptSrc will get a per-request nonce injected
            //   by the cspNonce middleware below (see middleware/cspNonce.ts).
            //   helmet uses the function form to read res.locals.cspNonce per request.
            scriptSrc: ["'self'", (_req: express.Request, res: express.Response) =>
                res.locals?.cspNonce ? `'nonce-${res.locals.cspNonce}'` : "'self'"] as any,
            // P3-01: 'unsafe-inline' is still needed for Tailwind utility classes
            //   that emit inline styles + framer-motion runtime styles. Fonts no
            //   longer need fonts.googleapis.com (self-hosted via @fontsource/inter).
            styleSrc: ["'self'", "'unsafe-inline'"],
            fontSrc: ["'self'"],
            imgSrc: cspImgSrc,
            connectSrc: cspConnectSrc,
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

// Freeze tenant/business mutations before provider callbacks or body parsing.
// GET/HEAD/OPTIONS and the cutover guard's exact admin authentication and
// enrollment allowlist remain available for target commissioning.
app.use(cutoverWriteGuard);
mountMobilePrivateUploads(app);

// This exact server-to-server endpoint must authenticate raw bytes before CORS
// can consult tenant-domain storage. Generic security headers above still apply.
mountEmailDeliveryWebhook(app);
mountSendGridEventWebhook(app);

// Rate limiting — key generators (tenant + /56-normalised IP, or verified user) live in rateLimitHelpers.

type ReleaseRehearsalProfile = {
    schemaVersion?: unknown;
    backendPort?: unknown;
    generalRateLimitMax?: unknown;
};

const releaseProfile = Reflect.get(
    globalThis,
    Symbol.for('neryth.releaseRehearsalProfile'),
) as ReleaseRehearsalProfile | undefined;
const releaseGeneralRateLimitMax = (
    releaseProfile?.schemaVersion === 1
    && releaseProfile.backendPort === config.port
    && releaseProfile.generalRateLimitMax === 10_000
) ? 10_000 : 500;

const isDedicatedAuthRateLimitPath = (requestUrl: string): boolean =>
    /^\/api(?:\/v1)?\/auth\/(?:login|select-workspace|admin\/login|forgot-password|reset-password|refresh|admin\/totp|admin\/recovery-codes|verify-email|set-password)(?:\/|\?|$)/.test(requestUrl)
    || /^\/api(?:\/v1)?\/register(?:\/|\?|$)/.test(requestUrl);

const generalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    // A single SPA route may fan out into several scoped API requests. The old
    // 500-request ceiling could lock every user behind the same tenant/IP out
    // during legitimate multi-page sessions and accessibility audits. Keep a
    // production abuse ceiling while allowing deterministic local/E2E runs.
    max: config.nodeEnv === 'production' ? releaseGeneralRateLimitMax : 10_000,
    handler: apiRateLimitHandler,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: generalKeyGenerator,
    store: createRateLimitStore('general'),
    // Authentication endpoints have dedicated, substantially tighter limiters
    // below. Do not double-count them against the ordinary SPA request budget.
    skip: (req) => isDedicatedAuthRateLimitPath(req.originalUrl)
        || releaseLoadProfile.shouldBypassGlobalLimiter({
            method: req.method,
            path: req.originalUrl,
            headers: req.headers as Record<string, string | string[] | undefined>,
        }),
    validate: false,
});

// Platform-admin endpoints are served on the admin host, where every caller
// resolves to the `global` tenant. Key them by client address in their own
// namespace. Address rotation is bounded by the Redis-backed per-administrator
// caps in adminRateLimitService, not by this edge limiter.
const adminAuthKeyGenerator = (req: express.Request): string =>
    `admin:${clientIpKey(req)}`;

// Second-factor completion steps. Their failures are also capped per challenge
// and per administrator (cross-IP) in services/adminRateLimitService.ts.
const isAdminMfaLoginPath = (requestUrl: string): boolean =>
    /^\/api(?:\/v1)?\/auth\/admin\/login\/(?:totp|recovery\/verify|passkey\/verify)(?:\/|\?|$)/.test(requestUrl);

// Per-IP edge limiter for one authentication surface. Each surface gets its
// own instance and named counter store so failures on one surface — e.g.
// tenant logins from a shared NAT — can never exhaust the budget of another,
// such as platform-admin login. Counters are Redis-backed (per-process
// fallback); the per-account and per-challenge limits for platform admins
// live in adminRateLimitService.
const createAuthAttemptLimiter = (
    name: string,
    keyGenerator: (req: express.Request) => string,
    skip?: (req: express.Request) => boolean,
    // Only failed attempts count; per-account brute force stays bounded by the DB-backed lockout.
    skipSuccessfulRequests = false,
) => rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: { success: false, error: 'Too many login attempts, please try again later' },
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator,
    store: createRateLimitStore(name),
    skipSuccessfulRequests,
    ...(skip ? { skip } : {}),
    validate: false,
});

const tenantLoginLimiter = createAuthAttemptLimiter('auth-login', tenantKeyGenerator, undefined, true);
// A successful login still costs bcrypt and a session row, so it gets a (much higher) ceiling too.
const tenantLoginCeiling = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 120,
    message: { success: false, error: 'Too many login attempts, please try again later' },
    standardHeaders: false,
    legacyHeaders: false,
    keyGenerator: tenantKeyGenerator,
    store: createRateLimitStore('auth-login-ceiling'),
    validate: false,
});
const workspaceSelectionLimiter = createAuthAttemptLimiter('auth-select-workspace', tenantKeyGenerator, undefined, true);
// Mounted on the /admin/login prefix, which also matches the MFA sub-steps;
// those are counted by adminMfaLimiter instead of the password budget.
const adminPasswordLoginLimiter = createAuthAttemptLimiter(
    'admin-login',
    adminAuthKeyGenerator,
    (req) => isAdminMfaLoginPath(req.originalUrl),
);
const adminMfaLimiter = createAuthAttemptLimiter('admin-mfa', adminAuthKeyGenerator);

// P3-03 hardening (12 May 2026): track origin-less requests for visibility.
// Server-to-server, mobile apps, and curl legitimately have no Origin header,
// but the same shape is also used by tools that omit Origin to bypass CORS.
// We log every K-th origin-less hit so unusual spikes are visible in audit logs
// without flooding them on normal mobile/SSR traffic.
let noOriginCounter = 0;
const NO_ORIGIN_LOG_EVERY = 50;

// CORS — strict origin whitelist per tenant subdomain + verified custom domains
const corsOptions: cors.CorsOptions = {
    credentials: true,
    origin: async (origin, callback) => {
        // Block null origins (data: URLs, sandboxed iframes)
        if (origin === 'null') return callback(new Error('Origin not allowed'));

        // Allow requests with no origin (server-to-server, mobile apps, curl)
        if (!origin) {
            noOriginCounter++;
            if (noOriginCounter % NO_ORIGIN_LOG_EVERY === 0) {
                logger.info('CORS: origin-less request counter', { totalSinceBoot: noOriginCounter });
            }
            return callback(null, true);
        }

        const allowedOrigins = config.allowedOrigins
            ? config.allowedOrigins.split(',').map(o => o.trim())
            : [];

        // Development stays convenient without becoming an origin reflector.
        // If an explicit allowlist exists, it remains authoritative; otherwise
        // only loopback origins are accepted for a local Vite/API pair.
        if (config.nodeEnv !== 'production' && allowedOrigins.length === 0) {
            try {
                const hostname = new URL(origin).hostname;
                return callback(null, ['localhost', '127.0.0.1', '::1'].includes(hostname));
            } catch {
                return callback(new Error('Origin not allowed by CORS'));
            }
        }

        // Check exact match or wildcard subdomain match
        const isAllowed = allowedOrigins.some(allowed => {
            if (allowed.startsWith('https://*.')) {
                const domain = allowed.replace('https://*.', '');
                return (origin.startsWith('https://') && origin.endsWith(`.${domain}`)) || origin === `https://${domain}`;
            }
            return origin === allowed;
        });

        if (isAllowed) {
            return callback(null, true);
        }

        // Check verified custom domains from database
        try {
            // https only: custom domains are served over TLS, and a plain-http origin
            // must neither match nor cost an unauthenticated database lookup.
            const parsedOrigin = new URL(origin);
            const tenantDomain = parsedOrigin.protocol === 'https:'
                ? await prisma.tenantDomain.findFirst({
                    where: { domain: parsedOrigin.hostname, verified: true },
                })
                : null;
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

// Keep the API-only development server aligned with the production Caddy
// response. Caddy serves the same policy in production, but local security
// verification and direct backend deployments still need a deterministic file.
app.get('/robots.txt', (_req: Request, res: Response) => {
    res.type('text/plain').send('User-agent: *\nDisallow: /\n');
});

// Native mobile boundary. Every later rejection of an /api/v1/mobile request
// (body parsing, payload checks, tenant resolution, limiters, CSRF, the error
// handler) must carry the contract headers and the canonical mobile error
// body. The contract-sized mobile parser runs before the generic parser, which
// then skips the already-parsed body; non-mobile limits are unchanged.
app.use(mobileResponseBoundary);
app.use(mobileJsonBody);
// The inbound integration webhook is authenticated by an HMAC over the exact
// bytes the sender signed, so keep them; the generic parser below then skips
// the already-parsed body.
app.use(
    ['/api/integrations/webhook/receive', '/api/v1/integrations/webhook/receive'],
    express.json({
        limit: JSON_BODY_LIMIT,
        verify: (req, _res, buf) => {
            (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
        },
    }),
);
app.use(express.json({ limit: JSON_BODY_LIMIT }));
app.use(rejectOversizedJsonBody);
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Input sanitization — after body parsers, before any route handling.
// Mobile bodies are signed and schema-validated: validatePayloadStructure
// applies contract-aligned structure limits and sanitizeInput never mutates
// them (see middleware/sanitize.ts).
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

// The guarded release rehearsal reaches the isolated admin surface through the
// exact loopback listener. Keep this release-only attestation outside the core
// tenant resolver so production tenant resolution remains unchanged.
app.use((req, _res, next) => {
    if (isAttestedReleaseRehearsalAdminLoopback({
        nodeEnv: config.nodeEnv,
        hostname: req.hostname,
        localPort: req.socket?.localPort,
        configuredPort: config.port,
        fixtureSentinel: process.env.ALLOW_RELEASE_REHEARSAL_FIXTURE,
        guardedBackendPort: process.env.GUARDED_BACKEND_PORT,
        expectedSha: process.env.NERYTH_RELEASE_EXPECTED_SHA,
    })) {
        req.isAdminDomain = true;
    }
    next();
});

// Caddy's on-demand TLS `ask` calls http://backend:3001 directly, so its Host
// is the Compose service name. The tenant resolver would treat that as an
// unknown custom domain and answer 404 before the handler runs, denying every
// certificate. The handler only reads the queried domain, never req.hostname.
app.get('/api/internal/check-domain', checkDomainHandler);

// Tenant resolution BEFORE rate limiting so tenantId is available for key generator
app.use(resolveTenant);

// Request usage is collected after tenant resolution and before routes. The
// middleware only observes the response lifecycle; Redis/DB failures are
// intentionally isolated from the request path.
app.use(usageMeteringMiddleware);

// CSRF protection — set token cookie and validate on state-changing requests
// Apply the IP partitioned limiter before the mobile DB authorization that
// grants a native request its CSRF exemption.
app.use('/api/v1/mobile', mobileMutationLimiter);
app.use(csrfTokenSetter);
app.use(csrfProtection);

// Audit middleware — logs all mutating requests
app.use(auditMiddleware);

// Sensitive auth limiter factory — very tight for one-time credential flows
// forgot-password always answers 200 (enumeration-safe), so only the other three
// answer >=400 on failure and can skip successful requests.
const createSensitiveAuthLimiter = (name: string, skipSuccessfulRequests: boolean) => rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: { success: false, error: 'Too many requests, please try again later' },
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: tenantKeyGenerator,
    store: createRateLimitStore(name),
    skipSuccessfulRequests,
    validate: false,
});

// Keep each sensitive lifecycle isolated so a legitimate invitation flow cannot
// consume a password-reset quota (or vice versa). Both public aliases for the
// same logical endpoint intentionally reuse one instance, preventing callers
// from alternating /api and /api/v1 to double their allowance.
const forgotPasswordLimiter = createSensitiveAuthLimiter('auth-forgot-password', false);
const resetPasswordLimiter = createSensitiveAuthLimiter('auth-reset-password', true);
const verifyEmailLimiter = createSensitiveAuthLimiter('auth-verify-email', true);
const setPasswordLimiter = createSensitiveAuthLimiter('auth-set-password', true);

// Token refresh limiter — moderate
const refreshLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    message: { success: false, error: 'Too many refresh attempts' },
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: tenantKeyGenerator,
    store: createRateLimitStore('auth-refresh'),
    validate: false,
});

// Rate limiters (per-tenant scoped)
// ⚠ P1 fix (12 May 2026, found via verification probe):
//   routes/index.ts mounts the same auth router at BOTH /api/v1/auth/* (canonical)
//   AND /api/auth/* (backward-compat). The rate limiters below were only attached
//   to the legacy paths, so the canonical v1 paths bypassed brute-force protection.
//   We now mount each limiter on both prefixes. When the legacy `/` mount in
//   routes/index.ts:196 is removed, the corresponding entries below can also drop.
// API responses carry tenant data; routes that may be cached (QR codes, branding) override this.
app.use('/api', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
app.use('/api', generalLimiter);
app.use(['/api/auth/login', '/api/v1/auth/login'], tenantLoginCeiling);
app.use('/api/auth/login', tenantLoginLimiter);
app.use('/api/v1/auth/login', tenantLoginLimiter);
app.use('/api/auth/select-workspace', workspaceSelectionLimiter);
app.use('/api/v1/auth/select-workspace', workspaceSelectionLimiter);
// Admin password login and password+recovery-code login (/admin/login/recovery).
app.use('/api/auth/admin/login', adminPasswordLoginLimiter);
app.use('/api/v1/auth/admin/login', adminPasswordLoginLimiter);
// Admin MFA completion: TOTP, challenge recovery code, passkey.
app.use('/api/auth/admin/login/totp', adminMfaLimiter);
app.use('/api/v1/auth/admin/login/totp', adminMfaLimiter);
app.use('/api/auth/admin/login/recovery/verify', adminMfaLimiter);
app.use('/api/v1/auth/admin/login/recovery/verify', adminMfaLimiter);
app.use('/api/auth/admin/login/passkey/verify', adminMfaLimiter);
app.use('/api/v1/auth/admin/login/passkey/verify', adminMfaLimiter);
app.use('/api/auth/forgot-password', forgotPasswordLimiter, forgotPasswordEmailLimiter);
app.use('/api/v1/auth/forgot-password', forgotPasswordLimiter, forgotPasswordEmailLimiter);
app.use('/api/auth/reset-password', resetPasswordLimiter);
app.use('/api/v1/auth/reset-password', resetPasswordLimiter);
app.use('/api/auth/refresh', refreshLimiter);
app.use('/api/v1/auth/refresh', refreshLimiter);
// Brute-force protection for authenticated admin authenticator/recovery-code
// verification and email-verify / set-password. Both public API aliases share
// the same limiter.
app.use('/api/auth/admin/totp', adminMfaLimiter);
app.use('/api/v1/auth/admin/totp', adminMfaLimiter);
app.use('/api/auth/admin/recovery-codes', adminMfaLimiter);
app.use('/api/v1/auth/admin/recovery-codes', adminMfaLimiter);
app.use('/api/auth/verify-email', verifyEmailLimiter);
app.use('/api/v1/auth/verify-email', verifyEmailLimiter);
app.use('/api/auth/set-password', setPasswordLimiter);
app.use('/api/v1/auth/set-password', setPasswordLimiter);
app.use('/api/register', registrationIpLimiter, registrationEmailLimiter);
app.use('/api/v1/register', registrationIpLimiter, registrationEmailLimiter);

// CSRF token endpoint — frontend pings this to get/refresh the cookie.
// csrfTokenSetter middleware (above) already sets the cookie on every request,
// so this endpoint just confirms with a clean 200 instead of falling through
// to the SPA static fallback (which 500s in API-only deployments).
app.get('/api/csrf-token', (_req: Request, res: Response) => {
    res.json({ success: true, message: 'CSRF token cookie set' });
});

// Signed URL file download for local storage (dev mode)
// In production with S3, files are served via pre-signed S3 URLs
app.get('/api/files/download', protectedSignedFileHeaders, retireMalwareScannedSignedLinks, (req, res) => {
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

// Protected photos/manuals must never bypass tenant + facility authorization.
// Keep an explicit deny route so the production SPA fallback cannot turn a
// legacy /uploads/* request into a misleading/cacheable 200 response.
app.use('/uploads', denyLegacyUploadAccess);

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
    const indexHtmlPath = path.join(frontendPath, 'index.html');

    // ── P1 fix (12 May 2026, found via live verification probe) ──
    // The SPA fallback regex below matches anything not under /api/*, so
    // bot-scan requests like /.env, /.git/config, /backup.zip, /package.json,
    // /wp-admin, /phpmyadmin, /.DS_Store etc. were returning 200 with the
    // SPA index.html. No real file content was leaking (HTML body only),
    // but bot scanners flag any 200 on these paths and WAF/abuse-detection
    // rules expect 404. We return a clean 404 BEFORE express.static + the
    // SPA fallback get a chance to handle these.
    const SENSITIVE_PATH_DENY = [
        /^\/\.env(\..+)?$/,                 // .env, .env.local, .env.production, ...
        /^\/\.git(\/|$)/,                   // .git/, .git/config, .git/HEAD, ...
        /^\/\.svn(\/|$)/,
        /^\/\.hg(\/|$)/,
        /^\/\.DS_Store$/,
        /^\/\.npmrc$/,
        /^\/\.dockerignore$/,
        /^\/\.editorconfig$/,
        /^\/\.htaccess$/,
        /^\/backup(\..+)?$/,                // /backup.zip, /backup.tar.gz, /backup.sql, ...
        /^\/dump\.sql$/,
        /^\/db\.sql$/,
        /^\/database\.sql$/,
        /^\/package(-lock)?\.json$/,
        /^\/config(?:\..+)?\.json$/,
        /^\/yarn\.lock$/,
        /^\/pnpm-lock\.yaml$/,
        /^\/composer\.(json|lock)$/,
        /^\/tsconfig.*\.json$/,
        /^\/docker-compose(\..+)?\.yml$/,
        /^\/Dockerfile$/,
        /^\/Caddyfile$/,
        /^\/Procfile$/,
        /^\/[^/]+\.sh$/,
        // Known bot-scan attack paths that should never match an SPA route
        /^\/wp-admin(\/|$)/,                // WordPress admin
        /^\/wp-login\.php$/,
        /^\/wp-config\.php$/,
        /^\/admin\.php$/,
        /^\/phpmyadmin(\/|$)/,
        /^\/pma(\/|$)/,
        /^\/myadmin(\/|$)/,
        /^\/xmlrpc\.php$/,
        /^\/cgi-bin(\/|$)/,
        // Source-map leak vectors (commented unless you ship maps to prod)
        // /^\/.*\.map$/,
    ];
    app.use((req, res, next) => {
        if (SENSITIVE_PATH_DENY.some(rx => rx.test(req.path))) {
            logger.info('Bot-scan path blocked', {
                method: req.method,
                path: req.originalUrl,
                ip: req.ip,
                ua: req.headers['user-agent'],
            });
            return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not Found' } });
        }
        next();
    });

    app.use(express.static(frontendPath));

    // P3-02 (12 May 2026): SPA fallback reads index.html once (cached in memory)
    //   and injects the per-request CSP nonce into every <script> tag.
    //   This keeps the response cheap (no fs.readFile per request) while still
    //   producing fresh CSP-aligned HTML on every navigation.
    //
    //   The cache is invalidated automatically on container restart (deploy),
    //   so a fresh Vite build is picked up on the next container boot.
    let indexHtmlCache: string | null = null;
    const readIndexHtml = (): string => {
        if (indexHtmlCache === null) {
            try {
                indexHtmlCache = fs.readFileSync(indexHtmlPath, 'utf-8');
            } catch (err) {
                logger.error('Failed to read index.html for SPA fallback', { error: err, path: indexHtmlPath });
                return '<!DOCTYPE html><html><body>App temporarily unavailable</body></html>';
            }
        }
        return indexHtmlCache;
    };

    // P0-BUG-001 fix: exclude /api from SPA fallback regex so backend
    // routes never accidentally serve HTML on unknown paths.
    app.get(/^(?!\/api(\/|$)).*/, (req, res) => {
        const html = readIndexHtml();
        const nonce = (req as Request).cspNonce;
        const rendered = nonce ? injectNonceIntoHtml(html, nonce) : html;
        res.type('html').send(rendered);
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

        if (releaseLoadProfile.configured) {
            await releaseLoadProfile.attestDatabase(getTenantPrisma(releaseLoadProfile.companyId!));
            logger.info('Guarded local release-load profile attested', {
                profile: 'release-100vu',
                dataset: releaseLoadProfile.dataset,
            });
        }

        httpServer.listen(config.port, () => {
            logger.info(`Server running on port ${config.port}`, { env: config.nodeEnv });
            if (config.appDomain) {
                logger.info(`Domain: ${config.appDomain}`);
            }
        });

        const writesEnabled = config.cutoverWriteMode === 'enabled';
        if (writesEnabled) {
            startUsageMeteringFlush();
            // Socket comment writes and recurring schedulers stay completely
            // absent while the cutover gate is blocked.
            // Same origin policy as the HTTP CORS layer (corsOptions.origin is always set above).
            initSocketServer(httpServer, corsOptions.origin as SocketOriginPolicy);
            await initJobQueue();
            startMobileSyncRecoveryRuntime();
        } else {
            logger.warn('Cutover write mode is blocked; sockets, schedulers, and job consumers are quiesced');
        }

        // Check Redis availability before initializing BullMQ
        const redisOk = await checkRedisAvailability();
        // Revocation authority owns its reconnect lifecycle and must be created
        // even when Redis is unavailable during this one-time startup probe.
        // Authentication/readiness remain fail-closed until it becomes ready.
        await initCacheInvalidator();
        if (redisOk) {
            initializeRedisConnection();
            if (writesEnabled) {
                initializeQueues();
                if (process.env.RUN_BULLMQ_WORKERS !== 'false') {
                    await initializeWorkers();
                } else {
                    logger.info('BullMQ job consumers delegated to the dedicated worker service');
                }
            }
            logger.info('Redis + BullMQ queues + cache invalidator initialized');
        } else {
            logger.warn('Redis is not running — async jobs are disabled and authenticated request readiness is degraded until revocation authority recovers.');
        }

        // Defer maintenance checks — run 30 seconds after startup so the server
        // is responsive immediately and DB isn't hammered during boot
        if (writesEnabled) {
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
        }

        // Login attempts cleanup: delete rows older than 48h every 30 minutes.
        // P2-04 hardening (12 May 2026): retention extended from 1h → 48h so brute-force
        // evidence survives long enough for Sentry correlation and forensic review.
        // Account lockout windows are short (15min), so older rows don't affect lockout logic
        // — they're only valuable as audit signal.
        if (writesEnabled) {
            const retentionMs = 48 * 60 * 60 * 1000;
            setInterval(async () => {
                try {
                    const result = await prisma.loginAttempt.deleteMany({
                        where: { createdAt: { lt: new Date(Date.now() - retentionMs) } },
                    });
                    if (result.count > 0) {
                        logger.info("Cleaned up old login attempts", { deleted: result.count, retentionHours: 48 });
                    }
                } catch (err) {
                    logger.warn("Login attempts cleanup failed", { error: err });
                }
            }, 30 * 60 * 1000); // every 30 minutes
        }

    } catch (error) {
        logger.error('Failed to start server', { error });
        process.exit(1);
    }
};

startServer();

// Graceful shutdown
let shutdownStarted = false;
const shutdownServer = async (signal: 'SIGTERM' | 'SIGINT'): Promise<void> => {
    if (shutdownStarted) {
        logger.warn('Server shutdown already in progress', { signal });
        return;
    }
    shutdownStarted = true;
    logger.info(`${signal} received, shutting down...`);

    try {
        await stopMobileSyncRecoveryRuntime();
        await shutdownWorkers();
        await closeQueues();
        await stopJobQueue();
        await closeCacheInvalidator();
        await flushSentry();
        await prisma.$disconnect();
        process.exit(0);
    } catch (error) {
        logger.error('Server shutdown failed', { error, signal });
        process.exit(1);
    }
};

process.on('SIGTERM', () => { void shutdownServer('SIGTERM'); });
process.on('SIGINT', () => { void shutdownServer('SIGINT'); });


export default app;
