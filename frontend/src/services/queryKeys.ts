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
        stats: (facilityId?: string) => ['dashboard', 'stats', facilityId] as const,
        upcoming: (facilityId?: string) => ['dashboard', 'upcoming', facilityId] as const,
        overdue: (facilityId?: string) => ['dashboard', 'overdue', facilityId] as const,
        activity: (facilityId?: string) => ['dashboard', 'activity', facilityId] as const,
        recentActions: (facilityId?: string) => ['dashboard', 'recent-actions', facilityId] as const,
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
        features: (id: string) => ['facility-features', id] as const,
        sectors: () => ['facility-sectors'] as const,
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

    // Certificates
    certificates: {
        all: (params?: Record<string, any>) => ['certificates', params] as const,
        detail: (id: string) => ['certificate', id] as const,
        stats: (facilityId?: string) => ['certificate-stats', facilityId] as const,
    },

    // Surveys
    surveys: {
        all: (params?: Record<string, any>) => ['surveys', params] as const,
        detail: (id: string) => ['survey', id] as const,
        stats: (facilityId?: string) => ['survey-stats', facilityId] as const,
        upcoming: (facilityId?: string) => ['survey-upcoming', facilityId] as const,
    },

    // Compliance
    compliance: {
        frameworks: (facilityId?: string) => ['compliance-frameworks', facilityId] as const,
        frameworkSections: (id: string, facilityId?: string) => ['compliance-sections', id, facilityId] as const,
        sectionChecks: (sectionId: string, facilityId: string) => ['compliance-checks', sectionId, facilityId] as const,
        facilityOverview: (facilityId: string) => ['compliance-overview', facilityId] as const,
        frameworkStats: (id: string, facilityId: string) => ['compliance-stats', id, facilityId] as const,
    },

    // Purchase Orders
    purchaseOrders: {
        all: (params?: Record<string, any>) => ['purchase-orders', params] as const,
        detail: (id: string) => ['purchase-order', id] as const,
    },

    // Sensors & Readings
    sensors: {
        all: (filters?: Record<string, any>) => ['sensors', filters] as const,
        byPart: (partId: string) => ['sensors', 'byPart', partId] as const,
        readings: (sensorId: string, params?: Record<string, any>) => ['sensor-readings', sensorId, params] as const,
        readingsByPart: (partId: string, sensorType: string, params?: Record<string, any>) => ['sensor-readings-part', partId, sensorType, params] as const,
        thresholds: (sensorId: string) => ['sensor-thresholds', sensorId] as const,
        latest: (facilityId?: string) => ['sensor-latest', facilityId] as const,
        history: (partId: string, sensorType: string, params?: Record<string, any>) => ['sensor-history', partId, sensorType, params] as const,
        alerts: (acknowledgedOrFacilityId?: boolean | string) => ['sensor-alerts', acknowledgedOrFacilityId] as const,
        stats: (facilityId?: string) => ['sensor-stats', facilityId] as const,
        predictions: (partId: string) => ['sensor-predictions', partId] as const,
        anomalies: (partId: string) => ['sensor-anomalies', partId] as const,
        dashboard: (facilityId?: string) => ['sensor-dashboard', facilityId] as const,
        liveData: (partId: string) => ['sensor-live', partId] as const,
        simulator: (sensorId: string) => ['sensor-simulator', sensorId] as const,
    },

    // Time Entries
    timeEntries: {
        byWorkOrder: (workOrderId: string) => ['time-entries', workOrderId] as const,
        byUser: (userId: string, params?: Record<string, any>) => ['time-entries-user', userId, params] as const,
        summary: (params?: Record<string, any>) => ['time-entries-summary', params] as const,
    },
};