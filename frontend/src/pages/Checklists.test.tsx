import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockChecklistsAPI, mockToast } = vi.hoisted(() => ({
  mockChecklistsAPI: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    clone: vi.fn(),
  },
  mockToast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('../services/api/checklists', () => ({
  checklistsAPI: mockChecklistsAPI,
}));

vi.mock('../store/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'admin-1', role: 'ADMIN' } }),
  isAdmin: (user: { role?: string } | null) =>
    user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN',
}));

vi.mock('react-hot-toast', () => ({ default: mockToast }));

const translations: Record<string, string> = {
  'common.active': 'Active',
  'common.cancel': 'Cancel',
  'common.closeDialog': 'Close dialog',
  'common.create': 'Create',
  'common.edit': 'Edit',
  'checklists.title': 'Checklists',
  'checklists.subtitle': 'Reusable forms',
  'checklists.create': 'New Template',
  'checklists.createTitle': 'Create Template',
  'checklists.name': 'Name',
  'checklists.description': 'Description',
  'checklists.fields': 'field(s)',
  'checklists.fieldsLabel': 'Fields',
  'checklists.addField': 'Add field',
  'checklists.required': 'Req',
  'checklists.clone': 'Clone',
  'checklists.cloneName': 'New name:',
  'checklists.copyName': '{{name}} (copy)',
  'checklists.cloneTemplate': 'Clone {{name}}',
  'checklists.empty': 'No checklist templates',
  'checklists.emptyHint': 'Create a reusable checklist template.',
  'checklists.fieldLabel': 'Field label',
  'checklists.fieldType': 'Field type',
  'checklists.options': 'Options',
  'checklists.fieldGroup': 'Field {{position}}',
  'checklists.requiredField': 'Mark field {{position}} as required',
  'checklists.moveFieldUp': 'Move field {{position}} up',
  'checklists.moveFieldDown': 'Move field {{position}} down',
  'checklists.removeField': 'Remove field {{position}}',
  'checklists.fieldTypes.TEXT': 'Text',
  'checklists.fieldTypes.NUMBER': 'Number',
  'checklists.fieldTypes.YES_NO': 'Yes / No',
  'checklists.fieldTypes.DROPDOWN': 'Dropdown',
  'checklists.fieldTypes.PHOTO': 'Photo',
  'checklists.fieldTypes.SIGNATURE': 'Signature',
};

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string | number> | string) => {
      const template = translations[key] ?? key;
      if (!options || typeof options === 'string') return template;
      return Object.entries(options).reduce(
        (result, [name, value]) => result.split(`{{${name}}}`).join(String(value)),
        template,
      );
    },
  }),
}));

import Checklists from './Checklists';

const template = {
  id: 'template-1',
  name: 'Daily inspection',
  description: 'Inspect before startup',
  fields: [
    { id: 'field-1', label: 'Oil level', type: 'TEXT' as const, required: true },
  ],
  isActive: true,
  facilityId: null,
  companyId: 'company-1',
  createdAt: '2026-07-11T10:00:00.000Z',
  updatedAt: '2026-07-11T10:00:00.000Z',
};

function renderChecklists() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <Checklists />
    </QueryClientProvider>,
  );
}

describe('Checklists accessible template workflows', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockChecklistsAPI.list.mockResolvedValue([template]);
    mockChecklistsAPI.create.mockResolvedValue(template);
    mockChecklistsAPI.update.mockResolvedValue(template);
    mockChecklistsAPI.clone.mockResolvedValue({ ...template, id: 'template-2' });
  });

  it('keeps empty and template headings directly below the page heading', async () => {
    const populated = renderChecklists();
    expect(await screen.findByRole('heading', { level: 2, name: 'Daily inspection' })).toBeVisible();
    populated.unmount();

    mockChecklistsAPI.list.mockResolvedValue([]);
    renderChecklists();
    expect(await screen.findByRole('heading', { level: 2, name: 'No checklist templates' })).toBeVisible();
    expect(screen.queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
  });

  it('replaces the native clone prompt with a labelled, keyboard-dismissible dialog', async () => {
    const user = userEvent.setup();
    // Happy DOM omits prompt; keep a callable browser API guard for this test.
    const promptSpy = vi.fn<typeof window.prompt>();
    vi.stubGlobal('prompt', promptSpy);
    expect(window.prompt).toBe(promptSpy);
    renderChecklists();

    await user.click(await screen.findByRole('button', { name: 'Clone Daily inspection' }));

    const dialog = await screen.findByRole('dialog', { name: 'Clone' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const nameInput = within(dialog).getByRole('textbox', { name: 'New name:' });
    expect(nameInput).toHaveValue('Daily inspection (copy)');
    expect(nameInput).toHaveFocus();
    expect(promptSpy).not.toHaveBeenCalled();

    await user.clear(nameInput);
    await user.type(nameInput, '  Night inspection  ');
    await user.click(within(dialog).getByRole('button', { name: 'Clone' }));

    await waitFor(() => {
      expect(mockChecklistsAPI.clone).toHaveBeenCalledWith('template-1', 'Night inspection');
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Clone' })).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Clone Daily inspection' }));
    expect(await screen.findByRole('dialog', { name: 'Clone' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Clone' })).not.toBeInTheDocument());
  });

  it('labels every builder control and supports keyboard field reordering', async () => {
    const user = userEvent.setup();
    renderChecklists();

    await user.click(await screen.findByRole('button', { name: 'New Template' }));

    const dialog = await screen.findByRole('dialog', { name: 'Create Template' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByRole('textbox', { name: /Name/ })).toHaveFocus();
    expect(within(dialog).getByRole('textbox', { name: 'Description' })).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: 'Field label' })).toBeInTheDocument();
    expect(within(dialog).getByRole('combobox', { name: 'Field type' })).toBeInTheDocument();
    expect(within(dialog).getByRole('checkbox', { name: 'Mark field 1 as required' })).toBeInTheDocument();

    const firstUp = within(dialog).getByRole('button', { name: 'Move field 1 up' });
    const firstDown = within(dialog).getByRole('button', { name: 'Move field 1 down' });
    const firstRemove = within(dialog).getByRole('button', { name: 'Remove field 1' });
    expect(firstUp).toBeDisabled();
    expect(firstDown).toBeDisabled();
    expect(firstRemove).toBeDisabled();
    for (const action of [firstUp, firstDown, firstRemove]) {
      expect(action.className).toContain('min-h-[44px]');
      expect(action.className).toContain('min-w-[44px]');
    }

    await user.type(within(dialog).getByRole('textbox', { name: 'Field label' }), 'Oil level');
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Field type' }), 'DROPDOWN');
    expect(within(dialog).getByRole('textbox', { name: 'Options' })).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Add field' }));
    const labels = within(dialog).getAllByRole('textbox', { name: 'Field label' });
    await user.type(labels[1], 'Pressure');

    const moveSecondUp = within(dialog).getByRole('button', { name: 'Move field 2 up' });
    moveSecondUp.focus();
    await user.keyboard('{Enter}');

    expect(within(dialog).getAllByRole('textbox', { name: 'Field label' }).map((input) => input.getAttribute('value')))
      .toEqual(['Pressure', 'Oil level']);
    expect(within(dialog).getByRole('button', { name: 'Remove field 2' })).toBeEnabled();
  });
});
