/**
 * Offline adapter boundary.
 *
 * Browser mutations are online-only in this release. The historical Electron
 * bridge implementation was unreachable behind an unconditional fail-closed
 * guard, so retaining its local SQL and mutation code only preserved an
 * unreviewed attack surface. Keep the public adapter shape for compatibility
 * while every entry point fails before touching a page-provided bridge.
 */

export function assertElectronOfflineUnavailable(): never {
    throw new Error('OFFLINE_ADAPTER_DISABLED');
}

export function isElectron(): boolean {
    return false;
}

type DisabledOfflineCall = (...args: unknown[]) => Promise<never>;

const disabledOfflineCall: DisabledOfflineCall = async (...args) => {
    void args;
    return assertElectronOfflineUnavailable();
};

export const offlineFacilitiesAPI = {
    getAll: disabledOfflineCall,
    getById: disabledOfflineCall,
    create: disabledOfflineCall,
    update: disabledOfflineCall,
    delete: disabledOfflineCall,
};

export const offlineSystemsAPI = {
    getAll: disabledOfflineCall,
    getById: disabledOfflineCall,
    create: disabledOfflineCall,
    update: disabledOfflineCall,
    delete: disabledOfflineCall,
};

export const offlinePartsAPI = {
    getAll: disabledOfflineCall,
    getById: disabledOfflineCall,
    create: disabledOfflineCall,
    update: disabledOfflineCall,
    delete: disabledOfflineCall,
};

export const offlineMaintenanceAPI = {
    getAll: disabledOfflineCall,
    getById: disabledOfflineCall,
    create: disabledOfflineCall,
    review: disabledOfflineCall,
    delete: disabledOfflineCall,
};

export const offlineDashboardAPI = {
    getStats: disabledOfflineCall,
    getUpcoming: disabledOfflineCall,
    getOverdue: disabledOfflineCall,
    getActivity: disabledOfflineCall,
};

export const offlinePersonnelAPI = {
    getAll: disabledOfflineCall,
    getById: disabledOfflineCall,
};
