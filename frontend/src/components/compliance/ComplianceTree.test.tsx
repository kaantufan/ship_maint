import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ComplianceTree } from './ComplianceTree';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

const check = {
    id: 'check-1', requirement: 'Fire doors close', status: 'compliant' as const,
    assessedDate: null, assessedBy: null, notes: null, priority: 'HIGH',
};
const data = [{
    id: 'sec-1', sectionNo: '1', title: 'Fire safety', description: null,
    checks: [], _count: { checks: 0, children: 1 },
    children: [{
        id: 'sec-1-1', sectionNo: '1.1', title: 'Doors', description: null,
        checks: [check], children: [], _count: { checks: 1, children: 0 },
    }],
}];

describe('ComplianceTree', () => {
    it('names each expand control after its section and exposes the expanded state', async () => {
        render(<ComplianceTree data={data} facilityId="facility-1" />);

        const toggle = await screen.findByRole('button', { name: 'common.expand: Fire safety' });
        expect(toggle).toHaveAttribute('type', 'button');
        expect(toggle).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByText('Doors')).not.toBeInTheDocument();

        fireEvent.click(toggle);

        expect(await screen.findByRole('button', { name: 'common.collapse: Fire safety' })).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByText('Doors')).toBeInTheDocument();
    });

    it('omits the expanded state for leaf sections that have nothing to expand', async () => {
        render(<ComplianceTree data={data} facilityId="facility-1" />);
        fireEvent.click(await screen.findByRole('button', { name: 'common.expand: Fire safety' }));

        const leaf = await screen.findByRole('button', { name: 'common.expand: Doors' });
        expect(leaf).not.toHaveAttribute('aria-expanded');
    });

    it('reports a clicked requirement with its section id', async () => {
        const onCheckClick = vi.fn();
        render(<ComplianceTree data={data} facilityId="facility-1" onCheckClick={onCheckClick} />);
        fireEvent.click(await screen.findByRole('button', { name: 'common.expand: Fire safety' }));
        fireEvent.click(await screen.findByRole('button', { name: 'common.expand: Doors' }));

        fireEvent.click(await screen.findByText('Fire doors close'));

        expect(onCheckClick).toHaveBeenCalledWith(check, 'sec-1-1');
    });
});
