import { useQuery } from '@tanstack/react-query';
import api from '@/api/client';
import type { ErrorLog, PaginatedResponse, DashboardStats } from '@/types/api';

interface ErrorParams {
  page?: number;
  limit?: number;
  companyId?: string;
  type?: string;
  severity?: string;
  startDate?: string;
  endDate?: string;
}

export function useErrors(params?: ErrorParams) {
  return useQuery<PaginatedResponse<ErrorLog>>({
    queryKey: ['errors', params],
    queryFn: async () => {
      const { data } = await api.get('/admin/god/errors', { params });
      // API returns { success, data: [...], total, page, pageSize, totalPages }
      const errors = data.data ?? [];
      return {
        data: errors,
        pagination: {
          page: data.page ?? 1,
          limit: data.pageSize ?? params?.limit ?? 20,
          total: data.total ?? errors.length,
          totalPages: data.totalPages ?? 1,
        },
      };
    },
    refetchInterval: 30000,
    retry: 1,
  });
}

export function useErrorStats() {
  return useQuery<DashboardStats>({
    queryKey: ['god', 'dashboard'],
    queryFn: async () => {
      const { data } = await api.get('/admin/god/dashboard');
      return data.data;
    },
    retry: 1,
  });
}
