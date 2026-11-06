import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import LastActions from './LastActions';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../lib/dateLocale', () => ({ getDateLocale: () => undefined }));
vi.mock('./StatusBadge', () => ({ default: ({ status }: { status: string }) => <span>{status}</span> }));

const base = { facilityName: 'Plant A', performedBy: 'Ayse', performedAt: '2026-11-01T10:00:00Z', status: 'OPEN' };

describe('LastActions', () => {
    it('translates the work-order type enum but leaves maintenance subtitles (part names) untouched', () => {
        render(
            <MemoryRouter>
                <LastActions
                    actions={[
                        { ...base, id: 'w1', type: 'workOrder', title: 'Fix pump', subtitle: 'PLANNED' },
                        { ...base, id: 'm1', type: 'maintenance', title: 'Oil change', subtitle: 'PLANNED' },
                    ]}
                />
            </MemoryRouter>,
        );

        expect(screen.getByText('workOrders.planned')).toBeInTheDocument();
        expect(screen.queryAllByText('PLANNED')).toHaveLength(1);
    });

    it('omits the performer when the API hides it (REQUESTER)', () => {
        const { container } = render(
            <MemoryRouter>
                <LastActions actions={[{ ...base, performedBy: null, id: 'w1', type: 'workOrder', title: 'Fix pump', subtitle: 'PLANNED' }]} />
            </MemoryRouter>,
        );

        expect(screen.getByText('Fix pump')).toBeInTheDocument();
        expect(container.textContent).not.toMatch(/Ayse|null/);
    });
});
