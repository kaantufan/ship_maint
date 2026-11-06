import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import DashboardToday from './DashboardToday';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const overdue = [
  { id: 'old-low', name: 'Low priority', daysOverdue: 20, criticality: 'LOW' },
  { id: 'new-critical', name: 'Critical priority', daysOverdue: 2, criticality: 'CRITICAL' },
];
const actions = [
  { id: 'rejected', description: 'Rejected record', status: 'REJECTED' },
  { id: 'pending', description: 'Pending approval', status: 'PENDING' },
];
const upcoming = [
  { id: 'later', name: 'Later task', daysRemaining: 12 },
  { id: 'next', name: 'Next task', daysRemaining: 1 },
];

function renderToday(showActionQueue: boolean) {
  return render(
    <MemoryRouter>
      <DashboardToday
        overdue={overdue}
        actionItems={actions}
        upcoming={upcoming}
        showActionQueue={showActionQueue}
      />
    </MemoryRouter>,
  );
}

describe('DashboardToday priority hierarchy', () => {
  it('orders critical, actionable and upcoming records by decision priority', () => {
    renderToday(true);

    const section = screen.getByRole('region', { name: 'dashboard.today' });
    const links = within(section).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual([
      expect.stringContaining('Critical priority'),
      expect.stringContaining('Low priority'),
      expect.stringContaining('Pending approval'),
      expect.stringContaining('Rejected record'),
      expect.stringContaining('Next task'),
      expect.stringContaining('Later task'),
    ]);
  });

  it('omits the action queue for read-only roles', () => {
    renderToday(false);

    expect(screen.queryByText('dashboard.actionCenter')).not.toBeInTheDocument();
    expect(screen.queryByText('Pending approval')).not.toBeInTheDocument();
    expect(screen.getByText('Critical priority')).toBeInTheDocument();
    expect(screen.getByText('Next task')).toBeInTheDocument();
  });

  it('badges show the full count even when only the top three rows are listed', () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ id: `o${i}`, name: `Overdue ${i}`, daysOverdue: i + 1 }));
    render(
      <MemoryRouter>
        <DashboardToday overdue={many} actionItems={[]} upcoming={[]} showActionQueue={false} />
      </MemoryRouter>,
    );

    expect(screen.getAllByText(/^Overdue \d$/)).toHaveLength(3);
    expect(screen.getByText('5')).toBeInTheDocument();
  });
});
