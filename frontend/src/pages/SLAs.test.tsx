import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  slaAPI: {
    list: vi.fn(),
    breaches: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../services/api/sla', () => ({ slaAPI: mocks.slaAPI }));
vi.mock('../store/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'admin-1', role: 'ADMIN' } }),
  isAdmin: () => true,
}));
vi.mock('react-hot-toast', () => ({ default: mocks.toast }));

const translations: Record<string, string> = {
  'sla.title': 'SLA Configurations',
  'sla.subtitle': 'Response and resolution targets',
  'sla.create': 'New SLA',
  'sla.createFirst': 'Create first SLA',
  'sla.empty': 'No SLAs',
  'sla.emptyHint': 'Define the first target',
  'sla.activeBreaches': 'active breaches',
  'sla.breachesHint': 'Targets need attention',
  'sla.responseTime': 'Response target',
  'sla.resolutionTime': 'Resolution target',
  'sla.escalation': 'Escalation',
  'sla.deactivate': 'Deactivate',
  'sla.activate': 'Activate',
  'sla.createTitle': 'Create SLA',
  'sla.editTitle': 'Edit SLA',
  'sla.name': 'Name',
  'sla.namePlaceholder': 'Standard SLA',
  'sla.responseTimeMin': 'Response time (min)',
  'sla.resolutionTimeMin': 'Resolution time (min)',
  'sla.escalationSettings': 'Escalation settings',
  'sla.nameRequired': 'Name is required',
  'sla.invalidTimes': 'Times must be positive',
  'sla.created': 'SLA created',
  'sla.updated': 'SLA updated',
  'sla.createFailed': 'Create failed',
  'sla.updateFailed': 'Update failed',
  'common.active': 'Active',
  'common.inactive': 'Inactive',
  'common.edit': 'Edit',
  'common.cancel': 'Cancel',
  'common.create': 'Create',
  'common.save': 'Save',
  'common.loading': 'Loading',
  'common.loadingError': 'Loading failed',
  'common.minutes': 'minutes',
};

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => translations[key] ?? key }),
}));

import SLAs from './SLAs';

const sla = {
  id: 'sla-1',
  name: 'Critical response',
  responseTimeMin: 30,
  resolutionTimeMin: 120,
  escalation1Pct: 75,
  escalation2Pct: 100,
  escalation3Pct: 150,
  isActive: true,
  facilityId: null,
  companyId: 'company-1',
  createdAt: '2026-07-11T10:00:00.000Z',
  updatedAt: '2026-07-11T10:00:00.000Z',
};

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <SLAs />
    </QueryClientProvider>,
  );
}

describe('SLAs accessible workflows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.slaAPI.list.mockResolvedValue([]);
    mocks.slaAPI.breaches.mockResolvedValue([]);
    mocks.slaAPI.create.mockResolvedValue(sla);
    mocks.slaAPI.update.mockResolvedValue(sla);
  });

  it('exposes the create modal and all advanced inputs through accessible names', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'New SLA' }));
    const dialog = screen.getByRole('dialog', { name: 'Create SLA' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByRole('textbox', { name: /Name/ })).toHaveAttribute('id', 'sla-name');
    expect(within(dialog).getByRole('spinbutton', { name: /Response time/ })).toHaveValue(120);
    expect(within(dialog).getByRole('spinbutton', { name: /Resolution time/ })).toHaveValue(1440);

    await user.click(within(dialog).getByText('Escalation settings'));
    expect(within(dialog).getByRole('spinbutton', { name: 'L1 %' })).toHaveValue(75);
    expect(within(dialog).getByRole('spinbutton', { name: 'L2 %' })).toHaveValue(100);
    expect(within(dialog).getByRole('spinbutton', { name: 'L3 %' })).toHaveValue(150);
  });

  it('creates a valid SLA and closes the modal after success', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'New SLA' }));
    const dialog = screen.getByRole('dialog', { name: 'Create SLA' });

    await user.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'Workshop SLA');
    const response = within(dialog).getByRole('spinbutton', { name: /Response time/ });
    await user.clear(response);
    await user.type(response, '45');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(mocks.slaAPI.create).toHaveBeenCalled());
    expect(mocks.slaAPI.create.mock.calls[0][0]).toEqual(expect.objectContaining({
      name: 'Workshop SLA',
      responseTimeMin: 45,
      resolutionTimeMin: 1440,
    }));
    expect(mocks.toast.success).toHaveBeenCalledWith('SLA created');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Create SLA' })).not.toBeInTheDocument());
  });

  it('enforces manual validation even when native validation is bypassed', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'New SLA' }));
    const dialog = screen.getByRole('dialog', { name: 'Create SLA' });
    const form = within(dialog).getByRole('textbox', { name: /Name/ }).closest('form')!;

    fireEvent.submit(form);
    expect(mocks.toast.error).toHaveBeenCalledWith('Name is required');

    await user.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'Invalid SLA');
    fireEvent.change(within(dialog).getByRole('spinbutton', { name: /Response time/ }), { target: { value: '0' } });
    fireEvent.submit(form);
    expect(mocks.toast.error).toHaveBeenCalledWith('Times must be positive');
    expect(mocks.slaAPI.create).not.toHaveBeenCalled();
  });

  it('renders breach context, opens the populated edit dialog, and toggles status', async () => {
    const user = userEvent.setup();
    mocks.slaAPI.list.mockResolvedValue([sla]);
    mocks.slaAPI.breaches.mockResolvedValue([{ id: 'breach-1' }]);
    renderPage();

    expect(await screen.findByText('Critical response')).toBeInTheDocument();
    expect(screen.getByText('1 active breaches')).toBeInTheDocument();
    expect(screen.getByText('30 minutes')).toBeInTheDocument();
    expect(screen.getByText('2h')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit SLA' });
    expect(within(dialog).getByRole('textbox', { name: /Name/ })).toHaveValue('Critical response');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Edit SLA' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(mocks.slaAPI.update).toHaveBeenCalledWith('sla-1', { isActive: false }));
  });
});
