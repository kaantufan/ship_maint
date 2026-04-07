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
      const { data } = await api.get('/admin/analytics/activity-logs', { params });
      // API returns { data: { logs: [...], totalCount } }
      const inner = data.data ?? {};
      const logs = inner.logs ?? [];
      return {
        data: logs,
        pagination: {
          page: 1,
          limit: params?.limit ?? 50,
          total: inner.totalCount ?? logs.length,
          totalPages: inner.totalCount && params?.limit
            ? Math.ceil(inner.totalCount / params.limit)
            : 1,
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
