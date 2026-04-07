import { useQuery } from '@tanstack/react-query';
import api from '@/api/client';
import type { PaginatedResponse } from '@/types/api';

export interface GodFacility {
  id: string;
  name: string;
  identifier: string | null;
  flag: string | null;
  isActive: boolean;
  companyId: string;
  companyName: string;
  facilityType: string | null;
  personnelCount: number;
  taskCount: number;
  createdAt: string;
}

interface FacilitiesParams {
  page?: number;
  limit?: number;
  search?: string;
  companyId?: string;
  status?: string;
}

export function useFacilities(params?: FacilitiesParams) {
  return useQuery<PaginatedResponse<GodFacility>>({
    queryKey: ['god-facilities', params],
    queryFn: async () => {
      const { data } = await api.get('/admin/god/facilities', { params });
      const facilities = data.data ?? [];
      const pag = data.pagination ?? {};
      return {
        data: facilities,
        pagination: {
          page: pag.page ?? params?.page ?? 1,
          limit: pag.limit ?? params?.limit ?? 15,
          total: pag.total ?? facilities.length,
          totalPages: pag.totalPages ?? 1,
        },
      };
    },
    retry: 1,
  });
}
