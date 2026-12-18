import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import FacilitySwitcher from './FacilitySwitcher';
import { useFacilityStore } from '../store/facilityStore';
import { useAuthStore, type User } from '../store/authStore';
import {
  clearActivePrincipal,
  PRINCIPAL_STORAGE_NAMESPACE,
  writePrincipalValue,
} from '../lib/principalStorage';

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
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <FacilitySwitcher />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

async function openSwitcher() {
  const trigger = await screen.findByRole('button', { name: /facilities\.selectFacility/i });
  await waitFor(() => expect(trigger).toBeEnabled());
  fireEvent.click(trigger);
  return trigger;
}

function makeUser(userId: string, companyId: string): User {
  return {
    id: userId,
    companyId,
    email: `${userId}@neryth.test`,
    name: userId,
    role: 'ADMIN',
    companyName: companyId,
  };
}

function resetAuthState() {
  useAuthStore.setState({
    token: null,
    refreshToken: null,
    user: null,
    isAuthenticated: false,
    sessionEpoch: 0,
  });
  clearActivePrincipal();
}

describe('FacilitySwitcher facility status boundary', () => {
  beforeEach(() => {
    localStorage.clear();
    resetAuthState();
    mockGetAll.mockResolvedValue({
      data: [
        { id: 'active', name: 'Active Facility', sector: 'MARITIME', isActive: true, isDeleted: false },
        { id: 'inactive', name: 'Inactive Facility', sector: 'MARITIME', isActive: false, isDeleted: false },
        { id: 'deleted', name: 'Deleted Facility', sector: 'MARITIME', isActive: true, isDeleted: true },
      ],
    });
    act(() => {
      useAuthStore.getState().login('access-a', 'refresh-a', makeUser('user-a', 'company-a'));
    });
    useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
    resetAuthState();
    localStorage.clear();
  });

  it('trigger fills its slot so the name can truncate (a button is otherwise fit-content and overflows a squeezed bar)', () => {
    renderSwitcher();
    expect(screen.getByTestId('facility-switcher-trigger')).toHaveClass('w-full');
  });

  it('hides inactive/deleted rows and preserves status metadata on selection', async () => {
    renderSwitcher();

    await openSwitcher();
    await screen.findByRole('option', { name: /Active Facility/i });

    expect(screen.queryByText('Inactive Facility')).not.toBeInTheDocument();
    expect(screen.queryByText('Deleted Facility')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('option', { name: /Active Facility/i }));
    expect(useFacilityStore.getState().currentFacility).toMatchObject({
      id: 'active',
      isActive: true,
      isDeleted: false,
    });
  });

  it('closes on Escape and returns focus to the trigger (A11Y-08)', async () => {
    renderSwitcher();
    await openSwitcher();
    await screen.findByRole('option', { name: /Active Facility/i });
    const trigger = screen.getByTestId('facility-switcher-trigger');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('option', { name: /Active Facility/i })).not.toBeInTheDocument());
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(trigger);
  });
});

describe('FacilitySwitcher principal/data hydration ordering', () => {
  const facilities = [
    { id: 'facility-a', name: 'Audit A', sector: 'DEFAULT' as const, isActive: true, isDeleted: false },
    { id: 'facility-b', name: 'Audit B', sector: 'MARITIME' as const, isActive: true, isDeleted: false },
  ];

  beforeEach(() => {
    localStorage.clear();
    resetAuthState();
    useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
    mockGetAll.mockResolvedValue({ data: facilities });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
    resetAuthState();
    localStorage.clear();
  });

  it('hydrates when facility data resolves before the authenticated principal', async () => {
    renderSwitcher();
    const trigger = await screen.findByRole('button', { name: /facilities\.selectFacility/i });
    await waitFor(() => expect(mockGetAll).toHaveBeenCalled());
    expect(trigger).toBeDisabled();
    expect(useFacilityStore.getState().currentFacility).toBeNull();

    act(() => {
      useAuthStore.getState().login('access-a', 'refresh-a', makeUser('user-a', 'company-a'));
    });

    await waitFor(() => expect(useFacilityStore.getState().currentFacilityId).toBe('facility-a'));
    await waitFor(() => expect(trigger).toBeEnabled());
    fireEvent.click(trigger);
    await screen.findByRole('option', { name: /Audit A/i });
  });

  it('hydrates when the authenticated principal exists before facility data resolves', async () => {
    let resolveFacilities!: (value: { data: typeof facilities }) => void;
    mockGetAll.mockReturnValue(new Promise((resolve) => {
      resolveFacilities = resolve;
    }));
    act(() => {
      useAuthStore.getState().login('access-a', 'refresh-a', makeUser('user-a', 'company-a'));
    });

    renderSwitcher();
    expect(useFacilityStore.getState().currentFacility).toBeNull();
    await act(async () => {
      resolveFacilities({ data: facilities });
    });

    await waitFor(() => expect(useFacilityStore.getState().currentFacilityId).toBe('facility-a'));
  });

  it('keeps the selector closed until the authoritative facility list is ready', async () => {
    let resolveFacilities!: (value: { data: typeof facilities }) => void;
    mockGetAll.mockReturnValue(new Promise((resolve) => {
      resolveFacilities = resolve;
    }));
    act(() => {
      useAuthStore.getState().login('access-a', 'refresh-a', makeUser('user-a', 'company-a'));
    });

    renderSwitcher();
    const trigger = await screen.findByRole('button', { name: /facilities\.selectFacility/i });
    expect(trigger).toHaveAttribute('data-testid', 'facility-switcher-trigger');
    expect(trigger).toHaveAttribute('data-state', 'loading');
    expect(trigger).not.toHaveAttribute('aria-controls');
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(trigger);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    await act(async () => {
      resolveFacilities({ data: facilities });
    });
    await waitFor(() => expect(trigger).toBeEnabled());
    expect(trigger).toHaveAttribute('aria-busy', 'false');
    expect(trigger).toHaveAttribute('data-state', 'closed');
    fireEvent.click(trigger);
    const listbox = await screen.findByRole('listbox');
    expect(trigger).toHaveAttribute('data-state', 'open');
    expect(listbox).toHaveAttribute('id', 'facility-switcher-listbox');
    expect(await screen.findByRole('option', { name: /Audit A/i })).toBeVisible();
  });

  it('rehydrates isolated persisted selection when principal switches from A to B', async () => {
    writePrincipalValue(PRINCIPAL_STORAGE_NAMESPACE.facilitySelection, {
      companyId: 'company-a',
      userId: 'user-a',
    }, {
      currentFacilityId: 'facility-b',
      currentFacility: facilities[1],
    });
    writePrincipalValue(PRINCIPAL_STORAGE_NAMESPACE.facilitySelection, {
      companyId: 'company-b',
      userId: 'user-b',
    }, {
      currentFacilityId: 'facility-a',
      currentFacility: facilities[0],
    });
    act(() => {
      useAuthStore.getState().login('access-a', 'refresh-a', makeUser('user-a', 'company-a'));
    });
    renderSwitcher();
    await waitFor(() => expect(useFacilityStore.getState().currentFacilityId).toBe('facility-b'));

    act(() => {
      useAuthStore.getState().login('access-b', 'refresh-b', makeUser('user-b', 'company-b'));
    });

    await waitFor(() => expect(useFacilityStore.getState().currentFacilityId).toBe('facility-a'));
  });

  it('does not hydrate any facility while the authenticated principal is null', async () => {
    renderSwitcher();
    const trigger = await screen.findByRole('button', { name: /facilities\.selectFacility/i });
    await waitFor(() => expect(mockGetAll).toHaveBeenCalled());

    expect(trigger).toBeDisabled();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useFacilityStore.getState().currentFacility).toBeNull();
  });
});
