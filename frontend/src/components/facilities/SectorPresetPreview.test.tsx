import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { isModuleHidden } from '../../config/capabilityRegistry';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('../../services/api', () => ({
    facilitiesAPI: {
        getSectors: vi.fn().mockResolvedValue({
            data: [{
                code: 'MARITIME',
                universalFeatures: ['CHECKLIST', 'RANKS'],
                sectorFeatures: ['CERTIFICATES', 'COMPLIANCE'],
                terminology: { facility: 'Vessel', facilities: 'Vessels' },
                defaultFacilityTypes: ['Bulk Carrier'],
                defaultMaintenanceTypes: ['Planned'],
            }],
        }),
    },
}));

import SectorPresetPreview from './SectorPresetPreview';

describe('SectorPresetPreview', () => {
    it.each(['full', 'compact'] as const)('does not advertise hidden modules in the %s preview', async (variant) => {
        render(
            <QueryClientProvider client={new QueryClient()}>
                <SectorPresetPreview sector="MARITIME" variant={variant} />
            </QueryClientProvider>,
        );

        expect(await screen.findByText('modules.certificates')).toBeInTheDocument();
        expect(screen.queryByText('modules.compliance') !== null).toBe(!isModuleHidden('compliance'));
        if (variant === 'full') {
            expect(screen.getByText('modules.ranks')).toBeInTheDocument();
            expect(screen.queryByText('modules.checklist') !== null).toBe(!isModuleHidden('checklists'));
        }
    });
});
