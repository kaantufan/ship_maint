import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    queryResult: {
        data: undefined as unknown,
        isLoading: false,
        isError: false,
    },
}));

vi.mock('@tanstack/react-query', () => ({
    useQuery: () => mocks.queryResult,
}));
vi.mock('../services/api', () => ({
    facilitiesAPI: { getSectors: vi.fn() },
}));
vi.mock('framer-motion', async () => {
    const React = await vi.importActual<typeof import('react')>('react');
    const MotionDiv = React.forwardRef<HTMLDivElement, Record<string, any>>(
        ({
            children,
            initial: _initial,
            animate: _animate,
            exit: _exit,
            transition: _transition,
            ...props
        }, ref) => <div ref={ref} {...props}>{children}</div>,
    );
    MotionDiv.displayName = 'MotionDiv';
    return {
        motion: { div: MotionDiv },
        AnimatePresence: ({ children }: { children: unknown }) => children,
    };
});

import CountrySelect from './CountrySelect';
import Drawer from './Drawer';
import SectorPicker from './SectorPicker';
import { countries } from '../data/countries';

describe('country selection', () => {
    it('keeps the country catalog unique by both code and name', () => {
        expect(new Set(countries.map((country) => country.code)).size).toBe(countries.length);
        expect(new Set(countries.map((country) => country.name)).size).toBe(countries.length);
    });

    it('opens, filters both groups, selects, clears, and outside-closes', () => {
        const onChange = vi.fn();
        const { rerender } = render(
            <CountrySelect value="PA" onChange={onChange} />,
        );
        expect(screen.getByText('Panama')).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: /Panama/ }));
        expect(screen.getByText('countrySelect.maritimeGroup')).toBeTruthy();
        expect(screen.getByText('countrySelect.allGroup')).toBeTruthy();

        const search = screen.getByPlaceholderText('countrySelect.searchPlaceholder');
        fireEvent.change(search, { target: { value: 'afghan' } });
        expect(screen.getByText('Afghanistan')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: /Afghanistan/ }));
        expect(onChange).toHaveBeenCalledWith('Afghanistan');

        rerender(<CountrySelect value="Panama" onChange={onChange} />);
        const trigger = screen.getByRole('button', { name: /Panama/ });
        const nestedClear = trigger.querySelector('button') as HTMLButtonElement;
        fireEvent.click(nestedClear);
        expect(onChange).toHaveBeenCalledWith('');

        rerender(<CountrySelect value="" onChange={onChange} placeholder="Choose flag" />);
        fireEvent.click(screen.getByRole('button', { name: /Choose flag/ }));
        fireEvent.change(
            screen.getByPlaceholderText('countrySelect.searchPlaceholder'),
            { target: { value: 'no-country-will-match' } },
        );
        expect(screen.getByText('countrySelect.noResults')).toBeTruthy();
        fireEvent.mouseDown(document.body);
        expect(screen.queryByText('countrySelect.noResults')).toBeNull();
    });

    it('uses translated fallback, handles unknown values, and stays closed while disabled', () => {
        const onChange = vi.fn();
        const { rerender } = render(
            <CountrySelect value="UNKNOWN" onChange={onChange} />,
        );
        expect(screen.getByText('facilities.selectCountry')).toBeTruthy();
        fireEvent.click(screen.getByRole('button'));
        fireEvent.click(screen.getAllByRole('button')[0]);

        rerender(<CountrySelect value="" onChange={onChange} disabled />);
        fireEvent.click(screen.getByRole('button'));
        expect(screen.queryByPlaceholderText('countrySelect.searchPlaceholder')).toBeNull();
    });
});

describe('sector picker', () => {
    beforeEach(() => {
        mocks.queryResult = {
            data: undefined,
            isLoading: false,
            isError: false,
        };
    });

    it('renders loading and error states', () => {
        mocks.queryResult.isLoading = true;
        const { rerender } = render(
            <SectorPicker selectedSector={null} onSelect={vi.fn()} />,
        );
        expect(document.querySelector('.animate-spin')).toBeTruthy();

        mocks.queryResult = {
            data: undefined,
            isLoading: false,
            isError: true,
        };
        rerender(<SectorPicker selectedSector={null} onSelect={vi.fn()} />);
        expect(screen.getByText('facilitySetup.sectorPickerError')).toBeTruthy();
    });

    it('normalizes API sectors, descriptions, selection, tooltips, and unknown metadata', () => {
        const onSelect = vi.fn();
        mocks.queryResult = {
            data: {
                data: [
                    'MARITIME',
                    {
                        code: 'CUSTOM_SECTOR',
                        name: 'Custom',
                        description: 'API description',
                    },
                    {
                        code: 'AVIATION',
                        name: 'Aviation',
                    },
                ],
            },
            isLoading: false,
            isError: false,
        };
        render(
            <SectorPicker selectedSector="MARITIME" onSelect={onSelect} />,
        );
        const maritime = screen.getByRole('button', { name: /Maritime/ });
        fireEvent.mouseEnter(maritime);
        expect(screen.getAllByText('Ships, vessels, and port facilities')).toHaveLength(2);
        fireEvent.mouseLeave(maritime);
        fireEvent.focus(maritime);
        fireEvent.blur(maritime);
        fireEvent.click(maritime);
        expect(onSelect).toHaveBeenCalledWith('MARITIME');

        const custom = screen.getByRole('button', { name: /Custom Sector/ });
        fireEvent.mouseEnter(custom);
        expect(screen.getAllByText('API description').length).toBeGreaterThan(0);
        fireEvent.click(custom);
        expect(onSelect).toHaveBeenCalledWith('CUSTOM_SECTOR');
    });

    it('falls back to every built-in sector when API data is not an array', () => {
        mocks.queryResult = {
            data: { data: { invalid: true } },
            isLoading: false,
            isError: false,
        };
        render(<SectorPicker selectedSector={null} onSelect={vi.fn()} />);
        expect(screen.getAllByRole('button')).toHaveLength(11);
    });
});

describe('drawer', () => {
    beforeEach(() => {
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
            callback(0);
            return 1;
        });
        document.getElementById('drawer-portal-root')?.remove();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        document.getElementById('drawer-portal-root')?.remove();
        document.body.style.overflow = '';
    });

    it('creates its portal, locks scroll, traps tabs, and restores trigger focus', () => {
        const onClose = vi.fn();
        const trigger = document.createElement('button');
        trigger.textContent = 'Trigger';
        document.body.appendChild(trigger);
        trigger.focus();

        const { unmount } = render(
            <Drawer
                isOpen
                onClose={onClose}
                title="Edit asset"
                width="lg"
                footer={<button>Save</button>}
            >
                <button>First</button>
                <input aria-label="Middle" />
            </Drawer>,
        );
        expect(document.getElementById('drawer-portal-root')).toBeTruthy();
        expect(screen.getByRole('dialog')).toBeTruthy();
        expect(document.body.style.overflow).toBe('hidden');

        const first = screen.getByLabelText('Close drawer');
        const last = screen.getByText('Save');
        first.focus();
        fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
        expect(document.activeElement).toBe(last);
        last.focus();
        fireEvent.keyDown(document, { key: 'Tab' });
        expect(document.activeElement).toBe(first);
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);

        unmount();
        expect(document.activeElement).toBe(trigger);
        trigger.remove();
    });

    it('closes on overlay and button but not on panel content', () => {
        const onClose = vi.fn();
        render(
            <Drawer isOpen onClose={onClose} title="Drawer" width="sm">
                <span>Inside</span>
            </Drawer>,
        );
        const dialog = screen.getByRole('dialog');
        fireEvent.click(screen.getByText('Inside'));
        expect(onClose).not.toHaveBeenCalled();
        fireEvent.click(dialog);
        expect(onClose).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByLabelText('Close drawer'));
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    it('renders closed without focusables and reuses an existing portal', () => {
        const portal = document.createElement('div');
        portal.id = 'drawer-portal-root';
        document.body.appendChild(portal);
        const { rerender } = render(
            <Drawer isOpen={false} onClose={vi.fn()} title="Closed">
                None
            </Drawer>,
        );
        expect(screen.queryByRole('dialog')).toBeNull();
        rerender(
            <Drawer isOpen onClose={vi.fn()} title="Empty" width="md">
                <span>No controls</span>
            </Drawer>,
        );
        fireEvent.keyDown(document, { key: 'Tab' });
        expect(screen.getByText('No controls')).toBeTruthy();
    });
});
