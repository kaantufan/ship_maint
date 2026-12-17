import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import SyncIndicator, { resolveSyncState } from './SyncIndicator';

const network = { isOnline: true };
let pending = 0;
let statuses: string[] = [];

vi.mock('../store/networkStore', () => ({
    useNetworkStore: (selector: (state: { isOnline: boolean }) => unknown) => selector({ isOnline: network.isOnline }),
}));
vi.mock('@tanstack/react-query', () => ({ useIsMutating: () => pending, useMutationState: () => statuses }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => ({ 'offline.offline': 'Offline', 'offline.syncing': 'Syncing', 'offline.upToDate': 'Up to date', 'offline.syncFailed': 'Not saved' }[key] ?? key),
    }),
}));

beforeEach(() => { network.isOnline = true; pending = 0; statuses = []; });

describe('resolveSyncState', () => {
    it('offline wins, pending writes mean syncing, nothing pending is up to date', () => {
        expect(resolveSyncState(false, 0)).toBe('offline');
        expect(resolveSyncState(false, 3)).toBe('offline');
        expect(resolveSyncState(true, 2)).toBe('syncing');
        expect(resolveSyncState(true, 0)).toBe('online');
    });
});

describe('SyncIndicator', () => {
    it('shows the mark state next to its words', () => {
        const { container, rerender } = render(<SyncIndicator />);
        expect(container).toHaveTextContent('Up to date');
        expect(container.querySelector('svg')).toHaveAttribute('data-state', 'online');

        pending = 1;
        rerender(<SyncIndicator />);
        expect(container).toHaveTextContent('Syncing');
        expect(container.querySelector('svg')).toHaveAttribute('data-state', 'syncing');

        pending = 0;
        network.isOnline = false;
        rerender(<SyncIndicator />);
        expect(container).toHaveTextContent('Offline');
        expect(container.querySelector('svg')).toHaveAttribute('data-state', 'offline');
    });

    it('shows "not saved" instead of "up to date" when the latest write failed, at every width', () => {
        statuses = ['success', 'error'];
        const { container } = render(<SyncIndicator />);
        expect(container).toHaveTextContent('Not saved');
        expect(container).not.toHaveTextContent('Up to date');
        expect(container.firstElementChild).not.toHaveClass('max-2xl:hidden');
        expect(container.querySelector('svg')).toHaveClass('text-n-warn');
    });

    it('announces only connection changes, never a plain save', () => {
        const { rerender } = render(<SyncIndicator />);
        expect(screen.getByRole('status')).toBeEmptyDOMElement();

        pending = 1;
        rerender(<SyncIndicator />);
        pending = 0;
        rerender(<SyncIndicator />);
        expect(screen.getByRole('status')).toBeEmptyDOMElement();

        network.isOnline = false;
        rerender(<SyncIndicator />);
        expect(screen.getByRole('status')).toHaveTextContent('Offline');

        network.isOnline = true;
        rerender(<SyncIndicator />);
        expect(screen.getByRole('status')).toHaveTextContent('Up to date');

        pending = 1;
        rerender(<SyncIndicator />);
        pending = 0;
        rerender(<SyncIndicator />);
        expect(screen.getByRole('status')).toBeEmptyDOMElement();
    });

    it('shows plain "up to date" only where its words fit (2xl), the other states at every width', () => {
        const { container, rerender } = render(<SyncIndicator />);
        expect(container.firstElementChild).toHaveClass('max-2xl:hidden');
        pending = 1;
        rerender(<SyncIndicator />);
        expect(container.firstElementChild).not.toHaveClass('max-2xl:hidden');
        pending = 0;
        network.isOnline = false;
        rerender(<SyncIndicator />);
        expect(container.firstElementChild).not.toHaveClass('max-2xl:hidden');
        expect(container.firstElementChild).toHaveTextContent('Offline');
    });

    it('keeps the same mark mounted across states so the halves glide from where they are', () => {
        const { container, rerender } = render(<SyncIndicator />);
        const before = container.querySelector('svg');
        pending = 1;
        rerender(<SyncIndicator />);
        expect(container.querySelector('svg')).toBe(before);
    });
});

describe('connection geometry (index.css)', () => {
    const css = readFileSync(resolve(__dirname, '../index.css'), 'utf8');

    it('keeps offline and syncing positions without the glide under reduced motion', () => {
        const outside = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}\n/g, '');
        expect(outside).toContain("[data-state='offline'] .splice-a {\n    transform: translate(-5.5px, 2.5px);");
        expect(outside).toContain("[data-state='syncing'] .splice-b {\n    transform: translate(2.75px, -1.25px);");
        expect(outside).not.toMatch(/\[data-state='(offline|syncing|online)'\][^{]*\{[^}]*transition/);
    });
});
