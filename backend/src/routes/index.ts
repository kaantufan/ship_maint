import { Router } from 'express';
import authRoutes from './auth';
import adminAuthRoutes from './adminAuth';
import adminBootstrapRoutes, { requireAdminBootstrapEnrollment } from './adminBootstrap';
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
import searchRoutes from './search';
import documentRoutes from './documents';
import manualRoutes from './manuals';
import personnelRoutes from './personnel';
import tenantAccessRoutes from './tenantAccess';
import rankRoutes from './ranks';
import inventoryRoutes from './inventory';
import supplierRoutes from './suppliers';
import notificationRoutes from './notifications';
import workOrderRoutes from './workOrders';
import workOrderMaterialRoutes from './workOrderMaterials';
import runningHoursRoutes from './runningHours';
import bomRoutes from './bom';
import fleetRoutes, { requireFleetFacility } from './fleet';
import qrCodeRoutes from './qrCodes';
import scanRoutes from './scan';
import registrationRoutes from './registration';
import subscriptionRoutes from './subscription';
import demoRoutes from './demo';
import brandingRoutes from './branding';
import apiKeyRoutes from './apiKeys';
import webhookRoutes from './webhooks';
import deviceRoutes from './devices';
import feedbackRoutes from './feedback';
import checklistRoutes from './checklists';
import slaRoutes from './sla';
import pmThresholdRoutes from './pmThresholds';
import integrationRoutes from './integrations';
import notificationPrefRoutes from './notificationPreferences';
import notificationStreamRoutes from './notificationStream';
import aiRoutes from './ai';
import predictionRoutes from './predictions';
import measurementRoutes from './measurements';
import reportRoutes from './reports';
import externalApiRoutes from './externalApi';
import workOrderCommentRoutes from './workOrderComments';
import certificateRoutes from './certificates';
import surveyRoutes from './surveys';
import complianceRoutes from './compliance';
import purchaseOrderRoutes from './purchaseOrders';
import materialRequestRoutes from './materialRequests';
import procurementInboxRoutes from './procurementInbox';
import procurementReconciliationRoutes from './procurementReconciliation';
import timeEntryRoutes from './timeEntries';
import shiftRoutes from './shifts';
import adminActivityRoutes from './adminActivity';
import adminUsageRoutes from './adminUsage';
import adminAiUsageRoutes from './adminAiUsage';
import supportRoutes from './support';
import mobileRoutes from './mobile';
import adminSupportRoutes from './adminSupport';
import adminProviderIncidentRoutes from './adminProviderIncidents';
import { authenticateAdmin, requireNonRecoveryAdminSession, authenticate, facilityResolver, checkFacilityFeature } from '../middleware';
import { prisma } from '../config/database';
import rateLimit from 'express-rate-limit';
import logger from '../config/logger';
import { isCoreRequestPlaneReady } from '../services/coreReadiness';

const router = Router();
const startTime = Date.now();

// Health check — public, minimal response (recon mitigation: no version/uptime/memory leak).
// Detailed metrics moved to /health/detailed (admin auth required).
// Audit: 12 May 2026 P2-01 — previous response leaked version, uptime, memory.used/total,
// db.latencyMs. Now returns only liveness signal.
router.get('/health', async (req, res) => {
    if (await isCoreRequestPlaneReady()) {
        res.json({ status: 'ok' });
    } else {
        res.status(503).json({ status: 'degraded' });
    }
});

// Admin-only detailed health: full metrics for ops dashboards.
router.get('/health/detailed', authenticateAdmin, async (req, res) => {
    const pkg = require('../../package.json');
    const checks: Record<string, any> = {
        status: 'ok',
        version: pkg.version,
        uptime: Math.floor((Date.now() - startTime) / 1000),
        timestamp: new Date().toISOString(),
        memory: {
            used: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
            total: Math.round(process.memoryUsage().heapTotal / 1024 / 1024)
        }
    };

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
    if (await isCoreRequestPlaneReady()) {
        res.json({ status: 'ready' });
    } else {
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

// Frontend error reporting (no auth — must capture errors during auth failures)
const errorReportLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false});
router.post('/error-report', errorReportLimiter, async (req, res) => {
    try {
        const { type, severity, message, stackTrace, endpoint, metadata } = req.body;
        if (!message || typeof message !== 'string') {
            return res.status(400).json({ success: false, error: 'message is required' });
        }
        await prisma.errorTrackingLog.create({
            data: {
                type: String(type || 'FRONTEND_ERROR').slice(0, 50),
                severity: ['info', 'warning', 'error', 'critical'].includes(severity) ? severity : 'error',
                message: String(message).slice(0, 2000),
                stackTrace: stackTrace ? String(stackTrace).slice(0, 5000) : null,
                endpoint: endpoint ? String(endpoint).slice(0, 255) : null,
                ipAddress: req.ip || null,
                userAgent: req.headers['user-agent']?.slice(0, 500) || null,
                metadata: metadata && typeof metadata === 'object' ? metadata : null}});
        res.json({ success: true });
    } catch (error) {
        logger.error('Failed to log frontend error', { error });
        res.status(500).json({ success: false });
    }
});

// ============================================
// API v1 routes (current version)
// ============================================
const v1 = Router();

// Keep the public admin login URL stable, but route it through the hardened
// password -> passkey/recovery flow before the legacy user-auth router.
v1.use('/auth', adminBootstrapRoutes);
v1.use('/auth', adminAuthRoutes);
v1.use('/auth', authRoutes);
v1.use('/register', registrationRoutes);
v1.use('/subscription', subscriptionRoutes);
// Mount specific admin namespaces before the generic /admin router. Express
// executes mount-level guards on prefix matches, even when the nested router
// has no matching handler; keeping /admin first would therefore run the
// generic bootstrap guard before /admin/god and the other dedicated routers.
v1.use('/admin/activity', authenticateAdmin, requireNonRecoveryAdminSession, requireAdminBootstrapEnrollment, adminActivityRoutes);
v1.use('/admin/usage', authenticateAdmin, requireNonRecoveryAdminSession, requireAdminBootstrapEnrollment, adminUsageRoutes);
v1.use('/admin/ai-usage', authenticateAdmin, requireNonRecoveryAdminSession, requireAdminBootstrapEnrollment, adminAiUsageRoutes);
v1.use('/admin/support', authenticateAdmin, requireNonRecoveryAdminSession, requireAdminBootstrapEnrollment, adminSupportRoutes);
v1.use('/admin/provider-incidents', authenticateAdmin, requireNonRecoveryAdminSession, requireAdminBootstrapEnrollment, adminProviderIncidentRoutes);
v1.use('/admin/analytics', authenticateAdmin, requireNonRecoveryAdminSession, requireAdminBootstrapEnrollment, adminAnalyticsRoutes);
v1.use('/admin/god', authenticateAdmin, requireNonRecoveryAdminSession, requireAdminBootstrapEnrollment, godDashboardRoutes);
v1.use('/admin', authenticateAdmin, requireNonRecoveryAdminSession, requireAdminBootstrapEnrollment, adminRoutes);
v1.use('/facilities', facilityRoutes);
v1.use('/facility-types', facilityTypeRoutes);
v1.use('/systems', systemRoutes);
v1.use('/parts', partRoutes);
v1.use('/maintenance', maintenanceRoutes);
v1.use('/maintenance-types', maintenanceTypeRoutes);
v1.use('/dashboard', dashboardRoutes);
v1.use('/search', searchRoutes); // v7.4 A12 — global record search (command palette)
v1.use('/documents', documentRoutes);
v1.use('/manuals', manualRoutes);
v1.use('/personnel', personnelRoutes);
v1.use('/tenant-access', tenantAccessRoutes);
v1.use('/ranks', rankRoutes);
v1.use('/inventory', inventoryRoutes);
v1.use('/suppliers', supplierRoutes);
v1.use('/notifications', notificationRoutes);
v1.use('/notifications', notificationStreamRoutes);
v1.use('/work-orders', workOrderRoutes);
v1.use('/work-orders', workOrderMaterialRoutes);
v1.use('/work-orders', workOrderCommentRoutes);
v1.use('/time-entries', timeEntryRoutes);
v1.use('/shifts', shiftRoutes);
v1.use('/parts', runningHoursRoutes); // Running hours sub-routes under /parts/:partId/running-hours
v1.use('/parts', bomRoutes); // BOM sub-routes under /parts/:partId/bom
v1.use(
    '/fleet',
    authenticate,
    facilityResolver,
    requireFleetFacility,
    checkFacilityFeature('FLEET'),
    fleetRoutes,
);
v1.use('/qr', qrCodeRoutes);
v1.use('/branding', brandingRoutes);
v1.use('/api-keys', apiKeyRoutes);
v1.use('/webhooks', webhookRoutes);
v1.use('/devices', deviceRoutes);
v1.use('/feedback', feedbackRoutes);
v1.use('/support', supportRoutes);
v1.use('/checklists', checklistRoutes);
v1.use('/sla', slaRoutes);
v1.use('/pm-thresholds', pmThresholdRoutes);
v1.use('/integrations', integrationRoutes);
v1.use('/notification-preferences', notificationPrefRoutes);
v1.use('/ai', aiRoutes);
v1.use('/predictions', predictionRoutes);
v1.use('/measurements', measurementRoutes);
v1.use('/reports', reportRoutes);
v1.use('/demo', demoRoutes);
v1.use('/certificates', authenticate, facilityResolver, checkFacilityFeature('CERTIFICATES'), certificateRoutes);
v1.use('/surveys', authenticate, facilityResolver, checkFacilityFeature('SURVEYS'), surveyRoutes);
v1.use('/compliance', authenticate, facilityResolver, checkFacilityFeature('COMPLIANCE'), complianceRoutes);
v1.use('/purchase-orders', purchaseOrderRoutes);
v1.use('/material-requests', materialRequestRoutes);
v1.use('/procurement-inbox', procurementInboxRoutes);
v1.use('/procurement/reconciliation', procurementReconciliationRoutes);

// External API (API key auth, separate from user auth)
router.use('/external', externalApiRoutes);

// Mount v1 at /v1 prefix
router.use('/v1', v1);

// Native mobile is canonical-version only. Do not expose it through the
// unversioned compatibility mount below.
router.use('/v1/mobile', mobileRoutes);

// Backward compatibility: mount same routes without version prefix
// This will be deprecated in the future
router.use('/', v1);

export default router;
