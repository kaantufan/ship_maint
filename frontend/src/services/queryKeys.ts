/**
 * React Query Key Factory
 *
 * Centralized query key definitions to ensure consistency across the app.
 * Usage: import { queryKeys } from '../services/queryKeys';
 *        useQuery({ queryKey: queryKeys.facilities.all(), ... })
 */

import type { InventoryListParams } from '@shared/types';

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
        overdueWorkOrders: (facilityId?: string) => ['dashboard', 'overdue-work-orders', facilityId] as const,
        activity: (facilityId?: string) => ['dashboard', 'activity', facilityId] as const,
        recentActions: (facilityId?: string) => ['dashboard', 'recent-actions', facilityId] as const,
        room: (facilityId: string) => ['dashboard', 'room', facilityId] as const,
    },

    // Facilities
    facilities: {
        all: () => ['facilities'] as const,
        detail: (id: string) => ['facility', id] as const,
        types: () => ['facility-types'] as const,
        features: (id: string, actorId?: string, authzEpoch?: string) => (
            actorId || authzEpoch
                ? ['facility-features', id, actorId ?? null, authzEpoch ?? null] as const
                : ['facility-features', id] as const
        ),
        sectors: () => ['facility-sectors'] as const,
        runningHours: (id: string) => ['facility-running-hours', id] as const,
    },

    // Systems
    systems: {
        all: ['systems'] as const,
        byFacility: (facilityId: string | undefined) => ['systems', facilityId ?? null] as const,
    },

    // Parts
    parts: {
        all: ['parts'] as const,
        // A system id is only unique inside its facility scope. Keep the
        // facility in the key so switching facilities cannot reuse a prior
        // actor's parts list for a same-id system.
        bySystem: (systemId: string | undefined, facilityId?: string) => ['parts', systemId ?? null, facilityId ?? null] as const,
        byFacilityResponsibility: (facilityId: string, responsibility: 'all' | 'mine') =>
            ['parts', 'facility', facilityId, 'responsibility', responsibility] as const,
    },

    // Maintenance
    maintenance: {
        all: (...filters: any[]) => ['maintenance', ...filters] as const,
        types: () => ['maintenance-types'] as const,
    },

    sla: {
        all: () => ['sla'] as const,
        list: (facilityId: string) => ['sla', 'list', facilityId] as const,
        breaches: (facilityId: string) => ['sla', 'breaches', facilityId] as const,
        detail: (id: string) => ['sla', 'detail', id] as const,
    },

    // Work Orders
    workOrders: {
        all: () => ['workOrders'] as const,
        list: (params: Record<string, unknown>) => ['workOrders', 'list', params] as const,
        stats: (facilityId?: string) => ['workOrders', 'stats', facilityId] as const,
        detail: (id: string) => ['workOrders', 'detail', id] as const,
        materials: (id: string) => ['workOrders', 'detail', id, 'materials'] as const,
        assignablePersonnel: (facilityId?: string) => ['workOrders', 'assignable-personnel', facilityId] as const,
    },

    // Inventory
    inventory: {
        all: () => ['inventory'] as const,
        capabilities: () => ['inventory', 'capabilities'] as const,
        legacy: () => ['inventory', 'legacy'] as const,
        list: (params: InventoryListParams = {}) => ['inventory', 'list', params] as const,
        detail: (id: string) => ['inventory', 'detail', id] as const,
        movements: (id: string) => ['inventory', 'movements', id] as const,
        mutableRoots: () => [
            ['inventory', 'list'],
            ['inventory', 'detail'],
            ['inventory', 'bom'],
            ['inventory', 'movements'],
        ] as const,
        forBom: (facilityId: string) => {
            if (typeof facilityId !== 'string' || !facilityId.trim()) {
                throw new Error('A non-empty facility id is required for BOM inventory');
            }
            return ['inventory', 'bom', facilityId] as const;
        },
    },

    // BOM
    bom: {
        byPart: (partId: string | undefined) => ['bom', partId] as const,
        byFacilityPart: (facilityId: string, partId: string) => (
            ['bom', 'facility', facilityId, 'part', partId] as const
        ),
    },

    // Measurements (manual entry — see components/measurements/ManualMeasurementForm)
    measurements: {
        history: (partId: string | undefined) => ['measurements-history', partId] as const,
    },

    // Suppliers
    suppliers: {
        all: () => ['suppliers'] as const,
    },

    // Personnel
    personnel: {
        all: () => ['personnel'] as const,
    },

    // Tenant access (canonical role and account lifecycle)
    tenantAccess: {
        all: () => ['tenant-access'] as const,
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
        all: ['purchase-orders'] as const,
        list: (params: Record<string, unknown>) => ['purchase-orders', 'list', params] as const,
        detail: (id: string) => ['purchase-orders', 'detail', id] as const,
    },

    materialRequests: {
        all: ['material-requests'] as const,
        list: (params: Record<string, unknown>) => ['material-requests', 'list', params] as const,
        detail: (id: string) => ['material-requests', 'detail', id] as const,
    },

    procurementInbox: {
        all: ['procurement-inbox'] as const,
        list: (params: Record<string, unknown>) => ['procurement-inbox', 'list', params] as const,
        count: (facilityId?: string, actorId?: string | null, authzEpoch?: string | null) => [
            'procurement-inbox',
            'count',
            facilityId ?? null,
            actorId ?? null,
            authzEpoch ?? null,
        ] as const,
    },

    // Time Entries
    timeEntries: {
        byWorkOrder: (workOrderId: string) => ['time-entries', workOrderId] as const,
        byUser: (userId: string, params?: Record<string, any>) => ['time-entries-user', userId, params] as const,
        summary: (params?: Record<string, any>) => ['time-entries-summary', params] as const,
    },
};
