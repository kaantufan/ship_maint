import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getSectors, queryState } = vi.hoisted(() => ({
  getSectors: vi.fn(),
  queryState: {
    data: undefined as unknown,
    isLoading: false,
  },
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: { queryFn: () => Promise<unknown> }) => {
    void options.queryFn();
    return queryState;
  },
}));
vi.mock('../../services/api', () => ({
  facilitiesAPI: { getSectors },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: unknown) => (
      fallback === undefined ? key : `${key}:${JSON.stringify(fallback)}`
    ),
  }),
}));

import SectorPresetPreview from './SectorPresetPreview';

const maritime = {
  code: 'MARITIME',
  universalFeatures: [
    'WORK_ORDERS',
    'INVENTORY',
    'DOCUMENTS',
    'MANUALS',
    'NOTIFICATIONS',
    'ANALYTICS',
    'CHECKLIST',
  ],
  sectorFeatures: ['CERTIFICATES', 'SURVEYS', 'COMPLIANCE', 'UNKNOWN_FEATURE'],
  terminology: {
    facility: 'Vessel',
    facilities: 'Vessels',
  },
  defaultFacilityTypes: ['Cargo', 'Tanker', 'Bulk', 'Ro-Ro', 'Passenger'],
};

const defaultPreset = {
  code: 'DEFAULT',
  universalFeatures: ['WORK_ORDERS'],
  sectorFeatures: [],
  terminology: {
    facility: 'Facility',
    facilities: 'Facilities',
  },
  defaultFacilityTypes: ['Plant'],
};

describe('SectorPresetPreview', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryState.data = { data: [maritime, defaultPreset] };
    queryState.isLoading = false;
    getSectors.mockResolvedValue({ data: [] });
  });

  it('shows the placeholder while loading or without a selected sector', () => {
    queryState.isLoading = true;
    const loading = render(<SectorPresetPreview sector="MARITIME" />);
    expect(screen.getByText('facilitySetup.selectSectorToPreview')).toBeTruthy();
    loading.unmount();

    queryState.isLoading = false;
    render(<SectorPresetPreview sector={null} />);
    expect(screen.getByText('facilitySetup.selectSectorToPreview')).toBeTruthy();
    expect(getSectors).toHaveBeenCalled();
  });

  it('renders compact sector modules with known and fallback icons', () => {
    render(<SectorPresetPreview sector="MARITIME" variant="compact" />);

    expect(screen.getByText('facilitySetup.activeModules')).toBeTruthy();
    expect(screen.getByText('modules.certificates')).toBeTruthy();
    expect(screen.getByText('modules.unknown_feature')).toBeTruthy();
    expect(screen.queryByText('facilitySetup.standardModules')).toBeNull();
  });

  it('renders compact standard modules when a missing sector falls back to default', () => {
    render(<SectorPresetPreview sector="NOT_CONFIGURED" variant="compact" />);

    expect(screen.getByText('facilitySetup.standardModules')).toBeTruthy();
  });

  it('renders the full sector preview, overflow count, terminology and templates', () => {
    render(<SectorPresetPreview sector="MARITIME" />);

    expect(screen.getByText('facilitySetup.sectorSpecific')).toBeTruthy();
    expect(screen.getByText('modules.unknown_feature:"Unknown Feature"')).toBeTruthy();
    expect(screen.getByText('+1 common.more')).toBeTruthy();
    expect(screen.getByText('facilitySetup.terminologyNote')).toBeTruthy();
    expect(screen.getByText(/facilitySetup.terminologyPreview/)).toBeTruthy();
    expect(screen.getByText('Cargo')).toBeTruthy();
    expect(screen.getByText('Ro-Ro')).toBeTruthy();
    expect(screen.queryByText('Passenger')).toBeNull();
  });

  it('renders the default full preview without sector terminology', () => {
    render(<SectorPresetPreview sector="DEFAULT" />);

    expect(screen.getByText('facilitySetup.universalModules')).toBeTruthy();
    expect(screen.queryByText('facilitySetup.sectorSpecific')).toBeNull();
    expect(screen.queryByText('facilitySetup.terminologyNote')).toBeNull();
    expect(screen.getByText('Plant')).toBeTruthy();
  });

  it('shows the placeholder when neither requested nor default preset exists', () => {
    queryState.data = { data: [] };
    render(<SectorPresetPreview sector="MARITIME" />);
    expect(screen.getByText('facilitySetup.selectSectorToPreview')).toBeTruthy();
  });
});
