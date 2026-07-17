import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

interface RouteEvidence {
    aliases: string[];
    sources: string[];
    middleware: string[];
    reasons: string[];
    occurrences: number;
    publicRoute: boolean;
}

interface RouteInventoryEntry {
    method: string;
    path: string;
    auth: boolean;
    minimumRole: string | null;
    facilityGuard: boolean;
    validated: boolean;
    rateLimited: boolean;
    audited: boolean;
    securityStatus: 'PASS' | 'FAIL' | 'UNKNOWN';
    evidence: RouteEvidence;
}

interface RouteInventory {
    summary: { total: number; pass: number; fail: number; unknown: number };
    routes: RouteInventoryEntry[];
}

interface RouteInventoryModule {
    buildInventory(options: { rootDir: string }): RouteInventory;
}

const repositoryRoot = path.resolve(__dirname, '../../../..');
const requireFromRoot = createRequire(path.join(repositoryRoot, 'package.json'));
const { buildInventory } = requireFromRoot('./scripts/security/route-security-inventory.cjs') as RouteInventoryModule;

function findingSummary(routes: RouteInventoryEntry[]): string {
    const byStatus = routes.reduce<Record<string, number>>((counts, route) => {
        counts[route.securityStatus] = (counts[route.securityStatus] ?? 0) + 1;
        return counts;
    }, {});
    const samples = routes
        .slice(0, 20)
        .map((route) => `${route.securityStatus} ${route.method} ${route.path}: ${route.evidence.reasons.join('; ')}`)
        .join('\n');
    const omitted = routes.length > 20 ? `\n... ${routes.length - 20} additional finding(s)` : '';

    return `G2 RED: ${routes.length} unresolved route finding(s) (${JSON.stringify(byStatus)})\n${samples}${omitted}`;
}

describe('route security inventory gate', () => {
    it('emits a deterministic, complete fail-closed schema', () => {
        const first = buildInventory({ rootDir: repositoryRoot });
        const second = buildInventory({ rootDir: repositoryRoot });

        expect(first).toEqual(second);
        expect(first.routes.length).toBeGreaterThan(0);
        for (const route of first.routes) {
            expect(Object.keys(route)).toEqual([
                'method',
                'path',
                'auth',
                'minimumRole',
                'facilityGuard',
                'validated',
                'rateLimited',
                'audited',
                'securityStatus',
                'evidence',
            ]);
            expect(['PASS', 'FAIL', 'UNKNOWN']).toContain(route.securityStatus);
            expect(route.evidence.sources.length).toBeGreaterThan(0);
        }
    });

    it('merges legacy and v1 aliases and includes direct index.ts API routes', () => {
        const inventory = buildInventory({ rootDir: repositoryRoot });
        const login = inventory.routes.find((route) => route.method === 'POST' && route.path === '/api/auth/login');
        const csrf = inventory.routes.find((route) => route.method === 'GET' && route.path === '/api/csrf-token');
        const signedDownload = inventory.routes.find((route) => route.method === 'GET' && route.path === '/api/files/download');

        expect(login?.evidence.aliases).toEqual(['/api/auth/login', '/api/v1/auth/login']);
        expect(login?.rateLimited).toBe(true);
        expect(csrf?.rateLimited).toBe(true);
        expect(signedDownload?.evidence.sources).toEqual(expect.arrayContaining([
            expect.stringMatching(/^backend\/src\/index\.ts:\d+$/),
        ]));
        expect(inventory.routes.some((route) => route.path.startsWith('/api/v1/'))).toBe(false);
    });

    it('does not pass real routes whose custom access or session guard semantics are unresolved', () => {
        const inventory = buildInventory({ rootDir: repositoryRoot });
        const guardedRoutes = [
            ['GET', '/api/purchase-orders/:id', 'requirePurchaseOrderAccess'],
            ['POST', '/api/work-orders/:id/checklist', 'requireWorkOrderFacilityAccess'],
            ['PATCH', '/api/maintenance/:id/photos/:photoId', 'authorizeMaintenancePhotoWriteMiddleware'],
        ] as const;

        for (const [method, routePath, guard] of guardedRoutes) {
            const route = inventory.routes.find((entry) => entry.method === method && entry.path === routePath);
            expect(route, `${method} ${routePath} must be inventoried`).toBeDefined();
            expect(route?.securityStatus, `${guard} semantics must fail closed`).toBe('UNKNOWN');
            expect(route?.evidence.reasons.join(' ')).toContain(guard);
        }

        const reviewedAdminSession = inventory.routes.find((entry) =>
            entry.method === 'GET' && entry.path === '/api/admin/god/dashboard'
        );
        expect(reviewedAdminSession?.securityStatus).toBe('PASS');
        expect(reviewedAdminSession?.evidence.middleware).toContain('requireNonRecoveryAdminSession');
    });

    it('rejects every FAIL or UNKNOWN route before G2 can pass', () => {
        const inventory = buildInventory({ rootDir: repositoryRoot });
        const findings = inventory.routes.filter((route) => route.securityStatus !== 'PASS');

        expect(findings.length, findingSummary(findings)).toBe(0);
    });
});
