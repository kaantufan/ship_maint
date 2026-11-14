import { useEffect } from 'react';

/**
 * Pulls a 1-based page index back to the last existing page when the server total shrinks
 * (filter change, deletion, status change) so the list never sits on an empty page with no pager.
 * Pass `total` as undefined while data is loading so an in-flight page is never clamped.
 */
export function usePageClamp(
  page: number,
  setPage: (page: number) => void,
  total: number | undefined,
  limit: number,
): void {
  useEffect(() => {
    if (total === undefined || limit <= 0 || page <= 1) return;
    if ((page - 1) * limit >= total) setPage(Math.max(1, Math.ceil(total / limit)));
  }, [page, setPage, total, limit]);
}
