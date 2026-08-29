import * as Crypto from 'expo-crypto';
import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';
import {
  DeviceSigningKey,
  readSigningEnrollmentState,
  signingEnrollmentSecretName,
  type SigningEnrollmentSecretStore,
} from './deviceSigning';
import {
  scopedSecretName,
  type SecretAccessOptions,
  type SecretClass,
  type SecureSecretStore,
} from './secureStore';

export type BiometricVaultState = 'OFF' | 'ENABLED' | 'INVALIDATED';

export type BiometricPromptCopy = SecretAccessOptions & {
  promptMessage: string;
  promptDescription?: string;
  promptSubtitle?: string;
  cancelLabel: string;
};

export type BiometricAuthenticationResult =
  | { success: true }
  | { success: false; error: string };

export type BiometricAuthenticator = {
  hasHardware(): Promise<boolean>;
  isEnrolled(): Promise<boolean>;
  authenticate(copy: BiometricPromptCopy): Promise<BiometricAuthenticationResult>;
  /** Android SecureStore authenticates while creating a protected item. */
  protectedWriteProvidesAuthentication?: boolean;
};

export type SigningEnrollmentCapability = SigningEnrollmentSecretStore;

export const expoBiometricAuthenticator: BiometricAuthenticator = {
  hasHardware: () => LocalAuthentication.hasHardwareAsync(),
  isEnrolled: () => LocalAuthentication.isEnrolledAsync(),
  authenticate: (copy) => LocalAuthentication.authenticateAsync({
    promptMessage: copy.promptMessage,
    ...(copy.promptDescription ? { promptDescription: copy.promptDescription } : {}),
    ...(copy.promptSubtitle ? { promptSubtitle: copy.promptSubtitle } : {}),
    cancelLabel: copy.cancelLabel,
    fallbackLabel: '',
    disableDeviceFallback: true,
    biometricsSecurityLevel: 'strong',
    requireConfirmation: true,
  }),
  protectedWriteProvidesAuthentication: Platform.OS === 'android',
};

type Binding = {
  slot: string;
  vaultLegacy: string;
  signingLegacy: string | null;
  stateName: string;
  historyName: string;
  fallbackVault: string;
  biometricVault: string;
  fallbackSigning: string | null;
  biometricSigning: string | null;
  passwordFallbackAllowed: boolean;
  prompt: BiometricPromptCopy | null;
};

type PersistedState = Readonly<{
  version: 1;
  state: BiometricVaultState;
}>;

type ProtectedBundle = Readonly<{
  v: 1;
  slot: string;
  vaultKey: string;
  signingKey: string;
  digest: string;
}>;

type CachedBundle = Readonly<{
  slot: string;
  vaultKey: string;
  signingKey: string;
}>;

const HEX_32_BYTES = /^[a-f0-9]{64}$/;
const SIGNING_ENROLLMENT_ALIAS = /^neryth\.signing-enrollment\.[a-f0-9]{64}$/;

function safeAuthenticationCode(error: string): string {
  switch (error) {
    case 'user_cancel':
    case 'app_cancel':
    case 'system_cancel':
    case 'user_fallback':
      return 'BIOMETRIC_CANCELLED';
    case 'not_enrolled':
      return 'BIOMETRIC_NOT_ENROLLED';
    case 'not_available':
      return 'BIOMETRIC_HARDWARE_UNAVAILABLE';
    case 'lockout':
      return 'BIOMETRIC_LOCKED_OUT';
    case 'timeout':
      return 'BIOMETRIC_TIMEOUT';
    default:
      return 'BIOMETRIC_AUTHENTICATION_FAILED';
  }
}

function protectedErrorText(cause: unknown): string {
  if (!(cause instanceof Error)) return '';
  const nativeCode = 'code' in cause && typeof cause.code === 'string' ? cause.code : '';
  return `${nativeCode} ${cause.message}`.toLowerCase().slice(0, 512);
}

function classifyProtectedError(cause: unknown): Readonly<{
  code: string;
  permanent: boolean;
}> {
  const error = protectedErrorText(cause);
  if (error.includes('cancel')) return { code: 'BIOMETRIC_CANCELLED', permanent: false };
  if (error.includes('timeout') || error.includes('timed out')) {
    return { code: 'BIOMETRIC_TIMEOUT', permanent: false };
  }
  if (error.includes('lockout permanent') || error.includes('permanent lockout')) {
    return { code: 'BIOMETRIC_KEY_INVALIDATED', permanent: true };
  }
  if (error.includes('lockout') || error.includes('locked out')) {
    return { code: 'BIOMETRIC_LOCKED_OUT', permanent: false };
  }
  if (error.includes('not enrolled')
    || error.includes('no biometrics enrolled')
    || error.includes('no authentication method')
    || error.includes('permanently invalidated')
    || error.includes('key invalidated')
    || error.includes('item could not be found')) {
    return { code: 'BIOMETRIC_KEY_INVALIDATED', permanent: true };
  }
  return { code: 'BIOMETRIC_AUTHENTICATION_FAILED', permanent: false };
}

async function opaqueName(purpose: string, slot: string, legacyName = ''): Promise<string> {
  const digest = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    `neryth-biometric-v1\u0000${purpose}\u0000${slot.toLowerCase()}\u0000${legacyName}`,
    { encoding: Crypto.CryptoEncoding.HEX },
  );
  return `neryth.biometric.${purpose}.${digest}`;
}

function parseState(value: string | null): BiometricVaultState {
  if (value === null) return 'OFF';
  try {
    const parsed = JSON.parse(value) as Partial<PersistedState>;
    if (parsed.version === 1
      && (parsed.state === 'OFF' || parsed.state === 'ENABLED' || parsed.state === 'INVALIDATED')) {
      return parsed.state;
    }
  } catch { /* Invalid state fails closed below. */ }
  return 'INVALIDATED';
}

function serializedState(state: BiometricVaultState): string {
  return JSON.stringify({ version: 1, state } satisfies PersistedState);
}

/**
 * Routes only the active opaque principal slot between device-secure fallback
 * aliases and user-presence aliases. It never derives authority from an alias.
 */
export class BiometricVaultController implements SecureSecretStore {
  private binding: Binding | null = null;
  private cachedBundle: CachedBundle | null = null;

  constructor(
    private readonly base: SecureSecretStore,
    private readonly authenticator: BiometricAuthenticator = expoBiometricAuthenticator,
    private readonly checkpoint: (name: string) => Promise<void> = async () => undefined,
  ) {}

  async prepareSlot(
    slot: string,
    passwordFallbackAllowed: boolean,
    prompt: BiometricPromptCopy | null = null,
  ): Promise<void> {
    this.cachedBundle = null;
    const biometricBundle = await opaqueName('presence-vault', slot, 'presence-signing');
    this.binding = {
      slot,
      vaultLegacy: `neryth.vault-slot.${slot}`,
      signingLegacy: null,
      stateName: await opaqueName('state', slot),
      historyName: await opaqueName('history', slot),
      fallbackVault: await opaqueName('fallback-vault', slot),
      biometricVault: biometricBundle,
      fallbackSigning: null,
      biometricSigning: null,
      passwordFallbackAllowed,
      prompt,
    };
  }

  async bindPrincipal(input: {
    slot: string;
    companyId: string;
    principalId: string;
    passwordFallbackAllowed: boolean;
    prompt?: BiometricPromptCopy | null;
  }): Promise<void> {
    await this.prepareSlot(input.slot, input.passwordFallbackAllowed, input.prompt ?? null);
    const binding = this.requireBinding();
    const signingLegacy = await scopedSecretName('SIGNING_KEY', input.companyId, input.principalId);
    this.binding = {
      ...binding,
      signingLegacy,
      fallbackSigning: await opaqueName('fallback-signing', input.slot, signingLegacy),
      biometricSigning: binding.biometricVault,
    };
  }

  clearBinding(): void {
    this.cachedBundle = null;
    this.binding = null;
  }

  /**
   * Returns the only store capability that may be used before the server has
   * disclosed an authoritative principal. The caller can neither address
   * ordinary signing aliases nor remove an enrollment record through this
   * capability; exact target adoption stays on this controller.
   */
  signingEnrollmentCapability(input: {
    workspace: string;
    identifier: string;
  }): SigningEnrollmentCapability {
    const base = this.base;
    const expectedAlias = signingEnrollmentSecretName(input.workspace, input.identifier);
    const accepts = (key: string, secretClass: SecretClass): boolean => (
      secretClass === 'SIGNING_ENROLLMENT_KEY'
      && SIGNING_ENROLLMENT_ALIAS.test(key)
      && expectedAlias === key
    );
    return Object.freeze({
      get: (key: string, secretClass: SecretClass, access?: SecretAccessOptions) => {
        if (!accepts(key, secretClass)) {
          return Promise.reject(new Error('SIGNING_ENROLLMENT_SCOPE_REQUIRED'));
        }
        return base.get(key, secretClass, access);
      },
      set: (
        key: string,
        value: string,
        secretClass: SecretClass,
        access?: SecretAccessOptions,
      ) => {
        if (!accepts(key, secretClass)) {
          return Promise.reject(new Error('SIGNING_ENROLLMENT_SCOPE_REQUIRED'));
        }
        return base.set(key, value, secretClass, access);
      },
    });
  }

  /**
   * Adopts a staged enrollment only after target aliases derived from the
   * authoritative company/principal pair have been read and proven. No alias
   * name supplied by the caller is trusted.
   */
  async adoptSigningEnrollment(input: {
    workspace: string;
    identifier: string;
    companyId: string;
    principalId: string;
  }): Promise<DeviceSigningKey> {
    const binding = this.requireCompleteBinding();
    const targetSigningAlias = await scopedSecretName('SIGNING_KEY', input.companyId, input.principalId);
    if (binding.signingLegacy !== targetSigningAlias) {
      throw new Error('BIOMETRIC_PRINCIPAL_SCOPE_REQUIRED');
    }
    const enrollmentStore = this.signingEnrollmentCapability({
      workspace: input.workspace,
      identifier: input.identifier,
    });
    const enrollmentState = await readSigningEnrollmentState({
      workspace: input.workspace,
      identifier: input.identifier,
      secretStore: enrollmentStore,
    });
    if (enrollmentState === 'STAGED' && !binding.passwordFallbackAllowed) {
      throw new Error('BIOMETRIC_PASSWORD_REAUTH_REQUIRED');
    }
    return DeviceSigningKey.adoptEnrollment({
      ...input,
      enrollmentStore,
      secretStore: this,
    });
  }

  /** Compatibility spelling for callers that already use the shorter verb. */
  adoptEnrollment(input: {
    workspace: string;
    identifier: string;
    companyId: string;
    principalId: string;
  }): Promise<DeviceSigningKey> {
    return this.adoptSigningEnrollment(input);
  }

  clearPasswordFallback(): void {
    if (this.binding) this.binding.passwordFallbackAllowed = false;
  }

  async currentState(): Promise<BiometricVaultState> {
    if (!this.binding) return 'OFF';
    const persisted = await this.base.get(this.binding.stateName, 'PROVISIONING_MARKER');
    if (persisted !== null) {
      const state = parseState(persisted);
      if (state !== 'OFF') return state;
    }
    const history = await this.base.get(this.binding.historyName, 'PROVISIONING_MARKER');
    return history === 'neryth-biometric-enabled-v1' ? 'INVALIDATED' : 'OFF';
  }

  async enable(copy: BiometricPromptCopy, isContextCurrent: () => boolean = () => true): Promise<void> {
    const binding = this.requireCompleteBinding();
    if (!isContextCurrent()) throw new Error('BIOMETRIC_ENABLE_CONTEXT_STALE');
    if (!binding.passwordFallbackAllowed) throw new Error('BIOMETRIC_PASSWORD_REAUTH_REQUIRED');
    if (!await this.authenticator.hasHardware()) throw new Error('BIOMETRIC_HARDWARE_UNAVAILABLE');
    if (!await this.authenticator.isEnrolled()) throw new Error('BIOMETRIC_NOT_ENROLLED');

    if (!this.authenticator.protectedWriteProvidesAuthentication) {
      const authentication = await this.authenticator.authenticate(copy);
      if (!authentication.success) throw new Error(safeAuthenticationCode(authentication.error));
      if (!isContextCurrent()) throw new Error('BIOMETRIC_ENABLE_CONTEXT_STALE');
    }

    const vaultKey = await this.readFallbackOrLegacy(
      binding.fallbackVault,
      binding.vaultLegacy,
      'VAULT_KEY',
    );
    const signingKey = await this.readFallbackOrLegacy(
      binding.fallbackSigning,
      binding.signingLegacy,
      'SIGNING_KEY',
    );
    this.assertKey(vaultKey, 'BIOMETRIC_VAULT_SOURCE_INVALID');
    this.assertKey(signingKey, 'BIOMETRIC_SIGNING_SOURCE_INVALID');

    await this.base.set(binding.fallbackVault, vaultKey, 'VAULT_KEY', { requireAuthentication: false });
    await this.base.set(binding.fallbackSigning, signingKey, 'SIGNING_KEY', { requireAuthentication: false });
    await this.checkpoint('BIOMETRIC_FALLBACK_WRITTEN');

    const protectedBundle = await this.createProtectedBundle(binding.slot, vaultKey, signingKey);
    const serializedBundle = JSON.stringify(protectedBundle);
    await this.decodeProtectedBundle(serializedBundle, binding.slot);
    await this.checkpoint('BIOMETRIC_ALIASES_VERIFIED');

    // iOS authenticates the explicit LocalAuthentication prompt above. Removing
    // any orphan before create avoids a second prompt caused by updating an
    // existing protected Keychain item. Android authenticates exactly once in set.
    await this.base.remove(binding.biometricVault);
    try {
      await this.base.set(
        binding.biometricVault,
        serializedBundle,
        'BIOMETRIC_VAULT_KEY',
        this.biometricAccess(copy),
      );
    } catch (cause) {
      throw new Error(classifyProtectedError(cause).code);
    }
    await this.checkpoint('BIOMETRIC_ALIASES_WRITTEN');

    if (!isContextCurrent()) throw new Error('BIOMETRIC_ENABLE_CONTEXT_STALE');
    this.cachedBundle = {
      slot: binding.slot.toLowerCase(),
      vaultKey,
      signingKey,
    };
    await this.persistState('ENABLED');
    await this.checkpoint('BIOMETRIC_STATE_COMMITTED');
  }

  async migrateLegacyAliases(): Promise<void> {
    const binding = this.requireCompleteBinding();
    if (!binding.passwordFallbackAllowed) throw new Error('BIOMETRIC_PASSWORD_REAUTH_REQUIRED');
    const state = await this.currentState();
    const vaultAliases = await this.readAliasPair(
      binding.fallbackVault,
      binding.vaultLegacy,
      'VAULT_KEY',
    );
    const signingAliases = await this.readAliasPair(
      binding.fallbackSigning,
      binding.signingLegacy,
      'SIGNING_KEY',
    );
    const vaultKey = vaultAliases.value;
    const signingKey = signingAliases.value;
    this.assertKey(vaultKey, 'BIOMETRIC_VAULT_SOURCE_INVALID');
    this.assertKey(signingKey, 'BIOMETRIC_SIGNING_SOURCE_INVALID');
    if (state !== 'OFF') {
      if (vaultAliases.fallback !== vaultKey || signingAliases.fallback !== signingKey) {
        throw new Error('BIOMETRIC_LEGACY_ALIAS_CONFLICT');
      }
      return;
    }
    await this.base.set(binding.fallbackVault, vaultKey, 'VAULT_KEY', { requireAuthentication: false });
    await this.base.set(binding.fallbackSigning, signingKey, 'SIGNING_KEY', { requireAuthentication: false });
    await this.checkpoint('BIOMETRIC_LEGACY_FALLBACK_WRITTEN');
    const [vaultReadback, signingReadback] = await Promise.all([
      this.base.get(binding.fallbackVault, 'VAULT_KEY', { requireAuthentication: false }),
      this.base.get(binding.fallbackSigning, 'SIGNING_KEY', { requireAuthentication: false }),
    ]);
    if (vaultReadback !== vaultKey || signingReadback !== signingKey) {
      throw new Error('BIOMETRIC_ALIAS_READBACK_FAILED');
    }
    await this.checkpoint('BIOMETRIC_LEGACY_FALLBACK_VERIFIED');
  }

  async disable(isContextCurrent: () => boolean = () => true): Promise<void> {
    const binding = this.requireCompleteBinding();
    if (!isContextCurrent()) throw new Error('BIOMETRIC_DISABLE_CONTEXT_STALE');
    if (!binding.passwordFallbackAllowed) throw new Error('BIOMETRIC_PASSWORD_REAUTH_REQUIRED');
    const vaultKey = (await this.readAliasPair(
      binding.fallbackVault,
      binding.vaultLegacy,
      'VAULT_KEY',
    )).value;
    const signingKey = (await this.readAliasPair(
      binding.fallbackSigning,
      binding.signingLegacy,
      'SIGNING_KEY',
    )).value;
    this.assertKey(vaultKey, 'BIOMETRIC_FALLBACK_VAULT_INVALID');
    this.assertKey(signingKey, 'BIOMETRIC_FALLBACK_SIGNING_INVALID');
    await this.checkpoint('BIOMETRIC_DISABLE_FALLBACK_VERIFIED');
    if (!isContextCurrent()) throw new Error('BIOMETRIC_DISABLE_CONTEXT_STALE');
    await this.persistState('OFF');
    this.cachedBundle = null;
    await this.checkpoint('BIOMETRIC_DISABLE_STATE_COMMITTED');
    await this.base.remove(binding.biometricVault);
  }

  async get(key: string, secretClass: SecretClass, access?: SecretAccessOptions): Promise<string | null> {
    if (secretClass === 'SIGNING_ENROLLMENT_KEY') {
      throw new Error('SIGNING_ENROLLMENT_SCOPE_REQUIRED');
    }
    if (secretClass === 'VAULT_KEY' && key !== this.binding?.vaultLegacy) return null;
    if (secretClass === 'SIGNING_KEY' && key !== this.binding?.signingLegacy) return null;
    if (!this.binding
      && (secretClass === 'BIOMETRIC_VAULT_KEY' || secretClass === 'BIOMETRIC_SIGNING_KEY')) {
      return null;
    }
    const route = this.route(key, secretClass);
    if (!route) return this.base.get(key, secretClass, access);
    const aliases = await this.readAliasPair(
      route.fallback,
      route.legacy,
      route.kind === 'vault' ? 'VAULT_KEY' : 'SIGNING_KEY',
    );
    const state = await this.currentState();
    if (state === 'OFF') {
      return aliases.value;
    }
    if (this.binding?.passwordFallbackAllowed) {
      return this.base.get(route.fallback, secretClass, { requireAuthentication: false });
    }
    if (state === 'INVALIDATED') throw new Error('BIOMETRIC_KEY_INVALIDATED');
    const bundle = await this.readProtectedBundle(access);
    return route.kind === 'vault' ? bundle.vaultKey : bundle.signingKey;
  }

  async set(
    key: string,
    value: string,
    secretClass: SecretClass,
    access?: SecretAccessOptions,
  ): Promise<void> {
    if (secretClass === 'SIGNING_ENROLLMENT_KEY') {
      throw new Error('SIGNING_ENROLLMENT_SCOPE_REQUIRED');
    }
    if (secretClass === 'SIGNING_KEY'
      && (!this.binding || key !== this.binding.signingLegacy)) {
      throw new Error('BIOMETRIC_PRINCIPAL_SCOPE_REQUIRED');
    }
    const route = this.route(key, secretClass);
    if (!route) return this.base.set(key, value, secretClass, access);
    const aliases = await this.readAliasPair(
      route.fallback,
      route.legacy,
      route.kind === 'vault' ? 'VAULT_KEY' : 'SIGNING_KEY',
    );
    const state = await this.currentState();
    if (state === 'OFF') {
      if (aliases.legacy !== null && aliases.legacy !== value) {
        throw new Error('BIOMETRIC_LEGACY_ALIAS_CONFLICT');
      }
      await this.base.set(route.fallback, value, secretClass, { requireAuthentication: false });
      return;
    }
    if (this.binding?.passwordFallbackAllowed) {
      const existing = aliases.fallback;
      if (existing === value) return;
      throw new Error('BIOMETRIC_PASSWORD_REAUTH_REQUIRED');
    }
    if (state === 'INVALIDATED') throw new Error('BIOMETRIC_KEY_INVALIDATED');
    throw new Error('BIOMETRIC_PASSWORD_REAUTH_REQUIRED');
  }

  async remove(key: string): Promise<void> {
    if (SIGNING_ENROLLMENT_ALIAS.test(key)) {
      throw new Error('SIGNING_ENROLLMENT_SCOPE_REQUIRED');
    }
    const binding = this.binding;
    if (!binding) {
      if (/^neryth\.signing_key\.[a-f0-9]{64}$/.test(key)) {
        throw new Error('BIOMETRIC_PRINCIPAL_SCOPE_REQUIRED');
      }
      return this.base.remove(key);
    }
    if (/^neryth\.signing_key\.[a-f0-9]{64}$/.test(key) && key !== binding.signingLegacy) {
      throw new Error('BIOMETRIC_PRINCIPAL_SCOPE_REQUIRED');
    }
    const route = key === binding.vaultLegacy
      ? { legacy: binding.vaultLegacy, fallback: binding.fallbackVault, biometric: binding.biometricVault }
    : binding.signingLegacy && key === binding.signingLegacy
        ? { legacy: binding.signingLegacy, fallback: binding.fallbackSigning!, biometric: binding.biometricSigning! }
        : null;
    if (!route) return this.base.remove(key);
    await this.readAliasPair(
      route.fallback,
      route.legacy,
      key === binding.vaultLegacy ? 'VAULT_KEY' : 'SIGNING_KEY',
    );
    const aliases = Array.from(new Set([route.legacy, route.fallback, route.biometric]));
    const outcomes = await Promise.allSettled(aliases.map((alias) => this.base.remove(alias)));
    this.cachedBundle = null;
    if (outcomes.some((outcome) => outcome.status === 'rejected')) {
      throw new Error('BIOMETRIC_ALIAS_REMOVE_FAILED');
    }
  }

  async aliasNamesForTesting(): Promise<Readonly<{
    fallbackVault: string;
    biometricVault: string;
    fallbackSigning: string | null;
    biometricSigning: string | null;
  }>> {
    const binding = this.requireBinding();
    return {
      fallbackVault: binding.fallbackVault,
      biometricVault: binding.biometricVault,
      fallbackSigning: binding.fallbackSigning,
      biometricSigning: binding.biometricSigning,
    };
  }

  private route(key: string, secretClass: SecretClass) {
    const binding = this.binding;
    if (!binding) return null;
    if (secretClass === 'VAULT_KEY' && key === binding.vaultLegacy) {
      return {
        legacy: binding.vaultLegacy,
        fallback: binding.fallbackVault,
        biometric: binding.biometricVault,
        kind: 'vault' as const,
      };
    }
    if (secretClass === 'SIGNING_KEY' && binding.signingLegacy === key
      && binding.fallbackSigning && binding.biometricSigning) {
      return {
        legacy: binding.signingLegacy,
        fallback: binding.fallbackSigning,
        biometric: binding.biometricSigning,
        kind: 'signing' as const,
      };
    }
    return null;
  }

  private biometricAccess(copy: BiometricPromptCopy): SecretAccessOptions {
    return { requireAuthentication: true, authenticationPrompt: copy.promptMessage };
  }

  private async createProtectedBundle(
    slot: string,
    vaultKey: string,
    signingKey: string,
  ): Promise<ProtectedBundle> {
    const normalizedSlot = slot.toLowerCase();
    return {
      v: 1,
      slot: normalizedSlot,
      vaultKey,
      signingKey,
      digest: await this.bundleDigest(normalizedSlot, vaultKey, signingKey),
    };
  }

  private async decodeProtectedBundle(value: string, slot: string): Promise<ProtectedBundle> {
    if (value.length > 1024) throw new Error('BIOMETRIC_KEY_INVALIDATED');
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new Error('BIOMETRIC_KEY_INVALIDATED');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('BIOMETRIC_KEY_INVALIDATED');
    }
    const record = parsed as Record<string, unknown>;
    const keys = Object.keys(record).sort().join(',');
    if (keys !== 'digest,signingKey,slot,v,vaultKey'
      || record.v !== 1
      || typeof record.slot !== 'string'
      || typeof record.vaultKey !== 'string'
      || typeof record.signingKey !== 'string'
      || typeof record.digest !== 'string'
      || record.slot !== slot.toLowerCase()
      || !HEX_32_BYTES.test(record.vaultKey)
      || !HEX_32_BYTES.test(record.signingKey)) {
      throw new Error('BIOMETRIC_KEY_INVALIDATED');
    }
    const digest = await this.bundleDigest(record.slot, record.vaultKey, record.signingKey);
    if (record.digest !== digest) throw new Error('BIOMETRIC_KEY_INVALIDATED');
    return record as ProtectedBundle;
  }

  private async bundleDigest(slot: string, vaultKey: string, signingKey: string): Promise<string> {
    return Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      `neryth-biometric-bundle-v1\u0000${slot}\u0000${vaultKey}\u0000${signingKey}`,
      { encoding: Crypto.CryptoEncoding.HEX },
    );
  }

  private async readProtectedBundle(access?: SecretAccessOptions): Promise<CachedBundle> {
    const binding = this.requireCompleteBinding();
    const normalizedSlot = binding.slot.toLowerCase();
    if (this.cachedBundle?.slot === normalizedSlot) return this.cachedBundle;

    let serializedBundle: string | null;
    try {
      serializedBundle = await this.base.get(
        binding.biometricVault,
        'BIOMETRIC_VAULT_KEY',
        {
          ...(binding.prompt ? this.biometricAccess(binding.prompt) : {}),
          ...access,
          requireAuthentication: true,
        },
      );
    } catch (cause) {
      let failure = classifyProtectedError(cause);
      if (!failure.permanent) {
        try {
          if (!await this.authenticator.isEnrolled()) {
            failure = { code: 'BIOMETRIC_KEY_INVALIDATED', permanent: true };
          }
        } catch { /* Capability checks must not replace the bounded auth error. */ }
      }
      if (failure.permanent) await this.markInvalidated();
      throw new Error(failure.code);
    }
    if (serializedBundle === null) {
      await this.markInvalidated();
      throw new Error('BIOMETRIC_KEY_INVALIDATED');
    }

    let protectedBundle: ProtectedBundle;
    try {
      protectedBundle = await this.decodeProtectedBundle(serializedBundle, binding.slot);
    } catch {
      await this.markInvalidated();
      throw new Error('BIOMETRIC_KEY_INVALIDATED');
    }
    this.cachedBundle = {
      slot: protectedBundle.slot,
      vaultKey: protectedBundle.vaultKey,
      signingKey: protectedBundle.signingKey,
    };
    await Promise.allSettled([
      this.base.remove(binding.vaultLegacy),
      this.base.remove(binding.signingLegacy),
    ]);
    return this.cachedBundle;
  }

  private async markInvalidated(): Promise<void> {
    this.cachedBundle = null;
    await this.persistState('INVALIDATED');
  }

  private async readFallbackOrLegacy(
    fallback: string,
    legacy: string,
    secretClass: 'VAULT_KEY' | 'SIGNING_KEY',
  ): Promise<string | null> {
    return (await this.readAliasPair(fallback, legacy, secretClass)).value;
  }

  private async readAliasPair(
    fallback: string,
    legacy: string,
    secretClass: 'VAULT_KEY' | 'SIGNING_KEY',
  ): Promise<{ legacy: string | null; fallback: string | null; value: string | null }> {
    const [legacyValue, fallbackValue] = await Promise.all([
      this.base.get(legacy, secretClass, { requireAuthentication: false }),
      this.base.get(fallback, secretClass, { requireAuthentication: false }),
    ]);
    if (legacyValue !== null && fallbackValue !== null && legacyValue !== fallbackValue) {
      throw new Error('BIOMETRIC_LEGACY_ALIAS_CONFLICT');
    }
    return {
      legacy: legacyValue,
      fallback: fallbackValue,
      value: legacyValue ?? fallbackValue,
    };
  }

  private async persistState(state: BiometricVaultState): Promise<void> {
    const binding = this.requireBinding();
    if (state === 'ENABLED') {
      await this.base.set(
        binding.historyName,
        'neryth-biometric-enabled-v1',
        'PROVISIONING_MARKER',
        { requireAuthentication: false },
      );
      await this.checkpoint('BIOMETRIC_HISTORY_COMMITTED');
    }
    await this.base.set(binding.stateName, serializedState(state), 'PROVISIONING_MARKER', {
      requireAuthentication: false,
    });
    if (state === 'OFF') {
      await this.base.remove(binding.historyName);
    }
  }

  private assertKey(value: string | null, code: string): asserts value is string {
    if (!value || !HEX_32_BYTES.test(value)) throw new Error(code);
  }

  private requireBinding(): Binding {
    if (!this.binding) throw new Error('BIOMETRIC_PRINCIPAL_SCOPE_REQUIRED');
    return this.binding;
  }

  private requireCompleteBinding(): Binding & {
    signingLegacy: string;
    fallbackSigning: string;
    biometricSigning: string;
  } {
    const binding = this.requireBinding();
    if (!binding.signingLegacy || !binding.fallbackSigning || !binding.biometricSigning) {
      throw new Error('BIOMETRIC_PRINCIPAL_SCOPE_REQUIRED');
    }
    return binding as Binding & {
      signingLegacy: string;
      fallbackSigning: string;
      biometricSigning: string;
    };
  }
}
