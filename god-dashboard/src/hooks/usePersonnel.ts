import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '@/api/client';
import type { Personnel, PaginatedResponse, ActivityHours, User } from '@/types/api';

interface PersonnelParams {
  page?: number;
  limit?: number;
  search?: string;
  companyId?: string;
  status?: string;
  role?: string;
}

interface ActivityHoursParams {
  companyId?: string;
  period?: string;
}

export function usePersonnel(params?: PersonnelParams) {
  return useQuery<PaginatedResponse<Personnel>>({
    queryKey: ['personnel', params],
    queryFn: async () => {
      const { data } = await api.get('/admin/god/personnel', { params });
      // API returns { success: true, data: [...], pagination: { page, limit, total, totalPages } }
      const personnel = data.data ?? [];
      const pag = data.pagination ?? {};
      return {
        data: personnel,
        pagination: {
          page: pag.page ?? params?.page ?? 1,
          limit: pag.limit ?? params?.limit ?? 15,
          total: pag.total ?? personnel.length,
          totalPages: pag.totalPages ?? 1,
        },
      };
    },
    retry: 1,
  });
}

export function useActivityHours(params?: ActivityHoursParams) {
  return useQuery<ActivityHours>({
    queryKey: ['activity-hours', params],
    queryFn: async () => {
      const { data } = await api.get('/admin/god/users/activity-hours', { params });
      return data.data;
    },
    retry: 1,
  });
}

export function useUserDetails(userId: string) {
  return useQuery<User>({
    queryKey: ['user-details', userId],
    queryFn: async () => {
      const { data } = await api.get(`/admin/analytics/users/${userId}/details`);
      return data.data;
    },
    enabled: !!userId,
  });
}

interface UpdatePersonnelPayload {
  name?: string;
  role?: string;
  isActive?: boolean;
}

export function useUpdatePersonnel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...payload }: UpdatePersonnelPayload & { id: string }) => {
      const { data } = await api.put(`/admin/god/users/${id}`, payload);
      return data.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['personnel'] });
    },
  });
}

export function useDeactivatePersonnel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data } = await api.put(`/admin/god/users/${id}/deactivate`);
      return data.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['personnel'] });
    },
  });
}
