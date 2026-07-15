import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import OfflineBanner from './OfflineBanner';

const networkState = {
    isOnline: false,
    wasOffline: false,
};

vi.mock('../hooks/useNetworkStatus', () => ({
    useNetworkStatus: () => networkState,
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => ({
            'offline.offline': 'Offline',
            'offline.readsOnly': 'Cached reads only',
            'offline.reconnected': 'Connection re-established',
        }[key] ?? key),
    }),
}));

beforeEach(() => {
    networkState.isOnline = false;
    networkState.wasOffline = false;
});

describe('OfflineBanner', () => {
    it('shows read-only status without queue or tenant counts', () => {
        render(<OfflineBanner />);
        expect(screen.getByRole('status')).toHaveTextContent('Offline');
        expect(screen.getByText('Cached reads only')).toBeInTheDocument();
        expect(screen.queryByText(/waiting|sync/i)).not.toBeInTheDocument();
    });

    it('shows a reconnected status and no authenticated queue details', () => {
        networkState.isOnline = true;
        networkState.wasOffline = true;
        render(<OfflineBanner />);
        expect(screen.getByRole('status')).toHaveTextContent('Connection re-established');
        expect(screen.queryByText(/action|tenant|sync/i)).not.toBeInTheDocument();
    });

    it('renders nothing while online without a reconnect transition', () => {
        networkState.isOnline = true;
        render(<OfflineBanner />);
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });
});
