import * as Crypto from 'expo-crypto';
import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';
import {
  DeviceSigningKey,
  createDeviceSigningKeyFromPrivateHex,
  decodeSigningAdoptionJournal,
  encodeSigningAdoptionJournal,
  readTargetSigningAliases,
  readTargetSigningKeyReadback,
  readSigningAdoptionMarkerReadback,
  publicKeyFromPrivateHex,
  signingEnrollmentSecretName,
  signingAdoptionJournalSecretName,
  signingAdoptionProvisionalMarker,
  type SigningAdoptionJournalRecord,
  type SigningAdoptionJournalState,
  type SigningEnrollmentRecord,
  writeSigningAdoptionProvisionalMarkerAndReadback,
  writeTargetKeyAndReadback,
  writeTargetMarkerAndReadback,
  SIGNING_KEY_PROVISIONED_MARKER,
} from './deviceSigning';
import {
  consumePasswordAuthenticatedSessionResult,
  type MobilePublicAuthGateway,
  type PasswordAuthenticatedSessionResult,
} from '../runtime/authGateway';
import {
  consumeOpenedPrincipalVaultSession,
  type VaultOpeningAuthority,
  type PrincipalVaultSession,
} from '../db/vault';
import {
  createRandomHex,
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
  companyId: string | null;
  principalId: string | null;
  installationId: string | null;
  deviceId: string | null;
  signInAttempt: number | null;
  runtimeGeneration: number | null;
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

export type SigningAdoptionScopeBinding =
  | Readonly<{
      kind: 'RECOVERY_READ';
      companyId: string;
      principalId: string;
      installationId: string;
    }>
  | Readonly<{
      kind: 'PASSWORD_SESSION';
      companyId: string;
      principalId: string;
      installationId: string;
      deviceId: string;
      signInAttempt: number;
      runtimeGeneration: number;
    }>;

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
const SIGNING_ADOPTION_PROOF_STRING = /^[^\s].*[^\s]$|^[^\s]$/;
const SIGNING_ADOPTION_PROOF_TOKEN = {};
const OPENED_VAULT_SIGNING_ADOPTION_PROOF_TOKEN = {};

export type FreshPasswordScopeProofInput = Readonly<{
  passwordAuthenticatedSessionResult: PasswordAuthenticatedSessionResult;
  companyId: string;
  principalId: string;
  installationId: string;
  deviceId: string;
  signInAttempt: number;
  runtimeGeneration: number;
  isCurrent: () => boolean;
}>;

export type BiometricVaultClock = Readonly<{
  wallNow: () => number;
  monotonicNow: () => number;
  passwordProofTtlMs: number;
}>;

export type SigningAdoptionAuthorityConfig = Readonly<{
  passwordSessionOwner?: MobilePublicAuthGateway;
  vaultOpeningAuthority?: VaultOpeningAuthority;
}>;

export type SigningEnrollmentChallenge = Readonly<{
  state: 'STAGED' | 'ADOPTED_PUBLIC';
  enrollmentAlias: string;
  publicKeySpkiBase64Url: string;
  challengeKey: DeviceSigningKey;
}>;

type FreshPasswordScopeMetadata = Omit<FreshPasswordScopeProofInput,
  'passwordAuthenticatedSessionResult'> & {
  authenticatedAtWall: number;
  authenticatedAtMonotonic: number;
};

type FreshPasswordScopeProofData = FreshPasswordScopeMetadata & {
  owner: BiometricVaultController;
  issuedAtWall: number;
  issuedAtMonotonic: number;
};

/** Opaque, controller-issued proof of a fresh password-authenticated scope. */
export class FreshPasswordScopeProof {
  private readonly nominalBrand!: void;

  private constructor(token: typeof SIGNING_ADOPTION_PROOF_TOKEN) {
    if (token !== SIGNING_ADOPTION_PROOF_TOKEN) throw new Error('BIOMETRIC_PROOF_INVALID');
  }

  static create(token: typeof SIGNING_ADOPTION_PROOF_TOKEN): FreshPasswordScopeProof {
    return new FreshPasswordScopeProof(token);
  }
}

const freshPasswordScopeProofData = new WeakMap<FreshPasswordScopeProof, FreshPasswordScopeProofData>();

export type OpenedVaultSessionRegistration = Readonly<{
  runtimeGeneration: number;
  isCurrent: () => boolean;
}>;

const OPENED_VAULT_SESSION_PROOF_TOKEN = {};

/** Nominal token for one exact opened-vault object identity. */
export class OpenedVaultSessionProof {
  private readonly nominalBrand!: void;

  private constructor(token: typeof OPENED_VAULT_SESSION_PROOF_TOKEN) {
    if (token !== OPENED_VAULT_SESSION_PROOF_TOKEN) throw new Error('BIOMETRIC_PROOF_INVALID');
  }

  private static create(token: typeof OPENED_VAULT_SESSION_PROOF_TOKEN): OpenedVaultSessionProof {
    return new OpenedVaultSessionProof(token);
  }
}

type OpenedVaultSessionProofData = Omit<OpenedVaultSessionRegistration, 'isCurrent'> & {
  owner: BiometricVaultController;
  session: PrincipalVaultSession;
  scope: Readonly<{ companyId: string; principalId: string }>;
  slot: string;
  isCurrent: () => boolean;
};

const openedVaultSessionProofData = new WeakMap<OpenedVaultSessionProof, OpenedVaultSessionProofData>();

export type OpenedVaultSigningAdoptionProofInput = Readonly<{
  freshPasswordScopeProof: FreshPasswordScopeProof;
  openedVaultSessionProof: OpenedVaultSessionProof;
  workspace: string;
  identifier: string;
  installationId: string;
  deviceId: string;
  journal: SigningAdoptionJournalRecord;
}>;

type OpenedVaultSigningAdoptionProofData = {
  owner: BiometricVaultController;
  freshProof: FreshPasswordScopeProof;
  fresh: FreshPasswordScopeProofData;
  openedVaultSessionProof: OpenedVaultSessionProof;
  openedVaultSession: OpenedVaultSessionProofData;
  slot: string;
  companyId: string;
  principalId: string;
  workspace: string;
  identifier: string;
  enrollmentAlias: string;
  publicKeySpkiBase64Url: string;
  installationId: string;
  deviceId: string;
  adoptionId: string;
  journal: SigningAdoptionJournalRecord;
  isCurrent: () => boolean;
};

/** Opaque, single-use proof binding an opened vault to a signing adoption. */
export class OpenedVaultSigningAdoptionProof {
  private readonly nominalBrand!: void;

  private constructor(token: typeof OPENED_VAULT_SIGNING_ADOPTION_PROOF_TOKEN) {
    if (token !== OPENED_VAULT_SIGNING_ADOPTION_PROOF_TOKEN) throw new Error('BIOMETRIC_PROOF_INVALID');
  }

  static create(token: typeof OPENED_VAULT_SIGNING_ADOPTION_PROOF_TOKEN): OpenedVaultSigningAdoptionProof {
    return new OpenedVaultSigningAdoptionProof(token);
  }
}

const openedVaultSigningAdoptionProofData = new WeakMap<
  OpenedVaultSigningAdoptionProof,
  OpenedVaultSigningAdoptionProofData
>();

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

function proofString(value: unknown, code = 'BIOMETRIC_SIGNING_ADOPTION_PROOF_INVALID'): string {
  if (typeof value !== 'string' || !SIGNING_ADOPTION_PROOF_STRING.test(value)) throw new Error(code);
  return value;
}

function normalizedSigningScopeString(value: unknown): string {
  if (typeof value !== 'string') throw new Error('BIOMETRIC_SIGNING_ADOPTION_SCOPE_REQUIRED');
  const normalized = value.trim().normalize('NFC');
  if (normalized.length === 0 || normalized !== value) {
    throw new Error('BIOMETRIC_SIGNING_ADOPTION_SCOPE_REQUIRED');
  }
  return normalized;
}

function proofNumber(value: unknown, name: string, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0
    || (integer && !Number.isSafeInteger(value))) {
    throw new Error(`BIOMETRIC_${name}_INVALID`);
  }
  return value;
}

function normalizeSigningAdoptionScope(input: SigningAdoptionScopeBinding): SigningAdoptionScopeBinding {
  if (!input || typeof input !== 'object') {
    throw new Error('BIOMETRIC_SIGNING_ADOPTION_SCOPE_REQUIRED');
  }
  const companyId = normalizedSigningScopeString(input.companyId);
  const principalId = normalizedSigningScopeString(input.principalId);
  const installationId = normalizedSigningScopeString(input.installationId);
  if (input.kind === 'RECOVERY_READ') {
    if (Object.keys(input).some((key) => !['kind', 'companyId', 'principalId', 'installationId'].includes(key))) {
      throw new Error('BIOMETRIC_SIGNING_ADOPTION_SCOPE_REQUIRED');
    }
    return { kind: input.kind, companyId, principalId, installationId };
  }
  if (input.kind !== 'PASSWORD_SESSION'
    || typeof input.deviceId !== 'string') {
    throw new Error('BIOMETRIC_SIGNING_ADOPTION_SCOPE_REQUIRED');
  }
  const deviceId = normalizedSigningScopeString(input.deviceId);
  const signInAttempt = proofNumber(input.signInAttempt, 'SIGN_IN_ATTEMPT', true);
  const runtimeGeneration = proofNumber(input.runtimeGeneration, 'RUNTIME_GENERATION', true);
  if (Object.keys(input).some((key) => ![
    'kind', 'companyId', 'principalId', 'installationId', 'deviceId', 'signInAttempt',
    'runtimeGeneration',
  ].includes(key))) {
    throw new Error('BIOMETRIC_SIGNING_ADOPTION_SCOPE_REQUIRED');
  }
  return {
    kind: input.kind,
    companyId,
    principalId,
    installationId,
    deviceId,
    signInAttempt,
    runtimeGeneration,
  };
}

function sameSigningAdoptionScope(
  left: SigningAdoptionScopeBinding,
  right: SigningAdoptionScopeBinding,
): boolean {
  if (left.kind !== right.kind
    || left.companyId !== right.companyId
    || left.principalId !== right.principalId
    || left.installationId !== right.installationId) return false;
  return left.kind === 'RECOVERY_READ'
    ? right.kind === 'RECOVERY_READ'
    : right.kind === 'PASSWORD_SESSION'
      && left.deviceId === right.deviceId
      && left.signInAttempt === right.signInAttempt
      && left.runtimeGeneration === right.runtimeGeneration;
}

function proofCurrent(check: unknown, code: string): asserts check is () => boolean {
  if (typeof check !== 'function') throw new Error(code);
  let current = false;
  try {
    current = check();
  } catch {
    throw new Error(code);
  }
  if (current !== true) throw new Error(code);
}

function proofFreshness(
  input: FreshPasswordScopeMetadata,
  nowWall: number,
  nowMonotonic: number,
  maxAgeMs: number,
): void {
  proofString(input.companyId);
  proofString(input.principalId);
  proofString(input.installationId);
  proofString(input.deviceId);
  proofNumber(input.signInAttempt, 'SIGN_IN_ATTEMPT', true);
  proofNumber(input.runtimeGeneration, 'RUNTIME_GENERATION', true);
  const authenticatedAtWall = proofNumber(input.authenticatedAtWall, 'AUTHENTICATED_AT_WALL');
  const authenticatedAtMonotonic = proofNumber(
    input.authenticatedAtMonotonic,
    'AUTHENTICATED_AT_MONOTONIC',
  );
  const checkedWall = proofNumber(nowWall, 'CLOCK_WALL');
  const checkedMonotonic = proofNumber(nowMonotonic, 'CLOCK_MONOTONIC');
  const checkedTtl = proofNumber(maxAgeMs, 'PASSWORD_PROOF_TTL', false);
  if (checkedTtl <= 0
    || authenticatedAtWall > checkedWall
    || authenticatedAtMonotonic > checkedMonotonic
    || checkedWall - authenticatedAtWall >= checkedTtl
    || checkedMonotonic - authenticatedAtMonotonic >= checkedTtl) {
    throw new Error('BIOMETRIC_PASSWORD_PROOF_STALE');
  }
  proofCurrent(input.isCurrent, 'BIOMETRIC_PASSWORD_PROOF_STALE');
}

function defaultMonotonicNow(): number {
  return typeof globalThis.performance?.now === 'function'
    ? globalThis.performance.now()
    : Date.now();
}

const DEFAULT_BIOMETRIC_VAULT_CLOCK: BiometricVaultClock = {
  wallNow: () => Date.now(),
  monotonicNow: defaultMonotonicNow,
  passwordProofTtlMs: 60_000,
};

const SIGNING_ENROLLMENT_VERSION = 1 as const;
const SIGNING_ENROLLMENT_STAGED_MARKER = 'STAGED' as const;
const SIGNING_ENROLLMENT_ADOPTED_MARKER = 'ADOPTED_PUBLIC' as const;

function isCanonicalEnrollmentPublicKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    DeviceSigningKey.fromPublicKey(value);
    return true;
  } catch {
    return false;
  }
}

function parseEnrollmentRecord(value: string): SigningEnrollmentRecord {
  if (value.length > 1024) throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new Error('SIGNING_ENROLLMENT_INVALIDATED'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
  }
  const record = parsed as Record<string, unknown>;
  if (record.v !== SIGNING_ENROLLMENT_VERSION || typeof record.state !== 'string') {
    throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
  }
  if (record.state === SIGNING_ENROLLMENT_STAGED_MARKER) {
    if (Object.keys(record).sort().join(',') !== 'privateKeyHex,publicKeySpkiBase64Url,state,v'
      || typeof record.privateKeyHex !== 'string'
      || typeof record.publicKeySpkiBase64Url !== 'string'
      || !HEX_32_BYTES.test(record.privateKeyHex)
      || !isCanonicalEnrollmentPublicKey(record.publicKeySpkiBase64Url)
      || publicKeyFromPrivateHex(record.privateKeyHex) !== record.publicKeySpkiBase64Url) {
      throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
    }
    return record as SigningEnrollmentRecord;
  }
  if (record.state === SIGNING_ENROLLMENT_ADOPTED_MARKER) {
    if (Object.keys(record).sort().join(',') !== 'publicKeySpkiBase64Url,state,v'
      || !isCanonicalEnrollmentPublicKey(record.publicKeySpkiBase64Url)) {
      throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
    }
    return record as SigningEnrollmentRecord;
  }
  throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
}

async function readEnrollmentRecord(
  secretStore: SecureSecretStore,
  workspace: string,
  identifier: string,
): Promise<SigningEnrollmentRecord | null> {
  const alias = signingEnrollmentSecretName(workspace, identifier);
  let stored: string | null;
  try { stored = await secretStore.get(alias, 'SIGNING_ENROLLMENT_KEY'); }
  catch { throw new Error('SIGNING_ENROLLMENT_INVALIDATED'); }
  return stored === null ? null : parseEnrollmentRecord(stored);
}

async function writeEnrollmentRecord(
  secretStore: SecureSecretStore,
  workspace: string,
  identifier: string,
  record: SigningEnrollmentRecord,
): Promise<void> {
  const alias = signingEnrollmentSecretName(workspace, identifier);
  const serialized = JSON.stringify(record);
  try {
    await secretStore.set(alias, serialized, 'SIGNING_ENROLLMENT_KEY', { requireAuthentication: false });
    const readback = await secretStore.get(alias, 'SIGNING_ENROLLMENT_KEY', { requireAuthentication: false });
    if (readback !== serialized) throw new Error('readback');
    parseEnrollmentRecord(readback);
  } catch (error) {
    if (error instanceof Error && error.message === 'SIGNING_ENROLLMENT_READBACK_FAILED') throw error;
    throw new Error('SIGNING_ENROLLMENT_READBACK_FAILED');
  }
}

async function adoptEnrollmentPublicRecord(
  secretStore: SecureSecretStore,
  workspace: string,
  identifier: string,
  publicKeySpkiBase64Url: string,
): Promise<SigningEnrollmentRecord> {
  if (!isCanonicalEnrollmentPublicKey(publicKeySpkiBase64Url)) {
    throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
  }
  const existing = await readEnrollmentRecord(secretStore, workspace, identifier);
  if (existing === null) throw new Error('SIGNING_ENROLLMENT_MISSING');
  if (existing.publicKeySpkiBase64Url !== publicKeySpkiBase64Url) {
    throw new Error('SIGNING_ENROLLMENT_SCOPE_CONFLICT');
  }
  if (existing.state === SIGNING_ENROLLMENT_ADOPTED_MARKER) return existing;
  const adopted: SigningEnrollmentRecord = {
    v: SIGNING_ENROLLMENT_VERSION,
    state: SIGNING_ENROLLMENT_ADOPTED_MARKER,
    publicKeySpkiBase64Url,
  };
  await writeEnrollmentRecord(secretStore, workspace, identifier, adopted);
  return adopted;
}

type ControllerJournalScope = Readonly<{
  companyId: string;
  principalId: string;
  installationId: string;
}>;

function assertControllerJournalScope(
  record: SigningAdoptionJournalRecord,
  scope: ControllerJournalScope,
): void {
  if (record.companyId !== scope.companyId
    || record.principalId !== scope.principalId
    || record.installationId !== scope.installationId) {
    throw new Error('SIGNING_ADOPTION_JOURNAL_SCOPE_MISMATCH');
  }
}

function sameControllerJournalRecord(
  left: SigningAdoptionJournalRecord,
  right: SigningAdoptionJournalRecord,
): boolean {
  try { return encodeSigningAdoptionJournal(left) === encodeSigningAdoptionJournal(right); }
  catch { return false; }
}

async function readControllerSigningAdoptionJournal(
  secretStore: SecureSecretStore,
  scope: ControllerJournalScope,
): Promise<SigningAdoptionJournalRecord | null> {
  const alias = signingAdoptionJournalSecretName(scope.companyId, scope.principalId, scope.installationId);
  let stored: string | null;
  try { stored = await secretStore.get(alias, 'SIGNING_ADOPTION_JOURNAL', { requireAuthentication: false }); }
  catch { throw new Error('SIGNING_ADOPTION_JOURNAL_READ_FAILED'); }
  if (stored === null) return null;
  const record = decodeSigningAdoptionJournal(stored);
  assertControllerJournalScope(record, scope);
  return record;
}

async function persistControllerSigningAdoptionJournal(
  secretStore: SecureSecretStore,
  scope: ControllerJournalScope,
  record: SigningAdoptionJournalRecord,
): Promise<void> {
  const alias = signingAdoptionJournalSecretName(scope.companyId, scope.principalId, scope.installationId);
  const encoded = encodeSigningAdoptionJournal(record);
  assertControllerJournalScope(record, scope);
  try {
    await secretStore.set(alias, encoded, 'SIGNING_ADOPTION_JOURNAL', { requireAuthentication: false });
  } catch { throw new Error('SIGNING_ADOPTION_JOURNAL_WRITE_FAILED'); }
  let readback: string | null;
  try { readback = await secretStore.get(alias, 'SIGNING_ADOPTION_JOURNAL', { requireAuthentication: false }); }
  catch { throw new Error('SIGNING_ADOPTION_JOURNAL_WRITE_READBACK_FAILED'); }
  if (readback !== encoded) throw new Error('SIGNING_ADOPTION_JOURNAL_WRITE_READBACK_FAILED');
  try { assertControllerJournalScope(decodeSigningAdoptionJournal(readback), scope); }
  catch { throw new Error('SIGNING_ADOPTION_JOURNAL_WRITE_READBACK_FAILED'); }
}

async function createControllerSigningAdoptionJournal(
  secretStore: SecureSecretStore,
  scope: ControllerJournalScope,
  record: SigningAdoptionJournalRecord,
): Promise<SigningAdoptionJournalRecord> {
  encodeSigningAdoptionJournal(record);
  assertControllerJournalScope(record, scope);
  const existing = await readControllerSigningAdoptionJournal(secretStore, scope);
  if (existing !== null) {
    if (!sameControllerJournalRecord(existing, record)) {
      throw new Error('SIGNING_ADOPTION_JOURNAL_CONFLICT');
    }
    return existing;
  }
  await persistControllerSigningAdoptionJournal(secretStore, scope, record);
  return record;
}

async function resumeControllerSigningAdoptionJournal(
  secretStore: SecureSecretStore,
  scope: ControllerJournalScope,
  record?: SigningAdoptionJournalRecord,
): Promise<SigningAdoptionJournalRecord | null> {
  const existing = await readControllerSigningAdoptionJournal(secretStore, scope);
  if (record === undefined) return existing;
  encodeSigningAdoptionJournal(record);
  assertControllerJournalScope(record, scope);
  if (existing === null) return createControllerSigningAdoptionJournal(secretStore, scope, record);
  if (!sameControllerJournalRecord(existing, record)) {
    throw new Error('SIGNING_ADOPTION_JOURNAL_CONFLICT');
  }
  return existing;
}

async function removeControllerSigningAdoptionJournal(
  secretStore: SecureSecretStore,
  scope: ControllerJournalScope,
): Promise<void> {
  const alias = signingAdoptionJournalSecretName(scope.companyId, scope.principalId, scope.installationId);
  try { await secretStore.remove(alias); }
  catch { throw new Error('SIGNING_ADOPTION_JOURNAL_REMOVE_FAILED'); }
  let readback: string | null;
  try { readback = await secretStore.get(alias, 'SIGNING_ADOPTION_JOURNAL', { requireAuthentication: false }); }
  catch { throw new Error('SIGNING_ADOPTION_JOURNAL_REMOVE_FAILED'); }
  if (readback !== null) throw new Error('SIGNING_ADOPTION_JOURNAL_REMOVE_FAILED');
}

function sameJournalIdentity(
  journal: SigningAdoptionJournalRecord,
  expected: OpenedVaultSigningAdoptionProofData,
): boolean {
  return journal.adoptionId === expected.adoptionId
    && journal.enrollmentAlias === expected.enrollmentAlias
    && journal.publicKeySpkiBase64Url === expected.publicKeySpkiBase64Url
    && journal.companyId === expected.companyId
    && journal.principalId === expected.principalId
    && journal.installationId === expected.installationId
    && journal.deviceId === expected.deviceId
    && (journal.state === 'AWAITING_VAULT_PROOF' || journal.vaultSlot === expected.slot);
}

/**
 * Routes only the active opaque principal slot between device-secure fallback
 * aliases and user-presence aliases. It never derives authority from an alias.
 */
export class BiometricVaultController implements SecureSecretStore {
  private binding: Binding | null = null;
  private signingAdoptionScope: SigningAdoptionScopeBinding | null = null;
  private cachedBundle: CachedBundle | null = null;
  private readonly freshPasswordProofs = new WeakSet<FreshPasswordScopeProof>();
  private readonly consumedFreshPasswordProofs = new WeakSet<FreshPasswordScopeProof>();
  private readonly openedVaultSessionProofs = new WeakSet<OpenedVaultSessionProof>();
  private readonly consumedOpenedVaultSessionProofs = new WeakSet<OpenedVaultSessionProof>();
  private readonly openedVaultAdoptionProofs = new WeakSet<OpenedVaultSigningAdoptionProof>();
  private readonly consumedAdoptionProofs = new WeakSet<OpenedVaultSigningAdoptionProof>();
  private readonly clock: BiometricVaultClock;
  private readonly signingAuthority: SigningAdoptionAuthorityConfig;

  constructor(
    private readonly base: SecureSecretStore,
    private readonly authenticator: BiometricAuthenticator = expoBiometricAuthenticator,
    private readonly checkpoint: (name: string) => Promise<void> = async () => undefined,
    clock: BiometricVaultClock = DEFAULT_BIOMETRIC_VAULT_CLOCK,
    signingAuthority: SigningAdoptionAuthorityConfig = {},
  ) {
    if (typeof clock.wallNow !== 'function' || typeof clock.monotonicNow !== 'function') {
      throw new Error('BIOMETRIC_PASSWORD_PROOF_CLOCK_INVALID');
    }
    const ttl = proofNumber(clock.passwordProofTtlMs, 'PASSWORD_PROOF_TTL', false);
    if (ttl <= 0) throw new Error('BIOMETRIC_PASSWORD_PROOF_TTL_INVALID');
    this.clock = {
      wallNow: clock.wallNow,
      monotonicNow: clock.monotonicNow,
      passwordProofTtlMs: Math.min(ttl, DEFAULT_BIOMETRIC_VAULT_CLOCK.passwordProofTtlMs),
    };
    this.signingAuthority = signingAuthority;
  }

  async prepareSlot(
    slot: string,
    passwordFallbackAllowed: boolean,
    prompt: BiometricPromptCopy | null = null,
  ): Promise<void> {
    this.cachedBundle = null;
    const biometricBundle = await opaqueName('presence-vault', slot, 'presence-signing');
    this.binding = {
      slot,
      companyId: null,
      principalId: null,
      installationId: null,
      deviceId: null,
      signInAttempt: null,
      runtimeGeneration: null,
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
    installationId?: string;
    deviceId?: string;
    signInAttempt?: number;
    runtimeGeneration?: number;
  }): Promise<void> {
    const signingMetadataProvided = input.installationId !== undefined
      || input.deviceId !== undefined
      || input.signInAttempt !== undefined
      || input.runtimeGeneration !== undefined;
    let requestedSigningScope: SigningAdoptionScopeBinding | null = null;
    if (this.signingAdoptionScope !== null && !signingMetadataProvided) {
      throw new Error('BIOMETRIC_SIGNING_ADOPTION_SCOPE_STALE');
    }
    if (signingMetadataProvided) {
      if (input.installationId === undefined || input.deviceId === undefined
        || input.signInAttempt === undefined || input.runtimeGeneration === undefined) {
        throw new Error('BIOMETRIC_SIGNING_ADOPTION_SCOPE_REQUIRED');
      }
      requestedSigningScope = normalizeSigningAdoptionScope({
        kind: 'PASSWORD_SESSION',
        companyId: input.companyId,
        principalId: input.principalId,
        installationId: input.installationId,
        deviceId: input.deviceId,
        signInAttempt: input.signInAttempt,
        runtimeGeneration: input.runtimeGeneration,
      });
      this.assertSigningScopeCanBind(requestedSigningScope);
    }
    await this.prepareSlot(input.slot, input.passwordFallbackAllowed, input.prompt ?? null);
    const binding = this.requireBinding();
    const signingLegacy = await scopedSecretName('SIGNING_KEY', input.companyId, input.principalId);
    this.binding = {
      ...binding,
      companyId: input.companyId,
      principalId: input.principalId,
      ...(input.installationId !== undefined ? { installationId: input.installationId } : {}),
      ...(input.deviceId !== undefined ? { deviceId: input.deviceId } : {}),
      ...(input.signInAttempt !== undefined ? { signInAttempt: input.signInAttempt } : {}),
      ...(input.runtimeGeneration !== undefined ? { runtimeGeneration: input.runtimeGeneration } : {}),
      signingLegacy,
      fallbackSigning: await opaqueName('fallback-signing', input.slot, signingLegacy),
      biometricSigning: binding.biometricVault,
    };
    if (requestedSigningScope !== null) this.signingAdoptionScope = requestedSigningScope;
  }

  /** Binds the journal scope independently from the active vault slot. */
  bindSigningAdoptionScope(input: SigningAdoptionScopeBinding): void {
    const normalized = normalizeSigningAdoptionScope(input);
    this.assertSigningScopeCanBind(normalized);
    this.signingAdoptionScope = normalized;
  }

  clearBinding(): void {
    this.cachedBundle = null;
    this.binding = null;
    this.signingAdoptionScope = null;
  }

  /** Loads or stages exactly the enrollment alias owned by this controller. */
  async loadOrCreateSigningEnrollment(input: {
    workspace: string;
    identifier: string;
  }): Promise<SigningEnrollmentChallenge> {
    const enrollmentAlias = signingEnrollmentSecretName(input.workspace, input.identifier);
    const existing = await readEnrollmentRecord(this.base, input.workspace, input.identifier);
    if (existing === null) {
      const privateKeyHex = await createRandomHex(32);
      const record: SigningEnrollmentRecord = {
        v: SIGNING_ENROLLMENT_VERSION,
        state: SIGNING_ENROLLMENT_STAGED_MARKER,
        privateKeyHex,
        publicKeySpkiBase64Url: publicKeyFromPrivateHex(privateKeyHex),
      };
      await writeEnrollmentRecord(this.base, input.workspace, input.identifier, record);
      return {
        state: SIGNING_ENROLLMENT_STAGED_MARKER,
        enrollmentAlias,
        publicKeySpkiBase64Url: record.publicKeySpkiBase64Url,
        challengeKey: DeviceSigningKey.fromPrivateKeyHex(privateKeyHex),
      };
    }
    return existing.state === SIGNING_ENROLLMENT_STAGED_MARKER
      ? {
        state: existing.state,
        enrollmentAlias,
        publicKeySpkiBase64Url: existing.publicKeySpkiBase64Url,
        challengeKey: DeviceSigningKey.fromPrivateKeyHex(existing.privateKeyHex),
      }
      : {
        state: existing.state,
        enrollmentAlias,
        publicKeySpkiBase64Url: existing.publicKeySpkiBase64Url,
        challengeKey: DeviceSigningKey.fromPublicKey(existing.publicKeySpkiBase64Url),
      };
  }

  async loadSigningEnrollmentPublicKey(input: {
    workspace: string;
    identifier: string;
  }): Promise<string | null> {
    const existing = await readEnrollmentRecord(this.base, input.workspace, input.identifier);
    return existing?.publicKeySpkiBase64Url ?? null;
  }

  /** Issues a nominal proof for a fresh password-authenticated scope. */
  issueFreshPasswordScopeProof(input: FreshPasswordScopeProofInput): FreshPasswordScopeProof {
    const signingScope = this.requirePasswordSigningScope();
    const clock = this.readClock();
    if (!this.signingAuthority.passwordSessionOwner) {
      throw new Error('BIOMETRIC_PASSWORD_SESSION_OWNER_REQUIRED');
    }
    const installationId = normalizedSigningScopeString(input.installationId);
    const deviceId = normalizedSigningScopeString(input.deviceId);
    const nowWall = clock.wallNow;
    const nowMonotonic = clock.monotonicNow;
    const metadata: FreshPasswordScopeMetadata = {
      companyId: input.companyId,
      principalId: input.principalId,
      installationId,
      deviceId,
      signInAttempt: input.signInAttempt,
      runtimeGeneration: input.runtimeGeneration,
      authenticatedAtWall: nowWall,
      authenticatedAtMonotonic: nowMonotonic,
      isCurrent: input.isCurrent,
    };
    proofFreshness(metadata, nowWall, nowMonotonic, this.clock.passwordProofTtlMs);
    if (signingScope.companyId !== metadata.companyId || signingScope.principalId !== metadata.principalId
      || signingScope.installationId !== metadata.installationId
      || signingScope.deviceId !== metadata.deviceId) {
      throw new Error('BIOMETRIC_PASSWORD_PROOF_SCOPE_MISMATCH');
    }
    if (signingScope.signInAttempt !== metadata.signInAttempt) {
      throw new Error('BIOMETRIC_PASSWORD_PROOF_STALE');
    }
    if (signingScope.runtimeGeneration !== metadata.runtimeGeneration) {
      throw new Error('BIOMETRIC_PASSWORD_PROOF_STALE');
    }
    consumePasswordAuthenticatedSessionResult(
      input.passwordAuthenticatedSessionResult,
      this.signingAuthority.passwordSessionOwner,
    );
    const proof = FreshPasswordScopeProof.create(SIGNING_ADOPTION_PROOF_TOKEN);
    this.freshPasswordProofs.add(proof);
    freshPasswordScopeProofData.set(proof, {
      ...metadata,
      owner: this,
      issuedAtWall: nowWall,
      issuedAtMonotonic: nowMonotonic,
    });
    return proof;
  }

  /** Registers one exact opened-vault object identity for a later adoption proof. */
  registerOpenedVaultSession(
    session: unknown,
    input: OpenedVaultSessionRegistration,
  ): OpenedVaultSessionProof {
    const binding = this.requireCompleteBinding();
    if (!this.signingAuthority.vaultOpeningAuthority) {
      throw new Error('BIOMETRIC_VAULT_OPENING_AUTHORITY_REQUIRED');
    }
    const openedSession = consumeOpenedPrincipalVaultSession(session, {
      expectedSecretStore: this,
      expectedAuthority: this.signingAuthority.vaultOpeningAuthority,
    });
    const slot = proofString(openedSession.vaultId, 'BIOMETRIC_OPENED_VAULT_SESSION_INVALID');
    const companyId = proofString(openedSession.scope.companyId, 'BIOMETRIC_OPENED_VAULT_SESSION_INVALID');
    const principalId = proofString(openedSession.scope.principalId, 'BIOMETRIC_OPENED_VAULT_SESSION_INVALID');
    const runtimeGeneration = proofNumber(
      input.runtimeGeneration,
      'RUNTIME_GENERATION',
      true,
    );
    if (slot !== binding.slot || companyId !== binding.companyId || principalId !== binding.principalId
      || binding.runtimeGeneration === null || runtimeGeneration !== binding.runtimeGeneration) {
      throw new Error('BIOMETRIC_SIGNING_ENROLLMENT_SCOPE_STALE');
    }
    proofCurrent(input.isCurrent, 'BIOMETRIC_OPENED_VAULT_SESSION_STALE');
    const createSessionProof = (OpenedVaultSessionProof as unknown as {
      create(token: typeof OPENED_VAULT_SESSION_PROOF_TOKEN): OpenedVaultSessionProof;
    }).create;
    const proof = createSessionProof(OPENED_VAULT_SESSION_PROOF_TOKEN);
    this.openedVaultSessionProofs.add(proof);
    openedVaultSessionProofData.set(proof, {
      owner: this,
      session: openedSession,
      scope: { companyId, principalId },
      slot,
      runtimeGeneration,
      isCurrent: input.isCurrent,
    });
    return proof;
  }

  /** Binds fresh password authority to one exact registered vault session and journal. */
  issueOpenedVaultSigningAdoptionProof(
    input: OpenedVaultSigningAdoptionProofInput,
  ): OpenedVaultSigningAdoptionProof {
    const binding = this.requireCompleteBinding();
    this.requirePasswordSigningScope();
    const freshProof = input.freshPasswordScopeProof;
    if (!this.freshPasswordProofs.has(freshProof)
      || this.consumedFreshPasswordProofs.has(freshProof)) {
      throw new Error('BIOMETRIC_PASSWORD_PROOF_REQUIRED');
    }
    const fresh = freshPasswordScopeProofData.get(freshProof);
    if (!fresh || fresh.owner !== this) throw new Error('BIOMETRIC_PASSWORD_PROOF_INVALID');
    const clock = this.readClock();
    proofFreshness(fresh, clock.wallNow, clock.monotonicNow, this.clock.passwordProofTtlMs);

    const sessionProof = input.openedVaultSessionProof;
    if (!this.openedVaultSessionProofs.has(sessionProof)
      || this.consumedOpenedVaultSessionProofs.has(sessionProof)) {
      throw new Error('BIOMETRIC_OPENED_VAULT_SESSION_REQUIRED');
    }
    const session = openedVaultSessionProofData.get(sessionProof);
    if (!session || session.owner !== this || session.runtimeGeneration !== fresh.runtimeGeneration) {
      throw new Error('BIOMETRIC_OPENED_VAULT_SESSION_INVALID');
    }
    proofCurrent(session.isCurrent, 'BIOMETRIC_OPENED_VAULT_SESSION_STALE');
    if (session.slot !== binding.slot
      || session.scope.companyId !== binding.companyId
      || session.scope.principalId !== binding.principalId
      || fresh.companyId !== session.scope.companyId
      || fresh.principalId !== session.scope.principalId) {
      throw new Error('BIOMETRIC_SIGNING_ENROLLMENT_SCOPE_STALE');
    }
    if (binding.signInAttempt === null || fresh.signInAttempt !== binding.signInAttempt) {
      throw new Error('BIOMETRIC_SIGNING_ENROLLMENT_SCOPE_STALE');
    }
    if (binding.runtimeGeneration === null || fresh.runtimeGeneration !== binding.runtimeGeneration) {
      throw new Error('BIOMETRIC_SIGNING_ENROLLMENT_SCOPE_STALE');
    }

    const installationId = proofString(input.installationId);
    const deviceId = proofString(input.deviceId);
    if (binding.installationId === null || binding.installationId !== installationId
      || binding.deviceId === null || binding.deviceId !== deviceId
      || fresh.installationId !== installationId || fresh.deviceId !== deviceId) {
      throw new Error('BIOMETRIC_SIGNING_ENROLLMENT_SCOPE_STALE');
    }
    const journal = input.journal;
    const enrollmentAlias = signingEnrollmentSecretName(input.workspace, input.identifier);
    if (!SIGNING_ENROLLMENT_ALIAS.test(enrollmentAlias) || journal.enrollmentAlias !== enrollmentAlias) {
      throw new Error('BIOMETRIC_SIGNING_ADOPTION_PROOF_INVALID');
    }
    const publicKeySpkiBase64Url = journal.publicKeySpkiBase64Url;
    if (journal.companyId !== session.scope.companyId || journal.principalId !== session.scope.principalId
      || journal.installationId !== installationId || journal.deviceId !== deviceId
      || (journal.state !== 'AWAITING_VAULT_PROOF' && journal.vaultSlot !== session.slot)) {
      throw new Error('BIOMETRIC_SIGNING_ADOPTION_PROOF_INVALID');
    }
    proofString(input.workspace, 'BIOMETRIC_SIGNING_ADOPTION_PROOF_INVALID');
    proofString(input.identifier, 'BIOMETRIC_SIGNING_ADOPTION_PROOF_INVALID');

    const proof = OpenedVaultSigningAdoptionProof.create(
      OPENED_VAULT_SIGNING_ADOPTION_PROOF_TOKEN,
    );
    this.consumedFreshPasswordProofs.add(freshProof);
    this.consumedOpenedVaultSessionProofs.add(sessionProof);
    this.openedVaultAdoptionProofs.add(proof);
    openedVaultSigningAdoptionProofData.set(proof, {
      owner: this,
      freshProof,
      fresh,
      openedVaultSessionProof: sessionProof,
      openedVaultSession: session,
      slot: session.slot,
      companyId: session.scope.companyId,
      principalId: session.scope.principalId,
      workspace: input.workspace,
      identifier: input.identifier,
      enrollmentAlias,
      publicKeySpkiBase64Url,
      installationId,
      deviceId,
      adoptionId: journal.adoptionId,
      journal,
      isCurrent: session.isCurrent,
    });
    return proof;
  }

  /** Creates an AWAITING journal, or resumes an exact existing record. */
  async createSigningAdoptionJournal(input: {
    workspace: string;
    identifier: string;
    adoptionId: string;
    installationId: string;
    deviceId: string;
    publicKeySpkiBase64Url?: string;
    record?: SigningAdoptionJournalRecord;
  }): Promise<SigningAdoptionJournalRecord> {
    const scope = this.requirePasswordSigningScope();
    this.assertJournalBinding(input.installationId, input.deviceId);
    const enrollmentAlias = signingEnrollmentSecretName(input.workspace, input.identifier);
    const enrolledPublicKey = await this.loadSigningEnrollmentPublicKey({
      workspace: input.workspace,
      identifier: input.identifier,
    });
    const publicKeySpkiBase64Url = input.publicKeySpkiBase64Url ?? enrolledPublicKey;
    if (enrolledPublicKey === null || enrolledPublicKey !== publicKeySpkiBase64Url) {
      throw new Error(enrolledPublicKey === null
        ? 'SIGNING_ENROLLMENT_MISSING'
        : 'SIGNING_ENROLLMENT_SCOPE_CONFLICT');
    }
    const record = input.record ?? {
      v: 1 as const,
      state: 'AWAITING_VAULT_PROOF' as const,
      adoptionId: input.adoptionId,
      enrollmentAlias,
      publicKeySpkiBase64Url,
      companyId: scope.companyId,
      principalId: scope.principalId,
      installationId: input.installationId,
      deviceId: input.deviceId,
    };
    if (record.enrollmentAlias !== enrollmentAlias
      || record.companyId !== scope.companyId
      || record.principalId !== scope.principalId
      || record.installationId !== input.installationId
      || record.deviceId !== input.deviceId
      || record.publicKeySpkiBase64Url !== publicKeySpkiBase64Url
      || record.adoptionId !== input.adoptionId) {
      throw new Error('BIOMETRIC_SIGNING_ADOPTION_JOURNAL_CONFLICT');
    }
    return createControllerSigningAdoptionJournal(
      this.base,
      {
        companyId: scope.companyId,
        principalId: scope.principalId,
        installationId: input.installationId,
      },
      record,
    );
  }

  /** Reads the bound journal only; this method never creates or repairs it. */
  async readSigningAdoptionJournal(): Promise<SigningAdoptionJournalRecord | null> {
    const scope = this.requireSigningAdoptionScope();
    return readControllerSigningAdoptionJournal(this.base, {
      companyId: scope.companyId,
      principalId: scope.principalId,
      installationId: scope.installationId,
    });
  }

  /** Resumes an exact journal or creates it if that exact record is absent. */
  async resumeSigningAdoptionJournal(input: {
    workspace: string;
    identifier: string;
    adoptionId: string;
    installationId: string;
    deviceId: string;
    publicKeySpkiBase64Url?: string;
    record?: SigningAdoptionJournalRecord;
  }): Promise<SigningAdoptionJournalRecord | null> {
    const scope = this.requirePasswordSigningScope();
    const record = await this.createSigningAdoptionJournal(input);
    return resumeControllerSigningAdoptionJournal(
      this.base,
      {
        companyId: scope.companyId,
        principalId: scope.principalId,
        installationId: scope.installationId,
      },
      record,
    );
  }

  /**
   * Consumes a nominal proof and advances the crash-safe adoption state
   * machine. The old raw `{enrollmentStore, secretStore}` entry point does
   * not exist: all target writes happen through this controller.
   */
  async adoptSigningEnrollment(proof: OpenedVaultSigningAdoptionProof): Promise<DeviceSigningKey> {
    if (!this.openedVaultAdoptionProofs.has(proof)) {
      throw new Error('BIOMETRIC_SIGNING_ADOPTION_PROOF_INVALID');
    }
    if (this.consumedAdoptionProofs.has(proof)) {
      throw new Error('BIOMETRIC_SIGNING_ADOPTION_PROOF_REPLAY');
    }
    const metadata = openedVaultSigningAdoptionProofData.get(proof);
    if (!metadata || metadata.owner !== this) {
      throw new Error('BIOMETRIC_SIGNING_ADOPTION_PROOF_INVALID');
    }
    this.requirePasswordSigningScope();
    this.assertAdoptionAuthorityCurrent(metadata);
    const binding = this.requireCompleteBinding();
    if (binding.slot !== metadata.slot || binding.companyId !== metadata.companyId
      || binding.principalId !== metadata.principalId
      || binding.installationId !== metadata.installationId
      || binding.deviceId !== metadata.deviceId) {
      throw new Error('BIOMETRIC_SIGNING_ENROLLMENT_SCOPE_STALE');
    }
    this.consumedAdoptionProofs.add(proof);

    const enrollment = await readEnrollmentRecord(this.base, metadata.workspace, metadata.identifier);
    if (enrollment === null) throw new Error('SIGNING_ENROLLMENT_MISSING');
    if (enrollment.publicKeySpkiBase64Url !== metadata.publicKeySpkiBase64Url) {
      throw new Error('SIGNING_ENROLLMENT_SCOPE_CONFLICT');
    }

    let journal = await this.readSigningAdoptionJournal();
    if (journal && !sameJournalIdentity(journal, metadata)) {
      throw new Error('BIOMETRIC_SIGNING_ADOPTION_JOURNAL_CONFLICT');
    }
    const target = await readTargetSigningAliases({
      secretStore: this,
      companyId: metadata.companyId,
      principalId: metadata.principalId,
    });
    this.assertAdoptionTargetBeforeMutation(target, enrollment, metadata);
    this.assertJournalArtifactsBeforeMutation(journal, target, enrollment, metadata);
    if (journal?.state === 'COMMITTED') {
      this.assertAdoptionAuthorityCurrent(metadata);
      await removeControllerSigningAdoptionJournal(this.base, {
        companyId: metadata.companyId,
        principalId: metadata.principalId,
        installationId: metadata.installationId,
      });
      await this.checkpoint('SIGNING_ADOPTION_JOURNAL_REMOVED_READBACK');
      return createDeviceSigningKeyFromPrivateHex(target.key!);
    }
    if (journal === null
      && enrollment.state === 'ADOPTED_PUBLIC'
      && target.key !== null
      && target.marker === SIGNING_KEY_PROVISIONED_MARKER) {
      return createDeviceSigningKeyFromPrivateHex(target.key);
    }
    if (journal === null) {
      if (metadata.journal.state !== 'AWAITING_VAULT_PROOF') {
        throw new Error('BIOMETRIC_SIGNING_ADOPTION_JOURNAL_CONFLICT');
      }
      this.assertAdoptionAuthorityCurrent(metadata);
      journal = await this.createSigningAdoptionJournal({
        workspace: metadata.workspace,
        identifier: metadata.identifier,
        adoptionId: metadata.adoptionId,
        installationId: metadata.installationId,
        deviceId: metadata.deviceId,
        publicKeySpkiBase64Url: metadata.publicKeySpkiBase64Url,
        record: metadata.journal,
      });
      await this.checkpoint('SIGNING_ADOPTION_JOURNAL_AWAITING_READBACK');
    }

    const stagedPrivateKey = enrollment.state === 'STAGED' ? enrollment.privateKeyHex : target.key;
    if (!stagedPrivateKey) throw new Error('SIGNING_KEY_MISSING');

    if (target.key === null) {
      this.assertAdoptionAuthorityCurrent(metadata);
      await writeTargetKeyAndReadback(this, target.keyName, stagedPrivateKey);
      await this.checkpoint('SIGNING_ADOPTION_TARGET_KEY_READBACK');
    } else {
      await readTargetSigningKeyReadback(this, target.keyName, stagedPrivateKey);
      await this.checkpoint('SIGNING_ADOPTION_TARGET_KEY_VERIFIED');
    }

    let currentTarget = await readTargetSigningAliases({
      secretStore: this,
      companyId: metadata.companyId,
      principalId: metadata.principalId,
    });
    if (currentTarget.marker === null) {
      this.assertAdoptionAuthorityCurrent(metadata);
      await writeSigningAdoptionProvisionalMarkerAndReadback(
        this,
        currentTarget.markerName,
        metadata.adoptionId,
      );
      await this.checkpoint('SIGNING_ADOPTION_PROVISIONAL_MARKER_READBACK');
    } else {
      await readSigningAdoptionMarkerReadback(
        this,
        currentTarget.markerName,
        currentTarget.marker,
      );
      await this.checkpoint('SIGNING_ADOPTION_PROVISIONAL_MARKER_VERIFIED');
    }
    currentTarget = await readTargetSigningAliases({
      secretStore: this,
      companyId: metadata.companyId,
      principalId: metadata.principalId,
    });
    this.assertAdoptionTargetPair(currentTarget, metadata.adoptionId);

    if (journal.state === 'AWAITING_VAULT_PROOF') {
      const next: SigningAdoptionJournalRecord = {
        ...journal,
        state: 'TARGET_VERIFIED',
        vaultSlot: metadata.slot,
      };
      this.assertAdoptionAuthorityCurrent(metadata);
      await this.writeJournalTransition(journal, next);
      journal = next;
    }

    if (enrollment.state === 'STAGED') {
      this.assertAdoptionAuthorityCurrent(metadata);
      await adoptEnrollmentPublicRecord(
        this.base,
        metadata.workspace,
        metadata.identifier,
        metadata.publicKeySpkiBase64Url,
      );
      await this.checkpoint('SIGNING_ADOPTION_ENROLLMENT_PUBLIC_READBACK');
    } else if (enrollment.publicKeySpkiBase64Url !== metadata.publicKeySpkiBase64Url) {
      throw new Error('SIGNING_ENROLLMENT_SCOPE_CONFLICT');
    }
    const publicOnly: SigningAdoptionJournalRecord = journal.state === 'ENROLLMENT_PUBLIC_ONLY'
      ? journal
      : { ...journal, state: 'ENROLLMENT_PUBLIC_ONLY', vaultSlot: metadata.slot };
    if (journal.state !== 'ENROLLMENT_PUBLIC_ONLY') {
      this.assertAdoptionAuthorityCurrent(metadata);
      await this.writeJournalTransition(journal, publicOnly);
      journal = publicOnly;
    }

    currentTarget = await readTargetSigningAliases({
      secretStore: this,
      companyId: metadata.companyId,
      principalId: metadata.principalId,
    });
    this.assertAdoptionTargetPair(currentTarget, metadata.adoptionId);
    if (currentTarget.marker === signingAdoptionProvisionalMarker(metadata.adoptionId)) {
      this.assertAdoptionAuthorityCurrent(metadata);
      await writeTargetMarkerAndReadback(this, currentTarget.markerName);
      await this.checkpoint('SIGNING_ADOPTION_FINAL_MARKER_READBACK');
    } else {
      await readSigningAdoptionMarkerReadback(
        this,
        currentTarget.markerName,
        SIGNING_KEY_PROVISIONED_MARKER,
      );
      await this.checkpoint('SIGNING_ADOPTION_FINAL_MARKER_VERIFIED');
    }
    const committed: SigningAdoptionJournalRecord = journal.state === 'COMMITTED'
      ? journal
      : { ...journal, state: 'COMMITTED', vaultSlot: metadata.slot };
    if (journal.state !== 'COMMITTED') {
      this.assertAdoptionAuthorityCurrent(metadata);
      await this.writeJournalTransition(journal, committed);
      journal = committed;
    }
    this.assertAdoptionAuthorityCurrent(metadata);
    await removeControllerSigningAdoptionJournal(this.base, {
      companyId: metadata.companyId,
      principalId: metadata.principalId,
      installationId: metadata.installationId,
    });
    await this.checkpoint('SIGNING_ADOPTION_JOURNAL_REMOVED_READBACK');
    return createDeviceSigningKeyFromPrivateHex(stagedPrivateKey);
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

  private assertSigningScopeCanBind(scope: SigningAdoptionScopeBinding): void {
    if (this.signingAdoptionScope !== null && !sameSigningAdoptionScope(this.signingAdoptionScope, scope)) {
      throw new Error('BIOMETRIC_SIGNING_ADOPTION_SCOPE_STALE');
    }
  }

  private requireSigningAdoptionScope(): SigningAdoptionScopeBinding {
    if (this.signingAdoptionScope === null) {
      throw new Error('BIOMETRIC_SIGNING_ADOPTION_SCOPE_REQUIRED');
    }
    return this.signingAdoptionScope;
  }

  private requirePasswordSigningScope(): Extract<SigningAdoptionScopeBinding, { kind: 'PASSWORD_SESSION' }> {
    const scope = this.requireSigningAdoptionScope();
    if (scope.kind !== 'PASSWORD_SESSION') {
      throw new Error('BIOMETRIC_SIGNING_ADOPTION_SCOPE_REQUIRED');
    }
    return scope;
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

  private assertAdoptionAuthorityCurrent(metadata: OpenedVaultSigningAdoptionProofData): void {
    const clock = this.readClock();
    proofFreshness(metadata.fresh, clock.wallNow, clock.monotonicNow, this.clock.passwordProofTtlMs);
    proofCurrent(metadata.isCurrent, 'BIOMETRIC_SIGNING_ADOPTION_PROOF_STALE');
    const session = openedVaultSessionProofData.get(metadata.openedVaultSessionProof);
    if (!session || session.owner !== this || session !== metadata.openedVaultSession) {
      throw new Error('BIOMETRIC_OPENED_VAULT_SESSION_INVALID');
    }
    proofCurrent(session.isCurrent, 'BIOMETRIC_OPENED_VAULT_SESSION_STALE');
    const binding = this.requireCompleteBinding();
    if (binding.slot !== metadata.slot
      || binding.companyId !== metadata.companyId
      || binding.principalId !== metadata.principalId
      || binding.installationId !== metadata.installationId
      || binding.deviceId !== metadata.deviceId
      || binding.signInAttempt !== metadata.fresh.signInAttempt
      || binding.runtimeGeneration !== metadata.fresh.runtimeGeneration) {
      throw new Error('BIOMETRIC_SIGNING_ENROLLMENT_SCOPE_STALE');
    }
  }

  private assertJournalBinding(installationId: string, deviceId: string): void {
    const scope = this.requirePasswordSigningScope();
    const normalizedInstallationId = normalizedSigningScopeString(installationId);
    const normalizedDeviceId = normalizedSigningScopeString(deviceId);
    if (scope.installationId !== normalizedInstallationId) {
      throw new Error('BIOMETRIC_SIGNING_ENROLLMENT_SCOPE_STALE');
    }
    if (scope.deviceId !== normalizedDeviceId) {
      throw new Error('BIOMETRIC_SIGNING_ENROLLMENT_SCOPE_STALE');
    }
  }

  private assertAdoptionTargetBeforeMutation(
    target: Awaited<ReturnType<typeof readTargetSigningAliases>>,
    enrollment: SigningEnrollmentRecord,
    metadata: OpenedVaultSigningAdoptionProofData,
  ): void {
    if (target.key !== null && !HEX_32_BYTES.test(target.key)) {
      throw new Error('SIGNING_KEY_INVALIDATED');
    }
    const provisional = signingAdoptionProvisionalMarker(metadata.adoptionId);
    if (target.marker !== null
      && target.marker !== provisional
      && target.marker !== SIGNING_KEY_PROVISIONED_MARKER) {
      throw new Error('SIGNING_KEY_SCOPE_CONFLICT');
    }
    if (target.key === null && target.marker !== null) {
      throw new Error('SIGNING_KEY_SCOPE_CONFLICT');
    }
    if (enrollment.state === 'STAGED') {
      if (target.key !== null && target.key !== enrollment.privateKeyHex) {
        throw new Error('SIGNING_KEY_SCOPE_CONFLICT');
      }
      if (target.marker === SIGNING_KEY_PROVISIONED_MARKER) {
        // A final marker proves a completed normal signing key, not a staged
        // enrollment. Continuing would make the journal lie about ordering.
        throw new Error('SIGNING_KEY_SCOPE_CONFLICT');
      }
    } else {
      if (target.key === null) throw new Error('SIGNING_KEY_MISSING');
      if (publicKeyFromPrivateHex(target.key) !== enrollment.publicKeySpkiBase64Url
        || enrollment.publicKeySpkiBase64Url !== metadata.publicKeySpkiBase64Url) {
        throw new Error('SIGNING_KEY_SCOPE_CONFLICT');
      }
    }
  }

  private assertJournalArtifactsBeforeMutation(
    journal: SigningAdoptionJournalRecord | null,
    target: Awaited<ReturnType<typeof readTargetSigningAliases>>,
    enrollment: SigningEnrollmentRecord,
    metadata: OpenedVaultSigningAdoptionProofData,
  ): void {
    const state = journal?.state ?? metadata.journal.state;
    const provisional = signingAdoptionProvisionalMarker(metadata.adoptionId);
    const expectedPrivate = enrollment.state === 'STAGED'
      ? enrollment.privateKeyHex
      : target.key;
    if (state === 'AWAITING_VAULT_PROOF') {
      if (target.marker === SIGNING_KEY_PROVISIONED_MARKER && enrollment.state === 'STAGED') {
        throw new Error('BIOMETRIC_SIGNING_ADOPTION_JOURNAL_CONFLICT');
      }
      return;
    }
    if (expectedPrivate === null || expectedPrivate === undefined || target.key !== expectedPrivate) {
      throw new Error('BIOMETRIC_SIGNING_ADOPTION_JOURNAL_CONFLICT');
    }
    if (state === 'TARGET_VERIFIED') {
      if (target.marker !== provisional) throw new Error('BIOMETRIC_SIGNING_ADOPTION_JOURNAL_CONFLICT');
      return;
    }
    if (state === 'ENROLLMENT_PUBLIC_ONLY') {
      if (enrollment.state !== 'ADOPTED_PUBLIC'
        || (target.marker !== provisional && target.marker !== SIGNING_KEY_PROVISIONED_MARKER)) {
        throw new Error('BIOMETRIC_SIGNING_ADOPTION_JOURNAL_CONFLICT');
      }
      return;
    }
    if (state === 'COMMITTED') {
      if (enrollment.state !== 'ADOPTED_PUBLIC' || target.marker !== SIGNING_KEY_PROVISIONED_MARKER) {
        throw new Error('BIOMETRIC_SIGNING_ADOPTION_JOURNAL_CONFLICT');
      }
      return;
    }
    throw new Error('BIOMETRIC_SIGNING_ADOPTION_JOURNAL_CONFLICT');
  }

  private assertAdoptionTargetPair(
    target: Awaited<ReturnType<typeof readTargetSigningAliases>>,
    adoptionId: string,
  ): void {
    if (target.key === null || !HEX_32_BYTES.test(target.key)) {
      throw new Error('SIGNING_KEY_ADOPTION_READBACK_FAILED');
    }
    const provisional = signingAdoptionProvisionalMarker(adoptionId);
    if (target.marker !== provisional && target.marker !== SIGNING_KEY_PROVISIONED_MARKER) {
      throw new Error('SIGNING_KEY_ADOPTION_READBACK_FAILED');
    }
    if (target.marker === provisional) {
      return;
    }
    // A final marker is only accepted after the enrollment has already been
    // reduced to its public-only representation; the caller verifies that
    // record before making this assertion.
  }

  private async writeJournalTransition(
    previous: SigningAdoptionJournalRecord,
    next: SigningAdoptionJournalRecord,
  ): Promise<void> {
    const journalStateOrder: Record<SigningAdoptionJournalState, number> = {
      AWAITING_VAULT_PROOF: 0,
      TARGET_VERIFIED: 1,
      ENROLLMENT_PUBLIC_ONLY: 2,
      COMMITTED: 3,
    };
    if (journalStateOrder[next.state] !== journalStateOrder[previous.state] + 1) {
      throw new Error('BIOMETRIC_SIGNING_ADOPTION_JOURNAL_STATE_REGRESSION');
    }
    const scope = {
      companyId: previous.companyId,
      principalId: previous.principalId,
      installationId: previous.installationId,
    };
    const existing = await readControllerSigningAdoptionJournal(this.base, scope);
    if (!existing || encodeSigningAdoptionJournal(existing) !== encodeSigningAdoptionJournal(previous)) {
      throw new Error('SIGNING_ADOPTION_JOURNAL_CONFLICT');
    }
    const alias = signingAdoptionJournalSecretName(
      previous.companyId,
      previous.principalId,
      previous.installationId,
    );
    const encoded = encodeSigningAdoptionJournal(next);
    try {
      await this.base.set(alias, encoded, 'SIGNING_ADOPTION_JOURNAL', { requireAuthentication: false });
      const readback = await this.base.get(alias, 'SIGNING_ADOPTION_JOURNAL', { requireAuthentication: false });
      if (readback !== encoded) throw new Error('readback');
      if (encodeSigningAdoptionJournal((await readControllerSigningAdoptionJournal(this.base, scope))!) !== encoded) {
        throw new Error('readback');
      }
    } catch {
      throw new Error('SIGNING_ADOPTION_JOURNAL_WRITE_READBACK_FAILED');
    }
    await this.checkpoint(`SIGNING_ADOPTION_JOURNAL_${next.state}_READBACK`);
  }

  private readClock(): { wallNow: number; monotonicNow: number } {
    try {
      const wallNow = this.clock.wallNow();
      const monotonicNow = this.clock.monotonicNow();
      return { wallNow, monotonicNow };
    } catch {
      throw new Error('BIOMETRIC_PASSWORD_PROOF_STALE');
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
    companyId: string;
    principalId: string;
    signingLegacy: string;
    fallbackSigning: string;
    biometricSigning: string;
  } {
    const binding = this.requireBinding();
    if (!binding.companyId || !binding.principalId
      || !binding.signingLegacy || !binding.fallbackSigning || !binding.biometricSigning) {
      throw new Error('BIOMETRIC_PRINCIPAL_SCOPE_REQUIRED');
    }
    return binding as Binding & {
      companyId: string;
      principalId: string;
      signingLegacy: string;
      fallbackSigning: string;
      biometricSigning: string;
    };
  }
}
