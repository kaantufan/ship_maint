import { useQuery } from '@tanstack/react-query';
import api from '@/api/client';
import type { AdminAuditLog, Session, PaginatedResponse } from '@/types/api';

interface ActivityLogParams {
  limit?: number;
  userId?: string;
  action?: string;
  startDate?: string;
  endDate?: string;
}

export function useActivityLogs(params?: ActivityLogParams) {
  return useQuery<PaginatedResponse<AdminAuditLog>>({
    queryKey: ['audit', 'activity-logs', params],
    queryFn: async () => {
      // Map to backend expected params
      const apiParams = {
        page: 1,
        pageSize: params?.limit ?? 50,
        action: params?.action,
      };
      const { data } = await api.get('/admin/audit-logs', { params: apiParams });
      // API returns { success, data: [...logs], total, page, pageSize, totalPages }
      const logs = data.data ?? [];
      return {
        data: logs,
        pagination: {
          page: data.page ?? 1,
          limit: data.pageSize ?? params?.limit ?? 50,
          total: data.total ?? logs.length,
          totalPages: data.totalPages ?? 1,
        },
      };
    },
    retry: 1,
  });
}

export function useGodSessions() {
  return useQuery<Session[]>({
    queryKey: ['god', 'sessions'],
    queryFn: async () => {
      const { data } = await api.get('/admin/god/sessions');
      // API returns { success: true, data: [...] }
      return data.data ?? [];
    },
    refetchInterval: 30000,
    retry: 1,
  });
}
