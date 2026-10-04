import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getBottomNavigationLabel } from '../components/BottomNav';
import { buildPaletteCommands } from '../lib/paletteCommands';
import { DEFAULT_TERMINOLOGY, type Terminology } from '../store/authStore';
import type { Sector } from '../store/facilityStore';
import {
    CAPABILITY_KEYS,
    NAVIGATION_ITEMS,
    type CapabilityMap,
} from './capabilityRegistry';
import {
    AUTHENTICATED_PAGE_IDENTITIES,
    AUTHENTICATED_ROUTE_IDENTITIES,
    REQUIRED_AUTHENTICATED_IDENTITY_IDS,
    buildAuthenticatedBreadcrumbs,
    resolveIdentityLabel,
    resolvePageLabelSource,
    type AuthenticatedPageIdentity,
    type AuthenticatedRouteIdentity,
    type PageLabelSource,
} from './routeLabelRegistry';
import { SIDEBAR_ITEMS } from './sidebarRegistry';

interface PageIdentityFinding {
    code: string;
    location: string;
    message: string;
}

interface PageIdentityChecker {
    collectPageIdentityFindings(): PageIdentityFinding[];
}

interface ParsedRouteContract {
    pattern: string;
    component: string;
    guard: string;
    redirect?: string;
}

const require = createRequire(import.meta.url);
const checker = require('../../../scripts/check-authenticated-page-identity.cjs') as PageIdentityChecker;
const appSource = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
const registrySource = readFileSync(
    resolve(process.cwd(), 'src/config/routeLabelRegistry.ts'),
    'utf8',
);
const englishLocale = JSON.parse(
    readFileSync(resolve(process.cwd(), 'src/i18n/locales/en.json'), 'utf8'),
) as Record<string, unknown>;

const terminology = {
    ...DEFAULT_TERMINOLOGY,
    fleet: 'Fleet label that must stay internal',
    systems: 'Systems',
} satisfies Terminology;

const translate = (key: string) => `localized:${key}`;
const capabilities = Object.fromEntries(
    Object.values(CAPABILITY_KEYS).map((capability) => [capability, true]),
) as CapabilityMap;

const sectors: readonly Sector[] = [
    'DEFAULT',
    'MARITIME',
    'AVIATION',
    'MANUFACTURING',
    'FACILITY_MANAGEMENT',
    'TRANSPORTATION',
    'ENERGY',
    'TELECOMMUNICATIONS',
    'AGRICULTURE',
    'CONSTRUCTION',
    'WATER_WASTEWATER',
];

function authenticatedRouteSlice(
    functionName: 'TenantRoutes' | 'FullRoutes',
    endMarker: string,
): string {
    const functionStart = appSource.indexOf(`function ${functionName}()`);
    const start = appSource.indexOf('<Route index element={<DashboardRoute', functionStart);
    const end = appSource.indexOf(endMarker, start);
    if (functionStart < 0 || start < 0 || end < 0) {
        throw new Error(`Could not parse ${functionName}.`);
    }
    return appSource.slice(start, end);
}

function routeGuard(source: string): string {
    const navigation = source.match(/<RequireNavigation\s+navigationId=["']([^"']+)["']/);
    if (navigation) return `navigation:${navigation[1]}`;
    const feature = source.match(/<RequireFeature\s+feature=["']([^"']+)["']/);
    if (feature) return `feature:${feature[1]}`;
    const wrappers = [
        'DashboardRoute',
        'PersonnelManagerRoute',
        'TenantAccessRoute',
        'AdminRoute',
        'TechnicianRoute',
    ] as const;
    return wrappers.find((wrapper) => source.includes(`<${wrapper}>`)) ?? 'none';
}

function renderedComponent(source: string): string {
    const animated = source.match(/<AnimatedPage><([A-Za-z][A-Za-z0-9]*)\s*\/>/);
    if (animated) return animated[1];
    const direct = source.match(/element=\{<([A-Za-z][A-Za-z0-9]*)(?:\s|\/)/);
    if (direct) return direct[1];
    throw new Error(`Could not parse rendered component from ${source}`);
}

function parsedRedirect(component: string, source: string): string | undefined {
    const direct = source.match(/<Navigate\s+to=["']([^"']+)["']/);
    if (direct) return direct[1];
    if (component === 'LegacyFleetRedirect') return '/assets';
    if (component === 'ScanRedirect') return 'resolved-entity-route';
    return undefined;
}

function parseAuthenticatedRoutes(source: string): ParsedRouteContract[] {
    const tags = [...source.matchAll(/<Route\s+(index\b|path=["'][^"']+["'])[\s\S]*?\/>/g)];
    return tags.map((match) => {
        const tag = match[0];
        const path = tag.match(/path=["']([^"']+)["']/)?.[1];
        const component = renderedComponent(tag);
        return {
            pattern: path ? `/${path}` : '/',
            component,
            guard: routeGuard(tag),
            redirect: parsedRedirect(component, tag),
        };
    });
}

const byPattern = (left: ParsedRouteContract, right: ParsedRouteContract) =>
    left.pattern.localeCompare(right.pattern);

function registryRouteContracts(): Omit<ParsedRouteContract, 'guard'>[] {
    return AUTHENTICATED_ROUTE_IDENTITIES.map(({ identity, route }) => ({
        pattern: route.pattern,
        component: route.renderedComponent ?? identity.ownerComponent,
        redirect: route.redirect?.type === 'path'
            ? route.redirect.to
            : route.redirect?.type === 'resolved-entity-route'
                ? 'resolved-entity-route'
                : undefined,
    })).sort((left, right) => left.pattern.localeCompare(right.pattern));
}

function localeHasKey(key: string): boolean {
    let current: unknown = englishLocale;
    for (const segment of key.split('.')) {
        if (
            typeof current !== 'object'
            || current === null
            || !(segment in current)
        ) return false;
        current = (current as Record<string, unknown>)[segment];
    }
    return typeof current === 'string' && current.trim().length > 0;
}

function i18nKeysFromSource(source: PageLabelSource): string[] {
    if (source.type === 'i18n') return [source.key];
    if (source.type === 'record') return i18nKeysFromSource(source.fallback);
    return [];
}

describe('authenticated route/page identity registry', () => {
    it('covers the 33 audited identities and every owner component exactly once', () => {
        const required = AUTHENTICATED_PAGE_IDENTITIES.filter(
            (identity) => identity.auditScope === 'required',
        );
        expect(required.map((identity) => identity.id)).toEqual(
            expect.arrayContaining([...REQUIRED_AUTHENTICATED_IDENTITY_IDS]),
        );
        expect(required).toHaveLength(33);

        const owners = AUTHENTICATED_PAGE_IDENTITIES.map((identity) => identity.ownerComponent);
        expect(new Set(owners).size).toBe(owners.length);
    });

    it('maps every authenticated route pattern exactly once', () => {
        const patterns = AUTHENTICATED_ROUTE_IDENTITIES.map(({ route }) => route.pattern);
        expect(new Set(patterns).size).toBe(patterns.length);
    });

    it('maps every canonical navigation id to exactly one presentation identity', () => {
        for (const item of NAVIGATION_ITEMS) {
            expect(
                AUTHENTICATED_PAGE_IDENTITIES.filter(
                    (identity: AuthenticatedPageIdentity) =>
                        identity.navigationItemId === item.id,
                ),
                item.id,
            ).toHaveLength(1);
        }
        expect(
            AUTHENTICATED_PAGE_IDENTITIES.filter(
                (identity: AuthenticatedPageIdentity) => identity.navigationItemId,
            ),
        ).toHaveLength(NAVIGATION_ITEMS.length);
    });

    it('uses non-empty base-locale keys for every registry i18n label source', () => {
        const keys = AUTHENTICATED_PAGE_IDENTITIES.flatMap((identity) => [
            ...i18nKeysFromSource(identity.labels.navigation),
            ...i18nKeysFromSource(identity.labels.heading),
            ...i18nKeysFromSource(identity.labels.breadcrumb),
        ...identity.routes.flatMap((route: AuthenticatedRouteIdentity) => (
                route.breadcrumbLabel
                    ? i18nKeysFromSource(route.breadcrumbLabel)
                    : []
            )),
        ]);
        const missing = [...new Set(keys)].filter((key) => !localeHasKey(key));

        expect(missing).toEqual([]);
    });

    it('keeps TenantRoutes and FullRoutes in route/component/redirect/guard parity', () => {
        const tenant = parseAuthenticatedRoutes(authenticatedRouteSlice(
            'TenantRoutes',
            '{/* On tenant host',
        )).sort(byPattern);
        const full = parseAuthenticatedRoutes(authenticatedRouteSlice(
            'FullRoutes',
            '<Route path="/admin/login"',
        )).sort(byPattern);

        expect(tenant).toEqual(full);
        expect(tenant.map(({ guard: _guard, ...route }) => route)).toEqual(
            registryRouteContracts(),
        );
    });

    it('classifies all explicit redirects without turning identity into authorization', () => {
        const redirects = AUTHENTICATED_ROUTE_IDENTITIES
            .filter(({ route }) => route.kind === 'redirect')
            .map(({ route }): [string, AuthenticatedRouteIdentity['redirect']] => [
                route.pattern,
                route.redirect,
            ])
            .sort((left, right) => left[0].localeCompare(right[0]));

        expect(redirects).toEqual([
            ['/fleet', { type: 'path', to: '/assets' }],
            ['/purchase-orders/create', { type: 'path', to: '/purchase-orders/new' }],
            ['/scan/:entityType/:entityId', { type: 'resolved-entity-route' }],
            ['/settings/subscription/manage', { type: 'path', to: '/settings/subscription/unavailable' }],
            ['/sla', { type: 'path', to: '/slas' }],
        ]);
        expect(appSource).toMatch(
            /function LegacyFleetRedirect\(\)[\s\S]*pathname:\s*['"]\/assets['"]/,
        );
        expect(registrySource).not.toMatch(/\b(?:capability|minimumRole|requiresTenantAdmin):/);
    });
});

describe('cross-surface page labels', () => {
    it.each(sectors)('%s keeps systems, work orders and maintenance aligned', (sector) => {
        const sectorTerminology: Terminology = {
            ...terminology,
            systems: `${sector} systems`,
            fleet: `${sector} fleet`,
            workOrders: `${sector} work orders`,
            maintenance: `${sector} maintenance`,
        };
        const cases = [
            {
                identityId: 'systems' as const,
                navigationId: 'fleet',
                path: '/assets',
                expected: sectorTerminology.systems,
            },
            {
                identityId: 'work-orders' as const,
                navigationId: 'work-orders',
                path: '/work-orders',
                expected: sectorTerminology.workOrders,
            },
            {
                identityId: 'maintenance' as const,
                navigationId: 'maintenance',
                path: '/maintenance',
                expected: sectorTerminology.maintenance,
            },
        ];
        const palette = buildPaletteCommands(
            sectorTerminology,
            translate,
            sector,
            capabilities,
            'facility-1',
        );

        for (const item of cases) {
            const sidebar = SIDEBAR_ITEMS.find(
                (candidate) => candidate.id === item.navigationId,
            );
            const desktopLabel = sidebar
                ? resolvePageLabelSource(sidebar.labelSource, sectorTerminology, translate)
                : undefined;
            const mobileLabel = getBottomNavigationLabel(
                item.navigationId,
                sectorTerminology,
                translate,
            );
            const paletteLabel = palette.find(
                (command) => command.path === item.path,
            )?.label;
            const breadcrumbs = buildAuthenticatedBreadcrumbs(
                item.path,
                sectorTerminology,
                translate,
            );
            const breadcrumbLabel = breadcrumbs[breadcrumbs.length - 1]?.label;
            const headingLabel = resolveIdentityLabel(
                item.identityId,
                'heading',
                sectorTerminology,
                translate,
            );

            expect(
                [desktopLabel, mobileLabel, paletteLabel, breadcrumbLabel, headingLabel],
                `${sector} ${item.path}`,
            ).toEqual(Array.from({ length: 5 }, () => item.expected));
        }

        expect(palette.find((command) => command.path === '/assets')?.label)
            .not.toBe(sectorTerminology.fleet);
    });

    it('fails closed to a localized safe label for unknown authenticated URLs', () => {
        const rawSegment = '4551b6a4-246d-4e5a-b634-e7d860b47e88';
        const crumbs = buildAuthenticatedBreadcrumbs(
            `/unknown/${rawSegment}`,
            terminology,
            translate,
        );

        expect(crumbs[crumbs.length - 1]?.label).toBe('localized:common.details');
        expect(crumbs.map((crumb) => crumb.label)).not.toContain(rawSegment);
        expect(crumbs[crumbs.length - 1]?.path).toBeUndefined();
    });

    it('keeps the production static identity gate green without defect allowlists', () => {
        const findings = checker.collectPageIdentityFindings();
        expect(
            findings,
            findings.map((item) => `${item.code} ${item.location} ${item.message}`).join('\n'),
        ).toEqual([]);
    });
});
