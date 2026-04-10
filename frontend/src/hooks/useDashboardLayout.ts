import { useState, useCallback } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { dashboardLayoutAPI } from '../services/api';
import { DashboardLayout, GridItem } from '../components/dashboard/types';

const DEFAULT_LAYOUT: DashboardLayout = {
  id: 'default',
  userId: '',
  facilityId: '',
  name: 'Default Dashboard',
  isDefault: true,
  widgets: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString()
};

export function useDashboardLayout(facilityId?: string) {
  const queryClient = useQueryClient();
  const [currentLayoutId, setCurrentLayoutId] = useState<string>('default');

  const { data: layouts = [], isLoading, error } = useQuery({
    queryKey: ['dashboardLayouts', facilityId],
    queryFn: () => dashboardLayoutAPI.getAll(facilityId),
    enabled: !!facilityId
  });

  const currentLayout = layouts.find((l: DashboardLayout) => l.id === currentLayoutId) || DEFAULT_LAYOUT;

  const saveMutation = useMutation({
    mutationFn: (layout: DashboardLayout) => 
      dashboardLayoutAPI.save({ ...layout, facilityId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dashboardLayouts', facilityId] });
    }
  });

  const deleteMutation = useMutation({
    mutationFn: (layoutId: string) => dashboardLayoutAPI.delete(layoutId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dashboardLayouts', facilityId] });
    }
  });

  const saveLayout = useCallback(async (layout: DashboardLayout) => {
    await saveMutation.mutateAsync(layout);
  }, [saveMutation]);

  const createLayout = useCallback(async (name: string, widgets: GridItem[] = []) => {
    const newLayout: Partial<DashboardLayout> = {
      name,
      facilityId: facilityId || '',
      widgets,
      isDefault: layouts.length === 0
    };
    const result = await saveMutation.mutateAsync(newLayout as DashboardLayout);
    return result;
  }, [facilityId, layouts.length, saveMutation]);

  const deleteLayout = useCallback(async (layoutId: string) => {
    if (layouts.length <= 1) {
      throw new Error('Cannot delete the last layout');
    }
    await deleteMutation.mutateAsync(layoutId);
    if (currentLayoutId === layoutId) {
      setCurrentLayoutId(layouts.find((l: DashboardLayout) => l.id !== layoutId)?.id || 'default');
    }
  }, [currentLayoutId, deleteMutation, layouts]);

  const switchLayout = useCallback((layoutId: string) => {
    setCurrentLayoutId(layoutId);
  }, []);

  return {
    layouts,
    currentLayout,
    currentLayoutId,
    isLoading,
    error,
    saveLayout,
    createLayout,
    deleteLayout,
    switchLayout,
    isSaving: saveMutation.isPending,
    isDeleting: deleteMutation.isPending
  };
}
