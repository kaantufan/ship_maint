import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

const { globalSearch } = vi.hoisted(() => ({ globalSearch: vi.fn() }));

vi.mock('../services/api', () => ({ searchAPI: { global: globalSearch } }));
vi.mock('../hooks/useTerminology', () => ({ useTerminology: () => ({}) }));
vi.mock('../lib/paletteCommands', () => ({ buildPaletteCommands: () => [] }));
vi.mock('../store/facilityStore', () => ({
    useFacilityStore: <T,>(selector: (state: { currentFacility: null; currentFacilityId: null }) => T): T =>
        selector({ currentFacility: null, currentFacilityId: null }),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (_key: string, fallback?: string) => fallback ?? _key }),
}));
vi.mock('../config/capabilityRegistry', () => ({ canUseSearchRecord: () => true }));

import CommandPalette, { RECORD_SEARCH_DEBOUNCE_MS } from './CommandPalette';

const emptyResults = { success: true, data: { workOrders: [], facilities: [], parts: [], personnel: [] } };

describe('CommandPalette record search', () => {
    it('sends one request for a typed word instead of one per keystroke', async () => {
        globalSearch.mockResolvedValue(emptyResults);
        render(
            <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
                <MemoryRouter><CommandPalette /></MemoryRouter>
            </QueryClientProvider>,
        );
        act(() => { fireEvent.keyDown(window, { key: 'k', ctrlKey: true }); });
        const input = await screen.findByRole('textbox');

        for (const text of ['pu', 'pum', 'pump']) fireEvent.change(input, { target: { value: text } });
        expect(globalSearch).not.toHaveBeenCalled();

        await waitFor(() => expect(globalSearch).toHaveBeenCalledTimes(1), { timeout: RECORD_SEARCH_DEBOUNCE_MS * 4 });
        expect(globalSearch).toHaveBeenCalledWith('pump', expect.anything());
    });

    it('is centred by a flex wrapper, not by a translate class that motion transforms would overwrite', async () => {
        render(
            <QueryClientProvider client={new QueryClient()}>
                <MemoryRouter><CommandPalette /></MemoryRouter>
            </QueryClientProvider>,
        );
        act(() => { fireEvent.keyDown(window, { key: 'k', ctrlKey: true }); });
        const panel = (await screen.findByRole('textbox')).closest('.max-w-lg') as HTMLElement;
        expect(panel.className).not.toMatch(/translate/);
        expect(panel.parentElement?.className).toMatch(/inset-x-0.*flex justify-center px-4/);
    });
});
