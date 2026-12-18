import { StrictMode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MountOptions, MountResult, RoomHandle } from '../../features/room3d';
import { useAuthStore, type User, type UserRole } from '../../store/authStore';
import type { FacilityInfo } from '../../store/facilityStore';

const { getSystemsStatus, mountRoom } = vi.hoisted(() => ({ getSystemsStatus: vi.fn(), mountRoom: vi.fn() }));
vi.mock('../../services/api', () => ({ dashboardAPI: { getSystemsStatus } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => (values ? `${key}${JSON.stringify(values)}` : key) }),
}));
vi.mock('../../hooks/useTerminology', () => ({ useTerminology: () => ({ systems: 'Units', facility: 'Facility' }) }));
vi.mock('../../lib/dateLocale', () => ({ getDateLocale: () => undefined }));
vi.mock('../../features/room3d', async (original) => ({ ...(await original<typeof import('../../features/room3d')>()), mountRoom }));

import { isModelKind, planRoom } from '../../features/room3d';
import DashboardRoom from './DashboardRoom';

const facility: FacilityInfo = { id: 'f1', name: 'North Plant', sector: 'MANUFACTURING' };
const system = (id: string, name: string, kind: string | null, state: 'overdue' | 'soon' | 'ok', extra: Record<string, unknown> = {}) => ({
  id, name, kind, state, overdue: 0, soon: 0, next: null, ...extra,
});
const systems = [
  system('s1', 'Main engine', 'dizel', 'overdue', { overdue: 2, soon: 1, next: { id: 'wo-1', workOrderNumber: 'WO-1', title: 'Oil change', dueDate: '2026-12-16T09:00:00.000Z' } }),
  system('s2', 'Pump', 'pompa', 'soon', { soon: 1, next: { id: 'wo-2', workOrderNumber: 'WO-2', title: 'Seal check', dueDate: '2026-12-20T09:00:00.000Z' } }),
  system('s3', 'Mystery', null, 'ok'),
];
const answer = (list: unknown[] = systems, truncated = false) => getSystemsStatus.mockResolvedValue({ success: true, data: { truncated, systems: list } });

type Fake<K extends keyof RoomHandle> = ReturnType<typeof vi.fn<RoomHandle[K]>>;
interface FakeHandle { update: Fake<'update'>; resetView: Fake<'resetView'>; stats: Fake<'stats'>; dispose: Fake<'dispose'> }
let handles: FakeHandle[] = [];
let options: MountOptions[] = [];
const mountOk = async (_container: HTMLElement, opts: MountOptions): Promise<MountResult> => {
  options.push(opts);
  await Promise.resolve();
  if (opts.signal?.aborted) return { ok: false, reason: 'aborted' };
  const handle: FakeHandle = { update: vi.fn(), resetView: vi.fn(), stats: vi.fn(), dispose: vi.fn() };
  handles.push(handle);
  return { ok: true, handle };
};
const lastOptions = (): MountOptions => options[options.length - 1];

const makeUser = (role: UserRole): User => ({
  id: `user-${role}`, email: 'u@neryth.test', name: role, role, rank: { id: 'r', name: role, level: 1, canApprove: false, permissions: [] }, companyId: 'c1', companyName: 'Neryth',
});

function renderRoom(props: { facility?: FacilityInfo | null; strict?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <DashboardRoom facility={props.facility === undefined ? facility : props.facility} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return { ...render(props.strict ? <StrictMode>{ui}</StrictMode> : ui), client };
}
const mounted = () => waitFor(() => expect(handles.length).toBeGreaterThan(0));
const live = () => handles.filter((handle) => handle.dispose.mock.calls.length === 0);

beforeEach(() => {
  handles = [];
  options = [];
  getSystemsStatus.mockReset();
  mountRoom.mockReset().mockImplementation(mountOk);
  answer();
  useAuthStore.setState({ user: makeUser('ADMIN'), isAuthenticated: true });
  document.documentElement.classList.remove('dark');
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('DashboardRoom states', () => {
  it('shows a same-height skeleton while the read is pending', () => {
    getSystemsStatus.mockReturnValue(new Promise(() => undefined));
    renderRoom();
    expect(screen.getByTestId('room-loading')).toBeInTheDocument();
    expect(screen.getByTestId('room-loading')).toHaveClass('aspect-[3/2]', 'sm:h-[400px]');
    expect(mountRoom).not.toHaveBeenCalled();
  });

  it('shows an error with a retry, never an empty room, when the read fails', async () => {
    getSystemsStatus.mockRejectedValueOnce(new Error('Network Error'));
    renderRoom();
    expect(await screen.findByText('dashboard.room.loadFailed')).toBeInTheDocument();
    expect(mountRoom).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    expect(await screen.findByText('dashboard.room.attention')).toBeInTheDocument();
  });

  it('asks for a facility instead of drawing a room when none is selected', () => {
    renderRoom({ facility: null });
    expect(screen.getByText('dashboard.room.chooseFacility')).toBeInTheDocument();
    expect(getSystemsStatus).not.toHaveBeenCalled();
  });
});

describe('DashboardRoom 3D view', () => {
  it('draws the planned room for the facility sector with pins for what is overdue or due soon', async () => {
    renderRoom();
    await mounted();

    expect(getSystemsStatus).toHaveBeenCalledWith('f1');
    const view = lastOptions().view;
    expect(view.room.style).toBe('workshop');
    expect(view.items.map((item) => item.id).sort()).toEqual(['s1', 's2', 's3']);
    expect(view.states).toEqual({ s1: { state: 'overdue', count: 2 }, s2: { state: 'soon', count: 1 } });
    expect(view).toMatchObject({ selectedId: null, theme: 'light', reducedMotion: false });
    expect(screen.getByRole('heading', { level: 2, name: 'dashboard.room.title{"facility":"North Plant"}' })).toBeInTheDocument();
    expect(screen.getByTestId('room-canvas')).not.toHaveAttribute('hidden');
  });

  it('lists what needs attention, overdue first, with state words and counts, and never the on-track ones', async () => {
    renderRoom();
    await mounted();
    const buttons = within(screen.getByRole('heading', { name: 'dashboard.room.attention' }).parentElement as HTMLElement).getAllByRole('button');

    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toHaveTextContent('Main engine');
    expect(buttons[0]).toHaveTextContent('dashboard.room.legend.overdue · 2');
    expect(buttons[1]).toHaveTextContent('Pump');
    expect(buttons[1]).toHaveTextContent('dashboard.room.legend.soon · 1');
    expect(screen.getByText('dashboard.room.legend.ok')).toBeInTheDocument();
  });

  it('says nothing needs attention when everything is on track', async () => {
    answer([system('s3', 'Mystery', null, 'ok')]);
    renderRoom();
    expect(await screen.findByText('dashboard.room.none')).toBeInTheDocument();
  });

  it('keeps exactly one live 3D view under StrictMode and releases it (and aborts a pending load) on unmount', async () => {
    const { unmount } = renderRoom({ strict: true });
    await waitFor(() => expect(live()).toHaveLength(1));
    unmount();
    expect(live()).toHaveLength(0);
    expect(options[options.length - 1].signal?.aborted).toBe(true);
  });

  it('updates the view in place for selection, theme and reduced motion, without mounting again', async () => {
    renderRoom();
    await mounted();
    const handle = handles[0];

    fireEvent.click(screen.getByRole('button', { name: /^Main engine/ }));
    expect(handle.update).toHaveBeenLastCalledWith(expect.objectContaining({ selectedId: 's1' }));

    act(() => { document.documentElement.classList.add('dark'); });
    await waitFor(() => expect(handle.update).toHaveBeenLastCalledWith(expect.objectContaining({ theme: 'dark' })));
    expect(mountRoom).toHaveBeenCalledTimes(1);
  });

  it('turns camera motion off when the user prefers reduced motion', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
    renderRoom();
    await mounted();
    expect(lastOptions().view.reducedMotion).toBe(true);
  });

  it('shows the reset button only while the view is turned or zoomed', async () => {
    renderRoom();
    await mounted();
    expect(screen.queryByRole('button', { name: 'dashboard.room.resetView' })).not.toBeInTheDocument();

    act(() => lastOptions().onViewChange?.(true));
    fireEvent.click(await screen.findByRole('button', { name: 'dashboard.room.resetView' }));
    expect(handles[0].resetView).toHaveBeenCalledTimes(1);

    act(() => lastOptions().onViewChange?.(false));
    expect(screen.queryByRole('button', { name: 'dashboard.room.resetView' })).not.toBeInTheDocument();
  });
});

describe('DashboardRoom selection', () => {
  it('shows the selected system with its jobs and links to the work order and the list', async () => {
    renderRoom();
    await mounted();
    fireEvent.click(screen.getByRole('button', { name: /^Main engine/ }));

    const card = document.querySelector('[aria-live="polite"]') as HTMLElement;
    expect(card).toHaveTextContent('Main engine');
    expect(card).toHaveTextContent('dashboard.room.legend.overdue');
    expect(card).toHaveTextContent('systems.kind.dizel');
    expect(card).toHaveTextContent('dashboard.room.overdueJobs{"count":2}');
    expect(card).toHaveTextContent('dashboard.room.soonJobs{"count":1}');
    expect(card).toHaveTextContent('"title":"Oil change","date":"16 Dec 2026"');
    expect(within(card).getByRole('link', { name: 'dashboard.room.openJob' })).toHaveAttribute('href', '/work-orders/wo-1');
    expect(within(card).getByRole('link', { name: 'dashboard.room.allJobs' })).toHaveAttribute('href', '/work-orders');
    expect(screen.getByRole('button', { name: /^Main engine/ })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: /^Main engine/ }));
    expect(card).toBeEmptyDOMElement();
  });

  it('follows a tap on the machine in the 3D view, and the empty floor clears it', async () => {
    renderRoom();
    await mounted();

    act(() => lastOptions().onSelect?.('s2'));
    expect(await screen.findByRole('link', { name: 'dashboard.room.openJob' })).toHaveAttribute('href', '/work-orders/wo-2');
    act(() => lastOptions().onSelect?.(null));
    expect(screen.queryByRole('link', { name: 'dashboard.room.openJob' })).not.toBeInTheDocument();
  });

  it('clears the selection with Escape', async () => {
    renderRoom();
    await mounted();
    const button = screen.getByRole('button', { name: /^Pump/ });
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');

    fireEvent.keyDown(button, { key: 'Enter' });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
  });

  it('sends an administrator to the facility page to choose a type', async () => {
    answer([system('s3', 'Mystery', null, 'overdue', { overdue: 1 })]);
    renderRoom();
    fireEvent.click(await screen.findByRole('button', { name: /^Mystery/ }));

    expect(screen.getByText(/dashboard\.room\.noKind/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'dashboard.room.chooseKind' })).toHaveAttribute('href', '/facilities/f1');
    expect(screen.queryByText('dashboard.room.askAdmin')).not.toBeInTheDocument();
  });

  it('tells anyone else to ask an administrator, without a link', async () => {
    useAuthStore.setState({ user: makeUser('MANAGER') });
    answer([system('s3', 'Mystery', null, 'overdue', { overdue: 1 })]);
    renderRoom();
    fireEvent.click(await screen.findByRole('button', { name: /^Mystery/ }));

    expect(screen.getAllByText(/dashboard\.room\.askAdmin/)).toHaveLength(2);
    expect(screen.queryByRole('link', { name: 'dashboard.room.chooseKind' })).not.toBeInTheDocument();
  });
});

describe('DashboardRoom plan', () => {
  it('falls back to the plan with a note when WebGL is unavailable, and retries 3D on request', async () => {
    mountRoom.mockImplementationOnce(async () => ({ ok: false, reason: 'webgl' }));
    renderRoom();

    expect(await screen.findByText('dashboard.room.fallback')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1. Main engine, dashboard.room.legend.overdue' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: '3. Mystery, dashboard.room.legend.ok' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'dashboard.room.all{"systems":"Units"}' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'dashboard.room.retry3d' }));
    await waitFor(() => expect(screen.queryByText('dashboard.room.fallback')).not.toBeInTheDocument());
    await mounted();
    expect(screen.getByTestId('room-canvas')).not.toHaveAttribute('hidden');
  });

  it('selects from the plan buttons', async () => {
    mountRoom.mockImplementationOnce(async () => ({ ok: false, reason: 'load' }));
    renderRoom();
    fireEvent.click(await screen.findByRole('button', { name: '2. Pump, dashboard.room.legend.soon' }));

    expect(screen.getByRole('button', { name: '2. Pump, dashboard.room.legend.soon' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('link', { name: 'dashboard.room.openJob' })).toHaveAttribute('href', '/work-orders/wo-2');
  });

  it('switches between plan and 3D by the mode buttons, without a note for a deliberate choice', async () => {
    renderRoom();
    await mounted();
    expect(screen.getByRole('button', { name: 'dashboard.room.mode3d' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'dashboard.room.modePlan' }));
    expect(screen.getByRole('button', { name: 'dashboard.room.modePlan' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '1. Main engine, dashboard.room.legend.overdue' })).toBeInTheDocument();
    expect(screen.queryByText('dashboard.room.fallback')).not.toBeInTheDocument();
    expect(live()).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'dashboard.room.mode3d' }));
    await waitFor(() => expect(live()).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.room.mode3d' }));
    expect(mountRoom).toHaveBeenCalledTimes(2);
  });

  it('shows the plan while the WebGL context is lost and returns to 3D when it comes back', async () => {
    renderRoom();
    await mounted();

    act(() => lastOptions().onContextLost?.());
    expect(await screen.findByText('dashboard.room.fallback')).toBeInTheDocument();
    expect(screen.getByTestId('room-canvas')).toHaveAttribute('hidden');
    expect(screen.getByRole('button', { name: '2. Pump, dashboard.room.legend.soon' })).toBeInTheDocument();

    act(() => lastOptions().onContextRestored?.());
    await waitFor(() => expect(screen.queryByText('dashboard.room.fallback')).not.toBeInTheDocument());
    expect(screen.getByTestId('room-canvas')).not.toHaveAttribute('hidden');
    expect(live()).toHaveLength(1);
  });

  it('lists the systems that did not fit in the room', async () => {
    const many = Array.from({ length: 260 }, (_, i) => system(`m${String(i).padStart(3, '0')}`, `Machine ${i}`, 'dizel', 'ok'));
    expect(planRoom(many, 'MANUFACTURING').unplaced.length).toBeGreaterThan(0);
    answer(many);
    renderRoom();

    expect(await screen.findByRole('heading', { name: 'dashboard.room.unplaced' })).toBeInTheDocument();
  });
});

describe('DashboardRoom review fixes', () => {
  it('falls back to the plan, not an endless skeleton, when mounting rejects', async () => {
    mountRoom.mockImplementationOnce(async () => { throw new Error('boom'); });
    renderRoom();
    expect(await screen.findByText('dashboard.room.fallback')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1. Main engine, dashboard.room.legend.overdue' })).toBeInTheDocument();
  });

  it('ignores a failure that comes back from an attempt that was already given up', async () => {
    let finishFirst!: (result: MountResult) => void;
    mountRoom.mockImplementationOnce(() => new Promise<MountResult>((resolve) => { finishFirst = resolve; }));
    renderRoom();
    await waitFor(() => expect(mountRoom).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'dashboard.room.modePlan' }));
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.room.mode3d' }));
    await waitFor(() => expect(live()).toHaveLength(1));
    await act(async () => { finishFirst({ ok: false, reason: 'webgl' }); });

    expect(screen.queryByText('dashboard.room.fallback')).not.toBeInTheDocument();
    expect(screen.getByTestId('room-canvas')).not.toHaveAttribute('hidden');
  });

  it('says when the list was cut short, with the number actually shown', async () => {
    answer(systems, true);
    renderRoom();
    expect(await screen.findByText('dashboard.room.truncated{"count":3,"systems":"Units"}')).toBeInTheDocument();
  });

  it('does not mention a cut when the list is complete', async () => {
    renderRoom();
    await mounted();
    expect(screen.queryByText(/dashboard\.room\.truncated/)).not.toBeInTheDocument();
  });

  it('invites an administrator to choose types when some systems have none, and sends the rest to an administrator', async () => {
    renderRoom();
    await mounted();
    expect(screen.getByText('dashboard.room.untyped{"systems":"Units","count":1}')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'dashboard.room.pickKind' })).toHaveAttribute('href', '/facilities/f1');
    expect(screen.getByText('dashboard.room.chooseKind')).toBeInTheDocument();
  });

  it('shows non-administrators the ask-an-administrator line without a link', async () => {
    useAuthStore.setState({ user: makeUser('VIEWER') });
    renderRoom();
    await mounted();
    expect(screen.getByText('dashboard.room.untyped{"systems":"Units","count":1}')).toBeInTheDocument();
    expect(screen.getByText('dashboard.room.askAdmin')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'dashboard.room.pickKind' })).not.toBeInTheDocument();
  });

  it('has no call when every system has a type', async () => {
    answer([system('s1', 'Main engine', 'dizel', 'ok'), system('s2', 'Pump', 'pompa', 'ok')]);
    renderRoom();
    await mounted();
    expect(screen.queryByText(/dashboard\.room\.untyped/)).not.toBeInTheDocument();
  });

  it('shows its own empty state, without a room, when the facility has no systems', async () => {
    answer([]);
    renderRoom();
    expect(await screen.findByText('dashboard.room.noSystems{"systems":"Units"}')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'dashboard.room.openFacility{"facility":"Facility"}' })).toHaveAttribute('href', '/facilities/f1');
    expect(screen.queryByText('dashboard.room.none')).not.toBeInTheDocument();
    expect(screen.queryByTestId('room-canvas')).not.toBeInTheDocument();
    expect(mountRoom).not.toHaveBeenCalled();
  });

  it('leaves out the facility link in the empty state for non-administrators', async () => {
    useAuthStore.setState({ user: makeUser('MANAGER') });
    answer([]);
    renderRoom();
    expect(await screen.findByText(/dashboard\.room\.noSystems/)).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('lets Escape clear a selection made on the canvas, where focus stays on the page', async () => {
    renderRoom();
    await mounted();
    act(() => lastOptions().onSelect?.('s1'));
    expect(await screen.findByRole('link', { name: 'dashboard.room.openJob' })).toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: 'a' });
    expect(screen.getByRole('link', { name: 'dashboard.room.openJob' })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('link', { name: 'dashboard.room.openJob' })).not.toBeInTheDocument();
  });

  it('leaves Escape to an open dialog or menu', async () => {
    renderRoom();
    await mounted();
    act(() => lastOptions().onSelect?.('s1'));
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.append(dialog);

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByRole('link', { name: 'dashboard.room.openJob' })).toBeInTheDocument();

    dialog.remove();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('link', { name: 'dashboard.room.openJob' })).not.toBeInTheDocument();
  });

  it('keeps the room and warns when a background refresh fails', async () => {
    const { client } = renderRoom();
    await mounted();

    getSystemsStatus.mockRejectedValue(new Error('Network Error'));
    await act(async () => { await client.refetchQueries({ type: 'active' }); });

    expect(await screen.findByText('common.refreshFailed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Main engine/ })).toBeInTheDocument();
    getSystemsStatus.mockResolvedValue({ success: true, data: { truncated: false, systems } });
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    await waitFor(() => expect(screen.queryByText('common.refreshFailed')).not.toBeInTheDocument());
  });

  it('gives shortened names a title and the untyped hint a 44 px target', async () => {
    renderRoom();
    await mounted();
    expect(screen.getByTitle('Main engine')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Pump/ }));
    act(() => lastOptions().onSelect?.('s3'));
    expect(await screen.findByRole('link', { name: 'dashboard.room.chooseKind' })).toHaveClass('min-h-11');
  });
});

describe('room engine and shared kinds', () => {
  it('knows a model for every shared system kind, and none for the neutral box or unknown ones', () => {
    const shared = readFileSync(join(__dirname, '../../../../shared/types/index.ts'), 'utf8');
    const kinds = [...(shared.match(/SYSTEM_KINDS = \[([^\]]+)\]/) as RegExpMatchArray)[1].matchAll(/'([a-z]+)'/g)].map((match) => match[1]);

    expect(kinds).toHaveLength(19);
    expect(kinds.filter((kind) => !isModelKind(kind))).toEqual([]);
    expect([isModelKind('box'), isModelKind('toaster'), isModelKind(null)]).toEqual([false, false, false]);
  });
});
