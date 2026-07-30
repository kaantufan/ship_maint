import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface QueryOptions {
  queryKey: unknown[];
  queryFn: () => Promise<unknown>;
}

interface MutationOptions {
  mutationFn: () => Promise<unknown>;
  onSuccess?: (value: any) => void;
}

const {
  supportList,
  supportGet,
  supportCreate,
  supportReply,
  adminList,
  adminGet,
  adminReply,
  invalidateQueries,
  queryStates,
  mutationState,
} = vi.hoisted(() => ({
  supportList: vi.fn(),
  supportGet: vi.fn(),
  supportCreate: vi.fn(),
  supportReply: vi.fn(),
  adminList: vi.fn(),
  adminGet: vi.fn(),
  adminReply: vi.fn(),
  invalidateQueries: vi.fn(),
  queryStates: {
    supportThreads: { data: undefined as unknown },
    supportSelected: { data: undefined as unknown },
    adminThreads: { data: undefined as unknown },
    adminSelected: { data: undefined as unknown },
  },
  mutationState: { isPending: false },
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries }),
  useQuery: (options: QueryOptions) => {
    void options.queryFn();
    const key = options.queryKey;
    if (key[0] === 'admin') {
      return key.includes('thread') ? queryStates.adminSelected : queryStates.adminThreads;
    }
    return key.includes('thread') ? queryStates.supportSelected : queryStates.supportThreads;
  },
  useMutation: (options: MutationOptions) => ({
    isPending: mutationState.isPending,
    mutate: () => {
      void options.mutationFn().then((value) => options.onSuccess?.(value));
    },
  }),
}));
vi.mock('../services/api', () => ({
  supportAPI: {
    list: supportList,
    get: supportGet,
    create: supportCreate,
    reply: supportReply,
  },
}));
vi.mock('../services/adminApi', () => ({
  adminSupportAPI: {
    list: adminList,
    get: adminGet,
    reply: adminReply,
  },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));
vi.mock('../components/admin/AdminScopeSelector', () => ({
  default: ({
    companyId,
    onCompanyChange,
  }: {
    companyId: string;
    onCompanyChange: (value: string) => void;
  }) => (
    <button type="button" onClick={() => onCompanyChange(companyId ? '' : 'company-1')}>
      scope:{companyId || 'all'}
    </button>
  ),
}));

import Support from './Support';
import AdminSupport from './admin/AdminSupport';

const userThread = {
  id: 'thread-1',
  subject: 'Need spare part help',
  status: 'OPEN',
};

const selectedUserThread = {
  ...userThread,
  messages: [
    {
      id: 'message-user',
      body: 'Where is the requisition?',
      senderAdminId: null,
      createdAt: '2026-07-30T10:00:00.000Z',
    },
    {
      id: 'message-admin',
      body: 'It is approved.',
      senderAdminId: 'admin-1',
      createdAt: '2026-07-30T10:05:00.000Z',
    },
  ],
};

const adminThread = {
  ...userThread,
  company: { id: 'company-1', name: 'Oceanic' },
  createdByUser: { id: 'user-1', name: 'Ada', email: 'ada@example.com' },
};

const selectedAdminThread = {
  ...adminThread,
  messages: selectedUserThread.messages,
};

describe('Support', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mutationState.isPending = false;
    queryStates.supportThreads.data = undefined;
    queryStates.supportSelected.data = undefined;
    queryStates.adminThreads.data = undefined;
    queryStates.adminSelected.data = undefined;
    supportList.mockResolvedValue([]);
    supportGet.mockResolvedValue({});
    supportCreate.mockResolvedValue({ id: 'created-thread' });
    supportReply.mockResolvedValue({});
    adminList.mockResolvedValue([]);
    adminGet.mockResolvedValue({});
    adminReply.mockResolvedValue({});
  });

  it('renders empty state and keeps incomplete creation disabled', () => {
    render(<Support />);

    expect(screen.getByText('feedback.support.empty')).toBeTruthy();
    expect(screen.getByText('feedback.support.selectThread')).toBeTruthy();
    expect(screen.getByText('feedback.support.send').closest('button')).toBeDisabled();
  });

  it('creates a support thread and selects it', async () => {
    queryStates.supportThreads.data = [userThread];
    render(<Support />);

    fireEvent.change(screen.getByLabelText('feedback.support.subject'), {
      target: { value: 'Certificate upload' },
    });
    fireEvent.change(screen.getByLabelText('feedback.support.message'), {
      target: { value: 'The PDF is rejected.' },
    });
    fireEvent.click(screen.getByText('feedback.support.send'));

    await waitFor(() => expect(supportCreate).toHaveBeenCalledWith({
      subject: 'Certificate upload',
      body: 'The PDF is rejected.',
    }));
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['support', 'threads'] });
    await waitFor(() => expect(supportGet).toHaveBeenCalledWith('created-thread'));
  });

  it('selects a thread, renders both sender styles and replies', async () => {
    queryStates.supportThreads.data = [userThread];
    queryStates.supportSelected.data = selectedUserThread;
    render(<Support />);

    fireEvent.click(screen.getAllByText('Need spare part help')[0]);
    await waitFor(() => expect(supportGet).toHaveBeenCalledWith('thread-1'));
    expect(screen.getByText('Where is the requisition?')).toBeTruthy();
    expect(screen.getByText('It is approved.')).toBeTruthy();

    const reply = screen.getByLabelText('feedback.support.reply');
    fireEvent.change(reply, { target: { value: 'Thanks.' } });
    fireEvent.click(screen.getByText('feedback.support.reply'));

    await waitFor(() => expect(supportReply).toHaveBeenCalledWith('thread-1', 'Thanks.'));
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['support', 'thread', 'thread-1'],
    });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['support', 'threads'] });
  });

  it('reflects pending mutations in both buttons', () => {
    mutationState.isPending = true;
    queryStates.supportSelected.data = selectedUserThread;
    render(<Support />);

    expect(screen.getByText('feedback.support.send').closest('button')).toBeDisabled();
    expect(screen.getByText('feedback.support.reply').closest('button')).toBeDisabled();
  });
});

describe('AdminSupport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mutationState.isPending = false;
    queryStates.adminThreads.data = undefined;
    queryStates.adminSelected.data = undefined;
    adminList.mockResolvedValue([]);
    adminGet.mockResolvedValue({});
    adminReply.mockResolvedValue({});
  });

  it('renders empty inbox and resets selection when company scope changes', async () => {
    render(<AdminSupport />);

    expect(screen.getByText('feedback.support.noInbox')).toBeTruthy();
    expect(screen.getByText('feedback.support.selectThread')).toBeTruthy();
    fireEvent.click(screen.getByText('scope:all'));
    await waitFor(() => expect(adminList).toHaveBeenCalledWith({ companyId: 'company-1' }));
  });

  it('selects scoped thread, renders messages and sends admin reply', async () => {
    queryStates.adminThreads.data = [adminThread];
    queryStates.adminSelected.data = selectedAdminThread;
    render(<AdminSupport />);

    expect(adminList).toHaveBeenCalledWith({});
    fireEvent.click(screen.getAllByText('Need spare part help')[0]);
    await waitFor(() => expect(adminGet).toHaveBeenCalledWith('thread-1'));
    expect(screen.getAllByText(/Oceanic/).length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText('feedback.support.reply'), {
      target: { value: 'We are investigating.' },
    });
    fireEvent.click(screen.getByText('feedback.support.reply'));

    await waitFor(() => expect(adminReply).toHaveBeenCalledWith(
      'thread-1',
      'We are investigating.',
    ));
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['admin', 'support', 'thread', 'thread-1'],
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['admin', 'support', ''],
    });
  });

  it('disables an empty or pending admin reply', () => {
    mutationState.isPending = true;
    queryStates.adminSelected.data = selectedAdminThread;
    render(<AdminSupport />);
    expect(screen.getByText('feedback.support.reply').closest('button')).toBeDisabled();
  });
});
