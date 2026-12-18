import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getAll } = vi.hoisted(() => ({ getAll: vi.fn() }));
vi.mock('../../services/api', () => ({ workOrdersAPI: { getAll } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../lib/dateLocale', () => ({ getDateLocale: () => undefined }));

import WaitingList from './WaitingList';

const order = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  workOrderNumber: `WO-${id}`,
  title: `Job ${id}`,
  dueDate: '2026-12-16T09:00:00.000Z',
  facility: { name: 'North Plant' },
  system: { name: 'Pump' },
  ...extra,
});

function renderList(facilityId?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WaitingList facilityId={facilityId} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const answer = (overdue: unknown[], soon: unknown[]) =>
  getAll.mockImplementation(async (params: { due: string }) => ({ data: params.due === 'overdue' ? overdue : soon }));

describe('WaitingList', () => {
  beforeEach(() => {
    getAll.mockReset();
  });

  it('lists overdue work before work due this week, each row a link to its work order', async () => {
    answer([order('a'), order('b')], [order('c')]);
    renderList('facility-1');

    await screen.findByText('Job a');
    const links = within(screen.getByRole('region', { name: 'dashboard.waiting.title' })).getAllByRole('link');
    // The first link is "See all"; the rest are the rows.
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/work-orders', '/work-orders/a', '/work-orders/b', '/work-orders/c']);
    expect(links[1]).toHaveTextContent('Job a');
    expect(links[1]).toHaveTextContent('WO-a · Pump · North Plant');
    expect(links[1]).toHaveTextContent('dashboard.room.legend.overdue');
    expect(links[3]).toHaveTextContent('dashboard.room.legend.soon');
    expect(links[1]).toHaveTextContent('16 Dec 2026');
    expect(links[1]).toHaveTextContent('dashboard.room.openJob');
    expect(getAll).toHaveBeenCalledWith({ limit: 8, facilityId: 'facility-1', due: 'overdue' });
    expect(getAll).toHaveBeenCalledWith({ limit: 8, facilityId: 'facility-1', due: 'week' });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows at most eight rows and leaves out missing system and facility names', async () => {
    answer(Array.from({ length: 6 }, (_, i) => order(`o${i}`)), [order('s1', { system: null, facility: null, workOrderNumber: undefined, dueDate: null }), order('s2'), order('s3')]);
    renderList(undefined);

    await screen.findByText('Job o0');
    expect(screen.getAllByRole('listitem')).toHaveLength(8);
    expect(screen.queryByText('Job s3')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Job s1/ })).toHaveTextContent('—');
    expect(getAll).toHaveBeenCalledWith({ limit: 8, facilityId: undefined, due: 'overdue' });
  });

  it('says nothing is waiting only when both reads answered empty', async () => {
    answer([], []);
    renderList('facility-1');

    expect(await screen.findByText('dashboard.waiting.empty')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'dashboard.waiting.seeAll' })).toHaveAttribute('href', '/work-orders');
  });

  it('shows a skeleton while the reads are pending', () => {
    getAll.mockReturnValue(new Promise(() => undefined));
    const { container } = renderList('facility-1');

    expect(container.querySelector('.skeleton')).toBeInTheDocument();
    expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument();
    expect(screen.queryByText('dashboard.waiting.empty')).not.toBeInTheDocument();
  });

  it('shows an error with a retry, never an empty list, when either read fails', async () => {
    getAll.mockImplementation(async (params: { due: string }) => {
      if (params.due === 'week') throw new Error('Network Error');
      return { data: [order('a')] };
    });
    renderList('facility-1');

    expect(await screen.findByText('dashboard.waiting.loadFailed')).toBeInTheDocument();
    expect(screen.queryByText('dashboard.waiting.empty')).not.toBeInTheDocument();
    expect(screen.queryByText('Job a')).not.toBeInTheDocument();

    answer([order('a')], []);
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    expect(await screen.findByText('Job a')).toBeInTheDocument();
    expect(screen.queryByText('dashboard.waiting.loadFailed')).not.toBeInTheDocument();
  });

  it('keeps the rows and warns once when a background refresh fails', async () => {
    answer([order('a')], []);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <WaitingList facilityId="facility-1" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText('Job a');

    getAll.mockRejectedValue(new Error('Network Error'));
    await client.refetchQueries({ type: 'active' });

    await waitFor(() => expect(screen.getByText('common.refreshFailed')).toBeInTheDocument());
    expect(screen.getByText('Job a')).toBeInTheDocument();
  });
});
