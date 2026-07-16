import api from '../client';

/** v7.4 A12 — global record search for the command palette */
export interface GlobalSearchResults {
    workOrders: { id: string; title: string; status: string; facility: string | null; facilityId: string | null }[];
    facilities: { id: string; name: string; sector: string }[];
    parts: { id: string; name: string; system: string | null; facility: string | null; facilityId: string | null }[];
    personnel: { id: string; name: string; email: string; role: string }[];
}

export const searchAPI = {
    global: async (q: string, signal?: AbortSignal): Promise<{ success: boolean; data: GlobalSearchResults }> => {
        const { data } = await api.get('/search', { params: { q }, signal });
        return data;
    },
};
