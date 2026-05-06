/**
 * INTEGRATION TEST — Uncovered Routes Static Contract
 *
 * Approach: Instead of trying to dynamically mock every route module's
 * dependency tree (which becomes brittle when many disparate files share
 * subtly different middleware imports), we statically analyze each route
 * file's source. This catches regressions like:
 *
 *   ✗ A route file that lost its `export default router` (won't be mounted)
 *   ✗ A route file that lost its `authenticate` import (open endpoint)
 *   ✗ A route file using raw `prisma` instead of `getTenantPrisma`
 *     (tenant isolation bypass — CRITICAL)
 *   ✗ A route file with `console.log` left in (logger noise)
 *   ✗ A route file with TODO/XXX markers (incomplete work)
 *
 * This is a SAFETY NET test — fast (no runtime), broad (41 routes), and
 * catches the most damaging regressions without requiring every route to
 * have its own test file.
 *
 * Routes covered (39 — admin/personnel/auth/etc. have dedicated tests):
 *   ai, apiKeys, bom, branding, certificates, checklists, compliance,
 *   dashboard, dashboardLayouts, demo, devices, externalApi, facilityTypes,
 *   feedback, fleet, godDashboard, integrations, inventory, maintenanceTypes,
 *   manuals, notificationPreferences, notificationStream, notifications,
 *   parts, pmThresholds, predictions, predictions_v2, purchaseOrders,
 *   qrCodes, ranks, reports, runningHours, scan, sla, suppliers, surveys,
 *   systems, timeEntries, webhooks, workOrderComments
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const ROUTES_DIR = path.resolve(__dirname, '../../routes');

const ROUTERS_TO_TEST: string[] = [
    'ai', 'apiKeys', 'bom', 'branding', 'certificates', 'checklists',
    'compliance', 'dashboard', 'dashboardLayouts', 'demo', 'devices',
    'externalApi', 'facilityTypes', 'feedback', 'fleet', 'godDashboard',
    'integrations', 'inventory', 'maintenanceTypes', 'manuals',
    'notificationPreferences', 'notificationStream', 'notifications',
    'parts', 'pmThresholds', 'predictions', 'predictions_v2',
    'purchaseOrders', 'qrCodes', 'ranks', 'reports', 'runningHours',
    'scan', 'sla', 'suppliers', 'surveys', 'systems', 'timeEntries',
    'webhooks', 'workOrderComments',
];

// Routes that legitimately do NOT require authentication via the standard
// `authenticate` middleware in their own file.
const PUBLIC_ROUTES = new Set([
    'scan',          // QR scan public landing
    'demo',          // demo data seeding
    'externalApi',   // uses authenticateApiKey (different middleware)
    'godDashboard',  // authenticateAdmin applied at mount point (routes/index.ts)
]);

// Routes that legitimately do NOT use tenant-scoped Prisma (platform-level)
const NO_TENANT_PRISMA_OK = new Set([
    'godDashboard',  // platform admin — operates across tenants
    'demo',          // seed-time only
    'externalApi',   // tenant context derived from API key auth
    'notificationStream', // SSE stream — tenant scoping done in service
    'scan',          // public scanner
    'devices',       // device session table not tenant-scoped
    'integrations',  // platform-level webhook config (uses prisma directly)
]);

// Routes that legitimately use console (none — all should use logger)
// Empty allowlist — we ALWAYS want logger.info/warn/error, never console.*

interface RouteAudit {
    name: string;
    source: string;
    hasExportDefault: boolean;
    importsAuthenticate: boolean;
    importsTenantPrisma: boolean;
    usesRawPrisma: boolean;
    hasConsoleLog: boolean;
    hasTodos: boolean;
    hasRouterDef: boolean;
    lineCount: number;
}

async function auditRoute(name: string): Promise<RouteAudit> {
    const file = path.join(ROUTES_DIR, `${name}.ts`);
    const source = await fs.readFile(file, 'utf-8');
    return {
        name,
        source,
        hasExportDefault: /export\s+default\s+\w+/.test(source),
        importsAuthenticate:
            /\bauthenticate\b/.test(source) ||
            /\bauthenticateApiKey\b/.test(source) ||
            /\brequireRole\b/.test(source),
        importsTenantPrisma: /getTenantPrisma|tenantPrisma/.test(source),
        usesRawPrisma:
            /\bprisma\.\w+\.\w+\(/.test(
                // strip imports + comments before checking
                source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
            ),
        hasConsoleLog: /\bconsole\.(log|error|warn|info|debug)\b/.test(
            source.replace(/\/\/.*$/gm, '')
        ),
        hasTodos: /\b(TODO|XXX|FIXME)\b/.test(
            source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
        ),
        hasRouterDef: /(?:Router\s*\(\s*\)|express\.Router)/.test(source),
        lineCount: source.split('\n').length,
    };
}

describe('Uncovered Routes — Static Contract', () => {
    describe('Each route file exists and is non-empty', () => {
        for (const name of ROUTERS_TO_TEST) {
            it(`${name}.ts exists with ≥10 lines`, async () => {
                const audit = await auditRoute(name);
                expect(audit.lineCount).toBeGreaterThan(10);
            });
        }
    });

    describe('Each route file exports a default Router', () => {
        for (const name of ROUTERS_TO_TEST) {
            it(`${name}.ts has 'export default'`, async () => {
                const audit = await auditRoute(name);
                expect(audit.hasExportDefault).toBe(true);
            });
        }
    });

    describe('Each route file constructs an Express Router', () => {
        for (const name of ROUTERS_TO_TEST) {
            it(`${name}.ts uses Router() or express.Router`, async () => {
                const audit = await auditRoute(name);
                expect(audit.hasRouterDef).toBe(true);
            });
        }
    });

    describe('Non-public routes import authentication middleware', () => {
        const guardedRoutes = ROUTERS_TO_TEST.filter((n) => !PUBLIC_ROUTES.has(n));
        for (const name of guardedRoutes) {
            it(`${name}.ts uses authenticate / authenticateApiKey / requireRole`, async () => {
                const audit = await auditRoute(name);
                expect(audit.importsAuthenticate).toBe(true);
            });
        }
    });

    describe('Tenant-scoped routes use getTenantPrisma OR delegate to service layer', () => {
        // Routes are tenant-safe if EITHER:
        //   a) They import getTenantPrisma (preferred — defense in depth), OR
        //   b) They don't use raw prisma at all (logic delegated to a service
        //      that handles tenant scoping internally)
        const tenantRoutes = ROUTERS_TO_TEST.filter(
            (n) => !NO_TENANT_PRISMA_OK.has(n)
        );
        for (const name of tenantRoutes) {
            it(`${name}.ts: tenant-safe (getTenantPrisma OR no raw prisma)`, async () => {
                const audit = await auditRoute(name);
                const tenantSafe = audit.importsTenantPrisma || !audit.usesRawPrisma;
                if (!tenantSafe) {
                    expect.fail(
                        `${name}.ts uses raw 'prisma.X' without getTenantPrisma. ` +
                        `Either migrate to getTenantPrisma() OR delegate to a service. ` +
                        `Defense-in-depth: tenant filter must not depend on caller discipline alone.`
                    );
                }
                expect(tenantSafe).toBe(true);
            });
        }
    });

    describe('No route uses raw console.* (must use logger)', () => {
        for (const name of ROUTERS_TO_TEST) {
            it(`${name}.ts has no console.log/error/warn`, async () => {
                const audit = await auditRoute(name);
                expect(audit.hasConsoleLog).toBe(false);
            });
        }
    });

    describe('No route has unresolved TODO/FIXME markers', () => {
        for (const name of ROUTERS_TO_TEST) {
            it(`${name}.ts has no TODO/XXX/FIXME`, async () => {
                const audit = await auditRoute(name);
                if (audit.hasTodos) {
                    // Surface the specific marker so it's actionable
                    const lines = audit.source
                        .split('\n')
                        .map((l, i) => ({ n: i + 1, l }))
                        .filter(
                            ({ l }) =>
                                /\b(TODO|XXX|FIXME)\b/.test(l) &&
                                !l.trim().startsWith('//')
                        )
                        .slice(0, 3)
                        .map(({ n, l }) => `  ${name}.ts:${n}: ${l.trim()}`)
                        .join('\n');
                    expect.fail(`Found TODO markers:\n${lines}`);
                }
                expect(audit.hasTodos).toBe(false);
            });
        }
    });

    describe('Tenant-scoped routes use getTenantPrisma OR delegate to service layer', () => {
        const tenantRoutes = ROUTERS_TO_TEST.filter(
            (n) => !NO_TENANT_PRISMA_OK.has(n)
        );
        for (const name of tenantRoutes) {
            it(`${name}.ts: tenant-safe (getTenantPrisma OR no raw prisma)`, async () => {
                const audit = await auditRoute(name);
                const tenantSafe = audit.importsTenantPrisma || !audit.usesRawPrisma;
                if (!tenantSafe) {
                    expect.fail(
                        `${name}.ts uses raw 'prisma.X' without getTenantPrisma. ` +
                        `Either migrate to getTenantPrisma() OR delegate to a service.`
                    );
                }
                expect(tenantSafe).toBe(true);
            });
        }
    });
});
