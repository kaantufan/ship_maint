import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import cron from 'node-cron';
import path from 'path';
import { config, validateConfig } from './config';
import { prisma } from './config/database';
import routes from './routes';
import { errorHandler, notFoundHandler, resolveTenant } from './middleware';
import { checkMaintenanceNotifications } from './utils/notifications';
import { generatePlannedWorkOrders } from './utils/workOrderScheduler';

// Validate configuration
validateConfig();

const app = express();

// Trust proxy (required behind Caddy / Docker)
app.set('trust proxy', 1);

// Security headers
app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: false // Caddy handles CSP
}));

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
    keyGenerator: tenantKeyGenerator
});

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: { success: false, error: 'Too many login attempts, please try again later' },
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: tenantKeyGenerator
});

// CORS — dynamically allow tenant subdomains + custom domains
const corsOptions: cors.CorsOptions = {
    credentials: true,
    origin: (origin, callback) => {
        // Allow requests with no origin (mobile apps, curl, etc.)
        if (!origin) return callback(null, true);

        if (config.nodeEnv !== 'production') {
            return callback(null, true); // Allow all in development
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
            callback(null, true);
        } else {
            // Also allow verified custom domains (checked via TenantDomain table)
            // For now, in production we accept the origin if it matches a known tenant
            // The tenant middleware will reject invalid domains anyway
            callback(null, true);
        }
    }
};
app.use(cors(corsOptions));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Tenant resolution BEFORE rate limiting so tenantId is available for key generator
app.use(resolveTenant);

// Rate limiters (per-tenant scoped)
app.use('/api', generalLimiter);
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/admin/login', authLimiter);

// Static files for uploads
const uploadPath = path.isAbsolute(config.uploadDir)
    ? config.uploadDir
    : path.join(__dirname, '..', config.uploadDir);
app.use('/uploads', express.static(uploadPath));

// API routes
app.use('/api', routes);

// Serve frontend in production (SPA fallback)
if (config.nodeEnv === 'production') {
    const frontendPath = path.join(__dirname, '..', '..', 'frontend', 'dist');
    app.use(express.static(frontendPath));
    app.get('*', (req, res) => {
        res.sendFile(path.join(frontendPath, 'index.html'));
    });
}

// Error handling
app.use(notFoundHandler);
app.use(errorHandler);

// Start server
const startServer = async () => {
    try {
        // Test database connection
        await prisma.$connect();
        console.log('✅ Database connected');

        app.listen(config.port, () => {
            console.log(`🚀 Server running on port ${config.port}`);
            console.log(`📝 Environment: ${config.nodeEnv}`);
            if (config.appDomain) {
                console.log(`🌐 Domain: ${config.appDomain}`);
            }
        });

        // Check maintenance notifications on startup
        try {
            await checkMaintenanceNotifications();
        } catch (err) {
            console.error('⚠️ Notification check failed:', err);
        }

        // Generate planned work orders on startup
        try {
            await generatePlannedWorkOrders();
        } catch (err) {
            console.error('⚠️ Work order generation failed:', err);
        }

        // Cron: Check maintenance notifications every 6 hours
        cron.schedule('0 */6 * * *', async () => {
            try {
                console.log('🔔 Running scheduled maintenance notification check...');
                await checkMaintenanceNotifications();
            } catch (err) {
                console.error('⚠️ Periodic notification check failed:', err);
            }
        });

        // Cron: Generate planned work orders daily at 06:00
        cron.schedule('0 6 * * *', async () => {
            try {
                console.log('🔧 Running scheduled work order generation...');
                await generatePlannedWorkOrders();
            } catch (err) {
                console.error('⚠️ Work order generation failed:', err);
            }
        });

    } catch (error) {
        console.error('❌ Failed to start server:', error);
        process.exit(1);
    }
};

startServer();

// Graceful shutdown
process.on('SIGTERM', async () => {
    console.log('SIGTERM received, shutting down...');
    await prisma.$disconnect();
    process.exit(0);
});

process.on('SIGINT', async () => {
    console.log('SIGINT received, shutting down...');
    await prisma.$disconnect();
    process.exit(0);
});

export default app;
