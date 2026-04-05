import { Router } from 'express';
import authRoutes from './auth';
import adminRoutes, { checkDomainHandler } from './admin';
import adminAnalyticsRoutes from './adminAnalytics';
import godDashboardRoutes from './godDashboard';
import facilityRoutes from './facilities';
import facilityTypeRoutes from './facilityTypes';
import systemRoutes from './systems';
import partRoutes from './parts';
import maintenanceRoutes from './maintenance';
import maintenanceTypeRoutes from './maintenanceTypes';
import dashboardRoutes from './dashboard';
import documentRoutes from './documents';
import manualRoutes from './manuals';
import personnelRoutes from './personnel';
import rankRoutes from './ranks';
import inventoryRoutes from './inventory';
import supplierRoutes from './suppliers';
import notificationRoutes from './notifications';
import workOrderRoutes from './workOrders';
import runningHoursRoutes from './runningHours';
import bomRoutes from './bom';
import fleetRoutes from './fleet';
import qrCodeRoutes from './qrCodes';
import scanRoutes from './scan';
import registrationRoutes from './registration';
import demoRoutes from './demo';
import brandingRoutes from './branding';
import apiKeyRoutes from './apiKeys';
import webhookRoutes from './webhooks';
import deviceRoutes from './devices';
import feedbackRoutes from './feedback';
import { authenticateAdmin } from '../middleware';
import { prisma } from '../config/database';

const router = Router();
const startTime = Date.now();

// Health check — comprehensive
router.get('/health', async (req, res) => {
    const pkg = require('../../package.json');
    const checks: Record<string, any> = {
        status: 'ok',
        version: pkg.version,
        uptime: Math.floor((Date.now() - startTime) / 1000),
        timestamp: new Date().toISOString(),
        memory: {
            used: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
            total: Math.round(process.memoryUsage().heapTotal / 1024 / 1024),
        },
    };

    // Database check
    try {
        const dbStart = Date.now();
        await prisma.$queryRaw`SELECT 1`;
        checks.database = { status: 'ok', latencyMs: Date.now() - dbStart };
    } catch {
        checks.database = { status: 'error' };
        checks.status = 'degraded';
    }

    const statusCode = checks.status === 'ok' ? 200 : 503;
    res.status(statusCode).json(checks);
});

// Readiness probe (for Docker/orchestrator)
router.get('/health/ready', async (req, res) => {
    try {
        await prisma.$queryRaw`SELECT 1`;
        res.json({ status: 'ready' });
    } catch {
        res.status(503).json({ status: 'not ready' });
    }
});

// Liveness probe
router.get('/health/live', (req, res) => {
    res.json({ status: 'alive' });
});

// Internal endpoint for Caddy on-demand TLS domain validation
router.get('/internal/check-domain', checkDomainHandler);

// Public routes (no auth required)
router.use('/register', registrationRoutes);
router.use('/scan', scanRoutes);

// ============================================
// API v1 routes (current version)
// ============================================
const v1 = Router();

v1.use('/auth', authRoutes);
v1.use('/admin', authenticateAdmin, adminRoutes);
v1.use('/admin/analytics', authenticateAdmin, adminAnalyticsRoutes);
v1.use('/admin/god', authenticateAdmin, godDashboardRoutes);
v1.use('/facilities', facilityRoutes);
v1.use('/facility-types', facilityTypeRoutes);
v1.use('/systems', systemRoutes);
v1.use('/parts', partRoutes);
v1.use('/maintenance', maintenanceRoutes);
v1.use('/maintenance-types', maintenanceTypeRoutes);
v1.use('/dashboard', dashboardRoutes);
v1.use('/documents', documentRoutes);
v1.use('/manuals', manualRoutes);
v1.use('/personnel', personnelRoutes);
v1.use('/ranks', rankRoutes);
v1.use('/inventory', inventoryRoutes);
v1.use('/suppliers', supplierRoutes);
v1.use('/notifications', notificationRoutes);
v1.use('/work-orders', workOrderRoutes);
v1.use('/parts', runningHoursRoutes); // Running hours sub-routes under /parts/:partId/running-hours
v1.use('/parts', bomRoutes); // BOM sub-routes under /parts/:partId/bom
v1.use('/fleet', fleetRoutes);
v1.use('/qr', qrCodeRoutes);
v1.use('/branding', brandingRoutes);
v1.use('/api-keys', apiKeyRoutes);
v1.use('/webhooks', webhookRoutes);
v1.use('/devices', deviceRoutes);
v1.use('/feedback', feedbackRoutes);
v1.use('/demo', demoRoutes);

// Mount v1 at /v1 prefix
router.use('/v1', v1);

// Backward compatibility: mount same routes without version prefix
// This will be deprecated in the future
router.use('/', v1);

export default router;
