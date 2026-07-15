import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MyFacilities from './MyFacilities';
import { useAuthStore } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';

const mockGetAll = vi.fn();

vi.mock('../services/api', () => ({
  facilitiesAPI: { getAll: (...args: unknown[]) => mockGetAll(...args) },
}));

vi.mock('../services/queryKeys', () => ({
  queryKeys: { facilities: { all: () => ['facilities'] } },
}));

vi.mock('../hooks/useTerminology', () => ({
  useTerminology: () => ({
    facility: 'Facility', facilities: 'Facilities', systems: 'Systems',
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe('MyFacilities facility status boundary', () => {
  beforeEach(() => {
    mockGetAll.mockResolvedValue({
      data: [
        { id: 'active', name: 'Active Facility', sector: 'MARITIME', isActive: true, isDeleted: false, _count: {} },
        { id: 'inactive', name: 'Inactive Facility', sector: 'MARITIME', isActive: false, isDeleted: false, _count: {} },
        { id: 'deleted', name: 'Deleted Facility', sector: 'MARITIME', isActive: true, isDeleted: true, _count: {} },
      ],
    });
    useAuthStore.setState({ user: null, token: null, isAuthenticated: false });
    useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
  });

  it('renders and selects only active, non-deleted facilities', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <QueryClientProvider client={queryClient}>
          <MyFacilities />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText('Active Facility')).toBeInTheDocument());
    expect(screen.queryByText('Inactive Facility')).not.toBeInTheDocument();
    expect(screen.queryByText('Deleted Facility')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /common\.select/i }));
    expect(useFacilityStore.getState().currentFacility).toMatchObject({
      id: 'active',
      isActive: true,
      isDeleted: false,
    });
  });
});
