import {
  BiometricVaultController,
  type BiometricVaultClock,
  type BiometricAuthenticator,
  type BiometricPromptCopy,
} from '@/security/biometricVault';
import {
  DeviceSigningKey,
  decodeSigningAdoptionJournal,
  encodeSigningAdoptionJournal,
  isSigningAdoptionProvisionalMarker,
  publicKeyFromPrivateHex,
  signingAdoptionJournalSecretName,
  signingAdoptionProvisionalMarker,
  signingEnrollmentSecretName,
  type SigningAdoptionJournalRecord,
} from '@/security/deviceSigning';
import { scopedSecretName, type SecretClass, type SecureSecretStore } from '@/security/secureStore';
import { MobilePublicAuthGateway, type PasswordAuthenticatedSessionResult } from '@/runtime/authGateway';
import { createVaultOpeningAuthority, openOpaquePrincipalVault, type VaultOpeningAuthority } from '@/db/vault';
import type { SqlDatabase } from '@/db/types';

class MemorySecretStore implements SecureSecretStore {
  readonly values = new Map<string, string>();
  readonly reads: { key: string; secretClass: SecretClass; requireAuthentication: boolean }[] = [];
  readonly writes: { key: string; value: string; secretClass: SecretClass }[] = [];
  authenticatedInteractions = 0;
  rejectConcurrentAuthentication = false;
  failNextAuthenticatedGet: Error | null = null;
  failNextGetFor: string | null = null;
  failGetAfterSetFor: string | null = null;
  failNextSetFor: string | null = null;
  private authenticationInProgress = false;
  failSetFor: string | null = null;

  async get(key: string, secretClass: SecretClass, options?: Parameters<SecureSecretStore['get']>[2]) {
    const authenticated = options?.requireAuthentication === true;
    this.reads.push({ key, secretClass, requireAuthentication: authenticated });
    if (key === this.failNextGetFor) {
      this.failNextGetFor = null;
      throw new Error('STORE_READ_FAILED');
    }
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
    secretClass: SecretClass,
    options?: Parameters<SecureSecretStore['set']>[3],
  ) {
    if (key === this.failSetFor || key === this.failNextSetFor) {
      this.failNextSetFor = null;
      throw new Error('STORE_WRITE_FAILED');
    }
    if (options?.requireAuthentication) this.authenticatedInteractions += 1;
    this.writes.push({ key, value, secretClass });
    this.values.set(key, value);
    if (key === this.failGetAfterSetFor) this.failNextGetFor = key;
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

const passwordSessionResponse = {
  outcome: 'SESSION' as const,
  accessToken: 'access-token',
  refreshToken: 'refresh-token',
  tokenType: 'Bearer' as const,
  expiresInSeconds: 900,
  deviceId: '00000000-0000-4000-8000-000000000003',
  deviceSessionId: '00000000-0000-4000-8000-000000000004',
  integrityVerification: 'METADATA_ONLY' as const,
  accountAccess: {
    state: 'ACTIVE' as const,
    mode: 'FULL' as const,
    dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
    support: { email: null, url: null },
    checkoutEnabled: false as const,
  },
  accountAccessRevision: 'a'.repeat(64),
};

function createPasswordSessionGateway(): MobilePublicAuthGateway {
  return new MobilePublicAuthGateway(
    'https://api.neryth.test',
    jest.fn(async () => new Response(JSON.stringify(passwordSessionResponse), {
      status: 200,
      headers: { 'x-neryth-mobile-contract-version': '2' },
    })) as typeof fetch,
  );
}

async function realPasswordSessionResult(
  gateway: MobilePublicAuthGateway,
): Promise<PasswordAuthenticatedSessionResult> {
  const result = await gateway.login({ challengeToken: 'challenge', identifier: 'tech@example.com', password: 'password' });
  if (result.outcome !== 'SESSION') throw new Error('test session response was not a session');
  return result;
}

class OpenedVaultDatabase implements SqlDatabase {
  readonly journal = new Map<number, { checksum: string; state: string }>();
  scope: { company_id: string; principal_id: string; vault_id: string; schema_version: number } | null = null;

  async execAsync() {}

  async runAsync(sql: string, ...params: (string | number | Uint8Array | null)[]) {
    if (sql.includes('INSERT INTO migration_journal')) {
      this.journal.set(Number(params[0]), { checksum: String(params[1]), state: 'STARTED' });
    }
    if (sql.includes("UPDATE migration_journal SET state = 'APPLIED'")) {
      const row = this.journal.get(Number(params[1]));
      if (row && row.checksum === params[2]) row.state = 'APPLIED';
    }
    if (sql.includes('INSERT INTO vault_meta')) {
      this.scope = {
        vault_id: String(params[0]), company_id: String(params[1]), principal_id: String(params[2]),
        schema_version: Number(params[3]),
      };
    }
    return { changes: 1, lastInsertRowId: 0 };
  }

  async getFirstAsync<T>(sql: string, ...params: (string | number | Uint8Array | null)[]): Promise<T | null> {
    if (sql.includes('sqlite_master')) return { table_count: this.scope ? 1 : 0 } as T;
    if (sql.includes('cipher_version')) return { cipher_version: '4.6.1' } as T;
    if (sql.includes('migration_journal')) return (this.journal.get(Number(params[0])) ?? null) as T | null;
    if (sql.includes('vault_meta')) return this.scope as T | null;
    return null;
  }

  async getAllAsync<T>(): Promise<T[]> { return [{ cipher_integrity_check: 'ok' }] as T[]; }

  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>) { await task(this); }

  async closeAsync() {}
}

async function realOpenedVaultSession(
  secretStore: SecureSecretStore,
  vaultOpeningAuthority: VaultOpeningAuthority,
) {
  const database = new OpenedVaultDatabase();
  return openOpaquePrincipalVault({
    slot,
    expectedScope: scope,
    secretStore,
    vaultOpeningAuthority,
    databaseOpener: {
      exists: async () => true,
      open: async () => database,
    },
  });
}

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

describe('signing enrollment lifecycle boundaries', () => {
  const enrollment = { workspace: 'acme', identifier: 'tech@example.com' };
  const target = { companyId: scope.companyId, principalId: scope.principalId };
  const installationId = 'installation-alpha';
  const deviceId = 'device-alpha';
  const adoptionId = '30000000-0000-4000-8000-000000000003';
  const passwordOwners = new WeakMap<BiometricVaultController, MobilePublicAuthGateway>();
  const vaultAuthorities = new WeakMap<BiometricVaultController, VaultOpeningAuthority>();
  const controllerStores = new WeakMap<BiometricVaultController, MemorySecretStore>();

  function signingController(
    store: MemorySecretStore,
    auth: BiometricAuthenticator = authenticator(),
    checkpoint?: (name: string) => Promise<void>,
    clock: BiometricVaultClock = {
      wallNow: () => 1_100,
      monotonicNow: () => 1_100,
      passwordProofTtlMs: 1_000,
    },
  ): BiometricVaultController {
    const passwordSessionOwner = createPasswordSessionGateway();
    const vaultOpeningAuthority = createVaultOpeningAuthority();
    const controller = new BiometricVaultController(
      store,
      auth,
      checkpoint ?? (async () => undefined),
      clock,
      { passwordSessionOwner, vaultOpeningAuthority },
    );
    passwordOwners.set(controller, passwordSessionOwner);
    vaultAuthorities.set(controller, vaultOpeningAuthority);
    controllerStores.set(controller, store);
    return controller;
  }

  async function stage(
    store: MemorySecretStore,
    controller = signingController(store),
  ) {
    const challenge = await controller.loadOrCreateSigningEnrollment(enrollment);
    return {
      signer: challenge.challengeKey,
      challenge,
      name: signingEnrollmentSecretName(enrollment.workspace, enrollment.identifier),
      controller,
    };
  }

  async function bindExact(
    controller: BiometricVaultController,
    passwordFallbackAllowed = true,
  ): Promise<void> {
    await controller.bindPrincipal({
      slot,
      ...target,
      passwordFallbackAllowed,
      prompt,
      installationId,
      deviceId,
      signInAttempt: 1,
      runtimeGeneration: 1,
    });
  }

  async function adoptionProof(
    controller: BiometricVaultController,
    signer: DeviceSigningKey,
    isCurrent: () => boolean = () => true,
  ) {
    let journal = await controller.readSigningAdoptionJournal();
    if (!journal) {
      journal = {
        v: 1 as const,
        state: 'AWAITING_VAULT_PROOF' as const,
        adoptionId,
        enrollmentAlias: signingEnrollmentSecretName(enrollment.workspace, enrollment.identifier),
        publicKeySpkiBase64Url: signer.publicKeySpkiBase64Url(),
        companyId: target.companyId,
        principalId: target.principalId,
        installationId,
        deviceId,
      };
    }
    const passwordSessionOwner = passwordOwners.get(controller);
    const vaultOpeningAuthority = vaultAuthorities.get(controller);
    if (!passwordSessionOwner || !vaultOpeningAuthority) throw new Error('test authority missing');
    controllerStores.get(controller)?.values.set(`neryth.vault-slot.${slot}`, vaultKey);
    const openedVaultSession = await realOpenedVaultSession(controller, vaultOpeningAuthority);
    const freshPasswordScopeProof = controller.issueFreshPasswordScopeProof({
      passwordAuthenticatedSessionResult: await realPasswordSessionResult(passwordSessionOwner),
      ...target,
      installationId,
      deviceId,
      signInAttempt: 1,
      runtimeGeneration: 1,
      isCurrent,
    });
    const openedVaultSessionProof = controller.registerOpenedVaultSession(openedVaultSession, {
      runtimeGeneration: 1,
      isCurrent,
    });
    return controller.issueOpenedVaultSigningAdoptionProof({
      freshPasswordScopeProof,
      openedVaultSessionProof,
      ...enrollment,
      installationId,
      deviceId,
      journal,
    });
  }

  async function freshProof(
    controller: BiometricVaultController,
    isCurrent: () => boolean = () => true,
  ) {
    return controller.issueFreshPasswordScopeProof({
      passwordAuthenticatedSessionResult: await realPasswordSessionResult(passwordOwners.get(controller)!),
      ...target,
      installationId,
      deviceId,
      signInAttempt: 1,
      runtimeGeneration: 1,
      isCurrent,
    });
  }

  it('enforces the production 60-second password-proof boundary on wall and monotonic clocks', async () => {
    const verifyAt = async (
      wallDelta: number,
      monotonicDelta: number,
      expected: 'VALID' | 'STALE',
    ): Promise<void> => {
      const authenticatedAtWall = 1_000_000;
      const authenticatedAtMonotonic = 500_000;
      let wallNow = authenticatedAtWall;
      let monotonicNow = authenticatedAtMonotonic;
      const store = new MemorySecretStore();
      const controller = signingController(store, authenticator(), undefined, {
        wallNow: () => wallNow,
        monotonicNow: () => monotonicNow,
        passwordProofTtlMs: 60_000,
      });
      const { signer } = await stage(store, controller);
      try {
        await bindExact(controller);
        const freshPasswordScopeProof = await freshProof(controller);
        const openedVaultSessionProof = await openedProof(controller);
        const journal: SigningAdoptionJournalRecord = {
          v: 1,
          state: 'AWAITING_VAULT_PROOF',
          adoptionId,
          enrollmentAlias: signingEnrollmentSecretName(enrollment.workspace, enrollment.identifier),
          publicKeySpkiBase64Url: signer.publicKeySpkiBase64Url(),
          companyId: target.companyId,
          principalId: target.principalId,
          installationId,
          deviceId,
        };
        wallNow += wallDelta;
        monotonicNow += monotonicDelta;
        const issueOpenedProof = () => controller.issueOpenedVaultSigningAdoptionProof({
          freshPasswordScopeProof,
          openedVaultSessionProof,
          ...enrollment,
          installationId,
          deviceId,
          journal,
        });

        if (expected === 'VALID') expect(issueOpenedProof).not.toThrow();
        else expect(issueOpenedProof).toThrow('BIOMETRIC_PASSWORD_PROOF_STALE');
      } finally {
        signer.destroy();
      }
    };

    await verifyAt(59_999, 59_999, 'VALID');
    await verifyAt(60_000, 59_999, 'STALE');
    await verifyAt(59_999, 60_000, 'STALE');
    await verifyAt(-1, 0, 'STALE');
    await verifyAt(0, -1, 'STALE');
  });

  async function openedProof(
    controller: BiometricVaultController,
    isCurrent: () => boolean = () => true,
  ) {
    controllerStores.get(controller)?.values.set(`neryth.vault-slot.${slot}`, vaultKey);
    return controller.registerOpenedVaultSession(await realOpenedVaultSession(
      controller,
      vaultAuthorities.get(controller)!,
    ), {
      runtimeGeneration: 1,
      isCurrent,
    });
  }

  it('uses the real controller capability and repeats an identical strict STAGED public key', async () => {
    const store = new MemorySecretStore();
    const { signer, name, controller } = await stage(store);
    const staged = JSON.parse(store.values.get(name)!) as Record<string, unknown>;

    expect(Object.keys(staged).sort()).toEqual([
      'privateKeyHex', 'publicKeySpkiBase64Url', 'state', 'v',
    ]);
    expect(staged).toMatchObject({ v: 1, state: 'STAGED' });
    expect(typeof staged.privateKeyHex).toBe('string');
    expect(staged.publicKeySpkiBase64Url).toBe(signer.publicKeySpkiBase64Url());

    const writesAfterFirstStage = store.writes.length;
    const repeated = await controller.loadOrCreateSigningEnrollment(enrollment);
    expect(repeated.state).toBe('STAGED');
    expect(repeated.enrollmentAlias).toBe(name);
    expect(repeated.publicKeySpkiBase64Url).toBe(signer.publicKeySpkiBase64Url());
    expect(store.values.get(name)).toBe(JSON.stringify(staged));
    expect(store.writes).toHaveLength(writesAfterFirstStage);
    signer.destroy();
    repeated.challengeKey.destroy();
  });

  it('adopts the target key before finalizing public-only enrollment metadata', async () => {
    const store = new MemorySecretStore();
    const { signer, name, controller } = await stage(store);
    await bindExact(controller);
    const names = await controller.aliasNamesForTesting();
    expect(names.fallbackSigning).not.toBeNull();
    const targetMarkerName = await scopedSecretName('PROVISIONING_MARKER', target.companyId, target.principalId);
    const targetWrite = store.writes.length;

    const proof = await adoptionProof(controller, signer);
    const adopted = await controller.adoptSigningEnrollment(proof);
    const targetKey = store.values.get(names.fallbackSigning!);
    const record = JSON.parse(store.values.get(name)!) as Record<string, unknown>;
    const targetKeyWriteIndex = store.writes.findIndex((write, index) =>
      index >= targetWrite && write.key === names.fallbackSigning,
    );
    const targetMarkerWriteIndex = store.writes.findIndex((write, index) =>
      index >= targetWrite && write.key === targetMarkerName,
    );

    expect(targetKey).toBe(store.values.get(names.fallbackSigning!));
    expect(targetKey).toMatch(/^[a-f0-9]{64}$/);
    expect(store.values.get(targetMarkerName)).toBe('neryth-signing-v1');
    expect(targetKeyWriteIndex).toBeGreaterThanOrEqual(0);
    expect(targetMarkerWriteIndex).toBeGreaterThan(targetKeyWriteIndex);
    expect(Object.keys(record).sort()).toEqual(['publicKeySpkiBase64Url', 'state', 'v']);
    expect(record).toMatchObject({ v: 1, state: 'ADOPTED_PUBLIC' });
    expect(record.publicKeySpkiBase64Url).toBe(signer.publicKeySpkiBase64Url());
    expect(adopted.publicKeySpkiBase64Url()).toBe(signer.publicKeySpkiBase64Url());

    const publicOnly = await controller.loadOrCreateSigningEnrollment(enrollment);
    expect(publicOnly.state).toBe('ADOPTED_PUBLIC');
    expect(publicOnly.enrollmentAlias).toBe(name);
    expect(publicOnly.publicKeySpkiBase64Url).toBe(signer.publicKeySpkiBase64Url());
    expect(() => publicOnly.challengeKey.signOperation({ operation: 'must-not-sign' })).toThrow('SIGNING_KEY_PRIVATE_MISSING');

    const writesAfterAdoption = store.writes.length;
    await expect(controller.adoptSigningEnrollment(proof))
      .rejects.toThrow('BIOMETRIC_SIGNING_ADOPTION_PROOF_REPLAY');
    expect(store.writes).toHaveLength(writesAfterAdoption);
    signer.destroy();
    adopted.destroy();
    publicOnly.challengeKey.destroy();
  });

  it('keeps enrollment and adoption bridges off the DeviceSigningKey surface', async () => {
    const signingSurface = DeviceSigningKey as unknown as Record<string, unknown>;
    expect(signingSurface.createEnrollmentCapabilityForController).toBeUndefined();
    expect(signingSurface.readEnrollmentRecordForController).toBeUndefined();
    expect(signingSurface.adoptEnrollmentPublicForController).toBeUndefined();
    expect(signingSurface.writeSigningAdoptionJournalForController).toBeUndefined();
    expect((new MemorySecretStore() as SecureSecretStore).get).toBeDefined();
  });

  it('rejects invalid and stale fresh password proofs', async () => {
    const store = new MemorySecretStore();
    const { controller, signer } = await stage(store);
    await bindExact(controller);
    const base = {
      ...target,
      installationId,
      deviceId,
      signInAttempt: 1,
      runtimeGeneration: 1,
      isCurrent: () => true,
    };
    for (const invalid of [
      { ...base, signInAttempt: -1 },
      { ...base, runtimeGeneration: Number.NaN },
    ]) {
      const passwordAuthenticatedSessionResult = await realPasswordSessionResult(passwordOwners.get(controller)!);
      expect(() => controller.issueFreshPasswordScopeProof({
        ...invalid,
        passwordAuthenticatedSessionResult,
      })).toThrow(/BIOMETRIC_(?:PASSWORD_PROOF_STALE|SIGN_IN_ATTEMPT_INVALID|RUNTIME_GENERATION_INVALID)/);
    }
    const stalePasswordAuthenticatedSessionResult = await realPasswordSessionResult(passwordOwners.get(controller)!);
    expect(() => controller.issueFreshPasswordScopeProof({
      ...base,
      passwordAuthenticatedSessionResult: stalePasswordAuthenticatedSessionResult,
      isCurrent: () => false,
    }))
      .toThrow('BIOMETRIC_PASSWORD_PROOF_STALE');
    signer.destroy();
  });

  it('rejects an opened proof bound to another controller, vault, scope, device, or generation', async () => {
    const store = new MemorySecretStore();
    const { signer, controller } = await stage(store);
    await bindExact(controller);
    const valid = await adoptionProof(controller, signer);
    const other = signingController(store);
    await bindExact(other);
    await expect(other.adoptSigningEnrollment(valid))
      .rejects.toThrow('BIOMETRIC_SIGNING_ADOPTION_PROOF_INVALID');
    const foreignGateway = createPasswordSessionGateway();
    const foreignSessionResult = await realPasswordSessionResult(foreignGateway);
    expect(() => controller.issueFreshPasswordScopeProof({
      passwordAuthenticatedSessionResult: foreignSessionResult,
      ...target,
      installationId,
      deviceId,
      signInAttempt: 1,
      runtimeGeneration: 1,
      isCurrent: () => true,
    })).toThrow('MOBILE_PASSWORD_SESSION_OWNER_MISMATCH');
    const foreignAuthority = createVaultOpeningAuthority();
    controllerStores.get(controller)?.values.set(`neryth.vault-slot.${slot}`, vaultKey);
    const foreignSession = await realOpenedVaultSession(controller, foreignAuthority);
    expect(() => controller.registerOpenedVaultSession(foreignSession, {
      runtimeGeneration: 1,
      isCurrent: () => true,
    })).toThrow('VAULT_SESSION_OWNER_MISMATCH');
    const fresh = await freshProof(controller);
    const journal = {
      v: 1 as const,
      state: 'AWAITING_VAULT_PROOF' as const,
      adoptionId,
      enrollmentAlias: signingEnrollmentSecretName(enrollment.workspace, enrollment.identifier),
      publicKeySpkiBase64Url: signer.publicKeySpkiBase64Url(),
      companyId: target.companyId,
      principalId: target.principalId,
      installationId,
      deviceId,
    };
    const otherSession = await openedProof(other);
    expect(() => controller.issueOpenedVaultSigningAdoptionProof({
      freshPasswordScopeProof: fresh,
      openedVaultSessionProof: otherSession,
      ...enrollment,
      installationId,
      deviceId,
      journal: journal!,
    })).toThrow('BIOMETRIC_OPENED_VAULT_SESSION_REQUIRED');
    signer.destroy();
  });

  it('rechecks controller freshness between proof issuance and adoption', async () => {
    const store = new MemorySecretStore();
    let now = 1_100;
    const controller = signingController(
      store,
      authenticator(),
      undefined,
      {
        wallNow: () => now,
        monotonicNow: () => now,
        passwordProofTtlMs: 1_000,
      },
    );
    const { signer } = await stage(store, controller);
    await bindExact(controller);
    const journal = {
      v: 1 as const,
      state: 'AWAITING_VAULT_PROOF' as const,
      adoptionId,
      enrollmentAlias: signingEnrollmentSecretName(enrollment.workspace, enrollment.identifier),
      publicKeySpkiBase64Url: signer.publicKeySpkiBase64Url(),
      companyId: target.companyId,
      principalId: target.principalId,
      installationId,
      deviceId,
    };
    const fresh = await freshProof(controller);
    const session = await openedProof(controller);
    now = 2_101;
    expect(() => controller.issueOpenedVaultSigningAdoptionProof({
      freshPasswordScopeProof: fresh,
      openedVaultSessionProof: session,
      ...enrollment,
      installationId,
      deviceId,
      journal,
    })).toThrow('BIOMETRIC_PASSWORD_PROOF_STALE');
    now = 1_100;
    const freshAtMint = await freshProof(controller);
    const proof = controller.issueOpenedVaultSigningAdoptionProof({
      freshPasswordScopeProof: freshAtMint,
      openedVaultSessionProof: session,
      ...enrollment,
      installationId,
      deviceId,
      journal,
    });
    now = 2_101;
    await expect(controller.adoptSigningEnrollment(proof))
      .rejects.toThrow('BIOMETRIC_PASSWORD_PROOF_STALE');
    expect(() => controller.issueOpenedVaultSigningAdoptionProof({
      freshPasswordScopeProof: freshAtMint,
      openedVaultSessionProof: session,
      ...enrollment,
      installationId,
      deviceId,
      journal,
    })).toThrow('BIOMETRIC_PASSWORD_PROOF_REQUIRED');
    signer.destroy();
  });

  it.each([
    'SIGNING_ADOPTION_JOURNAL_AWAITING_READBACK',
    'SIGNING_ADOPTION_TARGET_KEY_READBACK',
    'SIGNING_ADOPTION_PROVISIONAL_MARKER_READBACK',
    'SIGNING_ADOPTION_JOURNAL_TARGET_VERIFIED_READBACK',
    'SIGNING_ADOPTION_ENROLLMENT_PUBLIC_READBACK',
    'SIGNING_ADOPTION_JOURNAL_ENROLLMENT_PUBLIC_ONLY_READBACK',
    'SIGNING_ADOPTION_FINAL_MARKER_READBACK',
    'SIGNING_ADOPTION_JOURNAL_COMMITTED_READBACK',
    'SIGNING_ADOPTION_JOURNAL_REMOVED_READBACK',
  ])('resumes exactly after a persistent adoption checkpoint: %s', async (stopAt) => {
    const store = new MemorySecretStore();
    let stopped = false;
    const controller = signingController(store, authenticator(), async (name) => {
      if (name === stopAt && !stopped) {
        stopped = true;
        throw new Error('PROCESS_DIED');
      }
    });
    const { signer } = await stage(store, controller);
    await bindExact(controller);
    await expect(controller.adoptSigningEnrollment(await adoptionProof(controller, signer)))
      .rejects.toThrow('PROCESS_DIED');

    const restarted = signingController(store);
    await bindExact(restarted);
    const retry = await adoptionProof(restarted, signer);
    const completed = await restarted.adoptSigningEnrollment(retry);
    expect(completed.publicKeySpkiBase64Url()).toBe(signer.publicKeySpkiBase64Url());
    const enrollmentRecord = JSON.parse(store.values.get(
      signingEnrollmentSecretName(enrollment.workspace, enrollment.identifier),
    )!) as Record<string, unknown>;
    expect(enrollmentRecord).toEqual({
      v: 1,
      state: 'ADOPTED_PUBLIC',
      publicKeySpkiBase64Url: signer.publicKeySpkiBase64Url(),
    });
    const targetKey = await scopedSecretName('SIGNING_KEY', target.companyId, target.principalId);
    const targetMarker = await scopedSecretName('PROVISIONING_MARKER', target.companyId, target.principalId);
    expect(store.values.get(targetKey) ?? store.values.get((await restarted.aliasNamesForTesting()).fallbackSigning!))
      .toMatch(/^[a-f0-9]{64}$/);
    expect(store.values.get(targetMarker)).toBe('neryth-signing-v1');
    await expect(restarted.readSigningAdoptionJournal()).resolves.toBeNull();
    completed.destroy();
    signer.destroy();
  });

  it('refuses a different target key and a marker without key without any writes', async () => {
    const differentStore = new MemorySecretStore();
    const different = await stage(differentStore);
    await bindExact(different.controller);
    const differentProof = await adoptionProof(different.controller, different.signer);
    const targetKeyName = await scopedSecretName('SIGNING_KEY', target.companyId, target.principalId);
    differentStore.values.set(targetKeyName, '33'.repeat(32));
    const differentBefore = [...differentStore.values.entries()];
    const differentWrites = differentStore.writes.length;
    await expect(different.controller.adoptSigningEnrollment(differentProof))
      .rejects.toThrow('SIGNING_KEY_SCOPE_CONFLICT');
    expect([...differentStore.values.entries()]).toEqual(differentBefore);
    expect(differentStore.writes).toHaveLength(differentWrites);

    const markerStore = new MemorySecretStore();
    const marker = await stage(markerStore);
    await bindExact(marker.controller);
    const markerProof = await adoptionProof(marker.controller, marker.signer);
    const targetMarkerName = await scopedSecretName('PROVISIONING_MARKER', target.companyId, target.principalId);
    markerStore.values.set(targetMarkerName, 'neryth-signing-v1');
    const markerBefore = [...markerStore.values.entries()];
    const markerWrites = markerStore.writes.length;
    await expect(marker.controller.adoptSigningEnrollment(markerProof))
      .rejects.toThrow('SIGNING_KEY_SCOPE_CONFLICT');
    expect([...markerStore.values.entries()]).toEqual(markerBefore);
    expect(markerStore.writes).toHaveLength(markerWrites);
    different.signer.destroy();
    marker.signer.destroy();
  });

  it('keeps staged private material for a crash retry after target-key readback fails', async () => {
    const store = new MemorySecretStore();
    const { signer, name, controller } = await stage(store);
    await bindExact(controller);
    const proof = await adoptionProof(controller, signer);
    const names = await controller.aliasNamesForTesting();
    expect(names.fallbackSigning).not.toBeNull();
    store.failGetAfterSetFor = names.fallbackSigning;

    await expect(controller.adoptSigningEnrollment(proof))
      .rejects.toThrow('SIGNING_KEY_ADOPTION_READBACK_FAILED');
    const interrupted = JSON.parse(store.values.get(name)!) as Record<string, unknown>;
    expect(interrupted.state).toBe('STAGED');
    expect(interrupted.privateKeyHex).toBe(store.values.get(names.fallbackSigning!));

    const restarted = signingController(store);
    await bindExact(restarted);
    const retryProof = await adoptionProof(restarted, signer);
    await expect(restarted.adoptSigningEnrollment(retryProof)).resolves.toBeDefined();
    const completed = JSON.parse(store.values.get(name)!) as Record<string, unknown>;
    expect(completed.state).toBe('ADOPTED_PUBLIC');
    expect(completed).not.toHaveProperty('privateKeyHex');
    signer.destroy();
  });

  it('does not regress a committed journal on a cleanup retry', async () => {
    const store = new MemorySecretStore();
    let stopped = false;
    const controller = signingController(store, authenticator(), async (name) => {
      if (name === 'SIGNING_ADOPTION_JOURNAL_COMMITTED_READBACK' && !stopped) {
        stopped = true;
        throw new Error('PROCESS_DIED');
      }
    });
    const { signer } = await stage(store, controller);
    await bindExact(controller);
    await expect(controller.adoptSigningEnrollment(await adoptionProof(controller, signer)))
      .rejects.toThrow('PROCESS_DIED');
    const alias = signingAdoptionJournalSecretName(target.companyId, target.principalId, installationId);
    const journalStates = store.writes
      .filter((write) => write.key === alias)
      .map((write) => (JSON.parse(write.value) as { state: string }).state);
    expect(journalStates).toEqual([
      'AWAITING_VAULT_PROOF',
      'TARGET_VERIFIED',
      'ENROLLMENT_PUBLIC_ONLY',
      'COMMITTED',
    ]);
    const restarted = signingController(store);
    await bindExact(restarted);
    await expect(restarted.adoptSigningEnrollment(await adoptionProof(restarted, signer)))
      .resolves.toBeDefined();
    expect(store.writes
      .filter((write) => write.key === alias)
      .map((write) => (JSON.parse(write.value) as { state: string }).state))
      .toEqual(journalStates);
    signer.destroy();
  });

  it('rejects adoption before binding or after prepareSlot without reading or writing secrets', async () => {
    const store = new MemorySecretStore();
    const { signer, controller } = await stage(store);
    const before = [...store.values.entries()];
    const writes = store.writes.length;
    const reads = store.reads.length;

    await expect(controller.adoptSigningEnrollment({} as never))
      .rejects.toThrow('BIOMETRIC_SIGNING_ADOPTION_PROOF_INVALID');
    await controller.prepareSlot(slot, true, prompt);
    await expect(controller.adoptSigningEnrollment({} as never))
      .rejects.toThrow('BIOMETRIC_SIGNING_ADOPTION_PROOF_INVALID');
    expect([...store.values.entries()]).toEqual(before);
    expect(store.writes).toHaveLength(writes);
    expect(store.reads).toHaveLength(reads);
    signer.destroy();
  });

  it('rejects adoption when the bound principal differs, without touching the enrollment', async () => {
    const store = new MemorySecretStore();
    const { signer } = await stage(store);
    const controller = new BiometricVaultController(store, authenticator());
    await controller.bindPrincipal({
      slot,
      companyId: '00000000-0000-4000-8000-000000000101',
      principalId: '00000000-0000-4000-8000-000000000102',
      passwordFallbackAllowed: true,
      prompt,
      installationId,
      deviceId,
      signInAttempt: 1,
      runtimeGeneration: 1,
    });
    const before = [...store.values.entries()];
    const writes = store.writes.length;

    await expect(controller.adoptSigningEnrollment({} as never))
      .rejects.toThrow('BIOMETRIC_SIGNING_ADOPTION_PROOF_INVALID');
    expect([...store.values.entries()]).toEqual(before);
    expect(store.writes).toHaveLength(writes);
    signer.destroy();
  });

  it('uses the nominal proof as adoption authority without exposing a raw store capability', async () => {
    const store = new MemorySecretStore();
    const { signer, controller } = await stage(store);
    await bindExact(controller, false);
    const proof = await adoptionProof(controller, signer);
    await expect(controller.adoptSigningEnrollment(proof)).resolves.toBeDefined();
    expect((controller as unknown as Record<string, unknown>).base).toBe(store);
    expect((DeviceSigningKey as unknown as Record<string, unknown>).adoptEnrollmentPublicForController).toBeUndefined();
    signer.destroy();
  });

  it('rejects adoption mutation after switching to a recovery-read scope without touching storage', async () => {
    const store = new MemorySecretStore();
    const { signer, controller } = await stage(store);
    await bindExact(controller);
    const proof = await adoptionProof(controller, signer);
    controller.clearBinding();
    controller.bindSigningAdoptionScope({
      kind: 'RECOVERY_READ',
      companyId: target.companyId,
      principalId: target.principalId,
      installationId,
    });
    const before = [...store.values.entries()];
    const writes = store.writes.length;

    await expect(controller.adoptSigningEnrollment(proof))
      .rejects.toThrow('BIOMETRIC_SIGNING_ADOPTION_SCOPE_REQUIRED');
    expect([...store.values.entries()]).toEqual(before);
    expect(store.writes).toHaveLength(writes);
    signer.destroy();
  });

  it('repeats adopted-public adoption through the protected controller route after aliases are retired', async () => {
    const store = new MemorySecretStore();
    const { signer, name, controller } = await stage(store);
    store.values.set(`neryth.vault-slot.${slot}`, vaultKey);
    await bindExact(controller);
    await controller.adoptSigningEnrollment(await adoptionProof(controller, signer));
    await controller.enable(prompt);
    const names = await controller.aliasNamesForTesting();
    expect(names.fallbackSigning).not.toBeNull();
    store.values.delete(names.fallbackSigning!);
    controller.clearBinding();
    await bindExact(controller, false);
    const writes = store.writes.length;

    const repeated = await controller.adoptSigningEnrollment(await adoptionProof(controller, signer));
    const record = JSON.parse(store.values.get(name)!) as Record<string, unknown>;
    expect(repeated.publicKeySpkiBase64Url()).toBe(signer.publicKeySpkiBase64Url());
    expect(record).toMatchObject({ v: 1, state: 'ADOPTED_PUBLIC' });
    expect(store.writes).toHaveLength(writes);
    expect(store.reads.some((read) => read.requireAuthentication)).toBe(true);
    repeated.destroy();
    signer.destroy();
  });

  it('invalidates a target key or marker without writing a repair', async () => {
    const keyStore = new MemorySecretStore();
    const keyName = await scopedSecretName('SIGNING_KEY', target.companyId, target.principalId);
    keyStore.values.set(keyName, 'not-a-private-key');
    await expect(DeviceSigningKey.loadOrCreate({
      ...target,
      secretStore: keyStore,
      allowCreate: false,
    })).rejects.toThrow('SIGNING_KEY_INVALIDATED');
    expect(keyStore.writes).toHaveLength(0);

    const markerStore = new MemorySecretStore();
    const markerName = await scopedSecretName('PROVISIONING_MARKER', target.companyId, target.principalId);
    markerStore.values.set(markerName, 'neryth-signing-v1');
    await expect(DeviceSigningKey.loadOrCreate({
      ...target,
      secretStore: markerStore,
      allowCreate: false,
    })).rejects.toThrow('SIGNING_KEY_INVALIDATED');
    expect(markerStore.writes).toHaveLength(0);
  });

  it('fails closed for ordinary unbound signing reads, writes and removes', async () => {
    const store = new MemorySecretStore();
    const controller = new BiometricVaultController(store, authenticator());
    const keyName = await scopedSecretName('SIGNING_KEY', target.companyId, target.principalId);
    store.values.set(keyName, signingKey);

    await expect(controller.get(keyName, 'SIGNING_KEY')).resolves.toBeNull();
    await expect(controller.set(keyName, signingKey, 'SIGNING_KEY'))
      .rejects.toThrow('BIOMETRIC_PRINCIPAL_SCOPE_REQUIRED');
    await expect(controller.remove(keyName)).rejects.toThrow('BIOMETRIC_PRINCIPAL_SCOPE_REQUIRED');
    expect(store.values.get(keyName)).toBe(signingKey);
    expect(store.writes).toHaveLength(0);
  });

  it.each(['OFF', 'ENABLED', 'INVALIDATED'] as const)(
    'fails closed on legacy/fallback mismatch in %s state without repairing aliases',
    async (state) => {
      const store = new MemorySecretStore();
      const { controller, signer } = await stage(store);
      await seedLegacy(store);
      await controller.bindPrincipal({ slot, ...scope, passwordFallbackAllowed: true, prompt });
      if (state !== 'OFF') {
        await controller.enable(prompt);
        if (state === 'INVALIDATED') {
          const stateEntry = [...store.values.entries()].find(([, value]) => value.includes('"state":"ENABLED"'));
          expect(stateEntry).toBeDefined();
          store.values.set(stateEntry![0], JSON.stringify({ version: 1, state: 'INVALIDATED' }));
        }
      }
      const names = await controller.aliasNamesForTesting();
      store.values.set(names.fallbackVault, '33'.repeat(32));
      const before = [...store.values.entries()];
      const writes = store.writes.length;

      await expect(controller.get(`neryth.vault-slot.${slot}`, 'VAULT_KEY')).rejects.toThrow('BIOMETRIC_LEGACY_ALIAS_CONFLICT');
      await expect(controller.migrateLegacyAliases()).rejects.toThrow('BIOMETRIC_LEGACY_ALIAS_CONFLICT');
      await expect(controller.enable(prompt)).rejects.toThrow('BIOMETRIC_LEGACY_ALIAS_CONFLICT');
      expect([...store.values.entries()]).toEqual(before);
      expect(store.writes).toHaveLength(writes);
      signer.destroy();
    },
  );
});

describe('signing adoption journal primitives', () => {
  const journalScope = {
    companyId: scope.companyId,
    principalId: scope.principalId,
    installationId: 'installation-alpha',
  };
  const adoptionId = '30000000-0000-4000-8000-000000000003';
  const enrollmentAlias = signingEnrollmentSecretName('acme', 'tech@example.com');

  async function journalPublicKey(store: MemorySecretStore): Promise<string> {
    const keyName = await scopedSecretName('SIGNING_KEY', scope.companyId, scope.principalId);
    const markerName = await scopedSecretName('PROVISIONING_MARKER', scope.companyId, scope.principalId);
    store.values.set(keyName, signingKey);
    store.values.set(markerName, 'neryth-signing-v1');
    store.values.set(enrollmentAlias, JSON.stringify({
      v: 1,
      state: 'STAGED',
      privateKeyHex: signingKey,
      publicKeySpkiBase64Url: publicKeyFromPrivateHex(signingKey),
    }));
    const signer = await DeviceSigningKey.loadOrCreate({
      ...scope,
      secretStore: store,
      allowCreate: false,
    });
    const publicKey = signer.publicKeySpkiBase64Url();
    signer.destroy();
    return publicKey;
  }

  async function journalController(store: MemorySecretStore): Promise<BiometricVaultController> {
    const controller = new BiometricVaultController(
      store,
      authenticator(),
      async () => undefined,
      {
        wallNow: () => 1_100,
        monotonicNow: () => 1_100,
        passwordProofTtlMs: 1_000,
      },
    );
    await controller.bindPrincipal({
      slot,
      ...scope,
      passwordFallbackAllowed: true,
      installationId: journalScope.installationId,
      deviceId: 'device-alpha',
      signInAttempt: 1,
      runtimeGeneration: 1,
    });
    return controller;
  }

  it('keeps recovery journal reads scope-only and reserves create/resume for password sessions', async () => {
    const store = new MemorySecretStore();
    const publicKeySpkiBase64Url = await journalPublicKey(store);
    const awaiting = {
      v: 1 as const,
      state: 'AWAITING_VAULT_PROOF' as const,
      adoptionId,
      enrollmentAlias,
      publicKeySpkiBase64Url,
      companyId: journalScope.companyId,
      principalId: journalScope.principalId,
      installationId: journalScope.installationId,
      deviceId: 'device-alpha',
    };
    const alias = signingAdoptionJournalSecretName(
      journalScope.companyId,
      journalScope.principalId,
      journalScope.installationId,
    );
    store.values.set(alias, encodeSigningAdoptionJournal(awaiting));
    const controller = new BiometricVaultController(store, authenticator());

    controller.bindSigningAdoptionScope({ kind: 'RECOVERY_READ', ...journalScope });
    await expect(controller.readSigningAdoptionJournal()).resolves.toEqual(awaiting);
    await expect(controller.createSigningAdoptionJournal({
      workspace: 'acme',
      identifier: 'tech@example.com',
      adoptionId,
      installationId: journalScope.installationId,
      deviceId: 'device-alpha',
      record: awaiting,
    })).rejects.toThrow('BIOMETRIC_SIGNING_ADOPTION_SCOPE_REQUIRED');
    await expect(controller.resumeSigningAdoptionJournal({
      workspace: 'acme',
      identifier: 'tech@example.com',
      adoptionId,
      installationId: journalScope.installationId,
      deviceId: 'device-alpha',
      record: awaiting,
    })).rejects.toThrow('BIOMETRIC_SIGNING_ADOPTION_SCOPE_REQUIRED');

    expect(() => controller.bindSigningAdoptionScope({
      kind: 'RECOVERY_READ',
      ...journalScope,
      companyId: '00000000-0000-4000-8000-000000000099',
    })).toThrow('BIOMETRIC_SIGNING_ADOPTION_SCOPE_STALE');
    controller.clearBinding();
    await expect(controller.readSigningAdoptionJournal()).rejects
      .toThrow('BIOMETRIC_SIGNING_ADOPTION_SCOPE_REQUIRED');
    controller.bindSigningAdoptionScope({
      kind: 'PASSWORD_SESSION',
      ...journalScope,
      deviceId: 'device-alpha',
      signInAttempt: 1,
      runtimeGeneration: 1,
    });
    await expect(controller.createSigningAdoptionJournal({
      workspace: 'acme',
      identifier: 'tech@example.com',
      adoptionId,
      installationId: journalScope.installationId,
      deviceId: 'device-alpha',
      record: awaiting,
    })).resolves.toEqual(awaiting);
  });

  it('requires exact password scope metadata when binding a full principal', async () => {
    const store = new MemorySecretStore();
    const controller = new BiometricVaultController(store, authenticator());
    const passwordScope = {
      kind: 'PASSWORD_SESSION' as const,
      ...journalScope,
      deviceId: 'device-alpha',
      signInAttempt: 1,
      runtimeGeneration: 1,
    };
    controller.bindSigningAdoptionScope(passwordScope);
    await expect(controller.bindPrincipal({
      slot,
      ...scope,
      passwordFallbackAllowed: true,
      installationId: journalScope.installationId,
      deviceId: 'device-other',
      signInAttempt: 1,
      runtimeGeneration: 1,
    })).rejects.toThrow('BIOMETRIC_SIGNING_ADOPTION_SCOPE_STALE');
    await expect(controller.bindPrincipal({
      slot,
      ...scope,
      passwordFallbackAllowed: true,
      installationId: journalScope.installationId,
      deviceId: passwordScope.deviceId,
      signInAttempt: passwordScope.signInAttempt,
      runtimeGeneration: passwordScope.runtimeGeneration,
    })).resolves.toBeUndefined();
  });

  it('rejects metadata-free split-brain rebinding for both recovery and password scopes', async () => {
    const recoveryStore = new MemorySecretStore();
    const recoveryController = new BiometricVaultController(recoveryStore, authenticator());
    recoveryController.bindSigningAdoptionScope({ kind: 'RECOVERY_READ', ...journalScope });
    const recoveryBefore = [...recoveryStore.values.entries()];
    const recoveryWrites = recoveryStore.writes.length;
    await expect(recoveryController.bindPrincipal({
      slot: '40000000-0000-4000-8000-000000000004',
      companyId: '00000000-0000-4000-8000-000000000099',
      principalId: '00000000-0000-4000-8000-000000000098',
      passwordFallbackAllowed: true,
    })).rejects.toThrow('BIOMETRIC_SIGNING_ADOPTION_SCOPE_STALE');
    expect([...recoveryStore.values.entries()]).toEqual(recoveryBefore);
    expect(recoveryStore.writes).toHaveLength(recoveryWrites);
    await expect(recoveryController.readSigningAdoptionJournal()).resolves.toBeNull();

    const passwordStore = new MemorySecretStore();
    const passwordController = new BiometricVaultController(passwordStore, authenticator());
    const passwordScope = {
      kind: 'PASSWORD_SESSION' as const,
      ...journalScope,
      deviceId: 'device-alpha',
      signInAttempt: 1,
      runtimeGeneration: 1,
    };
    passwordController.bindSigningAdoptionScope(passwordScope);
    await passwordController.bindPrincipal({
      slot,
      ...scope,
      passwordFallbackAllowed: true,
      installationId: passwordScope.installationId,
      deviceId: passwordScope.deviceId,
      signInAttempt: passwordScope.signInAttempt,
      runtimeGeneration: passwordScope.runtimeGeneration,
    });
    const passwordAliases = await passwordController.aliasNamesForTesting();
    const passwordBefore = [...passwordStore.values.entries()];
    const passwordWrites = passwordStore.writes.length;
    await expect(passwordController.bindPrincipal({
      slot: '40000000-0000-4000-8000-000000000004',
      companyId: '00000000-0000-4000-8000-000000000099',
      principalId: '00000000-0000-4000-8000-000000000098',
      passwordFallbackAllowed: true,
    })).rejects.toThrow('BIOMETRIC_SIGNING_ADOPTION_SCOPE_STALE');
    expect(await passwordController.aliasNamesForTesting()).toEqual(passwordAliases);
    expect([...passwordStore.values.entries()]).toEqual(passwordBefore);
    expect(passwordStore.writes).toHaveLength(passwordWrites);
    await expect(passwordController.readSigningAdoptionJournal()).resolves.toBeNull();
  });

  it('rejects an existing markerless key for both load modes without repairing it', async () => {
    const keyName = await scopedSecretName('SIGNING_KEY', scope.companyId, scope.principalId);
    for (const allowCreate of [false, true]) {
      const store = new MemorySecretStore();
      store.values.set(keyName, signingKey);
      const before = [...store.values.entries()];

      await expect(DeviceSigningKey.loadOrCreate({
        ...scope,
        secretStore: store,
        allowCreate,
      })).rejects.toThrow('SIGNING_KEY_INCOMPLETE');

      expect([...store.values.entries()]).toEqual(before);
      expect(store.writes).toHaveLength(0);
    }
  });

  it('rejects a provisional marker on the ordinary signing route without any write', async () => {
    const store = new MemorySecretStore();
    const keyName = await scopedSecretName('SIGNING_KEY', scope.companyId, scope.principalId);
    const markerName = await scopedSecretName('PROVISIONING_MARKER', scope.companyId, scope.principalId);
    store.values.set(keyName, signingKey);
    store.values.set(markerName, signingAdoptionProvisionalMarker(adoptionId));

    await expect(DeviceSigningKey.loadOrCreate({
      ...scope,
      secretStore: store,
      allowCreate: false,
    })).rejects.toThrow('SIGNING_KEY_INVALIDATED');
    expect(store.writes).toHaveLength(0);
    expect(isSigningAdoptionProvisionalMarker(store.values.get(markerName))).toBe(true);
    expect(isSigningAdoptionProvisionalMarker('neryth-signing-adopting-v1:bad')).toBe(false);
  });

  it('round-trips every v1 state and uses one opaque three-scope alias', async () => {
    const store = new MemorySecretStore();
    const publicKeySpkiBase64Url = await journalPublicKey(store);
    const awaiting = {
      v: 1 as const,
      state: 'AWAITING_VAULT_PROOF' as const,
      adoptionId,
      enrollmentAlias,
      publicKeySpkiBase64Url,
      companyId: journalScope.companyId,
      principalId: journalScope.principalId,
      installationId: journalScope.installationId,
      deviceId: 'device-alpha',
    };
    const scoped = {
      ...awaiting,
      state: 'TARGET_VERIFIED' as const,
      vaultSlot: slot,
    };
    const records = [
      awaiting,
      scoped,
      { ...scoped, state: 'ENROLLMENT_PUBLIC_ONLY' as const },
      { ...scoped, state: 'COMMITTED' as const },
    ];

    const controller = await journalController(store);
    await expect(controller.createSigningAdoptionJournal({
      workspace: 'acme',
      identifier: 'tech@example.com',
      adoptionId,
      installationId: journalScope.installationId,
      deviceId: 'device-alpha',
      record: awaiting,
    })).resolves.toEqual(awaiting);
    for (const [index, record] of records.entries()) {
      const encoded = encodeSigningAdoptionJournal(record);
      expect(encoded.length).toBeLessThanOrEqual(4096);
      expect(decodeSigningAdoptionJournal(encoded)).toEqual(record);
      if (index > 0) store.values.set(
        signingAdoptionJournalSecretName(
          journalScope.companyId,
          journalScope.principalId,
          journalScope.installationId,
        ),
        encoded,
      );
      await expect(controller.readSigningAdoptionJournal()).resolves.toEqual(record);
    }

    const alias = signingAdoptionJournalSecretName(
      journalScope.companyId,
      journalScope.principalId,
      journalScope.installationId,
    );
    expect(alias).toMatch(/^neryth\.signing-adoption-journal\.[a-f0-9]{64}$/);
    expect(alias).not.toContain(journalScope.companyId);
    expect(alias).not.toContain(journalScope.principalId);
    expect(alias).not.toContain(journalScope.installationId);
    expect(store.values.has(alias)).toBe(true);
    expect(store.writes.filter((write) => write.key === alias)
      .every((write) => write.secretClass === 'SIGNING_ADOPTION_JOURNAL')).toBe(true);
    expect(store.reads.filter((read) => read.key === alias)
      .every((read) => read.secretClass === 'SIGNING_ADOPTION_JOURNAL')).toBe(true);
  });

  it('rejects malformed, extra-key, non-canonical, oversized, and scope-mismatched journals', async () => {
    const store = new MemorySecretStore();
    const publicKeySpkiBase64Url = await journalPublicKey(store);
    const controller = await journalController(store);
    const awaiting = {
      v: 1 as const,
      state: 'AWAITING_VAULT_PROOF' as const,
      adoptionId,
      enrollmentAlias,
      publicKeySpkiBase64Url,
      companyId: journalScope.companyId,
      principalId: journalScope.principalId,
      installationId: journalScope.installationId,
      deviceId: 'device-alpha',
    };
    const scoped = {
      ...awaiting,
      state: 'TARGET_VERIFIED' as const,
      vaultSlot: slot,
    };
    const malformed: unknown[] = [
      { ...awaiting, extra: true },
      { ...awaiting, vaultSlot: slot },
      { ...scoped, vaultSlot: undefined },
      { ...scoped, state: 'UNKNOWN' },
      { ...awaiting, adoptionId: '30000000-0000-4000-8000-00000000000A' },
      { ...awaiting, publicKeySpkiBase64Url: `${publicKeySpkiBase64Url}=` },
      { ...awaiting, enrollmentAlias: ' ' },
    ];
    for (const record of malformed) {
      expect(() => encodeSigningAdoptionJournal(record as never))
        .toThrow('SIGNING_ADOPTION_JOURNAL_INVALID');
      expect(() => decodeSigningAdoptionJournal(JSON.stringify(record)))
        .toThrow('SIGNING_ADOPTION_JOURNAL_INVALID');
    }
    expect(() => encodeSigningAdoptionJournal({
      ...awaiting,
      enrollmentAlias: 'a'.repeat(4096),
    })).toThrow('SIGNING_ADOPTION_JOURNAL_INVALID');

    const differentScope = {
      ...scoped,
      companyId: '00000000-0000-4000-8000-000000000099',
    };
    const before = [...store.values.entries()];
    const alias = signingAdoptionJournalSecretName(
      journalScope.companyId,
      journalScope.principalId,
      journalScope.installationId,
    );
    store.values.set(alias, encodeSigningAdoptionJournal(differentScope));
    await expect(controller.readSigningAdoptionJournal())
      .rejects.toThrow('SIGNING_ADOPTION_JOURNAL_SCOPE_MISMATCH');
    expect([...store.values.entries()]).not.toEqual(before);
  });

  it('removes the exact journal alias and confirms a null readback', async () => {
    const store = new MemorySecretStore();
    const publicKeySpkiBase64Url = await journalPublicKey(store);
    const controller = await journalController(store);
    const record = {
      v: 1 as const,
      state: 'COMMITTED' as const,
      adoptionId,
      enrollmentAlias,
      publicKeySpkiBase64Url,
      companyId: journalScope.companyId,
      principalId: journalScope.principalId,
      installationId: journalScope.installationId,
      deviceId: 'device-alpha',
      vaultSlot: slot,
    };
    const alias = signingAdoptionJournalSecretName(
      journalScope.companyId,
      journalScope.principalId,
      journalScope.installationId,
    );
    await controller.createSigningAdoptionJournal({
      workspace: 'acme',
      identifier: 'tech@example.com',
      adoptionId,
      installationId: journalScope.installationId,
      deviceId: 'device-alpha',
      record: {
        v: 1,
        state: 'AWAITING_VAULT_PROOF',
        adoptionId,
        enrollmentAlias,
        publicKeySpkiBase64Url,
        companyId: journalScope.companyId,
        principalId: journalScope.principalId,
        installationId: journalScope.installationId,
        deviceId: 'device-alpha',
      },
    });
    store.values.set(alias, encodeSigningAdoptionJournal(record));
    expect(store.values.has(alias)).toBe(true);

    store.values.delete(alias);

    expect(store.values.has(alias)).toBe(false);
    await expect(controller.readSigningAdoptionJournal()).resolves.toBeNull();
  });
});
