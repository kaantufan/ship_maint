import type { Terminology } from '../store/authStore';
import type { NavigationItemId } from './capabilityRegistry';

export const REQUIRED_AUTHENTICATED_IDENTITY_IDS = [
    'dashboard',
    'facilities',
    'facility-detail',
    'maintenance',
    'personnel',
    'access-management',
    'account',
    'inventory',
    'suppliers',
    'settings',
    'manuals',
    'work-orders',
    'work-order-detail',
    'certificates',
    'certificate-detail',
    'certificate-editor',
    'systems',
    'my-facilities',
    'facility-setup',
    'devices',
    'reports',
    'surveys',
    'survey-detail',
    'survey-editor',
    'compliance',
    'compliance-detail',
    'purchase-orders',
    'purchase-order-detail',
    'purchase-order-create',
    'material-requests',
    'material-request-detail',
    'slas',
    'checklists',
] as const;

export const SUPPLEMENTAL_AUTHENTICATED_IDENTITY_IDS = [
    'support',
    'scan-redirect',
    'shift-handover',
    'subscription',
    'running-hours-entry',
] as const;

export type RequiredAuthenticatedIdentityId =
    typeof REQUIRED_AUTHENTICATED_IDENTITY_IDS[number];
export type AuthenticatedIdentityId =
    | RequiredAuthenticatedIdentityId
    | typeof SUPPLEMENTAL_AUTHENTICATED_IDENTITY_IDS[number];

export type SemanticPrimaryActionId =
    | 'create-workorder'
    | 'create-facility'
    | 'create-maintenance';

export type PageIdentityKind =
    | 'collection'
    | 'detail'
    | 'create'
    | 'edit'
    | 'redirect';

export type AuthenticatedPageComponent =
    | 'Dashboard'
    | 'Facilities'
    | 'FacilityDetail'
    | 'RunningHoursEntry'
    | 'Maintenance'
    | 'Personnel'
    | 'AccessManagement'
    | 'MyAccount'
    | 'Inventory'
    | 'Suppliers'
    | 'SettingsPage'
    | 'Subscription'
    | 'SubscriptionManage'
    | 'Manuals'
    | 'WorkOrders'
    | 'WorkOrderDetail'
    | 'ShiftHandover'
    | 'Certificates'
    | 'CertificateDetail'
    | 'CertificateCreate'
    | 'FleetDashboard'
    | 'MyFacilities'
    | 'FacilitySetup'
    | 'DeviceManagement'
    | 'Reports'
    | 'Surveys'
    | 'SurveyDetail'
    | 'SurveyCreate'
    | 'Compliance'
    | 'ComplianceDetail'
    | 'PurchaseOrders'
    | 'PurchaseOrderDetail'
    | 'PurchaseOrderCreate'
    | 'MaterialRequests'
    | 'MaterialRequestDetail'
    | 'SLAs'
    | 'Checklists'
    | 'Support'
    | 'ScanRedirect';

export type RouteRenderedComponent =
    | AuthenticatedPageComponent
    | 'LegacyFleetRedirect'
    | 'Navigate';

export interface TerminologyLabelSource {
    type: 'term';
    key: keyof Terminology;
}

export interface I18nLabelSource {
    type: 'i18n';
    key: string;
    fallback: string;
}

export interface RecordLabelSource {
    type: 'record';
    fallback: StaticPageLabelSource;
}

export interface RedirectLabelSource {
    type: 'redirect';
    targetIdentityId: AuthenticatedIdentityId;
}

export type StaticPageLabelSource =
    | TerminologyLabelSource
    | I18nLabelSource;

export type PageLabelSource =
    | StaticPageLabelSource
    | RecordLabelSource
    | RedirectLabelSource;

interface PageIdentityLabels {
    navigation: StaticPageLabelSource;
    heading: PageLabelSource;
    breadcrumb: PageLabelSource;
}

export interface AuthenticatedRouteIdentity {
    pattern: `/${string}` | '/';
    kind: PageIdentityKind;
    renderedComponent?: RouteRenderedComponent;
    aliasOf?: `/${string}` | '/';
    redirect?:
        | { type: 'path'; to: `/${string}` }
        | { type: 'resolved-entity-route' };
    breadcrumbLabel?: PageLabelSource;
}

export interface AuthenticatedPageIdentity {
    id: AuthenticatedIdentityId;
    auditScope: 'required' | 'supplemental' | 'redirect';
    ownerComponent: AuthenticatedPageComponent;
    primaryPath: `/${string}` | '/';
    routes: readonly AuthenticatedRouteIdentity[];
    navigationItemId?: NavigationItemId;
    labels: PageIdentityLabels;
    parentId?: AuthenticatedIdentityId;
    semanticPrimaryActionIds: readonly SemanticPrimaryActionId[];
}

const term = (key: keyof Terminology): TerminologyLabelSource => ({
    type: 'term',
    key,
});

const i18n = (key: string): I18nLabelSource => ({
    type: 'i18n',
    key,
    fallback: '',
});

const record = (fallback: StaticPageLabelSource): RecordLabelSource => ({
    type: 'record',
    fallback,
});

const redirect = (targetIdentityId: AuthenticatedIdentityId): RedirectLabelSource => ({
    type: 'redirect',
    targetIdentityId,
});

const sharedLabels = (source: StaticPageLabelSource): PageIdentityLabels => ({
    navigation: source,
    heading: source,
    breadcrumb: source,
});

const detailLabels = (navigation: StaticPageLabelSource): PageIdentityLabels => ({
    navigation,
    heading: record(i18n('common.details')),
    breadcrumb: record(i18n('common.details')),
});

/**
 * Presentation identity only. Authorization remains exclusively in
 * capabilityRegistry and the App route guards; this registry deliberately
 * contains no capability, role, feature, or facility-access decision.
 */
export const AUTHENTICATED_PAGE_IDENTITIES = [
    {
        id: 'dashboard',
        auditScope: 'required',
        ownerComponent: 'Dashboard',
        primaryPath: '/',
        routes: [
            { pattern: '/', kind: 'collection' },
            { pattern: '/dashboard', kind: 'collection', aliasOf: '/' },
        ],
        navigationItemId: 'dashboard',
        labels: sharedLabels(term('dashboard')),
        semanticPrimaryActionIds: ['create-workorder'],
    },
    {
        id: 'facilities',
        auditScope: 'required',
        ownerComponent: 'Facilities',
        primaryPath: '/facilities',
        routes: [{ pattern: '/facilities', kind: 'collection' }],
        navigationItemId: 'facilities',
        labels: sharedLabels(term('facilities')),
        semanticPrimaryActionIds: ['create-facility'],
    },
    {
        id: 'facility-detail',
        auditScope: 'required',
        ownerComponent: 'FacilityDetail',
        primaryPath: '/facilities/:id',
        routes: [{ pattern: '/facilities/:id', kind: 'detail' }],
        labels: detailLabels(term('facilities')),
        parentId: 'facilities',
        semanticPrimaryActionIds: [],
    },
    {
        id: 'running-hours-entry',
        auditScope: 'supplemental',
        ownerComponent: 'RunningHoursEntry',
        primaryPath: '/facilities/:id/running-hours',
        routes: [{ pattern: '/facilities/:id/running-hours', kind: 'edit' }],
        labels: sharedLabels(i18n('runningHours.bulkTitle')),
        parentId: 'facility-detail',
        semanticPrimaryActionIds: [],
    },
    {
        id: 'maintenance',
        auditScope: 'required',
        ownerComponent: 'Maintenance',
        primaryPath: '/maintenance',
        routes: [{ pattern: '/maintenance', kind: 'collection' }],
        navigationItemId: 'maintenance',
        labels: sharedLabels(term('maintenance')),
        semanticPrimaryActionIds: ['create-maintenance'],
    },
    {
        id: 'personnel',
        auditScope: 'required',
        ownerComponent: 'Personnel',
        primaryPath: '/personnel',
        routes: [{ pattern: '/personnel', kind: 'collection' }],
        navigationItemId: 'personnel',
        labels: sharedLabels(term('personnel')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'access-management',
        auditScope: 'required',
        ownerComponent: 'AccessManagement',
        primaryPath: '/access-management',
        routes: [{ pattern: '/access-management', kind: 'collection' }],
        navigationItemId: 'access-management',
        labels: sharedLabels(i18n('accessManagement.title')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'account',
        auditScope: 'required',
        ownerComponent: 'MyAccount',
        primaryPath: '/account',
        routes: [{ pattern: '/account', kind: 'detail' }],
        labels: sharedLabels(term('myAccount')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'inventory',
        auditScope: 'required',
        ownerComponent: 'Inventory',
        primaryPath: '/inventory',
        routes: [{ pattern: '/inventory', kind: 'collection' }],
        navigationItemId: 'inventory',
        labels: sharedLabels(term('inventory')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'suppliers',
        auditScope: 'required',
        ownerComponent: 'Suppliers',
        primaryPath: '/suppliers',
        routes: [{ pattern: '/suppliers', kind: 'collection' }],
        navigationItemId: 'suppliers',
        labels: sharedLabels(term('suppliers')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'settings',
        auditScope: 'required',
        ownerComponent: 'SettingsPage',
        primaryPath: '/settings',
        routes: [{ pattern: '/settings', kind: 'collection' }],
        navigationItemId: 'settings',
        labels: sharedLabels(term('settings')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'subscription',
        auditScope: 'supplemental',
        ownerComponent: 'Subscription',
        primaryPath: '/settings/subscription',
        routes: [
            { pattern: '/settings/subscription', kind: 'detail' },
            {
                pattern: '/settings/subscription/manage',
                kind: 'redirect',
                renderedComponent: 'Navigate',
                aliasOf: '/settings/subscription/unavailable',
                redirect: { type: 'path', to: '/settings/subscription/unavailable' },
                breadcrumbLabel: redirect('subscription'),
            },
            {
                pattern: '/settings/subscription/unavailable',
                kind: 'detail',
                renderedComponent: 'SubscriptionManage',
                breadcrumbLabel: i18n('subscription.manage.title'),
            },
        ],
        labels: sharedLabels(i18n('nav.subscription')),
        parentId: 'settings',
        semanticPrimaryActionIds: [],
    },
    {
        id: 'manuals',
        auditScope: 'required',
        ownerComponent: 'Manuals',
        primaryPath: '/manuals',
        routes: [{ pattern: '/manuals', kind: 'collection' }],
        navigationItemId: 'manuals',
        labels: sharedLabels(term('manuals')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'work-orders',
        auditScope: 'required',
        ownerComponent: 'WorkOrders',
        primaryPath: '/work-orders',
        routes: [{ pattern: '/work-orders', kind: 'collection' }],
        navigationItemId: 'work-orders',
        labels: sharedLabels(term('workOrders')),
        semanticPrimaryActionIds: ['create-workorder'],
    },
    {
        id: 'work-order-detail',
        auditScope: 'required',
        ownerComponent: 'WorkOrderDetail',
        primaryPath: '/work-orders/:id',
        routes: [{ pattern: '/work-orders/:id', kind: 'detail' }],
        labels: detailLabels(term('workOrders')),
        parentId: 'work-orders',
        semanticPrimaryActionIds: [],
    },
    {
        id: 'shift-handover',
        auditScope: 'supplemental',
        ownerComponent: 'ShiftHandover',
        primaryPath: '/shift-handover',
        routes: [{ pattern: '/shift-handover', kind: 'collection' }],
        labels: sharedLabels(i18n('shiftHandover.title')),
        parentId: 'work-orders',
        semanticPrimaryActionIds: [],
    },
    {
        id: 'certificates',
        auditScope: 'required',
        ownerComponent: 'Certificates',
        primaryPath: '/certificates',
        routes: [{ pattern: '/certificates', kind: 'collection' }],
        navigationItemId: 'certificates',
        labels: sharedLabels(term('certificates')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'certificate-detail',
        auditScope: 'required',
        ownerComponent: 'CertificateDetail',
        primaryPath: '/certificates/:id',
        routes: [{ pattern: '/certificates/:id', kind: 'detail' }],
        labels: detailLabels(term('certificates')),
        parentId: 'certificates',
        semanticPrimaryActionIds: [],
    },
    {
        id: 'certificate-editor',
        auditScope: 'required',
        ownerComponent: 'CertificateCreate',
        primaryPath: '/certificates/new',
        routes: [
            {
                pattern: '/certificates/new',
                kind: 'create',
                breadcrumbLabel: i18n('certificates.create'),
            },
            {
                pattern: '/certificates/:id/edit',
                kind: 'edit',
                breadcrumbLabel: i18n('certificates.edit'),
            },
        ],
        labels: {
            navigation: term('certificates'),
            heading: i18n('certificates.create'),
            breadcrumb: i18n('certificates.create'),
        },
        parentId: 'certificates',
        semanticPrimaryActionIds: [],
    },
    {
        id: 'systems',
        auditScope: 'required',
        ownerComponent: 'FleetDashboard',
        primaryPath: '/assets',
        routes: [
            { pattern: '/assets', kind: 'collection' },
            {
                pattern: '/fleet',
                kind: 'redirect',
                renderedComponent: 'LegacyFleetRedirect',
                aliasOf: '/assets',
                redirect: { type: 'path', to: '/assets' },
                breadcrumbLabel: redirect('systems'),
            },
        ],
        navigationItemId: 'fleet',
        labels: sharedLabels(term('systems')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'my-facilities',
        auditScope: 'required',
        ownerComponent: 'MyFacilities',
        primaryPath: '/my-facilities',
        routes: [{ pattern: '/my-facilities', kind: 'collection' }],
        labels: sharedLabels(i18n('welcome.actions.myFacilities')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'facility-setup',
        auditScope: 'required',
        ownerComponent: 'FacilitySetup',
        primaryPath: '/facility-setup',
        routes: [{ pattern: '/facility-setup', kind: 'create' }],
        labels: sharedLabels(i18n('facilitySetup.title')),
        semanticPrimaryActionIds: ['create-facility'],
    },
    {
        id: 'devices',
        auditScope: 'required',
        ownerComponent: 'DeviceManagement',
        primaryPath: '/devices',
        routes: [{ pattern: '/devices', kind: 'collection' }],
        labels: sharedLabels(i18n('devices.title')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'reports',
        auditScope: 'required',
        ownerComponent: 'Reports',
        primaryPath: '/reports',
        routes: [{ pattern: '/reports', kind: 'collection' }],
        navigationItemId: 'reports',
        labels: sharedLabels(i18n('reports.title')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'surveys',
        auditScope: 'required',
        ownerComponent: 'Surveys',
        primaryPath: '/surveys',
        routes: [{ pattern: '/surveys', kind: 'collection' }],
        navigationItemId: 'surveys',
        labels: sharedLabels(i18n('surveys.title')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'survey-detail',
        auditScope: 'required',
        ownerComponent: 'SurveyDetail',
        primaryPath: '/surveys/:id',
        routes: [{ pattern: '/surveys/:id', kind: 'detail' }],
        labels: detailLabels(i18n('surveys.title')),
        parentId: 'surveys',
        semanticPrimaryActionIds: [],
    },
    {
        id: 'survey-editor',
        auditScope: 'required',
        ownerComponent: 'SurveyCreate',
        primaryPath: '/surveys/new',
        routes: [
            {
                pattern: '/surveys/new',
                kind: 'create',
                breadcrumbLabel: i18n('common.new'),
            },
            {
                pattern: '/surveys/:id/edit',
                kind: 'edit',
                breadcrumbLabel: i18n('common.edit'),
            },
        ],
        labels: {
            navigation: i18n('surveys.title'),
            heading: i18n('common.new'),
            breadcrumb: i18n('common.new'),
        },
        parentId: 'surveys',
        semanticPrimaryActionIds: [],
    },
    {
        id: 'compliance',
        auditScope: 'required',
        ownerComponent: 'Compliance',
        primaryPath: '/compliance',
        routes: [{ pattern: '/compliance', kind: 'collection' }],
        navigationItemId: 'compliance',
        labels: sharedLabels(i18n('compliance.title')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'compliance-detail',
        auditScope: 'required',
        ownerComponent: 'ComplianceDetail',
        primaryPath: '/compliance/:id',
        routes: [{ pattern: '/compliance/:id', kind: 'detail' }],
        labels: detailLabels(i18n('compliance.title')),
        parentId: 'compliance',
        semanticPrimaryActionIds: [],
    },
    {
        id: 'purchase-orders',
        auditScope: 'required',
        ownerComponent: 'PurchaseOrders',
        primaryPath: '/purchase-orders',
        routes: [{ pattern: '/purchase-orders', kind: 'collection' }],
        navigationItemId: 'purchase-orders',
        labels: sharedLabels(i18n('purchaseOrders.title')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'purchase-order-detail',
        auditScope: 'required',
        ownerComponent: 'PurchaseOrderDetail',
        primaryPath: '/purchase-orders/:id',
        routes: [{ pattern: '/purchase-orders/:id', kind: 'detail' }],
        labels: detailLabels(i18n('purchaseOrders.title')),
        parentId: 'purchase-orders',
        semanticPrimaryActionIds: [],
    },
    {
        id: 'purchase-order-create',
        auditScope: 'required',
        ownerComponent: 'PurchaseOrderCreate',
        primaryPath: '/purchase-orders/new',
        routes: [
            {
                pattern: '/purchase-orders/new',
                kind: 'create',
                breadcrumbLabel: i18n('purchaseOrders.create.title'),
            },
            {
                pattern: '/purchase-orders/create',
                kind: 'redirect',
                renderedComponent: 'Navigate',
                aliasOf: '/purchase-orders/new',
                redirect: { type: 'path', to: '/purchase-orders/new' },
                breadcrumbLabel: redirect('purchase-order-create'),
            },
        ],
        labels: {
            navigation: i18n('purchaseOrders.title'),
            heading: i18n('purchaseOrders.create.title'),
            breadcrumb: i18n('purchaseOrders.create.title'),
        },
        parentId: 'purchase-orders',
        semanticPrimaryActionIds: [],
    },
    {
        id: 'material-requests',
        auditScope: 'required',
        ownerComponent: 'MaterialRequests',
        primaryPath: '/material-requests',
        routes: [{ pattern: '/material-requests', kind: 'collection' }],
        navigationItemId: 'material-requests',
        labels: sharedLabels(i18n('purchaseOrders.materialRequests')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'material-request-detail',
        auditScope: 'required',
        ownerComponent: 'MaterialRequestDetail',
        primaryPath: '/material-requests/:id',
        routes: [{ pattern: '/material-requests/:id', kind: 'detail' }],
        labels: detailLabels(i18n('purchaseOrders.materialRequests')),
        parentId: 'material-requests',
        semanticPrimaryActionIds: [],
    },
    {
        id: 'slas',
        auditScope: 'required',
        ownerComponent: 'SLAs',
        primaryPath: '/slas',
        routes: [
            { pattern: '/slas', kind: 'collection' },
            {
                pattern: '/sla',
                kind: 'redirect',
                renderedComponent: 'Navigate',
                aliasOf: '/slas',
                redirect: { type: 'path', to: '/slas' },
                breadcrumbLabel: redirect('slas'),
            },
        ],
        navigationItemId: 'sla',
        labels: sharedLabels(i18n('sla.title')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'checklists',
        auditScope: 'required',
        ownerComponent: 'Checklists',
        primaryPath: '/checklists',
        routes: [{ pattern: '/checklists', kind: 'collection' }],
        navigationItemId: 'checklists',
        labels: sharedLabels(i18n('checklists.title')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'support',
        auditScope: 'supplemental',
        ownerComponent: 'Support',
        primaryPath: '/support',
        routes: [{ pattern: '/support', kind: 'collection' }],
        labels: sharedLabels(i18n('feedback.support.title')),
        semanticPrimaryActionIds: [],
    },
    {
        id: 'scan-redirect',
        auditScope: 'redirect',
        ownerComponent: 'ScanRedirect',
        primaryPath: '/scan/:entityType/:entityId',
        routes: [{
            pattern: '/scan/:entityType/:entityId',
            kind: 'redirect',
            redirect: { type: 'resolved-entity-route' },
        }],
        labels: sharedLabels(i18n('scan.label')),
        parentId: 'dashboard',
        semanticPrimaryActionIds: [],
    },
] as const satisfies readonly AuthenticatedPageIdentity[];

interface IndexedRouteIdentity {
    identity: AuthenticatedPageIdentity;
    route: AuthenticatedRouteIdentity;
}

const IDENTITY_BY_ID = new Map<AuthenticatedIdentityId, AuthenticatedPageIdentity>(
    AUTHENTICATED_PAGE_IDENTITIES.map((identity: AuthenticatedPageIdentity) => [identity.id, identity]),
);

const IDENTITY_BY_NAVIGATION_ID = new Map<string, AuthenticatedPageIdentity>(
    AUTHENTICATED_PAGE_IDENTITIES.flatMap((identity: AuthenticatedPageIdentity) => (
        identity.navigationItemId ? [[identity.navigationItemId, identity]] : []
    )),
);

const routeSpecificity = (pattern: string): readonly [number, number, number] => {
    const segments = pattern.split('/').filter(Boolean);
    return [
        segments.filter((segment) => !segment.startsWith(':')).length,
        segments.length,
        pattern.length,
    ];
};

const compareSpecificity = (
    left: AuthenticatedRouteIdentity,
    right: AuthenticatedRouteIdentity,
): number => {
    const leftScore = routeSpecificity(left.pattern);
    const rightScore = routeSpecificity(right.pattern);
    for (let index = 0; index < leftScore.length; index += 1) {
        const difference = rightScore[index] - leftScore[index];
        if (difference !== 0) return difference;
    }
    return 0;
};

export const AUTHENTICATED_ROUTE_IDENTITIES: readonly IndexedRouteIdentity[] =
    AUTHENTICATED_PAGE_IDENTITIES
        .flatMap((identity) => identity.routes.map((route) => ({ identity, route })))
        .sort((left, right) => compareSpecificity(left.route, right.route));

export function getAuthenticatedPageIdentity(
    identityId: AuthenticatedIdentityId,
): AuthenticatedPageIdentity {
    const identity = IDENTITY_BY_ID.get(identityId);
    if (!identity) {
        throw new Error(`Unknown authenticated page identity: ${identityId}`);
    }
    return identity;
}

export function getNavigationPageIdentity(
    navigationItemId: string,
): AuthenticatedPageIdentity {
    const identity = IDENTITY_BY_NAVIGATION_ID.get(navigationItemId);
    if (!identity) {
        throw new Error(`Missing authenticated page identity for navigation item: ${navigationItemId}`);
    }
    return identity;
}

export function getNavigationLabelSource(
    navigationItemId: string,
): StaticPageLabelSource {
    return getNavigationPageIdentity(navigationItemId).labels.navigation;
}

type TranslatePageIdentity = (key: string) => string;

export function resolvePageLabelSource(
    source: PageLabelSource,
    terminology: Terminology,
    translate: TranslatePageIdentity,
    recordLabel?: string | null,
    visited: ReadonlySet<AuthenticatedIdentityId> = new Set(),
): string {
    if (source.type === 'term') return terminology[source.key];
    if (source.type === 'i18n') return translate(source.key);
    if (source.type === 'record') {
        return recordLabel?.trim()
            || resolvePageLabelSource(source.fallback, terminology, translate, undefined, visited);
    }
    if (visited.has(source.targetIdentityId)) return translate('common.details');
    const nextVisited = new Set(visited);
    nextVisited.add(source.targetIdentityId);
    return resolvePageLabelSource(
        getAuthenticatedPageIdentity(source.targetIdentityId).labels.breadcrumb,
        terminology,
        translate,
        undefined,
        nextVisited,
    );
}

export function resolveIdentityLabel(
    identityId: AuthenticatedIdentityId,
    surface: keyof PageIdentityLabels,
    terminology: Terminology,
    translate: TranslatePageIdentity,
    recordLabel?: string | null,
): string {
    const identity = getAuthenticatedPageIdentity(identityId);
    return resolvePageLabelSource(
        identity.labels[surface],
        terminology,
        translate,
        recordLabel,
    );
}

export function resolveNavigationIdentityLabel(
    navigationItemId: string,
    terminology: Terminology,
    translate: TranslatePageIdentity,
): string {
    return resolvePageLabelSource(
        getNavigationLabelSource(navigationItemId),
        terminology,
        translate,
    );
}

const normalizedPathname = (pathname: string): string => {
    const path = pathname.split(/[?#]/, 1)[0] || '/';
    if (path === '/') return path;
    return path.replace(/\/+$/, '') || '/';
};

const routePatternMatches = (pattern: string, pathname: string): boolean => {
    if (pattern === '/' || pathname === '/') return pattern === pathname;
    const patternSegments = pattern.split('/').filter(Boolean);
    const pathSegments = pathname.split('/').filter(Boolean);
    if (patternSegments.length !== pathSegments.length) return false;
    return patternSegments.every((segment, index) => (
        segment.startsWith(':') || segment === pathSegments[index]
    ));
};

export function matchAuthenticatedRoute(
    pathname: string,
): IndexedRouteIdentity | undefined {
    const normalized = normalizedPathname(pathname);
    return AUTHENTICATED_ROUTE_IDENTITIES.find(({ route }) => (
        routePatternMatches(route.pattern, normalized)
    ));
}

export interface ResolvedBreadcrumbIdentity {
    identityId: AuthenticatedIdentityId;
    label: string;
    path?: string;
}

const linkablePrimaryPath = (identity: AuthenticatedPageIdentity): string | undefined => (
    identity.primaryPath.includes(':') ? undefined : identity.primaryPath
);

export function buildAuthenticatedBreadcrumbs(
    pathname: string,
    terminology: Terminology,
    translate: TranslatePageIdentity,
    unknownLabel = translate('common.details'),
    recordLabels: Partial<Record<AuthenticatedIdentityId, string>> = {},
): ResolvedBreadcrumbIdentity[] {
    const match = matchAuthenticatedRoute(pathname);
    if (!match) {
        return [
            {
                identityId: 'dashboard',
                label: resolveIdentityLabel('dashboard', 'breadcrumb', terminology, translate),
                path: '/',
            },
            {
                identityId: 'dashboard',
                label: unknownLabel,
            },
        ];
    }

    if (match.identity.id === 'dashboard') return [];

    const identityChain: AuthenticatedPageIdentity[] = [];
    const visited = new Set<AuthenticatedIdentityId>();
    let current: AuthenticatedPageIdentity | undefined = match.identity;
    while (current && !visited.has(current.id)) {
        identityChain.unshift(current);
        visited.add(current.id);
        current = current.parentId
            ? IDENTITY_BY_ID.get(current.parentId)
            : undefined;
    }

    if (identityChain[0]?.id !== 'dashboard') {
        identityChain.unshift(getAuthenticatedPageIdentity('dashboard'));
    }

    return identityChain.map((identity, index) => {
        const isCurrent = index === identityChain.length - 1;
        const source = isCurrent
            ? match.route.breadcrumbLabel ?? identity.labels.breadcrumb
            : identity.labels.breadcrumb;
        return {
            identityId: identity.id,
            label: resolvePageLabelSource(
                source,
                terminology,
                translate,
                recordLabels[identity.id],
            ),
            path: isCurrent ? undefined : linkablePrimaryPath(identity),
        };
    });
}
