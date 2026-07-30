import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getFrameworks, facilityState, queryState } = vi.hoisted(() => ({
  getFrameworks: vi.fn(),
  facilityState: {
    currentFacility: null as null | { id: string; name: string },
  },
  queryState: {
    data: undefined as unknown,
    isLoading: false,
    isError: false,
  },
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: { queryFn: () => Promise<unknown> }) => {
    void options.queryFn();
    return queryState;
  },
}));
vi.mock('../services/api', () => ({
  complianceAPI: { getFrameworks },
}));
vi.mock('../store/facilityStore', () => ({
  useFacilityStore: (selector: (state: typeof facilityState) => unknown) => selector(facilityState),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (
      values ? `${key}:${JSON.stringify(values)}` : key
    ),
  }),
}));
vi.mock('../components/compliance/ComplianceProgressBar', () => ({
  ComplianceProgressBar: ({
    percentage,
    size,
    showLabel,
  }: {
    percentage: number;
    size: string;
    showLabel?: boolean;
  }) => <div data-testid="progress">{percentage}:{size}:{String(showLabel)}</div>,
  ComplianceBadge: ({ percentage, size }: { percentage: number; size: string }) => (
    <div data-testid="badge">{percentage}:{size}</div>
  ),
}));
vi.mock('framer-motion', () => ({
  motion: {
    div: ({
      children,
      initial: _initial,
      animate: _animate,
      transition: _transition,
      ...props
    }: React.HTMLAttributes<HTMLDivElement> & {
      initial?: unknown;
      animate?: unknown;
      transition?: unknown;
    }) => <div {...props}>{children}</div>,
  },
}));

import Compliance from './Compliance';

function renderPage() {
  return render(
    <MemoryRouter>
      <Compliance />
    </MemoryRouter>,
  );
}

describe('Compliance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    facilityState.currentFacility = { id: 'facility-1', name: 'MV Reliable' };
    queryState.data = undefined;
    queryState.isLoading = false;
    queryState.isError = false;
    getFrameworks.mockResolvedValue({ data: [] });
  });

  it('renders loading and error states', () => {
    queryState.isLoading = true;
    const loading = renderPage();
    expect(loading.container.querySelectorAll('.skeleton')).toHaveLength(4);
    loading.unmount();

    queryState.isLoading = false;
    queryState.isError = true;
    renderPage();
    expect(screen.getByText('compliance.errorLoad')).toBeTruthy();
    expect(screen.getByText('compliance.errorRetry')).toBeTruthy();
  });

  it('requires a facility and links to facility management', () => {
    facilityState.currentFacility = null;
    renderPage();

    expect(screen.getByText('compliance.selectFacility')).toBeTruthy();
    expect(screen.getByRole('link', { name: /compliance.manageFacilitiesCta/ }))
      .toHaveAttribute('href', '/facilities');
    expect(getFrameworks).toHaveBeenCalledWith(undefined);
  });

  it('renders the no-framework state with zeroed statistics', () => {
    queryState.data = { data: [] };
    renderPage();

    expect(screen.getByText('compliance.emptyTitle')).toBeTruthy();
    expect(screen.getByText('compliance.emptyHint')).toBeTruthy();
    expect(screen.getByText('compliance.checksCompliant:{"compliant":0,"total":0}')).toBeTruthy();
    expect(screen.getByTestId('progress')).toHaveTextContent('0:lg:undefined');
    expect(screen.getAllByText('0')).toHaveLength(2);
    expect(getFrameworks).toHaveBeenCalledWith('facility-1');
  });

  it('calculates aggregate compliance and renders every framework presentation path', () => {
    queryState.data = {
      data: [
        {
          id: 'ism',
          code: 'ISM',
          version: '1',
          description: 'Safety management',
          isActive: true,
          totalSections: 2,
          totalChecks: 10,
          compliantChecks: 5,
          compliancePercentage: 50,
          createdAt: '2026-01-01',
          updatedAt: '2026-01-02',
        },
        {
          id: 'solas',
          code: 'SOLAS',
          version: '2',
          description: 'Safety of life at sea',
          isActive: true,
          totalSections: 1,
          totalChecks: 0,
          compliantChecks: 0,
          compliancePercentage: 90,
          createdAt: '2026-01-01',
          updatedAt: '2026-01-02',
        },
        {
          id: 'marpol',
          code: 'MARPOL',
          version: '3',
          description: 'Pollution prevention',
          isActive: true,
          totalSections: 3,
          totalChecks: 20,
          compliantChecks: 0,
          compliancePercentage: 0,
          createdAt: '2026-01-01',
          updatedAt: '2026-01-02',
        },
        {
          id: 'mlc',
          code: 'MLC',
          version: '4',
          description: 'Maritime labour',
          isActive: true,
          totalSections: 4,
          totalChecks: 5,
          compliantChecks: 2,
          compliancePercentage: 39,
          createdAt: '2026-01-01',
          updatedAt: '2026-01-02',
        },
        {
          id: 'custom',
          code: 'CUSTOM',
          version: '5',
          description: 'Company framework',
          isActive: true,
          totalSections: 5,
          totalChecks: 5,
          compliantChecks: 5,
          compliancePercentage: 100,
          createdAt: '2026-01-01',
          updatedAt: '2026-01-02',
        },
      ],
    };

    renderPage();

    expect(screen.getByText('MV Reliable — compliance.frameworkCount:{"count":5}')).toBeTruthy();
    expect(screen.getByText('compliance.checksCompliant:{"compliant":12,"total":40}')).toBeTruthy();
    expect(screen.getAllByTestId('progress')[0]).toHaveTextContent('30:lg:undefined');
    expect(screen.getAllByText('compliance.actionRequired')).toHaveLength(2);
    expect(screen.getByRole('link', { name: /ISM/ })).toHaveAttribute(
      'href',
      '/compliance/ism?facilityId=facility-1',
    );
    expect(screen.getByRole('link', { name: /CUSTOM/ })).toHaveAttribute(
      'href',
      '/compliance/custom?facilityId=facility-1',
    );
    expect(screen.getAllByTestId('badge')).toHaveLength(5);
  });
});
