/**
 * React Query Key Factory
 *
 * Centralized query key definitions to ensure consistency across the app.
 * Usage: import { queryKeys } from '../services/queryKeys';
 *        useQuery({ queryKey: queryKeys.facilities.all(), ... })
 */

export const queryKeys = {
    // Auth
    auth: {
        me: () => ['auth-me'] as const,
    },

    // Dashboard — uses ['dashboard', ...] prefix so invalidateQueries({ queryKey: ['dashboard'] }) works
    dashboard: {
        all: () => ['dashboard'] as const,
        stats: () => ['dashboard', 'stats'] as const,
        upcoming: () => ['dashboard', 'upcoming'] as const,
        overdue: () => ['dashboard', 'overdue'] as const,
        activity: () => ['dashboard', 'activity'] as const,
    },

    // Fleet
    fleet: {
        overview: () => ['fleet-overview'] as const,
        health: () => ['fleet-health'] as const,
        alerts: () => ['fleet-alerts'] as const,
        comparison: () => ['fleet-comparison'] as const,
    },

    // Facilities
    facilities: {
        all: () => ['facilities'] as const,
        detail: (id: string) => ['facility', id] as const,
        types: () => ['facility-types'] as const,
    },

    // Systems
    systems: {
        byFacility: (facilityId: string | undefined) => ['systems', facilityId] as const,
    },

    // Parts
    parts: {
        bySystem: (systemId: string | undefined) => ['parts', systemId] as const,
    },

    // Maintenance
    maintenance: {
        all: (...filters: any[]) => ['maintenance', ...filters] as const,
        types: () => ['maintenance-types'] as const,
    },

    // Work Orders
    workOrders: {
        all: (params?: Record<string, any>) => ['workOrders', params] as const,
        detail: (id: string) => ['workOrder', id] as const,
    },

    // Inventory
    inventory: {
        all: (...filters: any[]) => ['inventory', ...filters] as const,
        forBom: () => ['inventory-for-bom'] as const,
    },

    // BOM
    bom: {
        byPart: (partId: string | undefined) => ['bom', partId] as const,
    },

    // Suppliers
    suppliers: {
        all: () => ['suppliers'] as const,
    },

    // Personnel
    personnel: {
        all: () => ['personnel'] as const,
    },

    // Ranks
    ranks: {
        all: () => ['ranks'] as const,
    },

    // Certificates
    certificates: {
        all: (...filters: any[]) => ['certificates', ...filters] as const,
        summary: () => ['certificates-summary'] as const,
        expiring: () => ['expiring-certs'] as const,
    },

    // Surveys
    surveys: {
        all: (...filters: any[]) => ['surveys', ...filters] as const,
        summary: () => ['surveys-summary'] as const,
        upcoming: () => ['upcoming-surveys'] as const,
    },

    // Compliance
    compliance: {
        frameworks: () => ['compliance-frameworks'] as const,
        framework: (frameworkId: string | null, facilityId: string | null) =>
            ['compliance-framework', frameworkId, facilityId] as const,
        score: (facilityId: string | null, frameworkId: string | null) =>
            ['compliance-score', facilityId, frameworkId] as const,
        pscReadiness: (facilityId: string | null) =>
            ['psc-readiness', facilityId] as const,
    },

    // Notifications
    notifications: {
        all: (...filters: any[]) => ['notifications', ...filters] as const,
        unreadCount: () => ['notifications-unread-count'] as const,
    },

    // Manuals
    manuals: {
        all: (...filters: any[]) => ['manuals', ...filters] as const,
    },

    // Branding
    branding: {
        current: () => ['branding'] as const,
        public: (subdomain: string | undefined) => ['branding', 'public', subdomain] as const,
    },

    // My Account
    myAccount: {
        profile: () => ['my-profile'] as const,
        maintenance: (...filters: any[]) => ['my-maintenance', ...filters] as const,
    },

    // QR
    qr: {
        info: (entityType: string, entityId: string) => ['qr-info', entityType, entityId] as const,
        labels: (facilityId: string) => ['qr-labels', facilityId] as const,
    },

    // API Keys & Webhooks
    integrations: {
        apiKeys: () => ['api-keys'] as const,
        webhooks: () => ['webhooks'] as const,
    },
};
