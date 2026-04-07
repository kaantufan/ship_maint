import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '@/api/client';
import type { Company, PaginatedResponse, HealthScore } from '@/types/api';

interface CompanyParams {
  page?: number;
  limit?: number;
  search?: string;
  status?: string;
  plan?: string;
}

export function useCompanies(params?: CompanyParams) {
  return useQuery<PaginatedResponse<Company>>({
    queryKey: ['companies', params],
    queryFn: async () => {
      // Backend expects `pageSize` not `limit`
      const apiParams = {
        page: params?.page,
        pageSize: params?.limit,
        search: params?.search,
        status: params?.status,
        plan: params?.plan,
      };
      const { data } = await api.get('/admin/tenants', { params: apiParams });
      // API returns { success: true, data: [...tenants array...], total, page, pageSize, totalPages }
      const tenants = data.data ?? [];
      return {
        data: tenants,
        pagination: {
          page: data.page ?? params?.page ?? 1,
          limit: data.pageSize ?? params?.limit ?? 15,
          total: data.total ?? tenants.length,
          totalPages: data.totalPages ?? 1,
        },
      };
    },
    retry: 1,
  });
}

export function useCompanyDetail(id: string) {
  return useQuery<Company>({
    queryKey: ['company', id],
    queryFn: async () => {
      const { data } = await api.get(`/admin/tenants/${id}`);
      return data.data;
    },
    enabled: !!id,
  });
}

export function useCompanyHealthScore(id: string) {
  return useQuery<HealthScore>({
    queryKey: ['company', 'health', id],
    queryFn: async () => {
      const { data } = await api.get(`/admin/god/companies/${id}/health-score`);
      return data.data;
    },
    enabled: !!id,
  });
}

export function useCreateCompany() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (companyData: Partial<Company>) => {
      const { data } = await api.post('/admin/tenants', companyData);
      return data.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['companies'] });
    },
  });
}

export function useUpdateCompany() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, data: updateData }: { id: string; data: Partial<Company> }) => {
      const { data } = await api.patch(`/admin/tenants/${id}`, updateData);
      return data.data;
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['companies'] });
      queryClient.invalidateQueries({ queryKey: ['company', variables.id] });
    },
  });
}

export function useSuspendCompany() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data } = await api.post(`/admin/tenants/${id}/suspend`);
      return data.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['companies'] });
    },
  });
}

export function useActivateCompany() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data } = await api.post(`/admin/tenants/${id}/activate`);
      return data.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['companies'] });
    },
  });
}

export function useImpersonate() {
  return useMutation({
    mutationFn: async ({
      id,
      confirmPassword,
      targetUserId,
    }: {
      id: string;
      confirmPassword: string;
      targetUserId?: string;
    }) => {
      const { data } = await api.post(`/admin/tenants/${id}/impersonate`, {
        confirmPassword,
        targetUserId,
      });
      return data.data;
    },
  });
}
