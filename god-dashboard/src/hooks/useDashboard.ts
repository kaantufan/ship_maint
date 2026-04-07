import { useQuery } from '@tanstack/react-query';
import api from '@/api/client';
import type { OverviewStats, DashboardStats, SystemHealth } from '@/types/api';

export function useDashboardOverview() {
  return useQuery<OverviewStats>({
    queryKey: ['dashboard', 'overview'],
    queryFn: async () => {
      const { data } = await api.get('/admin/analytics/overview');
      return data.data;
    },
    retry: 1,
  });
}

export function useGodDashboard() {
  return useQuery<DashboardStats>({
    queryKey: ['god', 'dashboard'],
    queryFn: async () => {
      const { data } = await api.get('/admin/god/dashboard');
      return data.data;
    },
    refetchInterval: 30000,
    retry: 1,
  });
}

export function useSystemHealth() {
  return useQuery<SystemHealth>({
    queryKey: ['god', 'system-health'],
    queryFn: async () => {
      const { data } = await api.get('/admin/god/system-health');
      return data.data;
    },
    refetchInterval: 60000,
    retry: 1,
  });
}
