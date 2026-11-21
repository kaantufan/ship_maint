import '@/i18n';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState, Text } from 'react-native';
import { MobileRuntimeProvider, useMobileRuntime } from '@/runtime/context';
import { createProductionMobileRuntime, type ProductionMobileRuntime } from '@/runtime/composition';

jest.mock('@react-native-community/netinfo', () => ({ __esModule: true, default: { addEventListener: jest.fn(() => jest.fn()), configure: jest.fn() } }));
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: 'test' } } }));
jest.mock('expo-linking', () => ({ __esModule: true, addEventListener: jest.fn(() => ({ remove: jest.fn() })), getInitialURL: jest.fn(async () => null) }));
jest.mock('@/runtime/composition', () => ({ createProductionMobileRuntime: jest.fn() }));
jest.mock('@/db/vault', () => ({ openOpaquePrincipalVault: jest.fn() }));

const initialEnvironment = { ...process.env };
let configuration = 0;

beforeEach(() => {
  jest.clearAllMocks();
  process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN = `https://provider-${configuration++}.example.test`;
  delete process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
  delete process.env.EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK;
});
afterEach(() => {
  jest.restoreAllMocks();
  for (const key of ['EXPO_PUBLIC_NERYTH_API_ORIGIN', 'EXPO_PUBLIC_NERYTH_E2E_SENTINEL', 'EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK', 'EXPO_PUBLIC_NERYTH_E2E_ATTACHMENT_ORIGIN']) {
    if (initialEnvironment[key] === undefined) delete process.env[key];
    else process.env[key] = initialEnvironment[key];
  }
});

function createRuntime() {
  let snapshot = { phase: 'READY' };
  const value = {
    getSnapshot: () => snapshot,
    subscribe: jest.fn(() => () => undefined),
    start: jest.fn(async () => undefined),
    setForeground: jest.fn(),
    setOnline: jest.fn(),
    suspendProviderAttachment: jest.fn(async () => { snapshot = { phase: 'LOCKED' }; }),
  };
  return { value, runtime: value as unknown as ProductionMobileRuntime, lock: () => { snapshot = { phase: 'LOCKED' }; } };
}
function Child() {
  const { snapshot } = useMobileRuntime();
  return <Text testID="runtime-child">{snapshot.phase}</Text>;
}
const tree = () => <MobileRuntimeProvider><Child /></MobileRuntimeProvider>;

test('real provider remount hides children until old close settles and reuses its owner', async () => {
  const { value, runtime, lock } = createRuntime();
  jest.mocked(createProductionMobileRuntime).mockReturnValue(runtime);
  let release!: () => void;
  const close = new Promise<void>((resolve) => { release = resolve; });
  value.suspendProviderAttachment.mockImplementationOnce(() => { lock(); return close; });
  const first = render(tree());
  await waitFor(() => expect(first.getByTestId('runtime-child').props.children).toBe('READY'));
  first.unmount();
  const replacement = render(tree());
  expect(replacement.queryByTestId('runtime-child')).toBeNull();
  expect(replacement.getByTestId('runtime-attachment-pending')).toBeTruthy();
  await act(async () => { release(); await close; });
  await waitFor(() => expect(replacement.getByTestId('runtime-child').props.children).toBe('LOCKED'));
  expect(createProductionMobileRuntime).toHaveBeenCalledTimes(1);
  expect(value.start).toHaveBeenCalledTimes(1);
  replacement.unmount();
});

test('a failed close keeps children hidden until an explicit local retry succeeds', async () => {
  const { value, runtime } = createRuntime();
  jest.mocked(createProductionMobileRuntime).mockReturnValue(runtime);
  const first = render(tree());
  await waitFor(() => expect(first.getByTestId('runtime-child')).toBeTruthy());
  value.suspendProviderAttachment.mockRejectedValueOnce(new Error('CLOSE_FAILED'));
  first.unmount();
  const replacement = render(tree());
  await waitFor(() => expect(replacement.getByTestId('runtime-attachment-retry')).toBeTruthy());
  expect(replacement.queryByTestId('runtime-child')).toBeNull();
  fireEvent.press(replacement.getByTestId('runtime-attachment-retry'));
  await waitFor(() => expect(replacement.getByTestId('runtime-child').props.children).toBe('LOCKED'));
  expect(value.start).toHaveBeenCalledTimes(1);
  expect(value.suspendProviderAttachment).toHaveBeenCalledTimes(2);
  replacement.unmount();
});

test('stale AppState callbacks cannot foreground the retained runtime after detach', async () => {
  const { value, runtime } = createRuntime();
  jest.mocked(createProductionMobileRuntime).mockReturnValue(runtime);
  let callback: ((state: 'active') => void) | undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    callback = listener;
    return { remove: jest.fn() };
  });
  const view = render(tree());
  await waitFor(() => expect(view.getByTestId('runtime-child')).toBeTruthy());
  view.unmount();
  value.setForeground.mockClear();
  act(() => callback?.('active'));
  expect(value.setForeground).not.toHaveBeenCalled();
});

test('a different API origin never reuses the previously created runtime', async () => {
  const firstRuntime = createRuntime();
  const nextRuntime = createRuntime();
  jest.mocked(createProductionMobileRuntime).mockReturnValueOnce(firstRuntime.runtime).mockReturnValueOnce(nextRuntime.runtime);
  const first = render(tree());
  await waitFor(() => expect(first.getByTestId('runtime-child')).toBeTruthy());
  first.unmount();
  process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN = 'https://changed-origin.example.test';
  const second = render(tree());
  await waitFor(() => expect(second.getByTestId('runtime-child')).toBeTruthy());
  expect(createProductionMobileRuntime).toHaveBeenCalledTimes(2);
  expect(nextRuntime.value.start).toHaveBeenCalledTimes(1);
  second.unmount();
});


test('same-mount attachment configuration change creates a separate owner behind the old closure', async () => {
  const previous = createRuntime();
  const next = createRuntime();
  jest.mocked(createProductionMobileRuntime).mockReturnValueOnce(previous.runtime).mockReturnValueOnce(next.runtime);
  let release!: () => void;
  const close = new Promise<void>((resolve) => { release = resolve; });
  previous.value.suspendProviderAttachment.mockImplementationOnce(() => { previous.lock(); return close; });
  const view = render(tree());
  await waitFor(() => expect(view.getByTestId('runtime-child')).toBeTruthy());
  process.env.EXPO_PUBLIC_NERYTH_E2E_ATTACHMENT_ORIGIN = 'https://attachment-change.example.test';
  view.rerender(tree());
  expect(view.queryByTestId('runtime-child')).toBeNull();
  expect(next.value.start).not.toHaveBeenCalled();
  await act(async () => { release(); await close; });
  await waitFor(() => expect(view.getByTestId('runtime-child')).toBeTruthy());
  expect(createProductionMobileRuntime).toHaveBeenCalledTimes(2);
  expect(previous.value.suspendProviderAttachment).toHaveBeenCalledTimes(1);
  expect(next.value.start).toHaveBeenCalledTimes(1);
  view.unmount();
});


test('failed startup stays closed across remount and retries only after an explicit action', async () => {
  const { value, runtime } = createRuntime();
  value.start.mockRejectedValueOnce(new Error('NATIVE_READ_FAILED'));
  jest.mocked(createProductionMobileRuntime).mockReturnValue(runtime);
  const first = render(tree());
  await waitFor(() => expect(first.getByTestId('runtime-attachment-retry')).toBeTruthy());
  expect(first.queryByTestId('runtime-child')).toBeNull();
  first.unmount();
  const second = render(tree());
  await waitFor(() => expect(second.getByTestId('runtime-attachment-retry')).toBeTruthy());
  expect(value.start).toHaveBeenCalledTimes(1);
  expect(second.queryByTestId('runtime-child')).toBeNull();
  fireEvent.press(second.getByTestId('runtime-attachment-retry'));
  await waitFor(() => expect(second.getByTestId('runtime-child')).toBeTruthy());
  expect(value.start).toHaveBeenCalledTimes(2);
  expect(createProductionMobileRuntime).toHaveBeenCalledTimes(1);
  second.unmount();
});


test.each(['pending', 'rejected'] as const)('explicit startup retry waits behind a %s native close', async (mode) => {
  const { value, runtime } = createRuntime();
  value.start.mockRejectedValueOnce(new Error('NATIVE_READ_FAILED'));
  jest.mocked(createProductionMobileRuntime).mockReturnValue(runtime);
  let release!: () => void;
  const close = new Promise<void>((resolve) => { release = resolve; });
  if (mode === 'pending') value.suspendProviderAttachment.mockReturnValueOnce(close);
  else value.suspendProviderAttachment.mockRejectedValueOnce(new Error('NATIVE_CLOSE_FAILED'))
    .mockRejectedValueOnce(new Error('NATIVE_CLOSE_FAILED'));
  const view = render(tree());
  await waitFor(() => expect(view.getByTestId('runtime-attachment-retry')).toBeTruthy());
  expect(value.suspendProviderAttachment).toHaveBeenCalledTimes(1);
  expect(value.start).toHaveBeenCalledTimes(1);
  fireEvent.press(view.getByTestId('runtime-attachment-retry'));
  await act(async () => { await Promise.resolve(); });
  expect(value.start).toHaveBeenCalledTimes(1);
  expect(view.queryByTestId('runtime-child')).toBeNull();
  if (mode === 'pending') await act(async () => { release(); await close; });
  else {
    await waitFor(() => expect(view.getByTestId('runtime-attachment-retry')).toBeTruthy());
    fireEvent.press(view.getByTestId('runtime-attachment-retry'));
  }
  await waitFor(() => expect(view.getByTestId('runtime-child')).toBeTruthy());
  expect(value.start).toHaveBeenCalledTimes(2);
  view.unmount();
});
