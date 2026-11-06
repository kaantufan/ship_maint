import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import api from '@/api/client';
import FeedbackCenter from '@/pages/FeedbackCenter';
import { renderAt } from '@/test/render';
import type { Feedback } from '@/types/api';

const get = vi.spyOn(api, 'get');
const patch = vi.spyOn(api, 'patch');
const put = vi.spyOn(api, 'put');

afterEach(() => {
  get.mockReset();
  patch.mockReset();
  put.mockReset();
});

const feedback = (over: Partial<Feedback> = {}): Feedback => ({
  id: 'f1',
  type: 'BUG',
  title: 'Export button does nothing',
  description: 'Clicking export has no effect.',
  status: 'NEW',
  adminNote: null,
  userId: 'u1',
  companyId: 'c1',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  user: { id: 'u1', name: 'Ada Lovelace', email: 'ada@example.test' },
  company: { id: 'c1', name: 'Acme Operations' },
  ...over,
});

function serve(feedbacks: Feedback[]) {
  get.mockResolvedValue({
    data: { data: { feedbacks, totalCount: feedbacks.length, page: 1, totalPages: 1 } },
  });
}

async function openFirstRow() {
  const user = userEvent.setup();
  renderAt(<FeedbackCenter />);
  await user.click(await screen.findByText('Export button does nothing'));
  return user;
}

describe('FeedbackCenter slide-over', () => {
  it('shows the feedback details read-only, without status or note editing controls', async () => {
    serve([feedback()]);
    await openFirstRow();

    const panel = screen.getByRole('heading', { name: 'Export button does nothing', level: 2 }).closest('div')!
      .parentElement!.parentElement!;
    expect(within(panel).getByText('Clicking export has no effect.')).toBeInTheDocument();
    expect(within(panel).getByText('Ada Lovelace')).toBeInTheDocument();
    expect(within(panel).getByText('Acme Operations')).toBeInTheDocument();

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByText('Change Status')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save note|resolve|mark reviewed|dismiss/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Admin Note')).not.toBeInTheDocument();
  });

  it('renders an existing admin note as plain text', async () => {
    serve([feedback({ adminNote: 'Reproduced on staging' })]);
    await openFirstRow();

    expect(screen.getByText('Admin Note')).toBeInTheDocument();
    expect(screen.getByText('Reproduced on staging')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('never writes feedback from the admin console', async () => {
    serve([feedback({ adminNote: 'note' })]);
    const user = await openFirstRow();
    await user.keyboard('{Escape}');

    expect(patch).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it('falls back when a feedback item has no description', async () => {
    serve([feedback({ description: '' })]);
    await openFirstRow();

    expect(screen.getByText('No description provided.')).toBeInTheDocument();
  });
});
