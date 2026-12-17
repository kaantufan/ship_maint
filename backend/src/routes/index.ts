import { Router } from 'express';
import authRoutes from './auth';
import adminAuthRoutes from './adminAuth';
import adminBootstrapRoutes, { requireAdminBootstrapEnrollment } from './adminBootstrap';
import adminRoutes, { checkDomainHandler } from './admin';
import adminAnalyticsRoutes from './adminAnalytics';
import godDashboardRoutes from './godDashboard';
import impersonationHandoffRoutes from './impersonationHandoff';
import facilityRoutes from './facilities';
import equipmentImportRoutes from './equipmentImport';
import facilityTypeRoutes from './facilityTypes';
import systemRoutes from './systems';
import partRoutes from './parts';
import maintenanceRoutes from './maintenance';
import maintenanceTypeRoutes from './maintenanceTypes';
import maintenancePlanRoutes from './maintenancePlan';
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
import errorReportRoutes from './errorReport';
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
import adminErrorRoutes from './adminErrors';
import adminSystemStatusRoutes from './adminSystemStatus';
import { authenticateAdmin, requireNonRecoveryAdminSession, authenticate, facilityResolver, checkFacilityFeature } from '../middleware';
import { requireRole } from '../middleware/requireRole';
import { requireAdminPermission } from '../middleware/adminAuthorization';
import { UserRole } from '@prisma/client';
import { prisma } from '../config/database';
import { isCoreRequestPlaneReady } from '../services/coreReadiness';
import { getJobQueueHealth } from '../services/jobQueue';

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

const RELEASE_SHA = /^[0-9a-f]{40}$/;

/**
 * Build identity for the operator console: commit SHA and build time only, each
 * null unless well formed. deploy.sh exports NERYTH_RELEASE_SHA (compose passes it
 * to the backend); nothing sets NERYTH_RELEASE_BUILT_AT yet, so it reads null.
 */
export function releaseIdentity(env: NodeJS.ProcessEnv = process.env): { sha: string | null; builtAt: string | null } {
    const sha = env.NERYTH_RELEASE_SHA;
    const builtAt = env.NERYTH_RELEASE_BUILT_AT ? new Date(env.NERYTH_RELEASE_BUILT_AT) : null;
    return {
        sha: sha && RELEASE_SHA.test(sha) ? sha : null,
        builtAt: builtAt && Number.isFinite(builtAt.getTime()) ? builtAt.toISOString() : null,
    };
}

// Operator-only detailed health (release, memory, queue state): the same guards as the other operator
// reads, and security.read like the error summary beside it. Its only caller is the operator landing page.
router.get('/health/detailed', authenticateAdmin, requireNonRecoveryAdminSession, requireAdminBootstrapEnrollment, requireAdminPermission('security.read'), async (req, res) => {
    const pkg = require('../../package.json');
    const checks: Record<string, any> = {
        status: 'ok',
        version: pkg.version,
        release: releaseIdentity(),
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

    // Admin-only on purpose: /health, /health/ready and /health/live ignore the
    // scheduler so a failed queue never fails liveness or restart-loops the API.
    checks.jobQueue = await getJobQueueHealth();
    if (checks.jobQueue.state === 'failed') checks.status = 'degraded';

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

// Frontend error reporting (no auth — must capture errors during auth failures).
// Body size, metadata shape, per-IP and global limits live in ./errorReport.
router.use('/error-report', errorReportRoutes);

// ============================================
// API v1 routes (current version)
// ============================================
const v1 = Router();

// Keep the public admin login URL stable and route it through the dedicated
// password-session flow before the legacy tenant-user auth router.
v1.use('/auth/impersonation', impersonationHandoffRoutes);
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
v1.use('/admin/errors', authenticateAdmin, requireNonRecoveryAdminSession, requireAdminBootstrapEnrollment, adminErrorRoutes);
v1.use('/admin/system-status', authenticateAdmin, requireNonRecoveryAdminSession, requireAdminBootstrapEnrollment, adminSystemStatusRoutes);
v1.use('/admin/analytics', authenticateAdmin, requireNonRecoveryAdminSession, requireAdminBootstrapEnrollment, adminAnalyticsRoutes);
v1.use('/admin/god', authenticateAdmin, requireNonRecoveryAdminSession, requireAdminBootstrapEnrollment, godDashboardRoutes);
v1.use('/admin', authenticateAdmin, requireNonRecoveryAdminSession, requireAdminBootstrapEnrollment, adminRoutes);
v1.use('/facilities', facilityRoutes);
v1.use('/facilities', equipmentImportRoutes); // /facilities/:facilityId/equipment-import|equipment-copy
v1.use('/facility-types', facilityTypeRoutes);
v1.use('/systems', systemRoutes);
v1.use('/parts', partRoutes);
v1.use('/maintenance', maintenanceRoutes);
v1.use('/maintenance-types', maintenanceTypeRoutes);
v1.use('/maintenance-plan', maintenancePlanRoutes);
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
    requireRole(UserRole.VIEWER),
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
// REQUESTER is below these modules' VIEWER floor (and cannot see costs), as in capabilityService.
v1.use('/certificates', authenticate, requireRole(UserRole.VIEWER), facilityResolver, checkFacilityFeature('CERTIFICATES'), certificateRoutes);
v1.use('/surveys', authenticate, requireRole(UserRole.VIEWER), facilityResolver, checkFacilityFeature('SURVEYS'), surveyRoutes);
v1.use('/compliance', authenticate, requireRole(UserRole.VIEWER), facilityResolver, checkFacilityFeature('COMPLIANCE'), complianceRoutes);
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
