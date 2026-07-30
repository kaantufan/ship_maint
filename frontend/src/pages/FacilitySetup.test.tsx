import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface MutationOptions {
    mutationFn: (payload: unknown) => Promise<unknown>;
    onSuccess?: (data: { data?: Record<string, unknown> } | Record<string, unknown>) => void;
    onError?: (error: unknown) => void;
}

const {
    navigate,
    createFacility,
    setCurrentFacility,
    toastSuccess,
    toastError,
    mutation,
} = vi.hoisted(() => ({
    navigate: vi.fn(),
    createFacility: vi.fn(),
    setCurrentFacility: vi.fn(),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
    mutation: {
        options: undefined as MutationOptions | undefined,
        mutate: vi.fn(),
        isPending: false,
    },
}));

vi.mock('react-router', () => ({ useNavigate: () => navigate }));
vi.mock('@tanstack/react-query', () => ({
    useMutation: (options: MutationOptions) => {
        mutation.options = options;
        return { mutate: mutation.mutate, isPending: mutation.isPending };
    },
}));
vi.mock('../services/api', () => ({ facilitiesAPI: { create: createFacility } }));
vi.mock('../store/facilityStore', () => ({
    useFacilityStore: (selector: (state: { setCurrentFacility: typeof setCurrentFacility }) => unknown) => (
        selector({ setCurrentFacility })
    ),
}));
vi.mock('react-hot-toast', () => ({
    default: { success: toastSuccess, error: toastError },
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('framer-motion', async () => {
    const React = await vi.importActual<typeof import('react')>('react');
    const Motion = React.forwardRef<HTMLDivElement, Record<string, unknown>>(
        ({ children, custom: _custom, variants: _variants, initial: _initial, animate: _animate,
            exit: _exit, transition: _transition, ...props }, ref) => (
            <div ref={ref} {...props}>{children as React.ReactNode}</div>
        ),
    );
    Motion.displayName = 'Motion';
    return {
        motion: { div: Motion },
        AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    };
});
vi.mock('../components/SectorPicker', () => ({
    default: ({ selectedSector, onSelect }: {
        selectedSector: string | null;
        onSelect: (sector: string) => void;
    }) => (
        <button type="button" onClick={() => onSelect('MARITIME')}>
            sector:{selectedSector ?? 'none'}
        </button>
    ),
}));
vi.mock('../components/facilities/SectorPresetPreview', () => ({
    default: ({ sector, variant }: { sector: string | null; variant?: string }) => (
        <div>preview:{sector ?? 'none'}:{variant ?? 'full'}</div>
    ),
}));

import FacilitySetup from './FacilitySetup';

function advanceToReview() {
    fireEvent.click(screen.getByText('sector:none'));
    fireEvent.click(screen.getByText('facilitySetup.next'));

    const name = screen.getByPlaceholderText('facilitySetup.facilityNamePlaceholder');
    fireEvent.change(name, { target: { value: '  Engine Room  ' } });
    fireEvent.change(screen.getByPlaceholderText('facilitySetup.identifierPlaceholder'), {
        target: { value: ' IMO-123 ' },
    });
    fireEvent.change(screen.getByPlaceholderText('facilitySetup.flagLocationPlaceholder'), {
        target: { value: ' TR ' },
    });
    fireEvent.click(screen.getByText('facilitySetup.next'));
}

describe('FacilitySetup', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mutation.options = undefined;
        mutation.isPending = false;
        createFacility.mockResolvedValue({ data: { id: 'facility-1' } });
    });

    it('navigates the complete wizard, preserves details and emits a normalized payload', async () => {
        render(<FacilitySetup />);

        expect(screen.getByText('facilitySetup.chooseSector')).toBeTruthy();
        const next = screen.getByText('facilitySetup.next').closest('button');
        expect(next?.disabled).toBe(true);
        fireEvent.click(screen.getByText('facilitySetup.cancel'));
        expect(navigate).toHaveBeenCalledWith(-1);

        advanceToReview();
        expect(await screen.findByText('Engine Room')).toBeTruthy();
        expect(screen.getByText('Maritime')).toBeTruthy();
        expect(screen.getByText('IMO-123')).toBeTruthy();
        expect(screen.getByText('TR')).toBeTruthy();
        expect(screen.getByText('preview:MARITIME:compact')).toBeTruthy();

        fireEvent.click(screen.getByText('facilitySetup.back'));
        expect(screen.getByPlaceholderText('facilitySetup.facilityNamePlaceholder')).toBeTruthy();
        fireEvent.click(screen.getByText('facilitySetup.next'));
        await screen.findByText('facilitySetup.reviewConfirm');
        fireEvent.click(screen.getByText('facilitySetup.createFacility'));

        expect(mutation.mutate).toHaveBeenCalledWith({
            name: '  Engine Room  ',
            identifier: 'IMO-123',
            flag: 'TR',
            sector: 'MARITIME',
        });

        const payload = { name: 'Ship', sector: 'MARITIME' };
        await mutation.options?.mutationFn(payload);
        expect(createFacility).toHaveBeenCalledWith(payload);
    });

    it('handles success response shapes, defaults and every API error contract', () => {
        render(<FacilitySetup />);
        expect(mutation.options).toBeTruthy();

        mutation.options?.onSuccess?.({
            data: { id: 'facility-1', name: 'Vessel One', sector: 'MARITIME' },
        });
        expect(setCurrentFacility).toHaveBeenLastCalledWith({
            id: 'facility-1',
            name: 'Vessel One',
            sector: 'MARITIME',
            slaEnabled: false,
            isActive: true,
            isDeleted: false,
        });
        expect(toastSuccess).toHaveBeenCalledWith('facilitySetup.createdSuccess');
        expect(navigate).toHaveBeenCalledWith('/');

        mutation.options?.onSuccess?.({ id: 'facility-2', name: 'Default Vessel' });
        expect(setCurrentFacility).toHaveBeenLastCalledWith(expect.objectContaining({
            id: 'facility-2',
            sector: 'DEFAULT',
        }));

        mutation.options?.onError?.({
            response: { data: { error: { message: 'Nested failure' } } },
        });
        mutation.options?.onError?.({ response: { data: { error: 'Legacy failure' } } });
        mutation.options?.onError?.(new Error('Unknown'));
        expect(toastError).toHaveBeenNthCalledWith(1, 'Nested failure');
        expect(toastError).toHaveBeenNthCalledWith(2, 'Legacy failure');
        expect(toastError).toHaveBeenNthCalledWith(3, 'facilitySetup.createError');
    });

    it('submits empty optional values as undefined and exposes pending state', async () => {
        mutation.isPending = true;
        const { unmount } = render(<FacilitySetup />);
        expect(screen.getByText('facilitySetup.chooseSector')).toBeTruthy();
        unmount();

        mutation.isPending = false;
        render(<FacilitySetup />);
        fireEvent.click(screen.getByText('sector:none'));
        fireEvent.click(screen.getByText('facilitySetup.next'));
        const disabledNext = screen.getByText('facilitySetup.next').closest('button');
        expect(disabledNext?.disabled).toBe(true);

        fireEvent.change(screen.getByPlaceholderText('facilitySetup.facilityNamePlaceholder'), {
            target: { value: 'Basic Facility' },
        });
        await waitFor(() => expect(disabledNext?.disabled).toBe(false));
        fireEvent.click(screen.getByText('facilitySetup.next'));
        await waitFor(() => expect(screen.getByText('Basic Facility')).toBeTruthy());
        fireEvent.click(screen.getByText('facilitySetup.createFacility'));
        expect(mutation.mutate).toHaveBeenCalledWith({
            name: 'Basic Facility',
            identifier: undefined,
            flag: undefined,
            sector: 'MARITIME',
        });
    });
});
