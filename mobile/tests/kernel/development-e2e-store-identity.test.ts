import * as SecureStore from 'expo-secure-store';
import { ActiveRefreshCredentialCoordinator } from '@/auth/session';
import { createDevelopmentE2eSecretStore } from '@/e2e/developmentE2e';

const initialEnvironment = { ...process.env };

beforeEach(() => {
  jest.clearAllMocks();
  process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
  process.env.EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK = 'NERYTH_DISPOSABLE_SIMULATOR_UNLOCK';
});

afterEach(() => {
  for (const key of ['EXPO_PUBLIC_NERYTH_E2E_SENTINEL', 'EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK']) {
    if (initialEnvironment[key] === undefined) delete process.env[key];
    else process.env[key] = initialEnvironment[key];
  }
});

function store() {
  const result = createDevelopmentE2eSecretStore();
  if (!result) throw new Error('TEST_DISPOSABLE_STORE_MISSING');
  return result;
}

test('provider remount keeps one immutable physical storage identity without caching secrets', async () => {
  const first = store();
  const remounted = store();
  expect(remounted).toBe(first);
  expect(Object.isFrozen(first)).toBe(true);
  expect(SecureStore.getItemAsync).not.toHaveBeenCalled();
  jest.mocked(SecureStore.getItemAsync).mockResolvedValueOnce('first-value').mockResolvedValueOnce('rotated-value');
  await expect(first.get('scope-a', 'REFRESH_TOKEN')).resolves.toBe('first-value');
  await expect(remounted.get('scope-a', 'REFRESH_TOKEN')).resolves.toBe('rotated-value');
  expect(SecureStore.getItemAsync).toHaveBeenCalledTimes(2);
});

test('a cached enabled adapter is never returned when either disposable gate is disabled', () => {
  store();
  delete process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
  expect(createDevelopmentE2eSecretStore()).toBeNull();
  process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
  delete process.env.EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK;
  expect(createDevelopmentE2eSecretStore()).toBeNull();
  expect(SecureStore.getItemAsync).not.toHaveBeenCalled();
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
});

test('shared storage identity never adopts another credential owner even after an epoch fence', async () => {
  const coordinator = new ActiveRefreshCredentialCoordinator();
  const firstOwner = coordinator.createOwner();
  const replacementOwner = coordinator.createOwner();
  jest.mocked(SecureStore.getItemAsync).mockResolvedValue('stored-refresh');
  await coordinator.readAndClaim(firstOwner, store());
  await expect(coordinator.readAndClaim(replacementOwner, store())).rejects.toThrow('SESSION_GENERATION_CHANGED');
  coordinator.fence();
  await expect(coordinator.readAndClaim(replacementOwner, store())).rejects.toThrow('SESSION_GENERATION_CHANGED');
  await expect(coordinator.readAndClaim(firstOwner, store())).rejects.toThrow('SESSION_GENERATION_CHANGED');
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
});

test('the adapter preserves distinct caller keys and exact native storage options', async () => {
  const adapter = store();
  await adapter.set('principal-a', 'value-a', 'VAULT_KEY');
  await adapter.set('principal-b', 'value-b', 'VAULT_KEY');
  await adapter.remove('principal-a');
  const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY, requireAuthentication: false };
  expect(SecureStore.setItemAsync).toHaveBeenNthCalledWith(1, 'principal-a', 'value-a', options);
  expect(SecureStore.setItemAsync).toHaveBeenNthCalledWith(2, 'principal-b', 'value-b', options);
  expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith('principal-a');
});
