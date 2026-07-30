import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    navigate,
    createFacility,
    seedDemoData,
    completeOnboarding,
    setCurrentFacility,
    toastSuccess,
    toastError,
} = vi.hoisted(() => ({
    navigate: vi.fn(),
    createFacility: vi.fn(),
    seedDemoData: vi.fn(),
    completeOnboarding: vi.fn(),
    setCurrentFacility: vi.fn(),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
}));

vi.mock('react-router', () => ({ useNavigate: () => navigate }));
vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: { user: { name: string } | null }) => unknown) => (
        selector({ user: { name: 'Ada' } })
    ),
}));
vi.mock('../store/facilityStore', () => ({
    useFacilityStore: (selector: (state: { setCurrentFacility: typeof setCurrentFacility }) => unknown) => (
        selector({ setCurrentFacility })
    ),
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'vessel' }),
}));
vi.mock('../services/api', () => ({
    facilitiesAPI: { create: createFacility },
    demoAPI: { seedDemoData, completeOnboarding },
}));
vi.mock('react-hot-toast', () => ({
    default: { success: toastSuccess, error: toastError },
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, values?: Record<string, unknown>) => {
            if (key === 'onboarding.steps.welcome|sector|firstFacility|team|done') {
                return 'Welcome | Sector | Facility | Team | Done';
            }
            return values ? `${key}:${JSON.stringify(values)}` : key;
        },
    }),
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
            onboarding-sector:{selectedSector ?? 'none'}
        </button>
    ),
}));
vi.mock('../components/NerythLogo', () => ({
    default: () => <span>logo</span>,
}));

import Onboarding from './Onboarding';

function reachFacilityStep() {
    fireEvent.click(screen.getByText('onboarding.letsStart'));
    expect(screen.getByText('onboarding.chooseSector')).toBeTruthy();
    const continueButton = screen.getByText('onboarding.continue').closest('button');
    expect(continueButton?.disabled).toBe(true);
    fireEvent.click(screen.getByText('onboarding-sector:none'));
    fireEvent.click(screen.getByText('onboarding.continue'));
}

async function submitFacility() {
    fireEvent.change(screen.getByPlaceholderText('onboarding.facilityNamePlaceholder'), {
        target: { value: 'Vessel Alpha' },
    });
    fireEvent.change(screen.getByPlaceholderText('IMO-1234567'), {
        target: { value: 'IMO-7654321' },
    });
    fireEvent.change(screen.getByPlaceholderText('onboarding.flagPlaceholder'), {
        target: { value: 'TR' },
    });
    fireEvent.click(screen.getByText('facilities.create'));
    await waitFor(() => expect(createFacility).toHaveBeenCalled());
}

async function reachDoneStep() {
    reachFacilityStep();
    await submitFacility();
    await screen.findByText('onboarding.inviteTeam');
    fireEvent.click(screen.getByText('onboarding.continue'));
    await screen.findByText('onboarding.everythingReady');
}

describe('Onboarding', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        createFacility.mockResolvedValue({
            data: { id: 'facility-1', name: 'Vessel Alpha', sector: 'MARITIME' },
        });
        seedDemoData.mockResolvedValue({ data: { facilities: 3, parts: 9 } });
        completeOnboarding.mockResolvedValue({});
    });

    it('completes the full setup, demo seed and dashboard transition', async () => {
        render(<Onboarding />);

        expect(screen.getByText('onboarding.welcomeUser:{"name":"Ada"}')).toBeTruthy();
        fireEvent.click(screen.getByText('onboarding.skip'));
        expect(navigate).toHaveBeenCalledWith('/');

        reachFacilityStep();
        fireEvent.click(screen.getByText('common.back'));
        expect(screen.getByText('onboarding.chooseSector')).toBeTruthy();
        fireEvent.click(screen.getByText('onboarding.continue'));

        fireEvent.click(screen.getByText('facilities.create'));
        expect(await screen.findByText('facilities.nameRequired:{"facility":"vessel"}')).toBeTruthy();
        await submitFacility();

        await screen.findByText('onboarding.inviteTeam');
        expect(createFacility).toHaveBeenCalledWith({
            name: 'Vessel Alpha',
            identifier: 'IMO-7654321',
            flag: 'TR',
            sector: 'MARITIME',
        });
        expect(setCurrentFacility).toHaveBeenCalledWith({
            id: 'facility-1',
            name: 'Vessel Alpha',
            sector: 'MARITIME',
            slaEnabled: false,
            isActive: true,
            isDeleted: false,
        });
        expect(toastSuccess).toHaveBeenCalledWith('onboarding.facilityCreated');

        fireEvent.click(screen.getByText('common.back'));
        expect(screen.getByText('onboarding.facilityCreated')).toBeTruthy();
        fireEvent.click(screen.getByText('onboarding.continue'));
        fireEvent.click(screen.getByText('onboarding.continue'));
        await screen.findByText('onboarding.everythingReady');

        fireEvent.click(screen.getByRole('button', { name: 'settings.demo.load' }));
        await waitFor(() => expect(seedDemoData).toHaveBeenCalledOnce());
        expect(toastSuccess).toHaveBeenCalledWith(
            'onboarding.demoLoaded:{"facilities":3,"parts":9}',
        );

        fireEvent.click(screen.getByText('welcome.goToDashboard'));
        await waitFor(() => expect(completeOnboarding).toHaveBeenCalledOnce());
        expect(toastSuccess).toHaveBeenCalledWith('onboarding.setupComplete');
        expect(navigate).toHaveBeenCalledWith('/');
    });

    it('reports facility and demo errors, permits retries, and fails open to the dashboard', async () => {
        createFacility
            .mockRejectedValueOnce({ response: { data: { error: 'Facility rejected' } } })
            .mockResolvedValueOnce({
                data: { id: 'facility-2', name: 'Retry Vessel', sector: undefined },
            });
        seedDemoData.mockRejectedValueOnce({
            response: { data: { error: 'Seed rejected' } },
        });
        completeOnboarding.mockRejectedValueOnce(new Error('offline'));
        render(<Onboarding />);

        reachFacilityStep();
        await submitFacility();
        await waitFor(() => expect(toastError).toHaveBeenCalledWith('Facility rejected'));
        fireEvent.click(screen.getByText('facilities.create'));
        await screen.findByText('onboarding.inviteTeam');
        expect(setCurrentFacility).toHaveBeenCalledWith(expect.objectContaining({
            id: 'facility-2',
            sector: 'DEFAULT',
        }));

        fireEvent.click(screen.getByText('onboarding.continue'));
        await screen.findByText('onboarding.everythingReady');
        fireEvent.click(screen.getByRole('button', { name: 'settings.demo.load' }));
        await waitFor(() => expect(toastError).toHaveBeenCalledWith('Seed rejected'));

        fireEvent.click(screen.getByText('welcome.goToDashboard'));
        await waitFor(() => expect(completeOnboarding).toHaveBeenCalledOnce());
        expect(navigate).toHaveBeenCalledWith('/');
    });

    it('uses safe fallback messages and demo counts for malformed failures and sparse results', async () => {
        createFacility.mockRejectedValueOnce(new Error('network'));
        render(<Onboarding />);
        reachFacilityStep();
        await submitFacility();
        await waitFor(() => {
            expect(toastError).toHaveBeenCalledWith('onboarding.createFacilityFailed');
        });
    });

    it('uses default demo counts when the API omits them', async () => {
        seedDemoData.mockResolvedValueOnce({ data: {} });
        render(<Onboarding />);
        await reachDoneStep();

        fireEvent.click(screen.getByRole('button', { name: 'settings.demo.load' }));
        await waitFor(() => {
            expect(toastSuccess).toHaveBeenCalledWith(
                'onboarding.demoLoaded:{"facilities":2,"parts":6}',
            );
        });
    });
});
