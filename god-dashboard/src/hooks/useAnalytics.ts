import { useQuery } from '@tanstack/react-query';
import api from '@/api/client';
import type { OverviewStats } from '@/types/api';

export function useOverviewStats() {
  return useQuery<OverviewStats>({
    queryKey: ['analytics', 'overview'],
    queryFn: async () => {
      const { data } = await api.get('/admin/dashboard');
      const d = data.data ?? {};
      return {
        ...d,
        totalCompanies: d.totalTenants ?? 0,
        activeCompanies: d.activeTenants ?? 0,
        suspendedCompanies: d.suspendedTenants ?? 0,
        trialCompanies: d.trialTenants ?? 0,
      };
    },
    retry: 1,
  });
}

export function useUsersAnalytics(period?: string) {
  return useQuery({
    queryKey: ['analytics', 'users', period],
    queryFn: async () => {
      const { data } = await api.get('/admin/god/users/activity-hours', {
        params: period ? { period } : undefined,
      });
      return data.data ?? {};
    },
    retry: 1,
  });
}

export function useWorksAnalytics(period?: string) {
  return useQuery({
    queryKey: ['analytics', 'works', period],
    queryFn: async () => {
      // Use god dashboard endpoint for work order stats
      const { data } = await api.get('/admin/god/dashboard');
      return data.data ?? {};
    },
    retry: 1,
  });
}

export function useCompanyUsersAnalytics(companyId: string) {
  return useQuery({
    queryKey: ['analytics', 'company-users', companyId],
    queryFn: async () => {
      const { data } = await api.get(`/admin/god/company/${companyId}/users`);
      return data.data ?? {};
    },
    enabled: !!companyId,
  });
}
