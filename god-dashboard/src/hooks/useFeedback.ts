import { useQuery } from '@tanstack/react-query';
import api from '@/api/client';
import type { Feedback, PaginatedResponse } from '@/types/api';

interface FeedbackParams {
  page?: number;
  limit?: number;
  type?: string;
  status?: string;
  companyId?: string;
}

export function useFeedbackList(params?: FeedbackParams) {
  return useQuery<PaginatedResponse<Feedback>>({
    queryKey: ['feedback', params],
    queryFn: async () => {
      const { data } = await api.get('/admin/analytics/feedback', { params });
      // API returns { data: { feedbacks: [...], totalCount, page, totalPages } }
      const inner = data.data ?? {};
      const feedbacks = inner.feedbacks ?? [];
      return {
        data: feedbacks,
        pagination: {
          page: inner.page ?? params?.page ?? 1,
          limit: params?.limit ?? 20,
          total: inner.totalCount ?? feedbacks.length,
          totalPages: inner.totalPages ?? 1,
        },
      };
    },
    retry: 1,
  });
}
