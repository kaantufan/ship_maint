import { useQuery } from '@tanstack/react-query';
import api from '@/api/client';
import type { OverviewStats } from '@/types/api';

export function useOverviewStats() {
  return useQuery<OverviewStats>({
    queryKey: ['analytics', 'overview'],
    queryFn: async () => {
      const { data } = await api.get('/admin/analytics/overview');
      return data.data;
    },
    retry: 1,
  });
}

export function useUsersAnalytics(period?: string) {
  return useQuery({
    queryKey: ['analytics', 'users', period],
    queryFn: async () => {
      const { data } = await api.get('/admin/analytics/users', {
        params: period ? { period } : undefined,
      });
      // API returns { data: { dailyActive: [...], monthlyActive: [...], ... } }
      return data.data ?? {};
    },
    retry: 1,
  });
}

export function useWorksAnalytics(period?: string) {
  return useQuery({
    queryKey: ['analytics', 'works', period],
    queryFn: async () => {
      const { data } = await api.get('/admin/analytics/works', {
        params: period ? { period } : undefined,
      });
      // API returns { data: { totalWorks, ... } }
      return data.data ?? {};
    },
    retry: 1,
  });
}

export function useCompanyUsersAnalytics(companyId: string) {
  return useQuery({
    queryKey: ['analytics', 'company-users', companyId],
    queryFn: async () => {
      const { data } = await api.get(`/admin/analytics/companies/${companyId}/users`);
      return data.data ?? {};
    },
    enabled: !!companyId,
  });
}
