import { useQuery } from '@tanstack/react-query';
import api from '@/api/client';
import type { PaginatedResponse } from '@/types/api';

export interface GodActivityLog {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  description: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  userName: string;
  userEmail: string | null;
  companyId: string | null;
  companyName: string;
}

interface GodActivityLogParams {
  page?: number;
  limit?: number;
  companyId?: string;
  facilityId?: string;
  action?: string;
  entityType?: string;
  startDate?: string;
  endDate?: string;
}

export function useGodActivityLogs(params?: GodActivityLogParams) {
  return useQuery<PaginatedResponse<GodActivityLog>>({
    queryKey: ['god-activity-logs', params],
    queryFn: async () => {
      const { data } = await api.get('/admin/god/activity-logs', { params });
      const logs = data.data ?? [];
      const pag = data.pagination ?? {};
      return {
        data: logs,
        pagination: {
          page: pag.page ?? params?.page ?? 1,
          limit: pag.limit ?? params?.limit ?? 25,
          total: pag.total ?? logs.length,
          totalPages: pag.totalPages ?? 1,
        },
      };
    },
    retry: 1,
  });
}
