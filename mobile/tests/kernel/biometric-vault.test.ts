import {
  BiometricVaultController,
  type BiometricAuthenticator,
  type BiometricPromptCopy,
} from '@/security/biometricVault';
import { scopedSecretName, type SecureSecretStore } from '@/security/secureStore';

class MemorySecretStore implements SecureSecretStore {
  readonly values = new Map<string, string>();
  readonly reads: { key: string; requireAuthentication: boolean }[] = [];
  authenticatedInteractions = 0;
  rejectConcurrentAuthentication = false;
  failNextAuthenticatedGet: Error | null = null;
  private authenticationInProgress = false;
  failSetFor: string | null = null;

  async get(key: string, _secretClass: Parameters<SecureSecretStore['get']>[1], options?: Parameters<SecureSecretStore['get']>[2]) {
    const authenticated = options?.requireAuthentication === true;
    this.reads.push({ key, requireAuthentication: authenticated });
    if (!authenticated) return this.values.get(key) ?? null;
    this.authenticatedInteractions += 1;
    if (this.authenticationInProgress && this.rejectConcurrentAuthentication) {
      throw new Error('Authentication is already in progress');
    }
    this.authenticationInProgress = true;
    try {
      await Promise.resolve();
      if (this.failNextAuthenticatedGet) {
        const failure = this.failNextAuthenticatedGet;
        this.failNextAuthenticatedGet = null;
        throw failure;
      }
      return this.values.get(key) ?? null;
    } finally {
      this.authenticationInProgress = false;
    }
  }

  async set(
    key: string,
    value: string,
    _secretClass?: Parameters<SecureSecretStore['set']>[2],
    options?: Parameters<SecureSecretStore['set']>[3],
  ) {
    if (key === this.failSetFor) throw new Error('STORE_WRITE_FAILED');
    if (options?.requireAuthentication) this.authenticatedInteractions += 1;
    this.values.set(key, value);
  }

  async remove(key: string) { this.values.delete(key); }
}

const prompt: BiometricPromptCopy = {
  promptMessage: 'Localized unlock prompt',
  promptDescription: 'Localized description',
  promptSubtitle: 'Localized subtitle',
  cancelLabel: 'Localized cancel',
};
const slot = '10000000-0000-4000-8000-000000000001';
const scope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
};
const vaultKey = '11'.repeat(32);
const signingKey = '22'.repeat(32);

function authenticator(result: Awaited<ReturnType<BiometricAuthenticator['authenticate']>> = { success: true }) {
  return {
    hasHardware: jest.fn(async () => true),
    isEnrolled: jest.fn(async () => true),
    authenticate: jest.fn(async () => result),
  } satisfies BiometricAuthenticator;
}

async function seedLegacy(store: MemorySecretStore) {
  store.values.set(`neryth.vault-slot.${slot}`, vaultKey);
  store.values.set(await scopedSecretName('SIGNING_KEY', scope.companyId, scope.principalId), signingKey);
}

async function boundController(input: {
  store?: MemorySecretStore;
  auth?: BiometricAuthenticator;
  passwordFallbackAllowed?: boolean;
  checkpoint?: (name: string) => Promise<void>;
} = {}) {
  const store = input.store ?? new MemorySecretStore();
  const auth = input.auth ?? authenticator();
  const controller = new BiometricVaultController(store, auth, input.checkpoint);
  await controller.bindPrincipal({
    slot,
    ...scope,
    passwordFallbackAllowed: input.passwordFallbackAllowed ?? true,
  });
  return { auth, controller, store };
}

describe('optional biometric vault aliases', () => {
  it('defaults OFF and never invokes biometric authentication on normal secret reads', async () => {
    const { auth, controller, store } = await boundController();
    await seedLegacy(store);

    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).resolves.toBe(vaultKey);
    await expect(controller.get(await scopedSecretName('SIGNING_KEY', scope.companyId, scope.principalId), 'SIGNING_KEY')).resolves.toBe(signingKey);

    expect(await controller.currentState()).toBe('OFF');
    expect(auth.authenticate).not.toHaveBeenCalled();
    expect(store.reads.every((read) => !read.requireAuthentication)).toBe(true);
  });

  it.each([
    ['hardware', { hasHardware: false, enrolled: true }, 'BIOMETRIC_HARDWARE_UNAVAILABLE'],
    ['enrollment', { hasHardware: true, enrolled: false }, 'BIOMETRIC_NOT_ENROLLED'],
  ] as const)('refuses enable when %s prerequisite is unavailable', async (_name, capability, code) => {
    const auth: BiometricAuthenticator = {
      hasHardware: jest.fn(async () => capability.hasHardware),
      isEnrolled: jest.fn(async () => capability.enrolled),
      authenticate: jest.fn(async () => ({ success: true as const })),
    };
    const { controller, store } = await boundController({ auth });
    await seedLegacy(store);

    await expect(controller.enable(prompt)).rejects.toThrow(code);
    expect(await controller.currentState()).toBe('OFF');
  });

  it('maps biometric cancellation to a safe code without changing aliases or state', async () => {
    const { controller, store } = await boundController({ auth: authenticator({ success: false, error: 'user_cancel' }) });
    await seedLegacy(store);

    await expect(controller.enable(prompt)).rejects.toThrow('BIOMETRIC_CANCELLED');
    expect(await controller.currentState()).toBe('OFF');
    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).resolves.toBe(vaultKey);
  });

  it('refuses the ENABLED commit when online password authority changes during the prompt', async () => {
    let current = true;
    const auth = authenticator();
    auth.authenticate.mockImplementation(async () => {
      current = false;
      return { success: true };
    });
    const { controller, store } = await boundController({ auth });
    await seedLegacy(store);

    await expect(controller.enable(prompt, () => current)).rejects.toThrow('BIOMETRIC_ENABLE_CONTEXT_STALE');
    expect(await controller.currentState()).toBe('OFF');
    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).resolves.toBe(vaultKey);
  });

  it('copies exact legacy vault and signing keys, verifies biometric readback, then commits ENABLED', async () => {
    const { controller, store } = await boundController();
    await seedLegacy(store);

    await controller.enable(prompt);

    expect(await controller.currentState()).toBe('ENABLED');
    controller.clearBinding();
    await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: false, prompt });
    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).resolves.toBe(vaultKey);
    await expect(controller.get(await scopedSecretName('SIGNING_KEY', scope.companyId, scope.principalId), 'SIGNING_KEY')).resolves.toBe(signingKey);
    expect(store.reads.some((read) => read.requireAuthentication)).toBe(true);
  });

  it('uses one protected bundle interaction for enable and one for the first vault plus signing unlock', async () => {
    const store = new MemorySecretStore();
    store.rejectConcurrentAuthentication = true;
    const auth = {
      ...authenticator(),
      protectedWriteProvidesAuthentication: true,
    } as BiometricAuthenticator & { protectedWriteProvidesAuthentication: true };
    const { controller } = await boundController({ auth, store });
    await seedLegacy(store);

    await controller.enable(prompt);

    expect(auth.authenticate).not.toHaveBeenCalled();
    expect(store.authenticatedInteractions).toBe(1);
    const names = await controller.aliasNamesForTesting();
    expect(names.biometricVault).toBe(names.biometricSigning);

    controller.clearBinding();
    await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: false, prompt });
    store.authenticatedInteractions = 0;
    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).resolves.toBe(vaultKey);
    await expect(controller.get(await scopedSecretName('SIGNING_KEY', scope.companyId, scope.principalId), 'SIGNING_KEY')).resolves.toBe(signingKey);
    expect(store.authenticatedInteractions).toBe(1);
  });

  it.each([
    ['User canceled the authentication', 'BIOMETRIC_CANCELLED'],
    ['Timeout', 'BIOMETRIC_TIMEOUT'],
    ['Lockout', 'BIOMETRIC_LOCKED_OUT'],
  ])('keeps ENABLED and permits retry after transient protected-store failure: %s', async (message, code) => {
    const { controller, store } = await boundController();
    await seedLegacy(store);
    await controller.enable(prompt);
    controller.clearBinding();
    await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: false, prompt });
    store.failNextAuthenticatedGet = new Error(message);

    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).rejects.toThrow(code);
    expect(await controller.currentState()).toBe('ENABLED');
    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).resolves.toBe(vaultKey);
  });

  it.each([
    'No biometrics enrolled',
    'Key permanently invalidated',
    'Lockout permanent',
  ])('marks permanent protected-store failure INVALIDATED: %s', async (message) => {
    const { controller, store } = await boundController();
    await seedLegacy(store);
    await controller.enable(prompt);
    controller.clearBinding();
    await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: false, prompt });
    store.failNextAuthenticatedGet = new Error(message);

    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY'))
      .rejects.toThrow('BIOMETRIC_KEY_INVALIDATED');
    expect(await controller.currentState()).toBe('INVALIDATED');
  });

  it('bounds unknown native failures to a safe code while preserving ENABLED for retry', async () => {
    const { controller, store } = await boundController();
    await seedLegacy(store);
    await controller.enable(prompt);
    controller.clearBinding();
    await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: false, prompt });
    store.failNextAuthenticatedGet = new Error('vendor secret native diagnostic');

    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY'))
      .rejects.toThrow('BIOMETRIC_AUTHENTICATION_FAILED');
    expect(await controller.currentState()).toBe('ENABLED');
  });

  it('marks a missing protected bundle INVALIDATED while preserving password fallback aliases', async () => {
    const { controller, store } = await boundController();
    await seedLegacy(store);
    await controller.enable(prompt);
    const names = await controller.aliasNamesForTesting();
    controller.clearBinding();
    await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: false, prompt });
    store.values.delete(names.biometricVault);

    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).rejects.toThrow('BIOMETRIC_KEY_INVALIDATED');
    expect(await controller.currentState()).toBe('INVALIDATED');
    expect(store.values.get(names.fallbackVault)).toBe(vaultKey);
    expect(store.values.get(names.fallbackSigning!)).toBe(signingKey);
  });

  it('fails closed on a non-canonical or tampered protected bundle without exposing fallback keys', async () => {
    const { controller, store } = await boundController();
    await seedLegacy(store);
    await controller.enable(prompt);
    const names = await controller.aliasNamesForTesting();
    const bundle = JSON.parse(store.values.get(names.biometricVault)!) as Record<string, unknown>;
    store.values.set(names.biometricVault, JSON.stringify({ ...bundle, signingKey: '33'.repeat(32) }));
    controller.clearBinding();
    await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: false, prompt });

    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY'))
      .rejects.toThrow('BIOMETRIC_KEY_INVALIDATED');
    expect(await controller.currentState()).toBe('INVALIDATED');
    expect(store.values.get(names.fallbackVault)).toBe(vaultKey);
    expect(store.values.get(names.fallbackSigning!)).toBe(signingKey);
  });

  it('retires legacy aliases only after the first exact protected bundle readback', async () => {
    const { controller, store } = await boundController();
    await seedLegacy(store);
    const signingLegacy = await scopedSecretName('SIGNING_KEY', scope.companyId, scope.principalId);
    await controller.enable(prompt);

    expect(store.values.get(`neryth.vault-slot.${slot}`)).toBe(vaultKey);
    expect(store.values.get(signingLegacy)).toBe(signingKey);
    controller.clearBinding();
    await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: false, prompt });
    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).resolves.toBe(vaultKey);

    expect(store.values.has(`neryth.vault-slot.${slot}`)).toBe(false);
    expect(store.values.has(signingLegacy)).toBe(false);
  });

  it('writes biometric history before ENABLED so a state-commit crash cannot later downgrade to OFF', async () => {
    const store = new MemorySecretStore();
    await seedLegacy(store);
    const controller = new BiometricVaultController(store, authenticator(), async (name) => {
      if (name === 'BIOMETRIC_HISTORY_COMMITTED') throw new Error('PROCESS_DIED');
    });
    await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: true });

    await expect(controller.enable(prompt)).rejects.toThrow('PROCESS_DIED');

    const restarted = new BiometricVaultController(store, authenticator());
    await restarted.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: false, prompt });
    expect(await restarted.currentState()).toBe('INVALIDATED');
  });

  it.each(['BIOMETRIC_FALLBACK_WRITTEN', 'BIOMETRIC_ALIASES_WRITTEN', 'BIOMETRIC_ALIASES_VERIFIED'])(
    'keeps the old readable OFF path after process death at %s',
    async (stopAt) => {
      const store = new MemorySecretStore();
      await seedLegacy(store);
      const controller = new BiometricVaultController(store, authenticator(), async (name) => {
        if (name === stopAt) throw new Error('PROCESS_DIED');
      });
      await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: true });

      await expect(controller.enable(prompt)).rejects.toThrow('PROCESS_DIED');
      const restarted = new BiometricVaultController(store, authenticator());
      await restarted.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: false });
      expect(await restarted.currentState()).toBe('OFF');
      await expect(restarted.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).resolves.toBe(vaultKey);
    },
  );

  it('never exposes the fallback alias to the normal offline ENABLED path', async () => {
    const { controller, store } = await boundController();
    await seedLegacy(store);
    await controller.enable(prompt);
    controller.clearPasswordFallback();
    const names = await controller.aliasNamesForTesting();
    store.values.delete(names.biometricVault);
    controller.clearBinding();
    await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: false, prompt });

    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY', prompt)).rejects.toThrow('BIOMETRIC_KEY_INVALIDATED');
    expect(await controller.currentState()).toBe('INVALIDATED');
    expect(store.values.get(names.fallbackVault)).toBe(vaultKey);
  });

  it('fails closed when the enabled state record disappears instead of downgrading to OFF', async () => {
    const { controller, store } = await boundController();
    await seedLegacy(store);
    await controller.enable(prompt);
    const stateEntry = [...store.values.entries()].find(([, value]) => value.includes('"state":"ENABLED"'));
    expect(stateEntry).toBeDefined();
    store.values.delete(stateEntry![0]);
    controller.clearPasswordFallback();

    expect(await controller.currentState()).toBe('INVALIDATED');
    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY', prompt))
      .rejects.toThrow('BIOMETRIC_KEY_INVALIDATED');
  });

  it('allows fallback only after an explicit password-backed online binding', async () => {
    const { controller, store } = await boundController();
    await seedLegacy(store);
    await controller.enable(prompt);
    const names = await controller.aliasNamesForTesting();
    store.values.delete(names.biometricVault);
    controller.clearBinding();
    await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: false, prompt });
    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY', prompt)).rejects.toThrow('BIOMETRIC_KEY_INVALIDATED');

    await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: true });
    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).resolves.toBe(vaultKey);
  });

  it('disables crash-safely through exact fallback readback before switching OFF', async () => {
    const { controller, store } = await boundController();
    await seedLegacy(store);
    await controller.enable(prompt);
    await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: true });

    await controller.disable();

    expect(await controller.currentState()).toBe('OFF');
    controller.clearPasswordFallback();
    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).resolves.toBe(vaultKey);
  });

  it.each([
    ['BIOMETRIC_DISABLE_FALLBACK_VERIFIED', 'ENABLED'],
    ['BIOMETRIC_DISABLE_STATE_COMMITTED', 'OFF'],
  ] as const)('keeps a readable fail-closed path after disable interruption at %s', async (stopAt, expectedState) => {
    const store = new MemorySecretStore();
    await seedLegacy(store);
    let armedCheckpoint: string | null = null;
    const controller = new BiometricVaultController(store, authenticator(), async (name) => {
      if (name === armedCheckpoint) throw new Error('PROCESS_DIED');
    });
    await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: true, prompt });
    await controller.enable(prompt);
    armedCheckpoint = stopAt;

    await expect(controller.disable()).rejects.toThrow('PROCESS_DIED');

    const restarted = new BiometricVaultController(store, authenticator());
    await restarted.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: false, prompt });
    expect(await restarted.currentState()).toBe(expectedState);
    await expect(restarted.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).resolves.toBe(vaultKey);
  });

  it('copies legacy aliases to fallback without retiring them before protected readback proof', async () => {
    const { controller, store } = await boundController();
    await seedLegacy(store);
    const names = await controller.aliasNamesForTesting();

    await controller.migrateLegacyAliases();

    expect(await controller.currentState()).toBe('OFF');
    expect(store.values.get(names.fallbackVault)).toBe(vaultKey);
    expect(store.values.get(names.fallbackSigning!)).toBe(signingKey);
    expect(store.values.get(`neryth.vault-slot.${slot}`)).toBe(vaultKey);
    expect(store.values.get(await scopedSecretName('SIGNING_KEY', scope.companyId, scope.principalId))).toBe(signingKey);
  });

  it('keeps legacy aliases readable when fallback migration is interrupted before exact readback', async () => {
    const store = new MemorySecretStore();
    await seedLegacy(store);
    const controller = new BiometricVaultController(store, authenticator(), async (name) => {
      if (name === 'BIOMETRIC_LEGACY_FALLBACK_WRITTEN') throw new Error('PROCESS_DIED');
    });
    await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: true });

    await expect(controller.migrateLegacyAliases()).rejects.toThrow('PROCESS_DIED');

    const restarted = new BiometricVaultController(store, authenticator());
    await restarted.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: false });
    await expect(restarted.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).resolves.toBe(vaultKey);
  });

  it('clears principal routing on logout and never reuses one account aliases for another slot', async () => {
    const { controller, store } = await boundController();
    await seedLegacy(store);
    await controller.enable(prompt);
    controller.clearBinding();

    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).resolves.toBeNull();
    await controller.bindPrincipal({
      slot: '20000000-0000-4000-8000-000000000002',
      companyId: '00000000-0000-4000-8000-000000000003',
      principalId: '00000000-0000-4000-8000-000000000004',
      passwordFallbackAllowed: false,
    });
    await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).resolves.toBeNull();
  });
});
