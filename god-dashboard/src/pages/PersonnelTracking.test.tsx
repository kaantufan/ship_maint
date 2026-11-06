import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import api from '@/api/client';
import PersonnelTracking from '@/pages/PersonnelTracking';
import { renderAt } from '@/test/render';
import type { Personnel } from '@/types/api';

const get = vi.spyOn(api, 'get');
const put = vi.spyOn(api, 'put');

const person = (over: Partial<Personnel> = {}): Personnel => ({
  id: 'p1',
  name: 'Grace Hopper',
  email: 'grace@example.test',
  role: 'TECHNICIAN',
  status: 'APPROVED',
  isActive: true,
  companyId: 'c1',
  companyName: 'Acme Operations',
  rankName: null,
  lastLoginAt: null,
  actionCount: 0,
  createdAt: new Date().toISOString(),
  ...over,
});

function serve(personnel: Personnel[]) {
  get.mockImplementation(async (url: string) => {
    if (url === '/admin/god/personnel') {
      return { data: { data: personnel, pagination: { page: 1, limit: 15, total: personnel.length, totalPages: 1 } } };
    }
    if (url === '/admin/god/users/activity-hours') return { data: { data: { heatmap: [] } } };
    return { data: { data: [], pagination: { page: 1, limit: 100, total: 0, totalPages: 1 } } };
  });
}

const lastPersonnelParams = () => {
  const calls = get.mock.calls.filter(([url]) => url === '/admin/god/personnel');
  return calls[calls.length - 1]?.[1]?.params;
};

const optionLabels = (select: HTMLElement) =>
  within(select).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);

beforeEach(() => serve([person()]));

afterEach(() => {
  get.mockReset();
  put.mockReset();
});

describe('PersonnelTracking roles', () => {
  it('filters by the tenant roles the backend accepts and sends the chosen role', async () => {
    const user = userEvent.setup();
    renderAt(<PersonnelTracking />);
    const roleFilter = await screen.findByRole('combobox', { name: 'Role' });

    expect(optionLabels(roleFilter)).toEqual(['', 'SUPER_ADMIN', 'ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER']);

    await user.selectOptions(roleFilter, 'MANAGER');

    await waitFor(() => expect(lastPersonnelParams()).toMatchObject({ role: 'MANAGER', page: 1 }));
  });

  async function openEditor(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByText('Grace Hopper'));
    await user.click(await screen.findByRole('button', { name: 'Update Profile' }));
    return screen.getByText('Role', { selector: 'label' }).nextElementSibling as HTMLElement;
  }

  it('does not offer tenant SUPER_ADMIN when editing someone who does not hold it', async () => {
    const user = userEvent.setup();
    renderAt(<PersonnelTracking />);

    const select = await openEditor(user);

    expect(optionLabels(select)).toEqual(['ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER']);
    expect(select).toHaveValue('TECHNICIAN');
  });

  it('keeps SUPER_ADMIN only to display a legacy holder\'s current role', async () => {
    serve([person({ role: 'SUPER_ADMIN' })]);
    const user = userEvent.setup();
    renderAt(<PersonnelTracking />);

    const select = await openEditor(user);

    expect(optionLabels(select)).toContain('SUPER_ADMIN');
    expect(select).toHaveValue('SUPER_ADMIN');
  });

  it('saves a changed role through the god users endpoint', async () => {
    put.mockResolvedValue({ data: { data: {} } });
    const user = userEvent.setup();
    renderAt(<PersonnelTracking />);

    const select = await openEditor(user);
    await user.selectOptions(select, 'VIEWER');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(put).toHaveBeenCalledWith('/admin/god/users/p1', { role: 'VIEWER' }));
  });

  it('does not call the API when nothing changed', async () => {
    const user = userEvent.setup();
    renderAt(<PersonnelTracking />);

    await openEditor(user);
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    expect(put).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: 'Update Profile' })).toBeInTheDocument();
  });
});
