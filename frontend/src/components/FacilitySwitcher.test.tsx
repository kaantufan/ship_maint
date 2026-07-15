import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import FacilitySwitcher from './FacilitySwitcher';
import { useFacilityStore } from '../store/facilityStore';

const mockGetAll = vi.fn();

vi.mock('../services/api', () => ({
  facilitiesAPI: { getAll: (...args: unknown[]) => mockGetAll(...args) },
}));

vi.mock('../services/queryKeys', () => ({
  queryKeys: { facilities: { all: () => ['facilities'] } },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('framer-motion', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  motion: new Proxy({}, {
    get: (_target, property: string) => ({ children, ...props }: any) => {
      const { initial, animate, exit, transition, ...domProps } = props;
      void initial; void animate; void exit; void transition;
      return React.createElement(property, domProps, children);
    },
  }),
}));

function renderSwitcher() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <QueryClientProvider client={queryClient}>
        <FacilitySwitcher />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('FacilitySwitcher facility status boundary', () => {
  beforeEach(() => {
    mockGetAll.mockResolvedValue({
      data: [
        { id: 'active', name: 'Active Facility', sector: 'MARITIME', isActive: true, isDeleted: false },
        { id: 'inactive', name: 'Inactive Facility', sector: 'MARITIME', isActive: false, isDeleted: false },
        { id: 'deleted', name: 'Deleted Facility', sector: 'MARITIME', isActive: true, isDeleted: true },
      ],
    });
    useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
  });

  it('hides inactive/deleted rows and preserves status metadata on selection', async () => {
    renderSwitcher();

    fireEvent.click(await screen.findByRole('button', { name: /facilities\.selectFacility/i }));
    await waitFor(() => expect(screen.getByText('Active Facility')).toBeInTheDocument());

    expect(screen.queryByText('Inactive Facility')).not.toBeInTheDocument();
    expect(screen.queryByText('Deleted Facility')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('option', { name: /Active Facility/i }));
    expect(useFacilityStore.getState().currentFacility).toMatchObject({
      id: 'active',
      isActive: true,
      isDeleted: false,
    });
  });
});
