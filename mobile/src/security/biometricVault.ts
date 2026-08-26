import * as Crypto from 'expo-crypto';
import * as LocalAuthentication from 'expo-local-authentication';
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
};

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

const HEX_32_BYTES = /^[a-f0-9]{64}$/;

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
    this.binding = {
      slot,
      vaultLegacy: `neryth.vault-slot.${slot}`,
      signingLegacy: null,
      stateName: await opaqueName('state', slot),
      historyName: await opaqueName('history', slot),
      fallbackVault: await opaqueName('fallback-vault', slot),
      biometricVault: await opaqueName('presence-vault', slot),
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
      biometricSigning: await opaqueName('presence-signing', input.slot, signingLegacy),
    };
  }

  clearBinding(): void {
    this.binding = null;
  }

  clearPasswordFallback(): void {
    if (this.binding) this.binding.passwordFallbackAllowed = false;
  }

  async currentState(): Promise<BiometricVaultState> {
    if (!this.binding) return 'OFF';
    const persisted = await this.base.get(this.binding.stateName, 'PROVISIONING_MARKER');
    if (persisted !== null) return parseState(persisted);
    const history = await this.base.get(this.binding.historyName, 'PROVISIONING_MARKER');
    return history === 'neryth-biometric-enabled-v1' ? 'INVALIDATED' : 'OFF';
  }

  async enable(copy: BiometricPromptCopy, isContextCurrent: () => boolean = () => true): Promise<void> {
    const binding = this.requireCompleteBinding();
    if (!isContextCurrent()) throw new Error('BIOMETRIC_ENABLE_CONTEXT_STALE');
    if (!binding.passwordFallbackAllowed) throw new Error('BIOMETRIC_PASSWORD_REAUTH_REQUIRED');
    if (!await this.authenticator.hasHardware()) throw new Error('BIOMETRIC_HARDWARE_UNAVAILABLE');
    if (!await this.authenticator.isEnrolled()) throw new Error('BIOMETRIC_NOT_ENROLLED');
    const authentication = await this.authenticator.authenticate(copy);
    if (!authentication.success) throw new Error(safeAuthenticationCode(authentication.error));
    if (!isContextCurrent()) throw new Error('BIOMETRIC_ENABLE_CONTEXT_STALE');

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

    const access = this.biometricAccess(copy);
    await this.base.set(binding.biometricVault, vaultKey, 'BIOMETRIC_VAULT_KEY', access);
    await this.base.set(binding.biometricSigning, signingKey, 'BIOMETRIC_SIGNING_KEY', access);
    await this.checkpoint('BIOMETRIC_ALIASES_WRITTEN');
    const [vaultReadback, signingReadback] = await Promise.all([
      this.base.get(binding.biometricVault, 'BIOMETRIC_VAULT_KEY', access),
      this.base.get(binding.biometricSigning, 'BIOMETRIC_SIGNING_KEY', access),
    ]);
    if (vaultReadback !== vaultKey || signingReadback !== signingKey) {
      throw new Error('BIOMETRIC_ALIAS_READBACK_FAILED');
    }
    await this.checkpoint('BIOMETRIC_ALIASES_VERIFIED');

    if (!isContextCurrent()) throw new Error('BIOMETRIC_ENABLE_CONTEXT_STALE');
    await this.persistState('ENABLED');
    await this.checkpoint('BIOMETRIC_STATE_COMMITTED');
    await Promise.allSettled([
      this.base.remove(binding.vaultLegacy),
      this.base.remove(binding.signingLegacy),
    ]);
  }

  async migrateLegacyAliases(): Promise<void> {
    const binding = this.requireCompleteBinding();
    if (!binding.passwordFallbackAllowed) throw new Error('BIOMETRIC_PASSWORD_REAUTH_REQUIRED');
    const state = await this.currentState();
    const vaultLegacy = await this.base.get(binding.vaultLegacy, 'VAULT_KEY', {
      requireAuthentication: false,
    });
    const signingLegacy = await this.base.get(binding.signingLegacy, 'SIGNING_KEY', {
      requireAuthentication: false,
    });
    const vaultKey = vaultLegacy
      ?? await this.base.get(binding.fallbackVault, 'VAULT_KEY', { requireAuthentication: false });
    const signingKey = signingLegacy
      ?? await this.base.get(binding.fallbackSigning, 'SIGNING_KEY', { requireAuthentication: false });
    this.assertKey(vaultKey, 'BIOMETRIC_VAULT_SOURCE_INVALID');
    this.assertKey(signingKey, 'BIOMETRIC_SIGNING_SOURCE_INVALID');
    if (state !== 'OFF') {
      const [fallbackVault, fallbackSigning] = await Promise.all([
        this.base.get(binding.fallbackVault, 'VAULT_KEY', { requireAuthentication: false }),
        this.base.get(binding.fallbackSigning, 'SIGNING_KEY', { requireAuthentication: false }),
      ]);
      if (fallbackVault !== vaultKey || fallbackSigning !== signingKey) {
        throw new Error('BIOMETRIC_LEGACY_ALIAS_CONFLICT');
      }
      await Promise.allSettled([
        this.base.remove(binding.vaultLegacy),
        this.base.remove(binding.signingLegacy),
      ]);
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
    await Promise.allSettled([
      this.base.remove(binding.vaultLegacy),
      this.base.remove(binding.signingLegacy),
    ]);
  }

  async disable(isContextCurrent: () => boolean = () => true): Promise<void> {
    const binding = this.requireCompleteBinding();
    if (!isContextCurrent()) throw new Error('BIOMETRIC_DISABLE_CONTEXT_STALE');
    if (!binding.passwordFallbackAllowed) throw new Error('BIOMETRIC_PASSWORD_REAUTH_REQUIRED');
    const [vaultKey, signingKey] = await Promise.all([
      this.base.get(binding.fallbackVault, 'VAULT_KEY', { requireAuthentication: false }),
      this.base.get(binding.fallbackSigning, 'SIGNING_KEY', { requireAuthentication: false }),
    ]);
    this.assertKey(vaultKey, 'BIOMETRIC_FALLBACK_VAULT_INVALID');
    this.assertKey(signingKey, 'BIOMETRIC_FALLBACK_SIGNING_INVALID');
    await this.checkpoint('BIOMETRIC_DISABLE_FALLBACK_VERIFIED');
    if (!isContextCurrent()) throw new Error('BIOMETRIC_DISABLE_CONTEXT_STALE');
    await this.persistState('OFF');
    await this.checkpoint('BIOMETRIC_DISABLE_STATE_COMMITTED');
    await Promise.allSettled([
      this.base.remove(binding.biometricVault),
      this.base.remove(binding.biometricSigning),
    ]);
  }

  async get(key: string, secretClass: SecretClass, access?: SecretAccessOptions): Promise<string | null> {
    const route = this.route(key, secretClass);
    if (!route) return this.base.get(key, secretClass, access);
    const state = await this.currentState();
    if (state === 'OFF') {
      return (await this.base.get(route.fallback, secretClass, { requireAuthentication: false }))
        ?? this.base.get(route.legacy, secretClass, { requireAuthentication: false });
    }
    if (this.binding?.passwordFallbackAllowed) {
      return this.base.get(route.fallback, secretClass, { requireAuthentication: false });
    }
    if (state === 'INVALIDATED') throw new Error('BIOMETRIC_KEY_INVALIDATED');
    try {
      const value = await this.base.get(route.biometric, route.biometricClass, {
        ...(this.binding?.prompt ?? {}),
        ...access,
        requireAuthentication: true,
      });
      if (!value) throw new Error('BIOMETRIC_KEY_INVALIDATED');
      return value;
    } catch (cause) {
      await this.persistState('INVALIDATED');
      throw new Error('BIOMETRIC_KEY_INVALIDATED', { cause });
    }
  }

  async set(
    key: string,
    value: string,
    secretClass: SecretClass,
    access?: SecretAccessOptions,
  ): Promise<void> {
    const route = this.route(key, secretClass);
    if (!route) return this.base.set(key, value, secretClass, access);
    const state = await this.currentState();
    if (state === 'OFF' || this.binding?.passwordFallbackAllowed) {
      await this.base.set(route.fallback, value, secretClass, { requireAuthentication: false });
      return;
    }
    if (state === 'INVALIDATED') throw new Error('BIOMETRIC_KEY_INVALIDATED');
    await this.base.set(route.biometric, value, route.biometricClass, {
      ...(this.binding?.prompt ?? {}),
      ...access,
      requireAuthentication: true,
    });
  }

  async remove(key: string): Promise<void> {
    const binding = this.binding;
    if (!binding) return this.base.remove(key);
    const route = key === binding.vaultLegacy
      ? { legacy: binding.vaultLegacy, fallback: binding.fallbackVault, biometric: binding.biometricVault }
      : binding.signingLegacy && key === binding.signingLegacy
        ? { legacy: binding.signingLegacy, fallback: binding.fallbackSigning!, biometric: binding.biometricSigning! }
        : null;
    if (!route) return this.base.remove(key);
    const outcomes = await Promise.allSettled([
      this.base.remove(route.legacy),
      this.base.remove(route.fallback),
      this.base.remove(route.biometric),
    ]);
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
        biometricClass: 'BIOMETRIC_VAULT_KEY' as const,
      };
    }
    if (secretClass === 'SIGNING_KEY' && binding.signingLegacy === key
      && binding.fallbackSigning && binding.biometricSigning) {
      return {
        legacy: binding.signingLegacy,
        fallback: binding.fallbackSigning,
        biometric: binding.biometricSigning,
        biometricClass: 'BIOMETRIC_SIGNING_KEY' as const,
      };
    }
    return null;
  }

  private biometricAccess(copy: BiometricPromptCopy): SecretAccessOptions {
    return { requireAuthentication: true, authenticationPrompt: copy.promptMessage };
  }

  private async readFallbackOrLegacy(
    fallback: string,
    legacy: string,
    secretClass: 'VAULT_KEY' | 'SIGNING_KEY',
  ): Promise<string | null> {
    return (await this.base.get(fallback, secretClass, { requireAuthentication: false }))
      ?? this.base.get(legacy, secretClass, { requireAuthentication: false });
  }

  private async persistState(state: BiometricVaultState): Promise<void> {
    const binding = this.requireBinding();
    await this.base.set(binding.stateName, serializedState(state), 'PROVISIONING_MARKER', {
      requireAuthentication: false,
    });
    if (state === 'ENABLED') {
      await this.base.set(
        binding.historyName,
        'neryth-biometric-enabled-v1',
        'PROVISIONING_MARKER',
        { requireAuthentication: false },
      );
    } else if (state === 'OFF') {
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
