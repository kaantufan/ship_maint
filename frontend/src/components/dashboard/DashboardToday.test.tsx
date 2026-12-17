import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import DashboardToday from './DashboardToday';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { part?: string }) => (key === 'dashboard.activityMaintenance' ? `${values?.part} maintenance` : key),
  }),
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
    // Upcoming items are named in the reader's language from the part name.
    expect(screen.getByText('Next task maintenance')).toBeInTheDocument();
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

  it('lists overdue work orders in Critical Attention, linked to the work order, and counts them in the badge', () => {
    render(
      <MemoryRouter>
        <DashboardToday
          overdue={[{ id: 'p1', name: 'Pump', daysOverdue: 2, criticality: 'LOW' }]}
          overdueWorkOrders={[{ id: 'wo-9', workOrderNumber: 'WO-9', title: 'Fix hydraulic leak', facility: 'Dock', priority: 'HIGH', daysOverdue: 4 }]}
          overdueWorkOrderTotal={4}
          actionItems={[]}
          upcoming={[]}
          showActionQueue={false}
        />
      </MemoryRouter>,
    );

    const link = screen.getByRole('link', { name: /Fix hydraulic leak/ });
    expect(link).toHaveAttribute('href', '/work-orders/wo-9');
    expect(link).toHaveTextContent('WO-9 · Dock');
    // 1 overdue part + 4 overdue work orders, even though only the top three rows are shown
    expect(screen.getByText('5')).toBeInTheDocument();
    expect(screen.queryByText('dashboard.allClear')).not.toBeInTheDocument();
  });

  it('shows hours overdue and hours left for equipment due by running hours', () => {
    render(
      <MemoryRouter>
        <DashboardToday
          overdue={[{ id: 'engine', name: 'Main engine', daysOverdue: null, dueByHours: true, hoursOverdue: 20 }]}
          actionItems={[]}
          upcoming={[
            { id: 'later', name: 'Later task', daysRemaining: 12 },
            { id: 'genset', name: 'Generator', daysRemaining: null, dueByHours: true, hoursRemaining: 30 },
          ]}
          showActionQueue={false}
        />
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: /Main engine/ })).toHaveTextContent('runningHours.hoursOverdue');
    const upcomingLinks = screen.getAllByRole('link').filter((link) => link.textContent?.includes('task') || link.textContent?.includes('Generator'));
    expect(upcomingLinks.map((link) => link.textContent)).toEqual([
      expect.stringContaining('runningHours.hoursLeft'),
      expect.stringContaining('Later task'),
    ]);
  });

  it('links Action Center rows to the maintenance record', () => {
    render(
      <MemoryRouter>
        <DashboardToday overdue={[]} actionItems={[{ id: 'rec 1', description: 'Pending approval', status: 'PENDING' }]} upcoming={[]} showActionQueue />
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: /Pending approval/ })).toHaveAttribute('href', '/maintenance?record=rec%201');
  });
});

describe('DashboardToday due-today wording', () => {
  it('says "due today" for an item with 0 days left, as the maintenance plan does', () => {
    render(
      <MemoryRouter>
        <DashboardToday overdue={[]} actionItems={[]} upcoming={[{ id: 'today', name: 'Today task', daysRemaining: 0 }]} showActionQueue={false} />
      </MemoryRouter>,
    );
    const link = screen.getByRole('link', { name: /Today task/ });
    expect(within(link).getByText('maintenancePlan.dueToday')).toBeInTheDocument();
    expect(within(link).queryByText(/0d/)).not.toBeInTheDocument();
  });
});
describe('DashboardToday failed reads', () => {
  it('shows a failed card as a failure with a retry, never as all clear', () => {
    const onRetry = vi.fn();
    render(
      <MemoryRouter>
        <DashboardToday
          overdue={[]}
          actionItems={[]}
          upcoming={upcoming}
          showActionQueue
          failed={{ critical: true, actions: true }}
          onRetry={onRetry}
        />
      </MemoryRouter>,
    );

    expect(screen.queryByText('dashboard.allClear')).not.toBeInTheDocument();
    expect(screen.queryByText('dashboard.inboxZero')).not.toBeInTheDocument();
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toHaveTextContent('dashboard.loadFailed');
    // The card that did load keeps its records.
    expect(screen.getByRole('link', { name: /Next task/ })).toBeInTheDocument();

    fireEvent.click(within(alerts[0]).getByRole('button', { name: 'common.retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('DashboardToday reads still loading', () => {
  it('shows no all-clear and no count on a card whose source has not answered yet', () => {
    render(
      <MemoryRouter>
        <DashboardToday
          overdue={[]}
          actionItems={[]}
          upcoming={upcoming}
          showActionQueue
          loading={{ critical: true, actions: true }}
        />
      </MemoryRouter>,
    );

    expect(screen.queryByText('dashboard.allClear')).not.toBeInTheDocument();
    expect(screen.queryByText('dashboard.inboxZero')).not.toBeInTheDocument();
    expect(document.querySelectorAll('[aria-busy="true"]')).toHaveLength(2);
    // The card that answered shows its records.
    expect(screen.getByRole('link', { name: /Next task/ })).toBeInTheDocument();
  });
});
