import { useCallback } from 'react';
import api from '@/api/client';

export function useExport() {
  const exportData = useCallback(async (type: string, filename?: string) => {
    const response = await api.get(`/admin/god/export/${type}`, {
      params: { format: 'csv' },
      responseType: 'blob',
    });

    const blob = new Blob([response.data], { type: 'text/csv;charset=utf-8;' });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename || `${type}-export.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);
  }, []);

  return { exportData };
}
