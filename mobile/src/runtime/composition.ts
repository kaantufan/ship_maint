import * as Crypto from 'expo-crypto';
import type {
  FacilityCapabilityManifest,
  MobileAccountAccess,
  MobileCurrentPrincipalDevice,
  MobileInboxItem,
  MobileMeV2Response,
  MobilePrincipalSnapshot,
  MobileSyncRecoveryAction,
  MobileSyncRecoveryCommand,
  MobileSyncRecoveryCommandResponse,
  MobileWorkOrderDetailResponse,
} from '@neryth/shared/mobile';
import {
  ActiveRefreshCredentialCoordinator,
  MemoryAccessSession as AccessSession,
  type ActiveRefreshCredentialFence,
  type ActiveRefreshCredentialOwner,
  type MemoryAccessSession,
} from '@/auth/session';
import {
  MobileApiClient,
  MobileApiError,
  MobileTransportError,
} from '@/api/client';
import {
  createVaultOpeningAuthority,
  type PrincipalVaultSession,
  type VaultOpeningAuthority,
} from '@/db/vault';
import { VaultError } from '@/db/errors';
import {
  discardOwnedReadyEvidence,
  nativeEvidenceCrypto,
  nativeEvidenceFiles,
  nativeEvidenceKeys,
  protectCapturedEvidence,
  protectOwnedEvidence,
  pickOwnedPdfDocument,
  captureOwnedSignaturePng,
  readProtectedEvidence,
  reencodeCapturedJpeg,
  uploadSanitizedEvidence,
  buildEvidenceInitRequest,
  isAvailableAttachmentReceipt,
  prepareEvidenceCredentialPurge,
  readEvidenceUploadRetryAt,
  scheduleEvidenceUploadRetry,
  sweepOwnedEvidenceTransients,
  type EvidenceRecord,
  type OwnedPdfDocument,
} from '@/evidence';
import {
  loadCachedAssignedWork,
  loadDurableWorkDrafts,
  loadWorkCorrectionDraft,
  advanceQueuedWorkForSync,
  prepareConflictCorrectionDraft,
  persistWorkDraft,
  queueWorkDraftOffline,
  readWorkReceiptState,
  restoreWorkDraft,
  sealQueuedWorkForSync,
  canExecuteAssignedWork,
  workDraftEvidenceItems,
  type CachedAssignedWork,
  type WorkDraftPersistenceExpectation,
  type WorkExecutionDraft,
  type WorkExecutionRole,
  type WorkCorrectionExpectedState,
} from '@/features/work-execution';
import { DeviceSigningKey, type SigningAdoptionJournalRecord } from '@/security/deviceSigning';
import type { SecureSecretStore } from '@/security/secureStore';
import { expoSecureSecretStore } from '@/security/secureStore';
import {
  DeletionReceiptStore,
  type DeletionScope,
  type DurableDeletionClosureMarker,
  type DurableDeletionReceipt,
  type DurablePrivacyStatusCredential,
} from '@/privacy/deletionReceiptStore';
import {
  BiometricVaultController,
  type FreshPasswordScopeProof,
  type BiometricPromptCopy,
  type BiometricVaultState,
} from '@/security/biometricVault';
import {
  nativeLogoutIntentFence,
  type LogoutIntentFence,
  type LogoutIntentReceipt,
} from '@/security/logoutIntentFence';
import type { EvidenceKeyStore } from '@/evidence/types';
import type { CameraCapturedPicture } from 'expo-camera';
import {
  assertOfflineAuthorized,
  loadOfflineAuthorizationContext,
  persistAuthorization,
  type MobileOfflineAuthorizationContext,
} from '@/sync/authorization';
import { MobileSyncEngine } from '@/sync/engine';
import {
  executeDurableSyncRecovery,
  listSyncRecoveryReceipts,
  type DurableSyncRecoveryReceipt,
  type SyncRecoveryScope,
} from '@/sync/recoveryJournal';
import {
  MobileLogoutCoordinator,
  freezePendingOperationsForLogout,
  type MobileLogoutRecoveryHandle,
  type MobileLogoutResult,
  type MobileLogoutRetryStep,
} from '@/auth/logoutCoordinator';
import {
  AssignedWorkPuller,
  commitWorkSelection,
  readWorkSelection,
  resolveWorkSelection,
} from './assignedWork';
import { HttpAttachmentTransport } from './attachmentTransport';
import {
  assertMeBootstrapCoherent,
  loadBootstrapCache,
  persistBootstrapCache,
  quarantineBootstrapCache,
} from './bootstrapCache';
import { MobilePublicAuthGateway } from './authGateway';
import {
  ACTIVE_REFRESH_TOKEN_KEY,
  activateVaultSlot,
  clearOfflineDenyAndActivateVaultSlot,
  clearActiveVaultSlot,
  denyOfflineVaultAccess,
  loadActiveVaultSlot,
  loadOrCreateInstallationId,
  persistActiveVaultSlot,
  reserveVaultSlot,
  type ActiveVaultSlot,
  type OfflineDenyReason,
} from './sessionLocator';
import type {
  FacilitySelectionState,
  FacilitySwitchReceipt,
  MobileAuthoritySecurityEvent,
  MobilePrivacyStatusSession,
  MobileLogoutPresentation,
  MobileLogoutPresentationStep,
  MobileDeviceLeaseState,
  MobileRuntimeAuthorityEvent,
  MobileRuntimeAccountAuthority,
  MobileWorkDraftOrigin,
  ReturnTypeOfBootstrap,
} from './types';
import {
  commitFacilitySelection,
  readFacilitySelection,
  resolveFacilitySelection,
} from './facilitySelection';
import {
  MobileFieldOperationsRuntime,
  type MobileClientSyncRecoveryCommand,
  type MobileFieldContext,
} from './fieldOperations';
import {
  DeviceLeaseManager,
  type DeviceLeaseEvaluation,
  type DevicePrincipalScope,
  type DeviceLeaseScope,
} from './deviceLeaseManager';

type SyncAttentionItem = Extract<MobileInboxItem, { kind: 'SYNC_ATTENTION' }>;
type MobileServerRevocationTask = (signal?: AbortSignal) => Promise<unknown>;

export type MobileRuntimePhase =
  | 'STARTING'
  | 'SIGNED_OUT'
  | 'SIGNING_OUT'
  | 'LOGOUT_RECOVERY_REQUIRED'
  | 'SERVER_REVOKE_UNCONFIRMED'
  | 'AUTHENTICATING'
  | 'LOCKED'
  | 'LOCKED_OFFLINE'
  | 'UNLOCKING'
  | 'READY'
  | 'OFFLINE_READY'
  | 'OFFLINE_NO_CACHE'
  | 'FACILITY_SELECTION_REQUIRED'
  | 'ASSIGNED_WORK_UNAVAILABLE'
  | 'ACCESS_DISABLED'
  | 'ACCOUNT_ACTION_REQUIRED'
  | 'PRIVACY_STATUS_ONLY'
  | 'REAUTHENTICATION_REQUIRED'
  | 'STALE_AUTHORIZATION'
  | 'ERROR';

export type MobileRuntimeSnapshot = MobileRuntimeAccountAuthority & {
  phase: MobileRuntimePhase;
  online: boolean;
  principal: MobilePrincipalSnapshot | null;
  activeFacility: { id: string; name: string; manifest?: FacilityCapabilityManifest } | null;
  facilitySelection: FacilitySelectionState;
  workItems: readonly CachedAssignedWork[];
  selectedWorkLocalId: string | null;
  workSelectionRevision: number | null;
  /** Selected-work compatibility alias. Never grants selection authority by itself. */
  cachedWork: CachedAssignedWork | null;
  draft: WorkExecutionDraft | null;
  /** Runtime-owned provenance. Never infer interruption from a mounted draft alone. */
  draftOrigin: MobileWorkDraftOrigin;
  lastSuccessfulSync: string | null;
  errorCode: string | null;
  leaseState: MobileDeviceLeaseState;
  leaseExpiresAt: string | null;
  devices: readonly MobileCurrentPrincipalDevice[];
  deviceListState: 'IDLE' | 'LOADING' | 'READY' | 'ERROR';
  deviceActionDeviceId: string | null;
  privacyStatus: MobilePrivacyStatusSession | null;
  logout: MobileLogoutPresentation | null;
};

export type SignInInput = { workspace: string; identifier: string; password: string };

type PendingSigningEnrollmentIdentity = Readonly<{
  workspace: string;
  identifier: string;
  companyId: string;
  principalId: string;
  installationId: string;
  deviceId: string;
  adoptionId: string;
  enrollmentAlias: string;
  publicKeySpkiBase64Url: string;
  journal: SigningAdoptionJournalRecord;
  freshPasswordScopeProof: FreshPasswordScopeProof;
  signInAttempt: number;
  runtimeGeneration: number;
}>;

export type MobileRuntimeDependencies = {
  authGateway: MobilePublicAuthGateway | null;
  secretStore?: SecureSecretStore;
  credentialPublicationCoordinator?: ActiveRefreshCredentialCoordinator;
  vaultOpeningAuthority?: VaultOpeningAuthority;
  logoutIntentFence: LogoutIntentFence;
  privacyStatusGateway?: Pick<MobileApiClient, 'currentDeletionRequest'>;
  openVault(input: {
    slot: string;
    expectedScope?: { companyId: string; principalId: string };
    secretStore?: SecureSecretStore;
    vaultOpeningAuthority?: VaultOpeningAuthority;
  }): Promise<PrincipalVaultSession>;
  biometricVault?: BiometricVaultController;
  createApi(session: MemoryAccessSession): MobileApiClient;
  createAttachmentTransport?(api: MobileApiClient): HttpAttachmentTransport;
  platform: 'IOS' | 'ANDROID';
  deviceName: string;
  osVersion?: string;
  appVersion?: string;
  wallNow?: () => number;
  monotonicNow?: () => number;
  randomId?: () => string;
  evidenceKeys?: EvidenceKeyStore;
  sweepEvidencePlaintext?: () => void | Promise<void>;
  captureCameraFixture?(): CameraCapturedPicture | null;
  pickOwnedPdfDocument?(): Promise<OwnedPdfDocument | null>;
  logoutQuiescenceTimeoutMs?: number;
  deletionReceiptStore?: DeletionReceiptStore;
};

const INITIAL_SNAPSHOT: MobileRuntimeSnapshot = {
  phase: 'STARTING',
  online: true,
  principal: null,
  activeFacility: null,
  facilitySelection: {
    status: 'UNAVAILABLE', selectedFacilityId: null, pendingFacilityId: null, revision: null,
  },
  workItems: [],
  selectedWorkLocalId: null,
  workSelectionRevision: null,
  cachedWork: null,
  draft: null,
  draftOrigin: 'NONE',
  lastSuccessfulSync: null,
  errorCode: null,
  accountAccess: null,
  accountAccessRevision: null,
  writeAuthority: 'UNKNOWN',
  biometricState: 'OFF',
  leaseState: 'NO_LEASE',
  leaseExpiresAt: null,
  devices: [],
  deviceListState: 'IDLE',
  deviceActionDeviceId: null,
  privacyStatus: null,
  logout: null,
};

const MIN_SYNC_PROGRESS_DELAY_MS = 250;
const MAX_SYNC_PROGRESS_DELAY_MS = 300_000;
const MAX_SYNC_PROGRESS_FAILURE_DELAY_MS = 300_000;
const DEFAULT_LOGOUT_QUIESCENCE_TIMEOUT_MS = 15_000;
const DEFAULT_LOGOUT_SERVER_TIMEOUT_MS = 3_000;
const PASSWORD_AUTHENTICATION_FRESH_MS = 5 * 60_000;
const MAX_PRIVACY_STATUS_TIMER_MS = 2_147_000_000;

// The active refresh credential is stored under one fixed native alias. Keep
// its coordinator in a Symbol.for-backed process slot so overlapping runtime
// graphs (including Fast Refresh module instances) share the same fence and
// queue without putting credential material on the global object.
// The `v1` suffix versions this coordinator method/invariant contract; bump it
// for an incompatible semantic change instead of accepting a partial object.
const PROCESS_SHARED_ACTIVE_REFRESH_COORDINATOR_KEY = Symbol.for(
  'neryth.mobile.active-refresh-credential-coordinator.v1',
);
const ACTIVE_REFRESH_COORDINATOR_METHODS = [
  'createOwner',
  'pendingFlights',
  'fence',
  'runExclusive',
  'publish',
  'publishThroughFence',
  'readAndClaim',
  'rotateIfOwner',
  'commitIfOwner',
  'removePublication',
  'removeIfOwner',
  'removeThroughFence',
] as const;

const ACTIVE_REFRESH_COORDINATOR_CONFLICT =
  'MOBILE_ACTIVE_REFRESH_COORDINATOR_CONFLICT';

function hasActiveRefreshCoordinatorSurface(value: unknown): value is ActiveRefreshCredentialCoordinator {
  if (typeof value !== 'object' || value === null) return false;
  try {
    return ACTIVE_REFRESH_COORDINATOR_METHODS.every(
      (method) => typeof Reflect.get(value, method) === 'function',
    );
  } catch {
    return false;
  }
}

function processSharedActiveRefreshCredentialCoordinator(): ActiveRefreshCredentialCoordinator {
  const host = globalThis as object;
  let hasSlot: boolean;
  let existing: unknown;
  try {
    hasSlot = Reflect.has(host, PROCESS_SHARED_ACTIVE_REFRESH_COORDINATOR_KEY);
    existing = hasSlot
      ? Reflect.get(host, PROCESS_SHARED_ACTIVE_REFRESH_COORDINATOR_KEY)
      : undefined;
  } catch {
    throw new Error(ACTIVE_REFRESH_COORDINATOR_CONFLICT);
  }
  if (hasSlot) {
    if (hasActiveRefreshCoordinatorSurface(existing)) {
      // Do not use instanceof here: Fast Refresh can load a second copy of this
      // module while the process still owns the coordinator from the first copy.
      return existing;
    }
    throw new Error(ACTIVE_REFRESH_COORDINATOR_CONFLICT);
  }
  const coordinator = new ActiveRefreshCredentialCoordinator(ACTIVE_REFRESH_TOKEN_KEY);
  try {
    const installed = Reflect.defineProperty(host, PROCESS_SHARED_ACTIVE_REFRESH_COORDINATOR_KEY, {
      configurable: false,
      enumerable: false,
      value: coordinator,
      writable: false,
    });
    if (!installed || Reflect.get(host, PROCESS_SHARED_ACTIVE_REFRESH_COORDINATOR_KEY) !== coordinator
      || !hasActiveRefreshCoordinatorSurface(coordinator)) {
      throw new Error(ACTIVE_REFRESH_COORDINATOR_CONFLICT);
    }
  } catch (cause) {
    if (cause instanceof Error && cause.message === ACTIVE_REFRESH_COORDINATOR_CONFLICT) throw cause;
    throw new Error(ACTIVE_REFRESH_COORDINATOR_CONFLICT, { cause });
  }
  return coordinator;
}

type BoundedLogoutOperation<T> =
  | Readonly<{ settled: true; value: T }>
  | Readonly<{ settled: false }>;

type LogoutIntentReadOutcome =
  | Readonly<{ status: 'READ'; receipt: LogoutIntentReceipt | null }>
  | Readonly<{ status: 'FAILED' }>;

const LOGOUT_PRESENTATION_STEPS: Readonly<Record<MobileLogoutRetryStep, MobileLogoutPresentationStep>> = {
  PENDING_QUEUE: 'PENDING_OPERATIONS',
  EVIDENCE: 'EVIDENCE',
  SESSION_SECRET: 'SESSION',
  SIGNING_KEY: 'SIGNING',
  QUERY_SCOPE: 'LOCAL_CACHE',
  VAULT: 'VAULT',
  SERVER: 'SERVER',
};

function logoutPresentation(
  state: MobileLogoutPresentation['state'],
  pendingSteps: readonly MobileLogoutRetryStep[],
  pendingPreserved: boolean | null,
  serverStatus: MobileLogoutPresentation['serverStatus'] = null,
): MobileLogoutPresentation {
  return Object.freeze({
    state,
    pendingSteps: Object.freeze(pendingSteps.map((step) => LOGOUT_PRESENTATION_STEPS[step])),
    pendingPreserved,
    serverStatus,
  });
}

function errorCode(error: unknown): string {
  if (error instanceof MobileApiError || error instanceof MobileTransportError || error instanceof VaultError) return error.code;
  return error instanceof Error ? error.message : 'MOBILE_RUNTIME_ERROR';
}

function vaultUnlockErrorCode(error: unknown): string {
  if (error instanceof VaultError) return error.code;
  const code = errorCode(error);
  if (code === 'MOBILE_PASSWORD_REAUTH_REQUIRED') return 'REAUTHENTICATION_REQUIRED';
  return [
    'ACTIVE_VAULT_SLOT_MISSING',
    'ACTIVE_VAULT_SLOT_GENERATION_FAILED',
    'MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED',
    'MOBILE_UNLOCK_AUTHORITY_QUIESCENCE_TIMEOUT',
    'MOBILE_VAULT_UNLOCK_FORBIDDEN',
    'REAUTHENTICATION_REQUIRED',
    'BIOMETRIC_KEY_INVALIDATED',
    'BIOMETRIC_PROMPT_REQUIRED',
    'BIOMETRIC_CANCELLED',
    'BIOMETRIC_TIMEOUT',
    'BIOMETRIC_LOCKED_OUT',
    'BIOMETRIC_AUTHENTICATION_FAILED',
    'MOBILE_SIGNING_ENROLLMENT_SCOPE_STALE',
  ].includes(code) ? code : 'MOBILE_VAULT_UNLOCK_FAILED';
}

function biometricSettingsErrorCode(error: unknown): string {
  const code = errorCode(error);
  return [
    'BIOMETRIC_MODULE_UNAVAILABLE',
    'BIOMETRIC_ONLINE_READY_REQUIRED',
    'BIOMETRIC_PASSWORD_REAUTH_REQUIRED',
    'BIOMETRIC_HARDWARE_UNAVAILABLE',
    'BIOMETRIC_NOT_ENROLLED',
    'BIOMETRIC_CANCELLED',
    'BIOMETRIC_TIMEOUT',
    'BIOMETRIC_LOCKED_OUT',
    'BIOMETRIC_AUTHENTICATION_FAILED',
    'BIOMETRIC_KEY_INVALIDATED',
    'BIOMETRIC_ENABLE_CONTEXT_STALE',
    'BIOMETRIC_DISABLE_CONTEXT_STALE',
    'BIOMETRIC_SETTINGS_BUSY',
  ].includes(code) ? code : 'BIOMETRIC_SETTINGS_FAILED';
}

function deviceOperationErrorCode(error: unknown): string {
  if (error instanceof MobileApiError || error instanceof MobileTransportError) return error.code;
  const code = errorCode(error);
  return [
    'MOBILE_DEVICE_LIST_SCOPE_INVALID',
    'MOBILE_DEVICE_REVOCATION_UNCONFIRMED',
    'MOBILE_RUNTIME_GENERATION_STALE',
  ].includes(code) ? code : 'MOBILE_DEVICE_OPERATION_FAILED';
}

function isRetryableEvidenceUploadError(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'MOBILE_TRANSPORT_UNAVAILABLE'
    || code === 'ATTACHMENT_UPLOAD_TRANSPORT_UNAVAILABLE'
    || code === 'ATTACHMENT_UPLOAD_TIMEOUT'
    || code === 'ATTACHMENT_UPLOAD_FAILED'
    || code === 'ATTACHMENT_INITIALIZATION_PENDING'
    || (error instanceof MobileApiError && (error.status === 429 || error.status >= 500));
}

function isExplicitAuthorizationRejection(error: unknown): error is MobileApiError {
  return error instanceof MobileApiError && (error.status === 401 || error.status === 403);
}

function isExplicitDeviceRevocation(error: unknown): error is MobileApiError {
  return error instanceof MobileApiError && error.code === 'MOBILE_DEVICE_REVOKED';
}

function isOrdinaryTransportOutage(error: unknown): boolean {
  return error instanceof MobileTransportError || errorCode(error) === 'MOBILE_TRANSPORT_UNAVAILABLE';
}

function isTerminalRefreshFailure(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'REFRESH_AMBIGUOUS'
    || code === 'REFRESH_PROTOCOL_INVALID'
    || code === 'REFRESH_TOKEN_COMMIT_FAILED'
    || code === 'REFRESH_TOKEN_MISSING'
    || code === 'REAUTHENTICATION_REQUIRED'
    || code === 'MOBILE_ACCOUNT_AUTHORITY_MISMATCH'
    || code === 'MOBILE_PROTOCOL_INVALID';
}

function sameAccountAccess(left: MobileAccountAccess | null, right: MobileAccountAccess | null): boolean {
  return left !== null && right !== null
    && left.state === right.state
    && left.mode === right.mode
    && left.checkoutEnabled === right.checkoutEnabled
    && left.dates.trialStartedAt === right.dates.trialStartedAt
    && left.dates.trialEndsAt === right.dates.trialEndsAt
    && left.dates.readOnlyEndsAt === right.dates.readOnlyEndsAt
    && left.support.email === right.support.email
    && left.support.url === right.support.url;
}

function sameWorkDraftScope(left: WorkExecutionDraft, right: WorkExecutionDraft): boolean {
  return left.companyId === right.companyId
    && left.principalId === right.principalId
    && left.authzVersion === right.authzVersion
    && left.facilityId === right.facilityId
    && left.localId === right.localId
    && left.workOrderId === right.workOrderId;
}

function workDraftRevisionFingerprint(draft: WorkExecutionDraft): string {
  return JSON.stringify([
    draft.companyId,
    draft.principalId,
    draft.authzVersion,
    draft.facilityId,
    draft.localId,
    draft.workOrderId,
    draft.baseVersion,
    draft.title,
    draft.assetName,
    draft.checklist.map((item) => [item.id, item.description, item.expectedCompleted, item.answer]),
    draft.meter ? [draft.meter.partId, draft.meter.expectedVersion, draft.meter.value] : null,
    draft.comment,
    draft.captureTimeEntry,
    draft.inventoryConsumptions.map((item) => [
      item.inventoryItemId, item.name, item.quantity, item.expectedVersion,
    ]),
    workDraftEvidenceItems(draft).map((item) => [
      item.companyId,
      item.principalId,
      item.authzVersion,
      item.facilityId,
      item.workOrderId,
      item.localId,
      item.clientEvidenceId,
      item.idempotencyKey,
      item.opaqueFileName,
      item.mimeType,
      item.kind ?? null,
      item.displayName ?? null,
      item.protectionVersion ?? null,
      item.metadataProtection ?? null,
      item.plaintextSha256,
      item.plaintextByteSize,
      item.ciphertextByteSize,
      item.state,
      item.createdAt,
    ]),
    draft.startedAt,
    draft.activeSegmentStartedAt,
    draft.pausedAt,
    draft.elapsedSeconds,
    draft.status,
    draft.batchId,
    draft.submissionOperationIds,
    draft.submissionBatchIds,
    draft.submissionStage,
    draft.remoteAttachmentId,
    draft.remoteAttachmentIds?.map((item) => [item.evidenceLocalId, item.attachmentId]) ?? null,
    draft.correctionForOpId,
    draft.updatedAt,
  ]);
}

function sameWorkDraftRevision(left: WorkExecutionDraft, right: WorkExecutionDraft): boolean {
  return sameWorkDraftScope(left, right)
    && workDraftRevisionFingerprint(left) === workDraftRevisionFingerprint(right);
}

function workDraftScopeKey(draft: WorkExecutionDraft): string {
  return JSON.stringify([
    draft.companyId,
    draft.principalId,
    draft.authzVersion,
    draft.facilityId,
    draft.localId,
    draft.workOrderId,
  ]);
}

function correctionProjection(detail: MobileWorkOrderDetailResponse) {
  return {
    baseVersion: String(detail.workOrder.version),
    checklistExpectedCompleted: Object.fromEntries(
      detail.workOrder.checklistItems.map((item) => [item.id, item.isCompleted]),
    ),
    meterExpectedVersion: detail.workOrder.asset?.expectedVersion ?? null,
    inventoryExpectedVersions: Object.fromEntries(
      detail.inventoryItems.map((item) => [item.id, item.version]),
    ),
  };
}

function assertSessionAuthorityCoherent(
  session: MemoryAccessSession,
  me: MobileMeV2Response,
  bootstrap: ReturnTypeOfBootstrap,
): void {
  const accountAccess = session.currentAccountAccess();
  const revision = session.currentAccountAccessRevision();
  if (!accountAccess || !revision
    || !sameAccountAccess(accountAccess, me.accountAccess)
    || !sameAccountAccess(accountAccess, bootstrap.accountAccess)
    || revision !== me.accountAccessRevision
    || revision !== bootstrap.accountAccessRevision) {
    throw new Error('MOBILE_ACCOUNT_AUTHORITY_MISMATCH');
  }
}

export class ProductionMobileRuntime {
  private snapshot: MobileRuntimeSnapshot = INITIAL_SNAPSHOT;
  private readonly listeners = new Set<() => void>();
  private readonly secrets: SecureSecretStore;
  private readonly credentialSecretStore: SecureSecretStore;
  private readonly biometricVault: BiometricVaultController;
  private readonly vaultOpeningAuthority: VaultOpeningAuthority;
  private readonly wallNow: () => number;
  private readonly monotonicNow: () => number;
  private readonly randomId: () => string;
  private readonly evidenceKeys: EvidenceKeyStore;
  private readonly credentialPublicationCoordinator: ActiveRefreshCredentialCoordinator;
  private readonly credentialOwner: ActiveRefreshCredentialOwner;
  private logoutCredentialFence: ActiveRefreshCredentialFence | null = null;
  private readonly logoutQuiescenceTimeoutMs: number;
  private readonly deletionReceiptStore: DeletionReceiptStore;
  private session: MemoryAccessSession | null = null;
  private unsubscribeAuthority: (() => void) | null = null;
  private readonly authorityFlights = new Set<Promise<void>>();
  private runtimeGeneration = 0;
  private privacyStatusToken: string | null = null;
  private privacyStatusDurableBinding: Readonly<DeletionScope & {
    deletionRequestId: string;
  }> | null = null;
  private privacyStatusDeadline: Readonly<{
    issuedAtWall: number;
    expiresAtWall: number;
    issuedAtMonotonic: number;
    expiresAtMonotonic: number;
  }> | null = null;
  private privacyStatusFlight: Promise<void> | null = null;
  private privacyStatusAbortController: AbortController | null = null;
  private privacyStatusExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  private deletionRequestFlight: Promise<{
    deletionRequestId: string;
    status: string;
    requestedAt: string;
  }> | null = null;
  private deletionClosureMarker: DurableDeletionClosureMarker | null = null;
  private deletionClosureRecoveryBlocked = false;
  private coldStartLogoutNeedsDeletionResolution = false;
  private signInAttempt = 0;
  private pendingSigningEnrollmentIdentity: PendingSigningEnrollmentIdentity | null = null;
  private api: MobileApiClient | null = null;
  private vault: PrincipalVaultSession | null = null;
  private bootstrap: ReturnTypeOfBootstrap | null = null;
  private signer: DeviceSigningKey | null = null;
  private authorization: MobileOfflineAuthorizationContext | null = null;
  private syncEngine: MobileSyncEngine | null = null;
  private onlineFlight: Promise<void> | null = null;
  private syncProgressFlight: Promise<number | null> | null = null;
  private syncProgressTimer: ReturnType<typeof setTimeout> | null = null;
  private syncProgressGeneration = 0;
  private syncProgressFailures = 0;
  private logoutFenced = false;
  private logoutFlight: Promise<void> | null = null;
  private logoutRecoveryFlight: Promise<void> | null = null;
  private logoutRecoveryHandle: MobileLogoutRecoveryHandle | null = null;
  private pendingDurableLogoutContinuation: (() => Promise<void>) | null = null;
  private pendingLogoutClosure: (() => Promise<void>) | null = null;
  private readonly sparseLogoutSteps = new Map<MobileLogoutRetryStep, () => Promise<void>>();
  private sparsePreservationRequired = false;
  private sparsePendingPreserved: boolean | null = null;
  private sparseServerStatus: MobileLogoutPresentation['serverStatus'] = null;
  private logoutOfflineDenyCommitted = false;
  private logoutOfflineDenyAttempt: Promise<boolean> | null = null;
  private logoutRefreshSecretRemoved = false;
  private logoutRefreshSecretAttempt: Promise<boolean> | null = null;
  private logoutIntentReceipt: LogoutIntentReceipt | null = null;
  private logoutIntentGeneration: number | null = null;
  private logoutIntentAttempt: Promise<boolean> | null = null;
  private logoutIntentReadAttempt: Promise<LogoutIntentReadOutcome> | null = null;
  private logoutIntentClearAttempt: Readonly<{
    generation: number;
    nonce: string;
    flight: Promise<boolean>;
  }> | null = null;
  private logoutIntentClearedState: Readonly<{
    generation: number;
    nonce: string;
  }> | null = null;
  private offlineDenyLatched = false;
  private refreshTerminalLatched = false;
  private terminalRefreshFlight: Promise<void> | null = null;
  private terminalRefreshOriginFlight: Promise<unknown> | null = null;
  private terminalRefreshConcurrentOnlineFlight: Promise<void> | null = null;
  private startFlight: Promise<void> | null = null;
  private evidencePlaintextCleanupConfirmed = false;
  private evidencePlaintextCleanupFlight: Promise<void> | null = null;
  private biometricSettingsFlight: Promise<void> | null = null;
  private passwordSessionMayClearOfflineDeny = false;
  private passwordAuthentication: {
    companyId: string;
    principalId: string;
    authenticatedAt: number;
    authenticatedAtMonotonic: number;
  } | null = null;
  private authorityBootstrapRefreshRequired = false;
  private pendingVaultLock: PrincipalVaultSession | null = null;
  private pendingQueryScopeCleanup: (() => Promise<void> | void) | null = null;
  private foreground = true;
  private readonly deviceLeaseManager: DeviceLeaseManager;
  private uploadFlights = new Map<string, Promise<void>>();
  private receiptFlights = new Map<string, Promise<void>>();
  private readonly evidenceCaptureFlights = new Set<Promise<unknown>>();
  private evidenceRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private loginInstallationId: string | null = null;
  private loginDeviceId: string | null = null;
  private queryScopeCleaner: () => Promise<void> | void = () => undefined;
  private unlockFlight: Readonly<{
    generation: number;
    scopeKey: string;
    promise: Promise<PrincipalVaultSession>;
  }> | null = null;
  private readonly vaultOperationFlights = new Set<Promise<unknown>>();
  private readonly vaultCloseFlights = new WeakMap<PrincipalVaultSession, Promise<void>>();
  private readonly closedVaultSessions = new WeakSet<PrincipalVaultSession>();
  private facilitySwitchFlight: Readonly<{
    facilityId: string;
    flight: Promise<FacilitySwitchReceipt>;
  }> | null = null;
  private workSelectionGeneration = 0;
  private readonly currentRuntimeDraftScopes = new Set<string>();
  private workSelectionFlights = new Map<string, Promise<void>>();
  private workQueueFlights = new Map<string, Readonly<{
    sourceRevision: string;
    flight: Promise<WorkExecutionDraft>;
  }>>();
  private workCorrectionFlights = new Map<string, Promise<WorkExecutionDraft>>();
  private syncRecoveryFlights = new Map<string, Promise<MobileSyncRecoveryCommandResponse>>();
  private authorityRefreshEpoch = 0;
  private authorityRefreshRequired: Readonly<{
    epoch: number;
    eventType: MobileAuthoritySecurityEvent;
  }> | null = null;
  private authorityRefreshAttempt: Readonly<{
    epoch: number;
    runtimeGeneration: number;
  }> | null = null;
  private readonly authorityEventFlights = new Map<string, Promise<void>>();
  private currentDeviceRevocationFlight: Readonly<{ deviceId: string; promise: Promise<void> }> | null = null;
  readonly field: MobileFieldOperationsRuntime;

  constructor(private readonly dependencies: MobileRuntimeDependencies) {
    const wallNow = dependencies.wallNow ?? Date.now;
    const monotonicNow = dependencies.monotonicNow
      ?? (() => globalThis.performance?.now?.() ?? Date.now());
    this.wallNow = wallNow;
    this.monotonicNow = monotonicNow;
    this.credentialPublicationCoordinator = dependencies.credentialPublicationCoordinator
      // The production factory injects the process coordinator explicitly.
      // Keep direct composition isolated unless a caller opts into sharing.
      ?? new ActiveRefreshCredentialCoordinator(ACTIVE_REFRESH_TOKEN_KEY);
    this.credentialOwner = this.credentialPublicationCoordinator.createOwner();
    this.credentialSecretStore = dependencies.secretStore ?? expoSecureSecretStore;
    this.vaultOpeningAuthority = dependencies.vaultOpeningAuthority ?? createVaultOpeningAuthority();
    this.biometricVault = dependencies.biometricVault
      ?? new BiometricVaultController(
        dependencies.secretStore ?? expoSecureSecretStore,
        undefined,
        undefined,
        {
          wallNow,
          monotonicNow,
          passwordProofTtlMs: 60_000,
        },
        {
          ...(dependencies.authGateway instanceof MobilePublicAuthGateway
            ? { passwordSessionOwner: dependencies.authGateway } : {}),
          vaultOpeningAuthority: this.vaultOpeningAuthority,
        },
      );
    this.evidencePlaintextCleanupConfirmed = dependencies.sweepEvidencePlaintext === undefined;
    this.secrets = this.biometricVault;
    this.randomId = dependencies.randomId ?? Crypto.randomUUID;
    this.evidenceKeys = dependencies.evidenceKeys ?? nativeEvidenceKeys;
    this.logoutQuiescenceTimeoutMs = dependencies.logoutQuiescenceTimeoutMs
      ?? DEFAULT_LOGOUT_QUIESCENCE_TIMEOUT_MS;
    this.deletionReceiptStore = dependencies.deletionReceiptStore
      ?? new DeletionReceiptStore(this.secrets, this.wallNow);
    if (!Number.isFinite(this.logoutQuiescenceTimeoutMs) || this.logoutQuiescenceTimeoutMs <= 0) {
      throw new TypeError('Mobile logout quiescence timeout must be positive');
    }
    this.deviceLeaseManager = new DeviceLeaseManager({
      onInvalidLease: (reason) => this.freezeInvalidDeviceLease(reason),
    });
    this.field = new MobileFieldOperationsRuntime({
      getApi: () => this.api,
      getContext: () => this.fieldContext(),
      captureProjectionStorage: () => {
        const vault = this.vault;
        return { database: vault?.database ?? null, identity: vault };
      },
      isProjectionStorageCurrent: (identity) => {
        const vault = this.vault;
        const principal = this.fieldContext().principal;
        return identity === vault && vault !== null && principal !== null
          && vault.scope.companyId === principal.companyId
          && vault.scope.principalId === principal.principalId;
      },
      wallNow: this.wallNow,
      trackFlight: <T,>(operation: () => Promise<T>) => this.trackVaultOperation(operation),
    });
  }

  getSnapshot = (): MobileRuntimeSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  cameraCaptureOverride(): (() => CameraCapturedPicture | null) | undefined {
    return this.dependencies.captureCameraFixture;
  }

  private freshPasswordAuthenticationMatches(
    scope: { companyId: string; principalId: string } | undefined,
  ): boolean {
    const authentication = this.passwordAuthentication;
    const wallNow = this.wallNow();
    const monotonicNow = this.monotonicNow();
    return Boolean(scope && authentication
      && authentication.companyId === scope.companyId
      && authentication.principalId === scope.principalId
      && wallNow >= authentication.authenticatedAt
      && wallNow - authentication.authenticatedAt <= PASSWORD_AUTHENTICATION_FRESH_MS
      && monotonicNow >= authentication.authenticatedAtMonotonic
      && monotonicNow - authentication.authenticatedAtMonotonic <= PASSWORD_AUTHENTICATION_FRESH_MS);
  }

  private passwordFallbackAllowed(scope: { companyId: string; principalId: string } | undefined): boolean {
    return this.snapshot.online && this.freshPasswordAuthenticationMatches(scope);
  }

  private pendingSigningEnrollmentPasswordFallbackAllowed(
    scope: { companyId: string; principalId: string } | undefined,
  ): boolean {
    const pending = this.pendingSigningEnrollmentIdentity;
    return Boolean(scope && pending
      && pending.runtimeGeneration === this.runtimeGeneration
      && pending.signInAttempt === this.signInAttempt
      && pending.companyId === scope.companyId
      && pending.principalId === scope.principalId
      && this.freshPasswordAuthenticationMatches(scope));
  }

  private currentSigningBindingMetadata(): {
    installationId: string;
    deviceId: string;
    signInAttempt: number;
    runtimeGeneration: number;
  } | undefined {
    if (!this.loginInstallationId || !this.loginDeviceId) return undefined;
    return {
      installationId: this.loginInstallationId,
      deviceId: this.loginDeviceId,
      signInAttempt: this.signInAttempt,
      runtimeGeneration: this.runtimeGeneration,
    };
  }

  private async bindBiometricSlot(input: {
    slot: string;
    scope?: { companyId: string; principalId: string };
    signingBinding?: {
      installationId: string;
      deviceId: string;
      signInAttempt: number;
      runtimeGeneration: number;
    };
    prompt: BiometricPromptCopy | null;
  }): Promise<void> {
    if (!this.biometricVault) return;
    const fallbackAllowed = this.passwordFallbackAllowed(input.scope)
      || this.pendingSigningEnrollmentPasswordFallbackAllowed(input.scope);
    if (input.scope) {
      await this.biometricVault.bindPrincipal({
        slot: input.slot,
        ...input.scope,
        passwordFallbackAllowed: fallbackAllowed,
        prompt: input.prompt,
        ...(input.signingBinding ?? this.currentSigningBindingMetadata() ?? {}),
      });
    } else {
      await this.biometricVault.prepareSlot(input.slot, false, input.prompt);
    }
    const state = await this.biometricVault.currentState();
    this.publish({ biometricState: state });
    if (state === 'INVALIDATED' && !fallbackAllowed) throw new Error('BIOMETRIC_KEY_INVALIDATED');
    if (state === 'ENABLED' && !fallbackAllowed && !input.prompt) {
      throw new Error('BIOMETRIC_PROMPT_REQUIRED');
    }
  }

  private async refreshBiometricState(): Promise<void> {
    if (!this.biometricVault) return;
    this.publish({ biometricState: await this.biometricVault.currentState() });
  }

  private publish(patch: Partial<MobileRuntimeSnapshot>): void {
    let normalized = patch;
    if (Object.prototype.hasOwnProperty.call(patch, 'draft')) {
      if (patch.draft === null) {
        normalized = { ...patch, draftOrigin: 'NONE' };
      } else if (patch.draft && patch.draftOrigin === undefined) {
        this.markDraftCurrent(patch.draft);
        normalized = { ...patch, draftOrigin: 'CURRENT' };
      }
    }
    this.snapshot = { ...this.snapshot, ...normalized };
    for (const listener of this.listeners) listener();
  }

  private draftOriginFor(draft: WorkExecutionDraft | null): MobileWorkDraftOrigin {
    if (!draft) return 'NONE';
    return this.currentRuntimeDraftScopes.has(workDraftScopeKey(draft)) ? 'CURRENT' : 'RESTORED';
  }

  private markDraftCurrent(draft: WorkExecutionDraft): void {
    this.currentRuntimeDraftScopes.add(workDraftScopeKey(draft));
  }

  private clearDraftOrigins(): void {
    this.currentRuntimeDraftScopes.clear();
  }

  private clearPendingSigningEnrollmentIdentity(signInAttempt: number): void {
    const pending = this.pendingSigningEnrollmentIdentity;
    if (pending?.signInAttempt === signInAttempt) {
      this.pendingSigningEnrollmentIdentity = null;
    }
  }

  private clearPendingSigningEnrollmentIdentityIfCurrent(
    pending: PendingSigningEnrollmentIdentity,
  ): void {
    if (this.pendingSigningEnrollmentIdentity === pending) {
      this.pendingSigningEnrollmentIdentity = null;
    }
  }

  private requestSessionRefresh(refreshToken: string): Promise<unknown> {
    if (this.logoutFenced) return Promise.reject(new Error('MOBILE_LOGOUT_RECOVERY_REQUIRED'));
    if (this.refreshTerminalLatched) return Promise.reject(new Error('REAUTHENTICATION_REQUIRED'));
    if (!this.dependencies.authGateway) return Promise.reject(new Error('MOBILE_API_ORIGIN_REQUIRED'));
    return this.dependencies.authGateway.refresh(refreshToken);
  }

  private async failClosedForSigningReauthentication(
    knownLocator?: ActiveVaultSlot | null,
  ): Promise<void> {
    const online = this.snapshot.online;
    let locator = knownLocator;
    if (locator === undefined) {
      try { locator = await loadActiveVaultSlot(this.secrets); } catch { locator = null; }
    }
    const vault = this.vault;
    this.fenceWriteRuntime();
    const credentialFence = this.credentialPublicationCoordinator.fence();
    this.unbindAuthoritySession();
    const session = this.session;
    if (session) {
      try { session.requireSignIn(); } catch { /* The reference is still cleared below. */ }
    }
    this.session = null;
    this.api = null;
    this.bootstrap = null;
    this.authorization = null;
    this.syncEngine = null;
    this.vault = null;
    this.stopSyncProgress();
    this.signer?.destroy();
    this.signer = null;
    this.passwordAuthentication = null;
    this.passwordSessionMayClearOfflineDeny = false;
    this.biometricVault.clearBinding();
    this.loginInstallationId = null;
    this.loginDeviceId = null;
    if (vault) {
      try { await this.closeVaultSession(vault); } catch { this.pendingVaultLock = vault; }
    }

    this.offlineDenyLatched = true;
    if (!locator?.offlineDeny) {
      try {
        await this.persistOfflineDeny('IDENTITY_TRANSITION', locator);
      } catch {
        // Removing the refresh secret is the independent durable barrier when
        // the locator marker cannot be confirmed. The journal remains intact.
        try {
          await this.removeRefreshCredentialThroughFence(credentialFence);
        } catch { /* Fail closed in memory. */ }
      }
    }
    this.publish({
      ...INITIAL_SNAPSHOT,
      phase: 'REAUTHENTICATION_REQUIRED',
      online,
      writeAuthority: 'FROZEN',
      errorCode: 'REAUTHENTICATION_REQUIRED',
    });
  }

  private isRuntimeGenerationCurrent(
    generation: number,
    vault: PrincipalVaultSession | null = this.vault,
    session: MemoryAccessSession | null = this.session,
  ): boolean {
    return generation === this.runtimeGeneration
      && !this.logoutFenced
      && vault === this.vault
      && session === this.session;
  }

  private currentDeviceLeaseScope(
    authorization: MobileOfflineAuthorizationContext | null = this.authorization,
  ): DeviceLeaseScope | null {
    const bootstrap = this.bootstrap;
    const facilityId = this.snapshot.activeFacility?.id;
    const deviceId = this.loginDeviceId ?? authorization?.deviceId ?? null;
    if (!authorization || !bootstrap || !facilityId || !deviceId
      || authorization.principal.companyId !== bootstrap.principal.companyId
      || authorization.principal.principalId !== bootstrap.principal.principalId
      || authorization.principal.authzVersion !== bootstrap.principal.authzVersion
      || authorization.deviceId !== deviceId) return null;
    return Object.freeze({
      companyId: bootstrap.principal.companyId,
      principalId: bootstrap.principal.principalId,
      authzVersion: bootstrap.principal.authzVersion,
      facilityId,
      deviceId,
    });
  }

  private freezeInvalidDeviceLease(reason: Exclude<DeviceLeaseEvaluation, 'VALID'>): void {
    if (this.logoutFenced || this.refreshTerminalLatched || !this.authorization || !this.vault) return;
    const expiresAt = this.authorization.lease.expiresAt;
    const leaseState: MobileDeviceLeaseState = reason === 'EXPIRED' ? 'EXPIRED' : 'AMBIGUOUS';
    if (!this.authorityRefreshRequired) this.requireAuthorityRefresh('AUTHORIZATION_CHANGED');
    this.publish({
      leaseState,
      leaseExpiresAt: expiresAt,
      writeAuthority: 'FROZEN',
      errorCode: reason === 'EXPIRED'
        ? 'MOBILE_OFFLINE_LEASE_EXPIRED'
        : 'MOBILE_TRUSTED_CLOCK_AMBIGUOUS',
    });
  }

  private deviceLeaseIsValidNow(): boolean {
    const authorization = this.authorization;
    const scope = this.currentDeviceLeaseScope(authorization);
    return Boolean(scope && authorization
      && this.deviceLeaseManager.status(scope, authorization) === 'VALID');
  }

  private activateDeviceLeaseLifecycle(expectedGeneration = this.runtimeGeneration): boolean {
    const authorization = this.authorization;
    const scope = this.currentDeviceLeaseScope(authorization);
    const vault = this.vault;
    const session = this.session;
    if (!authorization || !scope || !vault
      || !this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)) {
      this.deviceLeaseManager.disarm();
      return false;
    }
    const leaseStatus = this.deviceLeaseManager.status(scope, authorization);
    if (leaseStatus !== 'VALID') {
      if (this.snapshot.writeAuthority === 'FULL') {
        this.deviceLeaseManager.evaluate(scope, authorization);
      } else {
        this.publish({
          writeAuthority: 'FROZEN',
          leaseState: leaseStatus === 'EXPIRED' ? 'EXPIRED' : 'AMBIGUOUS',
          leaseExpiresAt: authorization.lease.expiresAt,
          errorCode: leaseStatus === 'EXPIRED'
            ? 'MOBILE_OFFLINE_LEASE_EXPIRED'
            : 'MOBILE_TRUSTED_CLOCK_AMBIGUOUS',
        });
      }
      return false;
    }
    if (!this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)
      || this.authorization !== authorization) return false;
    this.publish({
      leaseState: 'VALID',
      leaseExpiresAt: authorization.lease.expiresAt,
    });
    this.deviceLeaseManager.arm({
      scope,
      authorization,
      isCurrent: () => this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)
        && this.authorization === authorization
        && this.snapshot.activeFacility?.id === scope.facilityId,
      online: () => this.snapshot.online && this.foreground,
      refresh: () => {
        if (!this.authorityRefreshRequired) this.requireAuthorityRefresh('AUTHORIZATION_CHANGED');
        return this.resumeOnline();
      },
    });
    return true;
  }

  private sessionAuthorityMatchesBootstrap(session: MemoryAccessSession): boolean {
    const bootstrap = this.bootstrap;
    const accountAccess = session.currentAccountAccess();
    const revision = session.currentAccountAccessRevision();
    return Boolean(bootstrap && accountAccess && revision
      && sameAccountAccess(accountAccess, bootstrap.accountAccess)
      && revision === bootstrap.accountAccessRevision);
  }

  private trackVaultOperation<T>(operation: () => Promise<T>): Promise<T> {
    let flight!: Promise<T>;
    flight = Promise.resolve().then(operation).finally(() => {
      this.vaultOperationFlights.delete(flight);
    });
    this.vaultOperationFlights.add(flight);
    return flight;
  }

  private trackCredentialPublication<T>(operation: () => Promise<T>): Promise<T> {
    return this.credentialPublicationCoordinator.runExclusive(operation);
  }

  private async removeRefreshCredentialThroughFence(
    fence: ActiveRefreshCredentialFence,
  ): Promise<boolean> {
    const removed = await this.credentialPublicationCoordinator.removeThroughFence(
      fence,
      this.credentialSecretStore,
    );
    // `removeThroughFence` is deliberately owner/fence conservative and
    // returns false both for a newer owner and an already-absent token. Queue
    // the readback behind the removal so another credential operation cannot
    // interleave between the two observations.
    const remainingAfterFence = await this.credentialPublicationCoordinator.runExclusive(
      () => this.credentialSecretStore.get(ACTIVE_REFRESH_TOKEN_KEY, 'REFRESH_TOKEN'),
    );
    if (remainingAfterFence === null) return true;
    if (removed || (this.session && typeof this.session.logout === 'function')) return false;
    // A sparse/terminal runtime may have no live AccessSession to own the
    // durable token. Claim it only through the same coordinator; a newer
    // publication remains protected by owner/epoch checks.
    try {
      const token = await this.credentialPublicationCoordinator.readAndClaim(
        this.credentialOwner,
        this.credentialSecretStore,
        () => true,
        ACTIVE_REFRESH_TOKEN_KEY,
      );
      if (token === null) return true;
      await this.credentialPublicationCoordinator.removeIfOwner(
        this.credentialOwner,
        this.credentialSecretStore,
      );
      return (await this.credentialPublicationCoordinator.runExclusive(
        () => this.credentialSecretStore.get(ACTIVE_REFRESH_TOKEN_KEY, 'REFRESH_TOKEN'),
      )) === null;
    } catch {
      return false;
    }
  }

  private async removeRefreshCredentialIfCurrent(
    isCurrent: () => boolean,
  ): Promise<boolean> {
    if (!isCurrent()) return false;
    const fence = this.credentialPublicationCoordinator.fence();
    if (!isCurrent()) return false;
    return this.removeRefreshCredentialThroughFence(fence);
  }

  private publishSessionLogin(
    session: AccessSession,
    login: Parameters<AccessSession['publishLogin']>[0],
    isCurrent: () => boolean,
  ): Promise<void> {
    if (!isCurrent()) return Promise.reject(new Error('MOBILE_RUNTIME_GENERATION_STALE'));
    return session.publishLogin(login, isCurrent);
  }

  private closeVaultSession(vault: PrincipalVaultSession): Promise<void> {
    if (this.closedVaultSessions.has(vault)) return Promise.resolve();
    const active = this.vaultCloseFlights.get(vault);
    if (active) return active;
    let flight!: Promise<void>;
    flight = Promise.resolve().then(() => vault.lock()).then(() => {
      this.closedVaultSessions.add(vault);
    }).finally(() => {
      if (this.vaultCloseFlights.get(vault) === flight) this.vaultCloseFlights.delete(vault);
    });
    this.vaultCloseFlights.set(vault, flight);
    return flight;
  }

  private fenceWriteRuntime(): number {
    const generation = ++this.runtimeGeneration;
    this.pendingSigningEnrollmentIdentity = null;
    this.passwordAuthentication = null;
    this.biometricVault?.clearBinding();
    this.clearDraftOrigins();
    this.deviceLeaseManager.disarm();
    this.clearPrivacyStatusCredentials();
    this.stopSyncProgress();
    this.clearEvidenceRetryTimers();
    this.authorization = null;
    this.syncEngine = null;
    this.signer?.destroy();
    this.signer = null;
    this.publish({
      writeAuthority: 'VERIFYING',
      leaseState: 'VERIFYING',
      leaseExpiresAt: null,
      devices: [],
      deviceListState: 'IDLE',
      deviceActionDeviceId: null,
      draftOrigin: 'NONE',
    });
    return generation;
  }

  private clearPrivacyStatusCredentials(): void {
    const controller = this.privacyStatusAbortController;
    if (this.privacyStatusExpiryTimer) clearTimeout(this.privacyStatusExpiryTimer);
    this.privacyStatusAbortController = null;
    this.privacyStatusExpiryTimer = null;
    this.privacyStatusFlight = null;
    this.privacyStatusToken = null;
    this.privacyStatusDeadline = null;
    this.privacyStatusDurableBinding = null;
    controller?.abort();
  }

  private isPrivacyStatusExpired(deadline: NonNullable<ProductionMobileRuntime['privacyStatusDeadline']>): boolean {
    const wallNow = this.wallNow();
    const monotonicNow = this.monotonicNow();
    return !Number.isFinite(wallNow)
      || !Number.isFinite(monotonicNow)
      || wallNow < deadline.issuedAtWall
      || monotonicNow < deadline.issuedAtMonotonic
      || wallNow >= deadline.expiresAtWall
      || monotonicNow >= deadline.expiresAtMonotonic;
  }

  private expirePrivacyStatusSession(): void {
    const online = this.snapshot.online;
    const lastStatus = this.snapshot.privacyStatus;
    const durableBinding = this.privacyStatusDurableBinding;
    const durableStatus = lastStatus?.receiptSource === 'DURABLE'
      && Boolean(lastStatus.deletionRequestId)
      && lastStatus.deletionRequestId === durableBinding?.deletionRequestId
      ? lastStatus
      : null;
    this.fenceWriteRuntime();
    if (durableBinding) {
      void this.deletionReceiptStore.clearCredential({
        companyId: durableBinding.companyId,
        principalId: durableBinding.principalId,
      }).catch(() => undefined);
    }
    this.publish({
      ...INITIAL_SNAPSHOT,
      phase: durableStatus ? 'PRIVACY_STATUS_ONLY' : 'SIGNED_OUT',
      online,
      writeAuthority: 'FROZEN',
      privacyStatus: durableStatus ? {
        ...durableStatus,
        expiresAt: new Date(this.wallNow()).toISOString(),
        requestState: 'STATUS_RECOVERY_REQUIRED',
        stale: true,
      } : null,
      errorCode: 'MOBILE_PRIVACY_STATUS_REAUTHENTICATION_REQUIRED',
    });
  }

  private activatePrivacyReceipt(
    receipt: DurableDeletionReceipt,
    credential: DurablePrivacyStatusCredential | null,
    requestState: MobilePrivacyStatusSession['requestState'] = 'READY',
    stale = false,
  ): void {
    this.clearPrivacyStatusCredentials();
    this.privacyStatusDurableBinding = Object.freeze({
      companyId: receipt.companyId,
      principalId: receipt.principalId,
      deletionRequestId: receipt.deletionRequest.deletionRequestId,
    });
    const nowWall = this.wallNow();
    const nowMonotonic = this.monotonicNow();
    const expiresAtWall = credential ? Date.parse(credential.expiresAt) : nowWall;
    if (credential && Number.isFinite(expiresAtWall) && expiresAtWall > nowWall) {
      const remaining = expiresAtWall - nowWall;
      this.privacyStatusToken = credential.privacyStatusToken;
      this.privacyStatusDeadline = {
        issuedAtWall: nowWall,
        expiresAtWall,
        issuedAtMonotonic: nowMonotonic,
        expiresAtMonotonic: nowMonotonic + remaining,
      };
    }
    const effectiveState = this.privacyStatusToken ? requestState : 'STATUS_RECOVERY_REQUIRED';
    this.publish({
      ...INITIAL_SNAPSHOT,
      phase: 'PRIVACY_STATUS_ONLY',
      online: this.snapshot.online,
      writeAuthority: 'FROZEN',
      privacyStatus: {
        access: 'PRIVACY_STATUS_ONLY',
        receiptSource: 'DURABLE',
        expiresAt: credential?.expiresAt ?? new Date(nowWall).toISOString(),
        requestState: effectiveState,
        deletionRequestStatus: receipt.deletionRequest.status,
        deletionRequestId: receipt.deletionRequest.deletionRequestId,
        requestedAt: receipt.deletionRequest.requestedAt,
        lastVerifiedAt: receipt.lastVerifiedAt,
        stale,
      },
      errorCode: effectiveState === 'STATUS_RECOVERY_REQUIRED'
        ? 'MOBILE_DELETION_STATUS_RECOVERY_REQUIRED'
        : null,
    });
    if (this.privacyStatusToken && this.privacyStatusDeadline) {
      this.schedulePrivacyStatusExpiry({
        deadline: this.privacyStatusDeadline,
        generation: this.runtimeGeneration,
        token: this.privacyStatusToken,
      });
    }
  }

  private publishDeletionIntentRecovery(): void {
    this.fenceWriteRuntime();
    this.publish({
      phase: 'PRIVACY_STATUS_ONLY',
      writeAuthority: 'FROZEN',
      privacyStatus: {
        access: 'PRIVACY_STATUS_ONLY',
        receiptSource: 'EPHEMERAL',
        expiresAt: new Date(this.wallNow()).toISOString(),
        requestState: 'STATUS_RECOVERY_REQUIRED',
        deletionRequestStatus: null,
        deletionRequestId: null,
        requestedAt: null,
        lastVerifiedAt: null,
        stale: true,
      },
      errorCode: 'MOBILE_DELETION_STATUS_RECOVERY_REQUIRED',
    });
  }

  private schedulePrivacyStatusExpiry(input: {
    deadline: NonNullable<ProductionMobileRuntime['privacyStatusDeadline']>;
    generation: number;
    token: string;
  }): void {
    if (this.privacyStatusExpiryTimer) clearTimeout(this.privacyStatusExpiryTimer);
    this.privacyStatusExpiryTimer = null;
    if (input.generation !== this.runtimeGeneration
      || this.snapshot.phase !== 'PRIVACY_STATUS_ONLY'
      || this.privacyStatusToken !== input.token) return;
    if (this.isPrivacyStatusExpired(input.deadline)) {
      this.expirePrivacyStatusSession();
      return;
    }
    const remaining = input.deadline.expiresAtMonotonic - this.monotonicNow();
    if (!Number.isFinite(remaining) || remaining <= 0) {
      this.expirePrivacyStatusSession();
      return;
    }
    const delay = Math.min(MAX_PRIVACY_STATUS_TIMER_MS, Math.max(1, remaining));
    const timer = setTimeout(() => {
      if (this.privacyStatusExpiryTimer === timer) this.privacyStatusExpiryTimer = null;
      if (input.generation !== this.runtimeGeneration
        || this.snapshot.phase !== 'PRIVACY_STATUS_ONLY'
        || this.privacyStatusToken !== input.token) return;
      if (this.isPrivacyStatusExpired(input.deadline)) {
        this.expirePrivacyStatusSession();
        return;
      }
      this.schedulePrivacyStatusExpiry(input);
    }, delay);
    if (typeof timer === 'object' && 'unref' in timer && typeof timer.unref === 'function') timer.unref();
    this.privacyStatusExpiryTimer = timer;
  }

  refreshPrivacyStatus(): Promise<void> {
    if (this.privacyStatusFlight) return this.privacyStatusFlight;
    const token = this.privacyStatusToken;
    const deadline = this.privacyStatusDeadline;
    const statusSession = this.snapshot.privacyStatus;
    const durableBinding = this.privacyStatusDurableBinding;
    if (this.snapshot.phase === 'PRIVACY_STATUS_ONLY'
      && statusSession?.requestState === 'STATUS_RECOVERY_REQUIRED'
      && !token && this.api && this.session && this.bootstrap) {
      return this.recoverDeletionStatusWithSession();
    }
    if (this.snapshot.phase !== 'PRIVACY_STATUS_ONLY' || !token || !deadline || !statusSession) {
      return Promise.reject(new Error('MOBILE_PRIVACY_STATUS_UNAVAILABLE'));
    }
    if (this.isPrivacyStatusExpired(deadline)) {
      this.expirePrivacyStatusSession();
      return Promise.resolve();
    }
    const generation = this.runtimeGeneration;
    const controller = new AbortController();
    this.privacyStatusAbortController = controller;
    this.publish({
      privacyStatus: {
        ...statusSession,
        receiptSource: durableBinding ? 'DURABLE' : 'EPHEMERAL',
        requestState: 'LOADING',
      },
      errorCode: null,
    });
    const operation = this.loadPrivacyStatus({
      controller,
      deadline,
      generation,
      statusSession,
      token,
      durableBinding,
    });
    let flight!: Promise<void>;
    flight = operation.finally(() => {
      if (this.privacyStatusFlight === flight) this.privacyStatusFlight = null;
      if (this.privacyStatusAbortController === controller) this.privacyStatusAbortController = null;
    });
    this.privacyStatusFlight = flight;
    return flight;
  }

  private recoverDeletionStatusWithSession(): Promise<void> {
    if (this.privacyStatusFlight) return this.privacyStatusFlight;
    const api = this.api;
    const session = this.session;
    const bootstrap = this.bootstrap;
    const vault = this.vault;
    if (!api || !session || !bootstrap) {
      return Promise.reject(new Error('MOBILE_DELETION_STATUS_RECOVERY_REQUIRED'));
    }
    const generation = this.runtimeGeneration;
    const scope = {
      companyId: bootstrap.principal.companyId,
      principalId: bootstrap.principal.principalId,
    };
    const isCurrent = () => generation === this.runtimeGeneration
      && this.api === api && this.session === session && this.bootstrap === bootstrap && this.vault === vault;
    const operation = (async () => {
      const durable = await this.deletionReceiptStore.loadForScope(scope);
      if (!isCurrent()) return;
      if (durable.state !== 'READY') throw new Error('MOBILE_DELETION_AUTHORITY_UNAVAILABLE');
      try {
        const response = await api.recoverCurrentDeletionRequest();
        if (!isCurrent()) return;
        if (!response.deletionRequest) {
          this.publishDeletionIntentRecovery();
          return;
        }
        const receipt = durable.authority.kind === 'INTENT'
          ? await this.deletionReceiptStore.recoverIntent(durable.authority, response.deletionRequest)
          : await this.deletionReceiptStore.commitStatus(scope, response.deletionRequest);
        if (!isCurrent()) return;
        if (receipt.closureState === 'PENDING' && vault) {
          const marker = await this.deletionReceiptStore.armLocalClosure(
            receipt,
            this.randomId(),
          );
          if (!isCurrent()) return;
          this.beginLogoutFence(marker);
          await this.executeLogout(async () => Object.freeze({ deletionAccepted: true }));
          return;
        }
        const refreshed = await this.deletionReceiptStore.loadForScope(scope);
        if (!isCurrent()) return;
        if (refreshed.state !== 'READY' || refreshed.authority.kind !== 'RECEIPT') {
          throw new Error('MOBILE_DELETION_AUTHORITY_UNAVAILABLE');
        }
        this.activatePrivacyReceipt(refreshed.authority, refreshed.credential);
      } catch (error) {
        if (!isCurrent()) return;
        const current = durable.authority.kind === 'RECEIPT' ? durable.authority : null;
        if (current) {
          this.activatePrivacyReceipt(current, durable.credential, 'RETRYABLE_ERROR', true);
        } else {
          this.publishDeletionIntentRecovery();
        }
        throw error;
      }
    })();
    let flight!: Promise<void>;
    flight = operation.finally(() => {
      if (this.privacyStatusFlight === flight) this.privacyStatusFlight = null;
    });
    this.privacyStatusFlight = flight;
    return flight;
  }

  private async loadPrivacyStatus(input: {
    controller: AbortController;
    deadline: NonNullable<ProductionMobileRuntime['privacyStatusDeadline']>;
    generation: number;
    statusSession: MobilePrivacyStatusSession;
    token: string;
    durableBinding: ProductionMobileRuntime['privacyStatusDurableBinding'];
  }): Promise<void> {
    const isCurrent = () => input.generation === this.runtimeGeneration
      && this.snapshot.phase === 'PRIVACY_STATUS_ONLY'
      && this.privacyStatusToken === input.token
      && this.privacyStatusDurableBinding === input.durableBinding;
    try {
      const gateway = this.dependencies.privacyStatusGateway;
      if (!gateway) throw new MobileTransportError();
      const response = await gateway.currentDeletionRequest(input.token, input.controller.signal);
      if (!isCurrent()) return;
      if (this.isPrivacyStatusExpired(input.deadline)) {
        this.expirePrivacyStatusSession();
        return;
      }
      if (!input.durableBinding) {
        this.publish({
          privacyStatus: {
            ...input.statusSession,
            receiptSource: 'EPHEMERAL',
            requestState: 'READY',
            deletionRequestStatus: response.deletionRequest?.status ?? null,
            deletionRequestId: response.deletionRequest?.deletionRequestId ?? null,
            requestedAt: response.deletionRequest?.requestedAt ?? null,
            lastVerifiedAt: response.deletionRequest ? new Date(this.wallNow()).toISOString() : null,
            stale: false,
          },
          errorCode: null,
        });
        return;
      }
      const scope = {
        companyId: input.durableBinding.companyId,
        principalId: input.durableBinding.principalId,
      };
      const durable = await this.deletionReceiptStore.loadForScope(scope);
      if (!isCurrent()) return;
      if (durable.state !== 'READY' || durable.authority.kind !== 'RECEIPT'
        || durable.authority.deletionRequest.deletionRequestId
          !== input.durableBinding.deletionRequestId) {
        this.clearPrivacyStatusCredentials();
        this.publish({
          privacyStatus: {
            access: 'PRIVACY_STATUS_ONLY',
            receiptSource: 'EPHEMERAL',
            expiresAt: new Date(this.wallNow()).toISOString(),
            requestState: 'STATUS_RECOVERY_REQUIRED',
            deletionRequestStatus: null,
            deletionRequestId: null,
            requestedAt: null,
            lastVerifiedAt: null,
            stale: true,
          },
          errorCode: 'MOBILE_DELETION_STATUS_RECOVERY_REQUIRED',
        });
        return;
      }
      if (response.deletionRequest?.deletionRequestId
        !== input.durableBinding.deletionRequestId) {
        this.publish({
          privacyStatus: {
            ...input.statusSession,
            receiptSource: 'DURABLE',
            requestState: 'STATUS_RECOVERY_REQUIRED',
            stale: true,
          },
          errorCode: 'MOBILE_DELETION_STATUS_RECOVERY_REQUIRED',
        });
        return;
      }
      const receipt = await this.deletionReceiptStore.commitStatus(scope, response.deletionRequest);
      if (!isCurrent()) return;
      if (!durable.credential) {
        const remainingSeconds = Math.max(1, Math.ceil(
          (input.deadline.expiresAtMonotonic - this.monotonicNow()) / 1_000,
        ));
        await this.deletionReceiptStore.persistCredential(receipt, {
          privacyStatusToken: input.token,
          expiresInSeconds: remainingSeconds,
        });
      }
      if (!isCurrent()) return;
      this.publish({
        privacyStatus: {
          ...input.statusSession,
          receiptSource: 'DURABLE',
          requestState: 'READY',
          deletionRequestStatus: receipt.deletionRequest.status,
          deletionRequestId: receipt.deletionRequest.deletionRequestId,
          requestedAt: receipt.deletionRequest.requestedAt,
          lastVerifiedAt: receipt.lastVerifiedAt,
          stale: false,
        },
        errorCode: null,
      });
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof MobileApiError && (error.status === 401 || error.status === 403)) {
        if (!input.durableBinding) {
          this.expirePrivacyStatusSession();
          return;
        }
        const scope = {
          companyId: input.durableBinding.companyId,
          principalId: input.durableBinding.principalId,
        };
        const durable = await this.deletionReceiptStore.loadForScope(scope)
          .catch(() => ({ state: 'QUARANTINED' as const }));
        if (!isCurrent()) return;
        if (durable.state !== 'READY' || durable.authority.kind !== 'RECEIPT'
          || durable.authority.deletionRequest.deletionRequestId
            !== input.durableBinding.deletionRequestId) {
          await this.deletionReceiptStore.clearCredential(scope).catch(() => undefined);
          if (!isCurrent()) return;
          this.clearPrivacyStatusCredentials();
          this.publish({
            privacyStatus: {
              access: 'PRIVACY_STATUS_ONLY',
              receiptSource: 'EPHEMERAL',
              expiresAt: new Date(this.wallNow()).toISOString(),
              requestState: 'STATUS_RECOVERY_REQUIRED',
              deletionRequestStatus: null,
              deletionRequestId: null,
              requestedAt: null,
              lastVerifiedAt: null,
              stale: true,
            },
            errorCode: 'MOBILE_PRIVACY_STATUS_REAUTHENTICATION_REQUIRED',
          });
          return;
        }
        await this.deletionReceiptStore.clearCredential(scope).catch(() => undefined);
        if (!isCurrent()) return;
        this.clearPrivacyStatusCredentials();
        this.publish({
          privacyStatus: {
            ...input.statusSession,
            receiptSource: 'DURABLE',
            requestState: 'STATUS_RECOVERY_REQUIRED',
            deletionRequestStatus: durable.authority.deletionRequest.status,
            deletionRequestId: durable.authority.deletionRequest.deletionRequestId,
            requestedAt: durable.authority.deletionRequest.requestedAt,
            lastVerifiedAt: durable.authority.lastVerifiedAt,
            stale: true,
          },
          errorCode: 'MOBILE_PRIVACY_STATUS_REAUTHENTICATION_REQUIRED',
        });
        return;
      }
      this.publish({
        privacyStatus: {
          ...input.statusSession,
          receiptSource: input.durableBinding ? 'DURABLE' : 'EPHEMERAL',
          requestState: 'RETRYABLE_ERROR',
          stale: true,
        },
        errorCode: 'MOBILE_PRIVACY_STATUS_RETRY_REQUIRED',
      });
    }
  }

  private async persistOfflineDeny(
    reason: OfflineDenyReason,
    knownLocator?: ActiveVaultSlot | null,
  ): Promise<ActiveVaultSlot> {
    this.offlineDenyLatched = true;
    this.passwordSessionMayClearOfflineDeny = false;
    let locator = knownLocator;
    try {
      if (locator === undefined) locator = await loadActiveVaultSlot(this.secrets);
      if (!locator && this.vault) {
        locator = {
          version: 2,
          slot: this.vault.vaultId,
          slots: [this.vault.vaultId],
          offlineDeny: null,
        };
      }
      const result = await denyOfflineVaultAccess(this.secrets, locator ?? null, reason, this.randomId());
      return result;
    } catch (cause) {
      // If the authenticated SecureStore write cannot be confirmed, removing
      // the locator alias is the remaining durable fail-closed operation. The
      // encrypted vault file itself is deliberately retained.
      try { await clearActiveVaultSlot(this.secrets); } catch { /* In-memory latch remains authoritative. */ }
      throw new Error('MOBILE_OFFLINE_DENY_COMMIT_FAILED', { cause });
    }
  }

  private boundedLogoutOperation<T>(attempt: Promise<T>): Promise<BoundedLogoutOperation<T>> {
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const deadline = new Promise<BoundedLogoutOperation<T>>((resolve) => {
      timeout = setTimeout(() => resolve({ settled: false }), this.logoutQuiescenceTimeoutMs);
    });
    return Promise.race([
      attempt.then((value): BoundedLogoutOperation<T> => ({ settled: true, value })),
      deadline,
    ]).finally(() => {
      if (timeout) clearTimeout(timeout);
    });
  }

  private async boundedLogoutBarrier(attempt: Promise<boolean>): Promise<boolean> {
    const outcome = await this.boundedLogoutOperation(attempt);
    return outcome.settled ? outcome.value : false;
  }

  private async ensureLogoutDurableFence(
    vaultAtIntent: PrincipalVaultSession | null = null,
  ): Promise<boolean> {
    this.offlineDenyLatched = true;
    this.passwordSessionMayClearOfflineDeny = false;
    const fallbackLocator: ActiveVaultSlot | null = vaultAtIntent ? {
      version: 2,
      slot: vaultAtIntent.vaultId,
      slots: [vaultAtIntent.vaultId],
      offlineDeny: null,
    } : null;

    if (!this.logoutOfflineDenyCommitted && !this.logoutOfflineDenyAttempt) {
      const operation = (async () => {
        let locator = fallbackLocator;
        try { locator = await loadActiveVaultSlot(this.secrets) ?? fallbackLocator; } catch { /* Use the captured vault fallback. */ }
        try {
          await this.persistOfflineDeny('AUTHORITY_PERSISTENCE_FAILED', locator);
          this.logoutOfflineDenyCommitted = true;
          return true;
        } catch {
          try {
            if (await loadActiveVaultSlot(this.secrets) === null) {
              this.logoutOfflineDenyCommitted = true;
              return true;
            }
          } catch { /* The locator fallback could not be confirmed. */ }
          return false;
        }
      })();
      let tracked!: Promise<boolean>;
      tracked = operation.finally(() => {
        if (this.logoutOfflineDenyAttempt === tracked) this.logoutOfflineDenyAttempt = null;
      });
      this.logoutOfflineDenyAttempt = tracked;
    }
    if (!this.logoutRefreshSecretRemoved && !this.logoutRefreshSecretAttempt) {
      const operation = (async () => {
        try {
          await this.removeRefreshCredentialThroughFence(
            this.logoutCredentialFence ?? this.credentialPublicationCoordinator.fence(),
          );
          this.logoutRefreshSecretRemoved = true;
          return true;
        } catch {
          return false;
        }
      })();
      let tracked!: Promise<boolean>;
      tracked = operation.finally(() => {
        if (this.logoutRefreshSecretAttempt === tracked) this.logoutRefreshSecretAttempt = null;
      });
      this.logoutRefreshSecretAttempt = tracked;
    }

    await Promise.all([
      this.logoutOfflineDenyCommitted
        ? Promise.resolve(true)
        : this.boundedLogoutBarrier(this.logoutOfflineDenyAttempt ?? Promise.resolve(false)),
      this.logoutRefreshSecretRemoved
        ? Promise.resolve(true)
        : this.boundedLogoutBarrier(this.logoutRefreshSecretAttempt ?? Promise.resolve(false)),
    ]);
    return this.logoutOfflineDenyCommitted && this.logoutRefreshSecretRemoved;
  }

  private async ensureLogoutIntentFence(): Promise<boolean> {
    const generation = this.runtimeGeneration;
    if (this.logoutIntentReceipt && this.logoutIntentGeneration === generation && this.logoutFenced) {
      return true;
    }
    if (!this.logoutIntentAttempt) {
      const operation = this.dependencies.logoutIntentFence.begin().then((receipt) => {
        if (generation !== this.runtimeGeneration || !this.logoutFenced) return false;
        this.logoutIntentReceipt = receipt;
        this.logoutIntentGeneration = generation;
        this.logoutIntentClearedState = null;
        return true;
      }).catch(() => false);
      let tracked!: Promise<boolean>;
      tracked = operation.finally(() => {
        if (this.logoutIntentAttempt === tracked) this.logoutIntentAttempt = null;
      });
      this.logoutIntentAttempt = tracked;
    }
    await this.boundedLogoutBarrier(this.logoutIntentAttempt);
    return Boolean(this.logoutIntentReceipt
      && this.logoutIntentGeneration === generation
      && generation === this.runtimeGeneration
      && this.logoutFenced);
  }

  private async readLogoutIntentFence(): Promise<LogoutIntentReadOutcome> {
    if (!this.logoutIntentReadAttempt) {
      const operation = Promise.resolve().then(() => this.dependencies.logoutIntentFence.read()).then(
        (receipt): LogoutIntentReadOutcome => ({ status: 'READ', receipt }),
        (): LogoutIntentReadOutcome => ({ status: 'FAILED' }),
      );
      let tracked!: Promise<LogoutIntentReadOutcome>;
      tracked = operation.finally(() => {
        if (this.logoutIntentReadAttempt === tracked) this.logoutIntentReadAttempt = null;
      });
      this.logoutIntentReadAttempt = tracked;
    }
    const outcome = await this.boundedLogoutOperation(this.logoutIntentReadAttempt);
    return outcome.settled ? outcome.value : { status: 'FAILED' };
  }

  private enterColdStartLogoutRecovery(
    receipt: LogoutIntentReceipt | null,
    deletionClosureMarker: DurableDeletionClosureMarker | null = null,
    deletionClosureRecoveryBlocked = false,
    resolveDeletionClosureOnRetry = false,
  ): void {
    this.logoutFenced = true;
    const generation = ++this.runtimeGeneration;
    this.passwordAuthentication = null;
    this.biometricVault?.clearBinding();
    this.logoutIntentReceipt = receipt;
    this.logoutIntentGeneration = receipt ? generation : null;
    this.logoutIntentClearAttempt = null;
    this.logoutIntentClearedState = null;
    this.deletionClosureMarker = deletionClosureMarker;
    this.deletionClosureRecoveryBlocked = deletionClosureRecoveryBlocked;
    this.coldStartLogoutNeedsDeletionResolution = resolveDeletionClosureOnRetry;
    this.logoutOfflineDenyCommitted = false;
    this.logoutRefreshSecretRemoved = false;
    this.offlineDenyLatched = true;
    this.passwordSessionMayClearOfflineDeny = false;
    this.pendingDurableLogoutContinuation = deletionClosureMarker && !deletionClosureRecoveryBlocked
      ? () => this.executeLogout(async () => Object.freeze({ deletionAccepted: true }))
      : () => this.finishLocalLogout();
    this.publish({
      ...INITIAL_SNAPSHOT,
      phase: 'LOGOUT_RECOVERY_REQUIRED',
      online: this.snapshot.online,
      writeAuthority: 'FROZEN',
      logout: logoutPresentation('LOCAL_RECOVERY_REQUIRED', ['SESSION_SECRET'], null),
      errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
    });
  }

  private async clearLogoutIntentFence(): Promise<boolean> {
    const receipt = this.logoutIntentReceipt;
    const generation = this.logoutIntentGeneration;
    if (!receipt || generation === null || generation !== this.runtimeGeneration || !this.logoutFenced) {
      return false;
    }
    let attempt = this.logoutIntentClearAttempt;
    if (attempt && (attempt.generation !== generation || attempt.nonce !== receipt.nonce)) return false;
    if (!attempt) {
      attempt = {
        generation,
        nonce: receipt.nonce,
        flight: Promise.resolve()
          .then(() => this.dependencies.logoutIntentFence.clear(receipt))
          .then(() => true, () => false),
      };
      this.logoutIntentClearAttempt = attempt;
    }
    const outcome = await this.boundedLogoutOperation(attempt.flight);
    if (!outcome.settled) return false;
    if (!outcome.value) {
      if (this.logoutIntentClearAttempt === attempt) this.logoutIntentClearAttempt = null;
      return false;
    }
    if (generation !== this.runtimeGeneration || !this.logoutFenced) return false;
    if (this.logoutIntentClearAttempt === attempt) this.logoutIntentClearAttempt = null;
    this.logoutIntentClearedState = Object.freeze({ generation, nonce: receipt.nonce });
    this.logoutIntentReceipt = null;
    this.logoutIntentGeneration = null;
    return true;
  }

  private async publishLogoutRecovery(
    patch: Partial<MobileRuntimeSnapshot>,
    vaultAtIntent: PrincipalVaultSession | null = null,
  ): Promise<boolean> {
    if (!await this.ensureLogoutDurableFence(vaultAtIntent)) {
      this.publishLogoutDurableFenceRecovery();
      return false;
    }
    this.publish(patch);
    return true;
  }

  private publishLogoutDurableFenceRecovery(): void {
    this.publish({
      ...INITIAL_SNAPSHOT,
      phase: 'SIGNING_OUT',
      online: this.snapshot.online,
      writeAuthority: 'FROZEN',
      logout: logoutPresentation('LOCAL_RECOVERY_REQUIRED', ['SESSION_SECRET'], false),
      errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
    });
  }

  private enterTerminalRefreshState(
    knownLocator?: ActiveVaultSlot | null,
    reason: 'EXPLICIT_AUTH_REJECTION' | 'TERMINAL_REFRESH' = 'TERMINAL_REFRESH',
    leaseState: MobileDeviceLeaseState = 'NO_LEASE',
    callerFlight?: Promise<unknown>,
  ): Promise<void> {
    this.refreshTerminalLatched = true;
    this.offlineDenyLatched = true;
    this.passwordSessionMayClearOfflineDeny = false;
    this.passwordAuthentication = null;
    this.authorityRefreshRequired = null;
    this.authorityRefreshAttempt = null;
    this.biometricVault?.clearBinding();
    if (this.terminalRefreshFlight) return this.terminalRefreshFlight;
    const originatingOnlineFlight = callerFlight && callerFlight === this.onlineFlight
      ? callerFlight
      : null;
    const concurrentOnlineFlight = this.onlineFlight;
    this.terminalRefreshOriginFlight = originatingOnlineFlight;
    this.terminalRefreshConcurrentOnlineFlight = concurrentOnlineFlight;

    this.fenceWriteRuntime();
    const credentialFence = this.credentialPublicationCoordinator.fence();
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const session = this.session;
    const queryScopeCleaner = this.queryScopeCleaner;
    if (vault) this.pendingVaultLock = vault;
    this.pendingQueryScopeCleanup = queryScopeCleaner;
    this.vault = null;
    this.queryScopeCleaner = () => undefined;
    this.unbindAuthoritySession();
    this.api = null;
    this.privacyStatusToken = null;
    const pendingUnlock = this.unlockFlight?.promise ?? null;
    let flight!: Promise<void>;
    flight = (async () => {
      let markerCommitted = false;
      let refreshRemoved = false;
      try {
        if (knownLocator?.offlineDeny) {
          markerCommitted = true;
        } else {
          await this.persistOfflineDeny(reason, knownLocator);
        }
        markerCommitted = true;
      } catch { /* The refresh removal is the independent durable fallback. */ }
      try {
        await this.removeRefreshCredentialThroughFence(credentialFence);
        refreshRemoved = true;
      } catch { /* The confirmed locator marker remains authoritative when available. */ }
      if (vault && bootstrap) {
        try {
          await quarantineBootstrapCache(
            vault.database,
            bootstrap.principal.companyId,
            bootstrap.principal.principalId,
            'TERMINAL_REFRESH',
          );
        } catch { /* Durable SecureStore fencing still prevents the next unlock. */ }
      }
      try {
        await queryScopeCleaner();
        if (this.pendingQueryScopeCleanup === queryScopeCleaner) this.pendingQueryScopeCleanup = null;
      } catch { /* The next sign-in retries the exact captured cleaner. */ }
      const quiesced = await this.quiesceLogoutFlights(
        originatingOnlineFlight
          ? [flight, originatingOnlineFlight]
          : [flight],
      );
      // A pending unlock may have captured no vault yet. Its opener still
      // owns a future native handle, so the terminal promise must observe the
      // exact unlock flight before it can publish its terminal state. The
      // bounded quiescence timeout remains useful for unrelated work, but it
      // must not let a delayed openVault handle outlive this terminal fence.
      if (!quiesced && !vault && pendingUnlock) {
        const unlockResult = await Promise.allSettled([pendingUnlock]);
        const lateVault = unlockResult[0]?.status === 'fulfilled'
          ? unlockResult[0].value
          : null;
        if (lateVault && lateVault !== this.vault) {
          try { await this.closeVaultSession(lateVault); } catch { this.pendingVaultLock = lateVault; }
        }
      }
      if (vault) {
        if (!quiesced) {
          this.pendingVaultLock = vault;
        } else {
          try {
            await this.closeVaultSession(vault);
            if (this.pendingVaultLock === vault) this.pendingVaultLock = null;
          } catch { /* The next sign-in retries the exact captured vault lock. */ }
        }
      }
      if (session === this.session) {
        if (session && typeof session.requireSignIn === 'function') session.requireSignIn();
        this.session = null;
      }
      this.bootstrap = null;
      this.authorityBootstrapRefreshRequired = false;
      this.loginInstallationId = null;
      this.loginDeviceId = null;
      this.publish({
        ...INITIAL_SNAPSHOT,
        phase: 'REAUTHENTICATION_REQUIRED',
        online: this.snapshot.online,
        writeAuthority: 'FROZEN',
        leaseState,
        leaseExpiresAt: null,
        errorCode: markerCommitted || refreshRemoved
          ? 'REAUTHENTICATION_REQUIRED'
          : 'MOBILE_REFRESH_FENCE_PERSISTENCE_FAILED',
      });
    })().finally(() => {
      if (this.terminalRefreshFlight === flight) this.terminalRefreshFlight = null;
      if (this.terminalRefreshOriginFlight === originatingOnlineFlight) this.terminalRefreshOriginFlight = null;
      if (this.terminalRefreshConcurrentOnlineFlight === concurrentOnlineFlight) {
        this.terminalRefreshConcurrentOnlineFlight = null;
      }
      this.authorityFlights.delete(flight);
    });
    this.terminalRefreshFlight = flight;
    this.authorityFlights.add(flight);
    return flight;
  }

  private async retryPendingVaultClosure(
    exclusion?: Promise<unknown> | readonly Promise<unknown>[],
  ): Promise<void> {
    const pendingVault = this.pendingVaultLock;
    const pendingQueryCleanup = this.pendingQueryScopeCleanup;
    if (!pendingVault && !pendingQueryCleanup) return;
    if (!await this.quiesceLogoutFlights(exclusion)) throw new Error('MOBILE_VAULT_CLOSURE_QUIESCENCE_TIMEOUT');
    let cleanupFailure: unknown = null;
    if (pendingQueryCleanup) {
      try {
        await pendingQueryCleanup();
        if (this.pendingQueryScopeCleanup === pendingQueryCleanup) this.pendingQueryScopeCleanup = null;
      } catch (cause) {
        cleanupFailure = cause;
      }
    }
    if (pendingVault) {
      try {
        await this.closeVaultSession(pendingVault);
        if (this.pendingVaultLock === pendingVault) this.pendingVaultLock = null;
      } catch (cause) {
        cleanupFailure ??= cause;
      }
    }
    if (cleanupFailure) throw new Error('MOBILE_LOCAL_CLOSURE_RETRY_FAILED', { cause: cleanupFailure });
  }

  private unbindAuthoritySession(): void {
    this.unsubscribeAuthority?.();
    this.unsubscribeAuthority = null;
  }

  private bindAuthoritySession(session: MemoryAccessSession): void {
    this.unbindAuthoritySession();
    this.unsubscribeAuthority = session.subscribeAuthority(() => {
      if (session !== this.session) return;
      const accountAccess = session.currentAccountAccess();
      const revision = session.currentAccountAccessRevision();
      if (!accountAccess || !revision) {
        // This subscription has no proof of which caller caused the terminal
        // transition. Never exclude a merely concurrent online flight; only
        // its own catch path may pass that exact promise as self-origin.
        void this.enterTerminalRefreshState(
          undefined,
          'TERMINAL_REFRESH',
          'NO_LEASE',
        );
        return;
      }
      const generation = this.fenceWriteRuntime();
      if (!this.sessionAuthorityMatchesBootstrap(session)) this.authorityBootstrapRefreshRequired = true;
      const vault = this.vault;
      const flight = this.reconcileSessionAuthority(session, generation, accountAccess, revision)
        .catch((error) => {
          if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
          this.publish({
            phase: 'STALE_AUTHORIZATION',
            writeAuthority: 'FROZEN',
            errorCode: errorCode(error),
          });
        })
        .finally(() => {
          this.authorityFlights.delete(flight);
        });
      this.authorityFlights.add(flight);
    });
  }

  private async reconcileSessionAuthority(
    session: MemoryAccessSession,
    generation: number,
    accountAccess: Exclude<ReturnType<MemoryAccessSession['currentAccountAccess']>, null>,
    accountAccessRevision: string,
  ): Promise<void> {
    const vault = this.vault;
    const currentBootstrap = this.bootstrap;
    if (vault && currentBootstrap) {
      try {
        await persistAuthorization({
          database: vault.database,
          principal: currentBootstrap.principal,
          accountAccess,
          accountAccessRevision,
          leases: [],
          receivedMonotonicMs: this.monotonicNow(),
        });
      } catch (cause) {
        await this.persistOfflineDeny('AUTHORITY_PERSISTENCE_FAILED');
        throw new Error('MOBILE_AUTHORITY_PERSISTENCE_FAILED', { cause });
      }
      if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
    }
    const api = this.api;
    if (!api) throw new Error('SIGN_IN_REQUIRED');
    const me = await api.me();
    if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
    const bootstrap = await api.bootstrap();
    if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
    assertMeBootstrapCoherent(me, bootstrap);
    assertSessionAuthorityCoherent(session, me, bootstrap);
    if (vault) {
      try {
        await persistBootstrapCache({
          database: vault.database,
          bootstrap,
          receivedMonotonicMs: this.monotonicNow(),
        });
      } catch (cause) {
        await this.persistOfflineDeny('AUTHORITY_PERSISTENCE_FAILED');
        throw new Error('MOBILE_AUTHORITY_PERSISTENCE_FAILED', { cause });
      }
      if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
    }
    this.bootstrap = bootstrap;
    this.authorityBootstrapRefreshRequired = false;
    this.loginDeviceId = bootstrap.leases[0]?.lease.deviceId ?? this.loginDeviceId;
    this.publishIdentity(bootstrap);
    if (!vault) {
      this.publish({
        accountAccess: bootstrap.accountAccess,
        accountAccessRevision: bootstrap.accountAccessRevision,
        writeAuthority: bootstrap.accountAccess.mode === 'FULL' ? 'UNKNOWN' : 'FROZEN',
        errorCode: null,
      });
      return;
    }
    if (!await this.resolveActiveFacility(generation)) return;
    if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
    await this.configureUnlockedRuntime(generation);
    if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
    await this.hydrateWork(this.snapshot.online);
  }

  private async clearRuntimeForNonSessionOutcome(reason: 'ACCOUNT_RESTRICTED' | 'PRIVACY_ONLY'): Promise<number> {
    const generation = this.fenceWriteRuntime();
    const credentialFence = this.credentialPublicationCoordinator.fence();
    this.authorityRefreshRequired = null;
    this.authorityRefreshAttempt = null;
    this.passwordAuthentication = null;
    this.biometricVault?.clearBinding();
    this.unbindAuthoritySession();
    this.privacyStatusToken = null;
    const previousSession = this.session;
    const previousVault = this.vault;
    const previousQueryScopeCleaner = this.queryScopeCleaner;
    this.pendingQueryScopeCleanup = previousQueryScopeCleaner;
    if (previousVault) this.pendingVaultLock = previousVault;
    let markerError: unknown = null;
    try { await this.persistOfflineDeny(reason); } catch (error) { markerError = error; }
    const quiesced = await this.quiesceLogoutFlights();
    this.session = null;
    this.api = null;
    this.vault = null;
    this.bootstrap = null;
    this.authorityBootstrapRefreshRequired = false;
    this.loginInstallationId = null;
    this.loginDeviceId = null;
    const cleanup = await Promise.allSettled([
      previousSession?.logout() ?? Promise.resolve(),
      quiesced ? Promise.resolve().then(previousQueryScopeCleaner) : Promise.resolve(),
      quiesced ? previousVault?.lock() ?? Promise.resolve() : Promise.resolve(),
      previousSession
        ? Promise.resolve()
        : this.removeRefreshCredentialThroughFence(credentialFence),
    ]);
    if (quiesced && cleanup[1]?.status === 'fulfilled'
      && this.pendingQueryScopeCleanup === previousQueryScopeCleaner) {
      this.pendingQueryScopeCleanup = null;
    }
    if (previousVault && (!quiesced || cleanup[2]?.status === 'rejected')) this.pendingVaultLock = previousVault;
    if (previousVault && quiesced && cleanup[2]?.status === 'fulfilled'
      && this.pendingVaultLock === previousVault) {
      this.pendingVaultLock = null;
    }
    if (markerError || !quiesced || cleanup.some((result) => result.status === 'rejected')) {
      throw new Error('MOBILE_IDENTITY_CLEANUP_FAILED');
    }
    return generation;
  }

  start(): Promise<void> {
    if (this.refreshTerminalLatched) return this.terminalRefreshFlight ?? Promise.resolve();
    if (this.startFlight) return this.startFlight;
    const flight = this.executeStart().finally(() => {
      if (this.startFlight === flight) this.startFlight = null;
    });
    this.startFlight = flight;
    return flight;
  }

  private ensureEvidencePlaintextCleanup(forceFresh = false): Promise<void> {
    if (forceFresh) this.evidencePlaintextCleanupConfirmed = false;
    if (this.evidencePlaintextCleanupConfirmed) return Promise.resolve();
    if (this.evidencePlaintextCleanupFlight) return this.evidencePlaintextCleanupFlight;
    let tracked!: Promise<void>;
    tracked = Promise.resolve()
      .then(() => this.dependencies.sweepEvidencePlaintext?.())
      .then(() => { this.evidencePlaintextCleanupConfirmed = true; })
      .catch(() => { throw new Error('EVIDENCE_PLAINTEXT_CLEANUP_FAILED'); })
      .finally(() => {
        if (this.evidencePlaintextCleanupFlight === tracked) this.evidencePlaintextCleanupFlight = null;
      });
    this.evidencePlaintextCleanupFlight = tracked;
    return tracked;
  }

  private async executeStart(): Promise<void> {
    if (this.refreshTerminalLatched) {
      await this.terminalRefreshFlight;
      return;
    }
    const startGeneration = this.runtimeGeneration;
    const isStartCurrent = () => startGeneration === this.runtimeGeneration && !this.logoutFenced;
    if (!isStartCurrent()) return;
    const pendingLogout = await this.readLogoutIntentFence();
    if (!isStartCurrent()) return;
    let plaintextCleanupFailed = false;
    try {
      await this.ensureEvidencePlaintextCleanup();
    } catch {
      plaintextCleanupFailed = true;
    }
    if (!isStartCurrent()) return;
    if (pendingLogout.status === 'FAILED') {
      // An unreadable, corrupt, or timed-out native fence is ambiguous. Do not
      // inspect SecureStore until retry owns a canonical durable intent.
      this.enterColdStartLogoutRecovery(null);
      if (plaintextCleanupFailed) this.publish({ errorCode: 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED' });
      return;
    }
    if (pendingLogout.receipt) {
      // Native logout authority must remain the first and only startup read.
      // Exact deletion closure resolution is deferred until explicit recovery
      // has re-established the durable SecureStore barriers.
      this.enterColdStartLogoutRecovery(pendingLogout.receipt, null, false, true);
      if (plaintextCleanupFailed) this.publish({ errorCode: 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED' });
      return;
    }
    if (plaintextCleanupFailed) {
      this.publish({ phase: 'SIGNED_OUT', writeAuthority: 'FROZEN', errorCode: 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED' });
      return;
    }
    if (!isStartCurrent()) return;
    let deletionLocator: Awaited<ReturnType<typeof loadActiveVaultSlot>> = null;
    let refreshSecretExistsForDeletionScope = false;
    try {
      deletionLocator = await loadActiveVaultSlot(this.secrets);
      if (!isStartCurrent()) return;
      refreshSecretExistsForDeletionScope = await this.trackCredentialPublication(
        () => this.credentialSecretStore.get(ACTIVE_REFRESH_TOKEN_KEY, 'REFRESH_TOKEN'),
      ) !== null;
    } catch {
      // The ordinary session path below owns corrupt locator/credential handling.
    }
    if (!isStartCurrent()) return;
    const deletionVaultSlots = deletionLocator?.slot
      ? [deletionLocator.slot]
      : !refreshSecretExistsForDeletionScope ? deletionLocator?.slots ?? [] : [];
    const deletionAuthority = deletionVaultSlots.length > 0
      ? await this.deletionReceiptStore.loadForVaultSlots(deletionVaultSlots)
      : !refreshSecretExistsForDeletionScope
        ? await this.deletionReceiptStore.load()
        : Object.freeze({ state: 'NONE' as const });
    if (!isStartCurrent()) return;
    if (deletionAuthority.state === 'QUARANTINED') {
      try {
        await this.removeRefreshCredentialIfCurrent(isStartCurrent);
      } catch { /* Quarantine remains fail closed. */ }
      if (!isStartCurrent()) return;
      this.publishDeletionIntentRecovery();
      this.publish({ errorCode: 'MOBILE_DELETION_AUTHORITY_QUARANTINED' });
      return;
    }
    if (deletionAuthority.state === 'READY' && deletionAuthority.authority.kind === 'RECEIPT') {
      if (deletionAuthority.authority.closureState === 'COMPLETE') {
        try {
          await this.removeRefreshCredentialIfCurrent(isStartCurrent);
        } catch { /* Receipt still denies normal session. */ }
        if (!isStartCurrent()) return;
        this.activatePrivacyReceipt(deletionAuthority.authority, deletionAuthority.credential);
        return;
      }
      try {
        const locator = await loadActiveVaultSlot(this.secrets);
        if (!isStartCurrent()) return;
        if (!locator?.slot || locator.offlineDeny) throw new Error('MOBILE_DELETION_VAULT_RECOVERY_REQUIRED');
        const recoveredVault = await this.dependencies.openVault({
          slot: locator.slot,
          expectedScope: {
            companyId: deletionAuthority.authority.companyId,
            principalId: deletionAuthority.authority.principalId,
          },
          secretStore: this.secrets,
          vaultOpeningAuthority: this.vaultOpeningAuthority,
        });
        if (!isStartCurrent()) {
          await recoveredVault.lock().catch(() => undefined);
          return;
        }
        if (recoveredVault.scope.companyId !== deletionAuthority.authority.companyId
          || recoveredVault.scope.principalId !== deletionAuthority.authority.principalId) {
          await recoveredVault.lock().catch(() => undefined);
          throw new Error('MOBILE_DELETION_VAULT_SCOPE_MISMATCH');
        }
        this.vault = recoveredVault;
      } catch {
        try {
          await this.removeRefreshCredentialIfCurrent(isStartCurrent);
        } catch { /* Receipt remains fail closed. */ }
        if (!isStartCurrent()) return;
        this.activatePrivacyReceipt(deletionAuthority.authority, null, 'STATUS_RECOVERY_REQUIRED', true);
        this.publish({ errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE' });
        return;
      }
      const marker = await this.deletionReceiptStore.armLocalClosure(
        deletionAuthority.authority,
        this.randomId(),
      );
      if (!isStartCurrent()) return;
      this.beginLogoutFence(marker);
      await this.executeLogout(async () => Object.freeze({ deletionAccepted: true }));
      return;
    }
    if (deletionAuthority.state === 'READY' && deletionAuthority.authority.kind === 'INTENT') {
      try {
        await this.removeRefreshCredentialIfCurrent(isStartCurrent);
      } catch { /* Intent still blocks blind POST replay. */ }
      if (!isStartCurrent()) return;
      this.publishDeletionIntentRecovery();
      return;
    }
    if (!this.dependencies.authGateway) {
      this.publish({ phase: 'SIGNED_OUT', errorCode: 'MOBILE_API_ORIGIN_REQUIRED' });
      return;
    }
    let slot: Awaited<ReturnType<typeof loadActiveVaultSlot>> = null;
    try {
      await this.retryPendingVaultClosure();
      if (!isStartCurrent()) return;
      if (this.refreshTerminalLatched) {
        await this.terminalRefreshFlight;
        return;
      }
      try {
        if (!isStartCurrent()) return;
        slot = await loadActiveVaultSlot(this.secrets);
        if (!isStartCurrent()) return;
      } catch (locatorError) {
        if (!isStartCurrent()) return;
        const refreshSecretExists = await this.trackCredentialPublication(
          () => this.credentialSecretStore.get(ACTIVE_REFRESH_TOKEN_KEY, 'REFRESH_TOKEN'),
        ) !== null;
        if (!isStartCurrent()) return;
        if (!refreshSecretExists) throw locatorError;
        await this.enterTerminalRefreshState(null);
        return;
      }
      if (this.refreshTerminalLatched) {
        await this.terminalRefreshFlight;
        return;
      }
      if (!isStartCurrent()) return;
      const refreshSecretExists = await this.trackCredentialPublication(
        () => this.credentialSecretStore.get(ACTIVE_REFRESH_TOKEN_KEY, 'REFRESH_TOKEN'),
      ) !== null;
      if (!isStartCurrent()) return;
      if (this.refreshTerminalLatched) {
        await this.terminalRefreshFlight;
        return;
      }
      if (slot?.offlineDeny) {
        await this.enterTerminalRefreshState(slot);
        return;
      }
      if (!refreshSecretExists) {
        this.publish({ phase: 'SIGNED_OUT', errorCode: null });
        return;
      }
      if (!slot?.slot) {
        await this.enterTerminalRefreshState(slot);
        return;
      }
      if (this.refreshTerminalLatched) {
        await this.terminalRefreshFlight;
        return;
      }
      if (!isStartCurrent()) return;
      const session = new AccessSession(
        null,
        this.credentialSecretStore,
        (refreshToken) => this.requestSessionRefresh(refreshToken),
        ACTIVE_REFRESH_TOKEN_KEY,
        this.credentialPublicationCoordinator,
      );
      this.session = session;
      if (!this.snapshot.online) {
        this.publish({
          phase: 'LOCKED_OFFLINE',
          online: false,
          principal: null,
          accountAccess: null,
          accountAccessRevision: null,
          writeAuthority: 'UNKNOWN',
          errorCode: 'MOBILE_TRANSPORT_UNAVAILABLE',
        });
        return;
      }
      if (!isStartCurrent()) return;
      await session.refresh();
      if (!isStartCurrent() || this.session !== session) return;
      await this.loadAuthoritativeSession(startGeneration);
      if (!isStartCurrent() || this.session !== session) return;
      this.bindAuthoritySession(session);
      this.publish({
        phase: 'LOCKED',
        online: true,
        accountAccess: this.bootstrap!.accountAccess,
        accountAccessRevision: this.bootstrap!.accountAccessRevision,
        writeAuthority: this.bootstrap!.accountAccess.mode === 'FULL' ? 'UNKNOWN' : 'FROZEN',
        errorCode: null,
      });
    } catch (error) {
      if (!isStartCurrent()) return;
      if (isTerminalRefreshFailure(error)
        || (isExplicitAuthorizationRejection(error) && this.session?.currentState() === 'SIGN_IN_REQUIRED')) {
        await this.enterTerminalRefreshState(
          slot,
          isExplicitAuthorizationRejection(error) ? 'EXPLICIT_AUTH_REJECTION' : 'TERMINAL_REFRESH',
        );
        return;
      }
      if (isOrdinaryTransportOutage(error)) {
        if (slot?.slot && !this.offlineDenyLatched && !slot.offlineDeny) {
          this.publish({ phase: 'LOCKED_OFFLINE', online: false, errorCode: 'MOBILE_TRANSPORT_UNAVAILABLE' });
          return;
        }
      }
      if (isExplicitAuthorizationRejection(error)) {
        try { await this.persistOfflineDeny('EXPLICIT_AUTH_REJECTION', slot); } catch { /* Error below stays bounded. */ }
      }
      this.publish({ phase: 'SIGNED_OUT', errorCode: errorCode(error) });
    }
  }

  async signIn(input: SignInInput): Promise<void> {
    if (this.logoutFlight) await this.logoutFlight;
    if (this.logoutFenced || this.pendingLogoutClosure || this.logoutRecoveryHandle
      || this.sparseLogoutSteps.size > 0
      || this.snapshot.phase === 'LOGOUT_RECOVERY_REQUIRED'
      || this.snapshot.phase === 'SERVER_REVOKE_UNCONFIRMED'
      || this.snapshot.phase === 'SIGNING_OUT') {
      throw new Error('MOBILE_LOGOUT_RECOVERY_REQUIRED');
    }
    try {
      await this.ensureEvidencePlaintextCleanup();
    } catch {
      this.publish({ phase: 'SIGNED_OUT', writeAuthority: 'FROZEN', errorCode: 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED' });
      throw new Error('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
    }
    const authorityRefreshAtSignIn = this.authorityRefreshRequired;
    const signInAttempt = ++this.signInAttempt;
    this.pendingSigningEnrollmentIdentity = null;
    let signInRuntimeGeneration = this.runtimeGeneration;
    const signInAttemptOwnsLifecycle = () => signInAttempt === this.signInAttempt && !this.logoutFenced;
    const signInAttemptIsCurrent = () => signInAttemptOwnsLifecycle()
      && signInRuntimeGeneration === this.runtimeGeneration;
    if (this.terminalRefreshFlight) await this.terminalRefreshFlight;
    if (!signInAttemptIsCurrent()) return;
    try {
      await this.retryPendingVaultClosure();
    } catch (error) {
      if (!signInAttemptOwnsLifecycle()) return;
      this.publish({ phase: 'SIGNED_OUT', writeAuthority: 'FROZEN', errorCode: errorCode(error) });
      return;
    }
    if (!signInAttemptIsCurrent()) return;
    if (!this.dependencies.authGateway) {
      this.publish({ phase: 'SIGNED_OUT', errorCode: 'MOBILE_API_ORIGIN_REQUIRED' });
      return;
    }
    const previousSnapshot = this.snapshot;
    const previousLoginInstallationId = this.loginInstallationId;
    const previousLoginDeviceId = this.loginDeviceId;
    this.publish({ phase: 'AUTHENTICATING', errorCode: null, online: true });
    let enrollmentChallenge: Awaited<ReturnType<BiometricVaultController['loadOrCreateSigningEnrollment']>> | null = null;
    let nonSessionCleanupStarted = false;
    let identityTransitionStarted = false;
    let previousVaultToClose: PrincipalVaultSession | null = null;
    let previousVaultClosed = true;
    let previousFlightsQuiesced = false;
    let previousSessionClosed = true;
    try {
      const existingLocator = await loadActiveVaultSlot(this.secrets);
      if (!signInAttemptIsCurrent()) return;
      const installationId = await loadOrCreateInstallationId(this.secrets, this.randomId);
      if (!signInAttemptIsCurrent()) return;
      enrollmentChallenge = await this.biometricVault.loadOrCreateSigningEnrollment({
        workspace: input.workspace,
        identifier: input.identifier,
      });
      if (!signInAttemptIsCurrent()) {
        enrollmentChallenge.challengeKey.destroy();
        enrollmentChallenge = null;
        return;
      }
      const workspace = await this.dependencies.authGateway.discoverWorkspace(input.workspace);
      if (!signInAttemptIsCurrent()) {
        enrollmentChallenge.challengeKey.destroy();
        enrollmentChallenge = null;
        return;
      }
      let challenge: Awaited<ReturnType<MobilePublicAuthGateway['challenge']>>;
      try {
        challenge = await this.dependencies.authGateway.challenge({
          workspaceToken: workspace.workspaceToken,
          identifier: input.identifier,
          installationId,
          deviceName: this.dependencies.deviceName,
          platform: this.dependencies.platform,
          ...(this.dependencies.osVersion ? { osVersion: this.dependencies.osVersion } : {}),
          ...(this.dependencies.appVersion ? { appVersion: this.dependencies.appVersion } : {}),
          publicKey: enrollmentChallenge.publicKeySpkiBase64Url,
        });
      } finally {
        enrollmentChallenge.challengeKey.destroy();
      }
      if (!signInAttemptIsCurrent()) return;
      const login = await this.dependencies.authGateway.login({
        challengeToken: challenge.challengeToken,
        identifier: input.identifier,
        password: input.password,
      });
      if (!signInAttemptIsCurrent()) return;
      if (login.outcome === 'RESTRICTED') {
        this.clearPendingSigningEnrollmentIdentity(signInAttempt);
        nonSessionCleanupStarted = true;
        await this.clearRuntimeForNonSessionOutcome('ACCOUNT_RESTRICTED');
        this.privacyStatusToken = null;
        this.publish({
          ...INITIAL_SNAPSHOT,
          phase: 'ACCOUNT_ACTION_REQUIRED',
          online: true,
          accountAccess: login.accountAccess,
          accountAccessRevision: login.accountAccessRevision,
          writeAuthority: 'FROZEN',
          errorCode: null,
        });
        return;
      }
      if (login.outcome === 'PRIVACY_ONLY') {
        this.clearPendingSigningEnrollmentIdentity(signInAttempt);
        nonSessionCleanupStarted = true;
        signInRuntimeGeneration = await this.clearRuntimeForNonSessionOutcome('PRIVACY_ONLY');
        if (!signInAttemptIsCurrent()) return;
        const durationMs = login.expiresInSeconds * 1_000;
        const issuedAtWall = this.wallNow();
        const issuedAtMonotonic = this.monotonicNow();
        const expiresAtWall = issuedAtWall + durationMs;
        const expiresAtMonotonic = issuedAtMonotonic + durationMs;
        if (!Number.isSafeInteger(durationMs) || !Number.isFinite(expiresAtWall)
          || !Number.isFinite(expiresAtMonotonic) || expiresAtWall > 8.64e15) {
          throw new Error('MOBILE_PRIVACY_STATUS_EXPIRY_INVALID');
        }
        if (!signInAttemptIsCurrent()) return;
        this.privacyStatusToken = login.privacyStatusToken;
        this.privacyStatusDeadline = {
          issuedAtWall,
          expiresAtWall,
          issuedAtMonotonic,
          expiresAtMonotonic,
        };
        this.publish({
          ...INITIAL_SNAPSHOT,
          phase: 'PRIVACY_STATUS_ONLY',
          online: true,
          writeAuthority: 'FROZEN',
          privacyStatus: {
            access: login.access,
            receiptSource: 'EPHEMERAL',
            expiresAt: new Date(expiresAtWall).toISOString(),
            requestState: 'LOADING',
            deletionRequestStatus: null,
          },
          errorCode: null,
        });
        if (!signInAttemptIsCurrent()) return;
        this.schedulePrivacyStatusExpiry({
          deadline: this.privacyStatusDeadline,
          generation: this.runtimeGeneration,
          token: login.privacyStatusToken,
        });
        if (!signInAttemptIsCurrent() || this.snapshot.phase !== 'PRIVACY_STATUS_ONLY') return;
        await this.refreshPrivacyStatus();
        return;
      }
      const me = await this.dependencies.authGateway.me(login.accessToken);
      if (!signInAttemptIsCurrent()) return;
      const bootstrap = await this.dependencies.authGateway.bootstrap(login.accessToken);
      if (!signInAttemptIsCurrent()) return;
      assertMeBootstrapCoherent(me, bootstrap);
      if (!sameAccountAccess(login.accountAccess, me.accountAccess)
        || !sameAccountAccess(login.accountAccess, bootstrap.accountAccess)
        || login.accountAccessRevision !== me.accountAccessRevision
        || login.accountAccessRevision !== bootstrap.accountAccessRevision) {
        throw new Error('MOBILE_ACCOUNT_AUTHORITY_MISMATCH');
      }
      const session = new AccessSession(
        null,
        this.credentialSecretStore,
        (refreshToken) => this.requestSessionRefresh(refreshToken),
        ACTIVE_REFRESH_TOKEN_KEY,
        this.credentialPublicationCoordinator,
      );
      const api = this.dependencies.createApi(session);
      const previousVault = this.vault;
      const previousSession = this.session;
      previousVaultToClose = previousVault;
      previousVaultClosed = previousVault === null;
      previousSessionClosed = previousSession === null;
      const generation = this.fenceWriteRuntime();
      signInRuntimeGeneration = generation;
      // The write fence has invalidated the previous authority. Do not let a
      // later durable journal failure restore the old FULL snapshot.
      identityTransitionStarted = true;
      this.unbindAuthoritySession();
      if (previousSession) {
        previousSession.requireSignIn();
        previousSessionClosed = true;
      }
      if (previousVault) {
        this.pendingVaultLock = previousVault;
      }
      this.biometricVault.clearBinding();
      this.loginInstallationId = installationId;
      this.loginDeviceId = login.deviceId;
      // Fence the previous identity durably before creating any durable state
      // for the next one. A crash can therefore never leave B's signing
      // journal without A's offline deny barrier.
      await this.persistOfflineDeny('IDENTITY_TRANSITION', existingLocator);
      const quiesced = await this.quiesceLogoutFlights();
      if (!quiesced) throw new Error('MOBILE_IDENTITY_TRANSITION_QUIESCENCE_TIMEOUT');
      previousFlightsQuiesced = true;
      this.vault = null;
      this.authorization = null;
      this.syncEngine = null;
      this.stopSyncProgress();
      this.signer?.destroy();
      this.signer = null;
      this.clearEvidenceRetryTimers();
      if (previousVault) {
        try { await previousVault.lock(); } catch (cause) {
          this.pendingVaultLock = previousVault;
          throw new Error('MOBILE_IDENTITY_TRANSITION_VAULT_LOCK_FAILED', { cause });
        }
        if (this.pendingVaultLock === previousVault) this.pendingVaultLock = null;
        previousVaultClosed = true;
      }
      this.biometricVault.bindSigningAdoptionScope({
        kind: 'PASSWORD_SESSION',
        companyId: bootstrap.principal.companyId,
        principalId: bootstrap.principal.principalId,
        installationId,
        deviceId: login.deviceId,
        signInAttempt,
        runtimeGeneration: generation,
      });
      const durableJournal = await this.biometricVault.readSigningAdoptionJournal();
      if (!signInAttemptIsCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      let signingJournal: SigningAdoptionJournalRecord | null = null;
      if (enrollmentChallenge === null) {
        throw new Error('SIGNING_ENROLLMENT_CHALLENGE_MISSING');
      }
      if (durableJournal !== null) {
        if (durableJournal.enrollmentAlias !== enrollmentChallenge.enrollmentAlias
          || durableJournal.publicKeySpkiBase64Url !== enrollmentChallenge.publicKeySpkiBase64Url
          || durableJournal.companyId !== bootstrap.principal.companyId
          || durableJournal.principalId !== bootstrap.principal.principalId
          || durableJournal.installationId !== installationId
          || durableJournal.deviceId !== login.deviceId) {
          throw new Error('BIOMETRIC_SIGNING_ADOPTION_JOURNAL_CONFLICT');
        }
        signingJournal = await this.biometricVault.resumeSigningAdoptionJournal({
          workspace: input.workspace,
          identifier: input.identifier,
          adoptionId: durableJournal.adoptionId,
          installationId,
          deviceId: login.deviceId,
          publicKeySpkiBase64Url: enrollmentChallenge.publicKeySpkiBase64Url,
          record: durableJournal,
        });
      } else if (enrollmentChallenge.state === 'STAGED') {
        signingJournal = await this.biometricVault.createSigningAdoptionJournal({
          workspace: input.workspace,
          identifier: input.identifier,
          adoptionId: this.randomId(),
          installationId,
          deviceId: login.deviceId,
          publicKeySpkiBase64Url: enrollmentChallenge.publicKeySpkiBase64Url,
        });
      }
      if (!signInAttemptIsCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      if (signingJournal && this.dependencies.authGateway instanceof MobilePublicAuthGateway) {
        const freshPasswordScopeProof = this.biometricVault.issueFreshPasswordScopeProof({
          passwordAuthenticatedSessionResult: login,
          companyId: bootstrap.principal.companyId,
          principalId: bootstrap.principal.principalId,
          installationId,
          deviceId: login.deviceId,
          signInAttempt,
          runtimeGeneration: generation,
          isCurrent: () => signInAttemptIsCurrent(),
        });
        this.pendingSigningEnrollmentIdentity = Object.freeze({
          workspace: input.workspace,
          identifier: input.identifier,
          companyId: bootstrap.principal.companyId,
          principalId: bootstrap.principal.principalId,
          installationId,
          deviceId: login.deviceId,
          adoptionId: signingJournal.adoptionId,
          enrollmentAlias: signingJournal.enrollmentAlias,
          publicKeySpkiBase64Url: signingJournal.publicKeySpkiBase64Url,
          journal: signingJournal,
          freshPasswordScopeProof,
          signInAttempt,
          runtimeGeneration: generation,
        });
      }
      if (!this.pendingSigningEnrollmentIdentity) this.biometricVault.clearBinding();
      // Durable signing state is established and read back before publishing
      // the authenticated session to the rest of the runtime.
      await this.publishSessionLogin(session, login, signInAttemptIsCurrent);
      if (!signInAttemptIsCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      this.passwordSessionMayClearOfflineDeny = true;
      this.session = session;
      this.bindAuthoritySession(session);
      this.api = api;
      this.loginDeviceId = login.deviceId;
      this.bootstrap = bootstrap;
      this.authorityBootstrapRefreshRequired = false;
      if (this.authorityRefreshRequired === authorityRefreshAtSignIn) {
        this.authorityRefreshRequired = null;
        this.authorityRefreshAttempt = null;
      }
      this.privacyStatusToken = null;
      this.passwordAuthentication = {
        companyId: bootstrap.principal.companyId,
        principalId: bootstrap.principal.principalId,
        authenticatedAt: this.wallNow(),
        authenticatedAtMonotonic: this.monotonicNow(),
      };
      this.publish({
        phase: 'LOCKED',
        online: true,
        principal: bootstrap.principal,
        activeFacility: null,
        facilitySelection: {
          status: 'UNAVAILABLE', selectedFacilityId: null, pendingFacilityId: null, revision: null,
        },
        workItems: [], selectedWorkLocalId: null, workSelectionRevision: null,
        cachedWork: null,
        draft: null,
        lastSuccessfulSync: null,
        accountAccess: bootstrap.accountAccess,
        accountAccessRevision: bootstrap.accountAccessRevision,
        writeAuthority: bootstrap.accountAccess.mode === 'FULL' ? 'UNKNOWN' : 'FROZEN',
        privacyStatus: null,
        errorCode: null,
      });
    } catch (error) {
      enrollmentChallenge?.challengeKey.destroy();
      this.clearPendingSigningEnrollmentIdentity(signInAttempt);
      if (!signInAttemptOwnsLifecycle()) return;
      const reportedError = error;
      if (nonSessionCleanupStarted) {
        this.publish({
          ...INITIAL_SNAPSHOT,
          phase: 'SIGNED_OUT',
          online: true,
          writeAuthority: 'FROZEN',
          errorCode: errorCode(reportedError),
        });
      } else if (!identityTransitionStarted) {
        this.biometricVault.clearBinding();
        this.loginInstallationId = previousLoginInstallationId;
        this.loginDeviceId = previousLoginDeviceId;
        this.publish({
          ...previousSnapshot,
          phase: previousSnapshot.phase === 'STARTING' || previousSnapshot.phase === 'AUTHENTICATING'
            ? 'SIGNED_OUT'
            : previousSnapshot.phase,
          errorCode: errorCode(reportedError),
        });
      } else {
        this.passwordAuthentication = null;
        this.biometricVault?.clearBinding();
        this.unbindAuthoritySession();
        if (!previousSessionClosed) {
          this.session?.requireSignIn();
          previousSessionClosed = true;
        }
        this.session = null;
        this.api = null;
        this.vault = null;
        this.bootstrap = null;
        this.authorization = null;
        this.syncEngine = null;
        this.stopSyncProgress();
        this.signer?.destroy();
        this.signer = null;
        if (previousVaultToClose && !previousVaultClosed && previousFlightsQuiesced) {
          try {
            await previousVaultToClose.lock();
            if (this.pendingVaultLock === previousVaultToClose) this.pendingVaultLock = null;
            previousVaultClosed = true;
          } catch {
            this.pendingVaultLock = previousVaultToClose;
          }
        }
        this.loginInstallationId = null;
        this.loginDeviceId = null;
        this.authorityBootstrapRefreshRequired = false;
        this.authorityRefreshRequired = null;
        this.authorityRefreshAttempt = null;
        this.publish({
          ...INITIAL_SNAPSHOT,
          phase: 'SIGNED_OUT',
          online: true,
          writeAuthority: 'FROZEN',
          errorCode: errorCode(reportedError),
        });
      }
    }
  }

  private async loadAuthoritativeSession(expectedGeneration = this.runtimeGeneration): Promise<void> {
    if (!this.session) throw new Error('SIGN_IN_REQUIRED');
    const session = this.session;
    const vault = this.vault;
    const api = this.dependencies.createApi(session);
    const me = await api.me();
    if (!this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)) return;
    const bootstrap = await api.bootstrap();
    if (!this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)) return;
    assertMeBootstrapCoherent(me, bootstrap);
    assertSessionAuthorityCoherent(session, me, bootstrap);
    if (!this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)) return;
    this.api = api;
    this.bootstrap = bootstrap;
    this.authorityBootstrapRefreshRequired = false;
    this.loginDeviceId = bootstrap.leases[0]?.lease.deviceId ?? this.loginDeviceId;
    this.publishIdentity(bootstrap);
  }

  private publishIdentity(bootstrap: ReturnTypeOfBootstrap): void {
    const selectedFacilityId = this.snapshot.facilitySelection.status === 'SELECTED'
      ? this.snapshot.facilitySelection.selectedFacilityId
      : null;
    const facility = selectedFacilityId
      ? bootstrap.facilities.find((entry) => entry.id === selectedFacilityId
        && bootstrap.principal.assignedFacilityIds.includes(entry.id)) ?? null
      : null;
    this.publish({
      principal: bootstrap.principal,
      activeFacility: facility ? { id: facility.id, name: facility.name, manifest: facility.manifest } : null,
      accountAccess: bootstrap.accountAccess,
      accountAccessRevision: bootstrap.accountAccessRevision,
    });
  }

  private fieldContext(): MobileFieldContext {
    const activeFacility = this.bootstrap?.facilities.find((entry) => entry.id === this.snapshot.activeFacility?.id) ?? null;
    const writeAuthority = this.snapshot.writeAuthority === 'FULL' && !this.deviceLeaseIsValidNow()
      ? 'FROZEN'
      : this.snapshot.writeAuthority;
    return {
      online: this.snapshot.online,
      phase: this.snapshot.phase,
      accountAccessMode: this.snapshot.accountAccess?.mode ?? null,
      accountAccessRevision: this.snapshot.accountAccessRevision,
      writeAuthority,
      deviceId: this.loginDeviceId,
      principal: this.bootstrap?.principal ?? null,
      facility: activeFacility ? { id: activeFacility.id, name: activeFacility.name, manifest: activeFacility.manifest } : null,
      killSwitches: this.bootstrap?.killSwitches ?? null,
    };
  }

  private async resolveActiveFacility(expectedGeneration = this.runtimeGeneration): Promise<boolean> {
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const session = this.session;
    if (!vault || !bootstrap || !this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)) return false;
    const principal = bootstrap.principal;
    const resolution = await resolveFacilitySelection({
      database: vault.database,
      companyId: principal.companyId,
      principalId: principal.principalId,
      authzVersion: principal.authzVersion,
      assignedFacilityIds: principal.assignedFacilityIds,
      availableFacilityIds: bootstrap.facilities.map(({ id }) => id),
      now: () => new Date(this.wallNow()).toISOString(),
    });
    if (!this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)) return false;
    if (resolution.status === 'UNAVAILABLE') {
      this.clearDraftOrigins();
      this.authorization = null;
      this.syncEngine = null;
      this.signer?.destroy();
      this.signer = null;
      this.publish({
        phase: 'STALE_AUTHORIZATION',
        activeFacility: null,
        facilitySelection: {
          status: 'UNAVAILABLE', selectedFacilityId: null, pendingFacilityId: null, revision: null,
        },
        workItems: [], selectedWorkLocalId: null, workSelectionRevision: null,
        cachedWork: null,
        draft: null,
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        leaseExpiresAt: null,
        errorCode: 'MOBILE_NO_FACILITY_ACCESS',
      });
      return false;
    }
    if (resolution.status === 'REQUIRED') {
      this.clearDraftOrigins();
      this.authorization = null;
      this.syncEngine = null;
      this.signer?.destroy();
      this.signer = null;
      this.publish({
        phase: 'FACILITY_SELECTION_REQUIRED',
        activeFacility: null,
        facilitySelection: {
          status: 'REQUIRED', selectedFacilityId: null, pendingFacilityId: null,
          revision: resolution.revision,
        },
        workItems: [], selectedWorkLocalId: null, workSelectionRevision: null,
        cachedWork: null,
        draft: null,
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        leaseExpiresAt: null,
        errorCode: null,
      });
      return false;
    }
    const facility = bootstrap.facilities.find((entry) => entry.id === resolution.facilityId
      && principal.assignedFacilityIds.includes(entry.id));
    if (!facility) throw new Error('MOBILE_FACILITY_SELECTION_AUTHORITY_STALE');
    this.publish({
      activeFacility: { id: facility.id, name: facility.name, manifest: facility.manifest },
      facilitySelection: {
        status: 'SELECTED', selectedFacilityId: facility.id, pendingFacilityId: null,
        revision: resolution.revision,
      },
    });
    return true;
  }

  switchFacility(facilityId: string): Promise<FacilitySwitchReceipt> {
    const activeFlight = this.facilitySwitchFlight;
    if (activeFlight) {
      if (activeFlight.facilityId === facilityId) return activeFlight.flight;
      return Promise.reject(new Error('MOBILE_FACILITY_SWITCH_BUSY'));
    }
    if (this.authorityRefreshRequired) {
      return Promise.reject(new Error('MOBILE_AUTHORITY_REFRESH_REQUIRED'));
    }
    const selected = this.snapshot.facilitySelection;
    if (selected.status === 'SELECTED' && selected.selectedFacilityId === facilityId) {
      return Promise.resolve(Object.freeze({
        outcome: 'UNCHANGED',
        previousFacilityId: facilityId,
        facilityId,
        revision: selected.revision,
      }));
    }
    const preSwitchOnlineFlight = this.onlineFlight;
    const operation = this.executeFacilitySwitch(facilityId);
    // executeFacilitySwitch fences the runtime synchronously before its first
    // await. Capture that generation so a later lifecycle boundary cannot
    // authorize a detached pull for the old runtime graph.
    const generation = this.runtimeGeneration;
    let tracked!: Promise<FacilitySwitchReceipt>;
    tracked = operation
      .finally(() => {
        if (this.facilitySwitchFlight?.flight === tracked) this.facilitySwitchFlight = null;
      })
      .then((receipt) => {
        const resume = async (): Promise<void> => {
          if (!this.canResumeAfterFacilitySwitch(receipt, generation)) return;
          if (preSwitchOnlineFlight) {
            await preSwitchOnlineFlight.catch(() => undefined);
            if (!this.canResumeAfterFacilitySwitch(receipt, generation)) return;
          }
          await this.resumeOnline();
        };
        // The switch promise deliberately resolves independently from the
        // network pull. Durable facility selection remains successful even if
        // the bounded online refresh later fails.
        void resume().catch(() => undefined);
        return receipt;
      });
    this.facilitySwitchFlight = Object.freeze({ facilityId, flight: tracked });
    return tracked;
  }

  private canResumeAfterFacilitySwitch(
    receipt: FacilitySwitchReceipt,
    generation: number,
  ): boolean {
    if (receipt.outcome !== 'SWITCHED' || this.logoutFenced || !this.foreground
      || !this.snapshot.online || !this.vault || !this.session
      || !this.bootstrap || !this.api || typeof this.api.myWork !== 'function'
      || !this.isRuntimeGenerationCurrent(generation, this.vault, this.session)) {
      return false;
    }
    const selection = this.snapshot.facilitySelection;
    return selection.status === 'SELECTED'
      && selection.selectedFacilityId === receipt.facilityId
      && selection.revision === receipt.revision
      && this.snapshot.activeFacility?.id === receipt.facilityId
      && this.bootstrap.principal.assignedFacilityIds.includes(receipt.facilityId);
  }

  private async executeFacilitySwitch(facilityId: string): Promise<FacilitySwitchReceipt> {
    if (this.logoutFenced || !this.bootstrap || !this.vault) throw new Error('MOBILE_VAULT_LOCKED');
    const bootstrap = this.bootstrap;
    const vault = this.vault;
    const session = this.session;
    const principal = bootstrap.principal;
    const facility = bootstrap.facilities.find((entry) => entry.id === facilityId);
    if (!facility || !principal.assignedFacilityIds.includes(facility.id)) {
      throw new Error('MOBILE_FACILITY_NOT_AUTHORIZED');
    }
    const previousSnapshot = this.snapshot;
    const previousAuthorization = this.authorization;
    const previousSigner = this.signer;
    const clearQueryScope = this.queryScopeCleaner;
    const previousFacilityId = previousSnapshot.activeFacility?.id ?? null;
    this.stopSyncProgress();
    this.clearEvidenceRetryTimers();
    this.deviceLeaseManager.disarm();
    const generation = ++this.runtimeGeneration;
    this.authorization = null;
    this.syncEngine = null;
    this.publish({
      facilitySelection: {
        status: 'SWITCHING', selectedFacilityId: previousFacilityId, pendingFacilityId: facility.id,
        revision: previousSnapshot.facilitySelection.revision,
      },
      writeAuthority: 'VERIFYING',
      leaseState: 'VERIFYING',
      leaseExpiresAt: null,
      deviceListState: 'IDLE',
      deviceActionDeviceId: null,
      errorCode: null,
    });
    let stagedSigner: DeviceSigningKey | null = previousSigner;
    let ownsStagedSigner = false;
    try {
      const deviceId = this.loginDeviceId ?? bootstrap.leases[0]?.lease.deviceId ?? null;
      let stagedAuthorization: MobileOfflineAuthorizationContext | null = null;
      if (bootstrap.accountAccess.mode === 'FULL') {
        if (!deviceId) throw new Error('MOBILE_FACILITY_TARGET_AUTHORIZATION_UNAVAILABLE');
        try {
          stagedAuthorization = await loadOfflineAuthorizationContext({
            database: vault.database,
            companyId: principal.companyId,
            principalId: principal.principalId,
            facilityId: facility.id,
            deviceId,
            killSwitches: bootstrap.killSwitches,
            monotonicNow: this.monotonicNow,
            wallNow: this.wallNow,
          });
        } catch {
          throw new Error('MOBILE_FACILITY_TARGET_AUTHORIZATION_UNAVAILABLE');
        }
        const stagedScope: DeviceLeaseScope = Object.freeze({
          companyId: principal.companyId,
          principalId: principal.principalId,
          authzVersion: principal.authzVersion,
          facilityId: facility.id,
          deviceId,
        });
        if (this.deviceLeaseManager.status(stagedScope, stagedAuthorization) !== 'VALID') {
          throw new Error('MOBILE_FACILITY_TARGET_AUTHORIZATION_UNAVAILABLE');
        }
        if (!stagedSigner) {
          stagedSigner = await DeviceSigningKey.loadOrCreate({
            companyId: principal.companyId,
            principalId: principal.principalId,
            secretStore: this.secrets,
            allowCreate: false,
          });
          ownsStagedSigner = true;
        }
      }
      if (!this.isRuntimeGenerationCurrent(generation, vault, session) || this.bootstrap !== bootstrap) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      const stagedView = await this.loadFacilityView(vault, bootstrap, facility.id, this.snapshot.online);
      if (!this.isRuntimeGenerationCurrent(generation, vault, session) || this.bootstrap !== bootstrap) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      const persisted = await readFacilitySelection({
        database: vault.database,
        companyId: principal.companyId,
        principalId: principal.principalId,
        authzVersion: principal.authzVersion,
      });
      if (!this.isRuntimeGenerationCurrent(generation, vault, session) || this.bootstrap !== bootstrap) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      this.publish({
        facilitySelection: {
          status: 'VERIFYING', selectedFacilityId: previousFacilityId, pendingFacilityId: facility.id,
          revision: persisted?.revision ?? null,
        },
      });
      await clearQueryScope();
      if (!this.isRuntimeGenerationCurrent(generation, vault, session) || this.bootstrap !== bootstrap) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      const committed = await commitFacilitySelection({
        database: vault.database,
        companyId: principal.companyId,
        principalId: principal.principalId,
        authzVersion: principal.authzVersion,
        facilityId: facility.id,
        assignedFacilityIds: principal.assignedFacilityIds,
        expectedRevision: persisted?.revision ?? null,
        now: () => new Date(this.wallNow()).toISOString(),
      });
      if (!this.isRuntimeGenerationCurrent(generation, vault, session) || this.bootstrap !== bootstrap) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }

      this.authorization = stagedAuthorization;
      this.signer = stagedSigner;
      this.syncEngine = bootstrap.accountAccess.mode === 'FULL' && stagedAuthorization
        ? this.createSyncEngine(generation, vault, session)
        : null;
      ownsStagedSigner = false;
      const fullAuthorityAllowed = bootstrap.accountAccess.mode === 'FULL'
        && this.authorityRefreshRequired === null;
      this.clearDraftOrigins();
      this.publish({
        activeFacility: { id: facility.id, name: facility.name, manifest: facility.manifest },
        facilitySelection: {
          status: 'SELECTED', selectedFacilityId: facility.id, pendingFacilityId: null,
          revision: committed.revision,
        },
        workItems: stagedView.workItems,
        selectedWorkLocalId: stagedView.selectedWorkLocalId,
        workSelectionRevision: stagedView.workSelectionRevision,
        cachedWork: stagedView.cachedWork,
        draft: stagedView.draft,
        draftOrigin: this.draftOriginFor(stagedView.draft),
        phase: stagedView.phase,
        writeAuthority: fullAuthorityAllowed
          ? 'FULL'
          : bootstrap.accountAccess.mode === 'FULL' ? 'VERIFYING' : 'FROZEN',
        leaseState: fullAuthorityAllowed ? 'VALID' : 'VERIFYING',
        leaseExpiresAt: stagedAuthorization?.lease.expiresAt ?? null,
        errorCode: this.authorityRefreshRequired
          ? 'MOBILE_AUTHORITY_REFRESH_REQUIRED'
          : stagedView.errorCode,
      });
      if (fullAuthorityAllowed) {
        this.activateDeviceLeaseLifecycle(generation);
        this.scheduleSyncProgress();
      }
      return Object.freeze({
        outcome: 'SWITCHED', previousFacilityId, facilityId: facility.id, revision: committed.revision,
      });
    } catch (error) {
      if (ownsStagedSigner) stagedSigner?.destroy();
      if (this.isRuntimeGenerationCurrent(generation, vault, session) && this.bootstrap === bootstrap) {
        this.authorization = previousAuthorization;
        this.signer = previousSigner;
        this.syncEngine = previousAuthorization && previousSigner
          ? this.createSyncEngine(generation, vault, session)
          : null;
        this.publish(previousSnapshot);
        if (previousSnapshot.writeAuthority === 'FULL') this.scheduleSyncProgress();
      }
      throw error;
    }
  }

  private createSyncEngine(
    expectedGeneration: number,
    vault: PrincipalVaultSession,
    session: MemoryAccessSession | null,
  ): MobileSyncEngine | null {
    if (!this.api) return null;
    return new MobileSyncEngine(
      vault.database,
      this.api,
      async (batch) => {
        const currentBootstrap = this.bootstrap;
        const currentVault = this.vault;
        if (!this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)
          || !currentBootstrap || !currentVault
          || batch.companyId !== currentBootstrap.principal.companyId
          || batch.principalId !== currentBootstrap.principal.principalId
          || batch.authzVersion !== currentBootstrap.principal.authzVersion
          || !currentBootstrap.principal.assignedFacilityIds.includes(batch.facilityId)) {
          throw new Error('OFFLINE_AUTHORIZATION_SCOPE_MISMATCH');
        }
        return loadOfflineAuthorizationContext({
          database: currentVault.database,
          companyId: batch.companyId,
          principalId: batch.principalId,
          facilityId: batch.facilityId,
          deviceId: batch.deviceId,
          leaseToken: batch.offlineLeaseToken,
          killSwitches: currentBootstrap.killSwitches,
          monotonicNow: this.monotonicNow,
          wallNow: this.wallNow,
        });
      },
      this.wallNow,
    );
  }

  availableFacilities(): readonly { id: string; name: string; manifest: FacilityCapabilityManifest }[] {
    return this.bootstrap?.facilities ?? [];
  }

  private captureDeviceOperationContext(): {
    api: MobileApiClient;
    scope: DevicePrincipalScope;
    vault: PrincipalVaultSession;
    session: MemoryAccessSession;
    bootstrap: ReturnTypeOfBootstrap;
    generation: number;
    isCurrent: () => boolean;
  } {
    const api = this.api;
    const vault = this.vault;
    const session = this.session;
    const bootstrap = this.bootstrap;
    const principal = bootstrap?.principal;
    const presentedPrincipal = this.snapshot.principal;
    const deviceId = this.loginDeviceId;
    if (this.logoutFenced || this.refreshTerminalLatched || !this.foreground
      || !this.snapshot.online || !api || !vault || !session || !bootstrap || !principal
      || !presentedPrincipal || !deviceId || session.currentState() !== 'AUTHENTICATED'
      || vault.scope.companyId !== principal.companyId
      || vault.scope.principalId !== principal.principalId
      || presentedPrincipal.companyId !== principal.companyId
      || presentedPrincipal.principalId !== principal.principalId
      || presentedPrincipal.authzVersion !== principal.authzVersion) {
      throw new Error('MOBILE_DEVICE_MANAGEMENT_UNAVAILABLE');
    }
    const scope: DevicePrincipalScope = Object.freeze({
      companyId: principal.companyId,
      principalId: principal.principalId,
      authzVersion: principal.authzVersion,
      deviceId,
    });
    const generation = this.runtimeGeneration;
    const isCurrent = () => this.isRuntimeGenerationCurrent(generation, vault, session)
      && this.api === api
      && this.bootstrap === bootstrap
      && this.loginDeviceId === scope.deviceId
      && this.snapshot.principal?.companyId === scope.companyId
      && this.snapshot.principal?.principalId === scope.principalId
      && this.snapshot.principal?.authzVersion === scope.authzVersion
      && this.snapshot.online
      && this.foreground
      && session.currentState() === 'AUTHENTICATED';
    return { api, scope, vault, session, bootstrap, generation, isCurrent };
  }

  private validateCurrentDeviceList(
    devices: readonly MobileCurrentPrincipalDevice[],
    currentDeviceId: string,
  ): readonly MobileCurrentPrincipalDevice[] {
    const current = devices.filter((device) => device.isCurrent);
    if (current.length !== 1 || current[0]?.deviceId !== currentDeviceId) {
      throw new Error('MOBILE_DEVICE_LIST_SCOPE_INVALID');
    }
    return Object.freeze(devices.map((device) => Object.freeze({ ...device })));
  }

  private async handleDeviceOperationFailure(error: unknown): Promise<void> {
    if (isExplicitDeviceRevocation(error)) {
      await this.enterTerminalRefreshState(undefined, 'EXPLICIT_AUTH_REJECTION', 'REVOKED');
      return;
    }
    if (error instanceof MobileApiError && error.status === 401) {
      await this.enterTerminalRefreshState(undefined, 'EXPLICIT_AUTH_REJECTION', 'NO_LEASE');
    }
  }

  listDevices(): Promise<readonly MobileCurrentPrincipalDevice[]> {
    let context: ReturnType<ProductionMobileRuntime['captureDeviceOperationContext']>;
    try { context = this.captureDeviceOperationContext(); } catch (error) { return Promise.reject(error); }
    return this.deviceLeaseManager.runScoped({
      scope: context.scope,
      kind: 'LIST_DEVICES',
      requestIdentity: 'CURRENT_PRINCIPAL_DEVICES',
      isCurrent: context.isCurrent,
      operation: async () => {
        if (!context.isCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
        this.publish({ deviceListState: 'LOADING', deviceActionDeviceId: null, errorCode: null });
        try {
          const response = await context.api.listDevices();
          if (!context.isCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
          const devices = this.validateCurrentDeviceList(response.devices, context.scope.deviceId);
          this.publish({ devices, deviceListState: 'READY', errorCode: null });
          return devices;
        } catch (error) {
          await this.handleDeviceOperationFailure(error);
          if (context.isCurrent()) this.publish({
            deviceListState: 'ERROR', errorCode: deviceOperationErrorCode(error),
          });
          throw error;
        }
      },
    });
  }

  revokeDevice(deviceId: string): Promise<void> {
    const activeCurrentRevocation = this.currentDeviceRevocationFlight;
    if (activeCurrentRevocation) {
      return activeCurrentRevocation.deviceId === deviceId
        ? activeCurrentRevocation.promise
        : Promise.reject(new Error('MOBILE_DEVICE_OPERATION_IN_FLIGHT'));
    }
    let context: ReturnType<ProductionMobileRuntime['captureDeviceOperationContext']>;
    try { context = this.captureDeviceOperationContext(); } catch (error) { return Promise.reject(error); }
    const target = this.snapshot.devices.find((device) => device.deviceId === deviceId);
    if (!target) return Promise.reject(new Error('MOBILE_DEVICE_TARGET_INVALID'));
    if (target.isCurrent) {
      if (target.deviceId !== context.scope.deviceId) {
        return Promise.reject(new Error('MOBILE_DEVICE_LIST_SCOPE_INVALID'));
      }
      const operation = this.deviceLeaseManager.runScoped({
        scope: context.scope,
        kind: 'REVOKE_DEVICE',
        targetId: deviceId,
        requestIdentity: deviceId,
        isCurrent: context.isCurrent,
        validateCurrentAfter: false,
        operation: async () => {
          if (!context.isCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
          await this.revokeCurrentDeviceAndClose(context.api, deviceId);
        },
      });
      const tracked = Object.freeze({ deviceId, promise: operation });
      this.currentDeviceRevocationFlight = tracked;
      void operation.then(
        () => { if (this.currentDeviceRevocationFlight === tracked) this.currentDeviceRevocationFlight = null; },
        () => { if (this.currentDeviceRevocationFlight === tracked) this.currentDeviceRevocationFlight = null; },
      );
      return operation;
    }
    return this.deviceLeaseManager.runScoped({
      scope: context.scope,
      kind: 'REVOKE_DEVICE',
      targetId: deviceId,
      requestIdentity: deviceId,
      isCurrent: context.isCurrent,
      operation: async () => {
        if (!context.isCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
        this.publish({ deviceActionDeviceId: deviceId, errorCode: null });
        try {
          await context.api.revokeDevice(deviceId);
          if (!context.isCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
          const response = await context.api.listDevices();
          if (!context.isCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
          const devices = this.validateCurrentDeviceList(response.devices, context.scope.deviceId);
          if (devices.some((device) => device.deviceId === deviceId)) {
            throw new Error('MOBILE_DEVICE_REVOCATION_UNCONFIRMED');
          }
          this.publish({
            devices,
            deviceListState: 'READY',
            deviceActionDeviceId: null,
            errorCode: null,
          });
        } catch (error) {
          await this.handleDeviceOperationFailure(error);
          if (context.isCurrent()) {
            this.publish({
              deviceListState: 'ERROR',
              deviceActionDeviceId: null,
              errorCode: deviceOperationErrorCode(error),
            });
          }
          throw error;
        }
      },
    });
  }

  registerQueryScopeCleaner(cleaner: () => Promise<void> | void): () => void {
    this.queryScopeCleaner = cleaner;
    return () => {
      if (this.queryScopeCleaner === cleaner) this.queryScopeCleaner = () => undefined;
    };
  }

  async deliveryAccessToken(forceRefresh = false): Promise<string> {
    if (!this.evidencePlaintextCleanupConfirmed) throw new Error('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
    if (this.refreshTerminalLatched) throw new Error('REAUTHENTICATION_REQUIRED');
    if (this.snapshot.phase !== 'READY' || !this.vault || !this.bootstrap) {
      throw new Error('MOBILE_DELIVERY_UNAVAILABLE');
    }
    if (!this.session || this.session.currentState() !== 'AUTHENTICATED') {
      throw new Error('SIGN_IN_REQUIRED');
    }
    if (forceRefresh || !this.session.currentAccessToken()) {
      return this.session.refresh();
    }
    return this.session.currentAccessToken()!;
  }

  unlock(prompt: BiometricPromptCopy | null = null): Promise<PrincipalVaultSession> {
    if (!this.evidencePlaintextCleanupConfirmed) return Promise.reject(new Error('EVIDENCE_PLAINTEXT_CLEANUP_FAILED'));
    if (this.refreshTerminalLatched && !this.passwordSessionMayClearOfflineDeny) {
      return Promise.reject(new Error('REAUTHENTICATION_REQUIRED'));
    }
    const active = this.unlockFlight;
    const generation = this.runtimeGeneration;
    const scopeKey = this.unlockScopeKey();
    if (active) {
      if (active.generation === generation && active.scopeKey === scopeKey) return active.promise;
      return Promise.reject(new Error('MOBILE_VAULT_UNLOCK_BUSY'));
    }
    if (!['LOCKED', 'LOCKED_OFFLINE', 'OFFLINE_NO_CACHE', 'STALE_AUTHORIZATION'].includes(this.snapshot.phase)) {
      if (this.vault) return Promise.resolve(this.vault);
      return Promise.reject(new Error('MOBILE_VAULT_UNLOCK_FORBIDDEN'));
    }
    const attempt = {
      lockedPhase: this.snapshot.phase,
      generation,
      session: this.session,
    } as const;
    this.publish({ phase: 'UNLOCKING', errorCode: null });
    let flight!: Promise<PrincipalVaultSession>;
    flight = Promise.resolve()
      .then(() => this.executeUnlock(prompt, attempt, flight))
      .finally(() => {
        if (this.unlockFlight?.promise === flight) this.unlockFlight = null;
      });
    this.unlockFlight = { generation, scopeKey, promise: flight };
    return flight;
  }

  private unlockScopeKey(): string {
    const principal = this.bootstrap?.principal;
    if (principal) return `${principal.companyId}:${principal.principalId}`;
    if (this.vault) return `${this.vault.scope.companyId}:${this.vault.scope.principalId}`;
    return 'NO_SCOPE';
  }

  private async executeUnlock(
    prompt: BiometricPromptCopy | null,
    attempt: Readonly<{
      lockedPhase: MobileRuntimeSnapshot['phase'];
      generation: number;
      session: MemoryAccessSession | null;
    }>,
    exclusion: Promise<unknown>,
  ): Promise<PrincipalVaultSession> {
    const { lockedPhase, unlockGeneration, unlockSession } = {
      lockedPhase: attempt.lockedPhase,
      unlockGeneration: attempt.generation,
      unlockSession: attempt.session,
    };
    try {
      return await this.unlockActiveVault(prompt, unlockGeneration, unlockSession, exclusion);
    } catch (error) {
      try { await this.refreshBiometricState(); } catch { /* The bounded unlock code remains authoritative. */ }
      const code = vaultUnlockErrorCode(error);
      const requiresPasswordReauthentication = code === 'REAUTHENTICATION_REQUIRED';
      if (unlockGeneration === this.runtimeGeneration && !this.logoutFenced) {
        this.publish({
          phase: requiresPasswordReauthentication
            ? 'REAUTHENTICATION_REQUIRED'
            : !this.snapshot.online && lockedPhase === 'LOCKED' ? 'LOCKED_OFFLINE' : lockedPhase,
          ...(requiresPasswordReauthentication ? { writeAuthority: 'FROZEN' } : {}),
          errorCode: code,
        });
      } else if (!this.logoutFenced && unlockSession && this.session === unlockSession
        && unlockSession.currentState() === 'AUTHENTICATED' && !this.vault) {
        const accountAccess = unlockSession.currentAccountAccess();
        const accountAccessRevision = unlockSession.currentAccountAccessRevision();
        if (!this.sessionAuthorityMatchesBootstrap(unlockSession)) {
          this.authorityBootstrapRefreshRequired = true;
        }
        this.publish({
          phase: this.snapshot.online ? 'LOCKED' : 'LOCKED_OFFLINE',
          workItems: [], selectedWorkLocalId: null, workSelectionRevision: null,
          cachedWork: null,
          draft: null,
          ...(accountAccess && accountAccessRevision ? { accountAccess, accountAccessRevision } : {}),
          writeAuthority: this.authorityRefreshRequired
            ? 'VERIFYING'
            : accountAccess?.mode === 'FULL' ? 'UNKNOWN' : 'FROZEN',
          errorCode: code,
        });
      }
      // This intentionally logs only a bounded classification. Native and
      // SQLCipher errors may contain key material or full PRAGMA statements.
      console.error('NERYTH_MOBILE_VAULT_UNLOCK_FAILED', code);
      if (requiresPasswordReauthentication && errorCode(error) === 'MOBILE_PASSWORD_REAUTH_REQUIRED') {
        throw new Error('REAUTHENTICATION_REQUIRED', { cause: error });
      }
      throw error;
    }
  }

  private async unlockActiveVault(
    prompt: BiometricPromptCopy | null,
    generation: number,
    session: MemoryAccessSession | null,
    exclusion: Promise<unknown>,
  ): Promise<PrincipalVaultSession> {
    let openedVault: PrincipalVaultSession | null = null;
    let openedVaultCommitted = false;
    let selectedSlot: string | null = null;
    let signingAdoptionProofAttempted = false;
    const assertUnlockCurrent = async (): Promise<void> => {
      if (generation === this.runtimeGeneration && !this.logoutFenced && session === this.session && this.vault === null) return;
      if (openedVault) {
        const staleVault = openedVault;
        try {
          await this.closeVaultSession(staleVault);
          if (this.pendingVaultLock === staleVault) this.pendingVaultLock = null;
        } catch { this.pendingVaultLock = staleVault; }
        openedVault = null;
      }
      throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
    };
    try {
      await this.retryPendingVaultClosure(exclusion);
      if (!await this.quiesceAuthorityFlights()) {
        throw new Error('MOBILE_UNLOCK_AUTHORITY_QUIESCENCE_TIMEOUT');
      }
      await assertUnlockCurrent();
      await this.refreshPendingAuthorityBeforeUnlock(generation, session);
      await assertUnlockCurrent();
      let slot = await loadActiveVaultSlot(this.secrets);
      await assertUnlockCurrent();
      if (!slot && this.bootstrap) {
        slot = { version: 2, slot: null, slots: [], offlineDeny: null };
        await persistActiveVaultSlot(this.secrets, slot);
        await assertUnlockCurrent();
      }
      if (!slot) throw new Error('ACTIVE_VAULT_SLOT_MISSING');
      this.offlineDenyLatched ||= slot.offlineDeny !== null;
      if (slot.offlineDeny && !this.passwordSessionMayClearOfflineDeny) {
        throw new Error('MOBILE_OFFLINE_ACCESS_REAUTH_REQUIRED');
      }
      const expectedScope = this.bootstrap
        ? { companyId: this.bootstrap.principal.companyId, principalId: this.bootstrap.principal.principalId }
        : undefined;
      const pendingSigningEnrollment = this.pendingSigningEnrollmentIdentity;
      const pendingJournal = pendingSigningEnrollment && 'journal' in pendingSigningEnrollment
        ? pendingSigningEnrollment.journal
        : null;
      const journalBoundSlot = pendingJournal !== null
        && pendingJournal.state !== 'AWAITING_VAULT_PROOF'
        ? pendingJournal.vaultSlot
        : null;
      if (journalBoundSlot !== null && !slot.slots.includes(journalBoundSlot)) {
        throw new Error('MOBILE_SIGNING_ADOPTION_VAULT_SLOT_MISSING');
      }
      if (pendingSigningEnrollment) {
        let pendingSessionCurrent = false;
        try {
          pendingSessionCurrent = Boolean(
            session
              && session === this.session
              && session.currentState() === 'AUTHENTICATED'
              && this.sessionAuthorityMatchesBootstrap(session),
          );
        } catch {
          pendingSessionCurrent = false;
        }
        const pendingMetadataCurrent = pendingSigningEnrollment.runtimeGeneration === generation
          && pendingSigningEnrollment.signInAttempt === this.signInAttempt
          && pendingSigningEnrollment.companyId === expectedScope?.companyId
          && pendingSigningEnrollment.principalId === expectedScope?.principalId
          && pendingSigningEnrollment.installationId === this.loginInstallationId
          && pendingSigningEnrollment.deviceId === this.loginDeviceId
          && pendingSessionCurrent
          && this.bootstrap !== null
          && this.snapshot.principal?.companyId === pendingSigningEnrollment.companyId
          && this.snapshot.principal?.principalId === pendingSigningEnrollment.principalId;
        if (!pendingMetadataCurrent) {
          this.clearPendingSigningEnrollmentIdentityIfCurrent(pendingSigningEnrollment);
          throw new Error('MOBILE_SIGNING_ENROLLMENT_SCOPE_STALE');
        }
      }
      if (expectedScope && !pendingSigningEnrollment) {
        const installationId = this.loginInstallationId
          ?? await loadOrCreateInstallationId(this.secrets, this.randomId);
        await assertUnlockCurrent();
        this.biometricVault.bindSigningAdoptionScope({
          kind: 'RECOVERY_READ',
          ...expectedScope,
          installationId,
        });
        const durableJournal = await this.biometricVault.readSigningAdoptionJournal();
        this.biometricVault.clearBinding();
        if (durableJournal !== null) {
          await this.failClosedForSigningReauthentication(slot);
          throw new Error('MOBILE_PASSWORD_REAUTH_REQUIRED');
        }
      }
      if (!expectedScope) {
        if (!slot.slot) throw new Error('ACTIVE_VAULT_SLOT_MISSING');
        selectedSlot = slot.slot;
        await this.bindBiometricSlot({ slot: slot.slot, prompt });
        openedVault = await this.dependencies.openVault({
          slot: slot.slot,
          secretStore: this.secrets,
          vaultOpeningAuthority: this.vaultOpeningAuthority,
        });
        await assertUnlockCurrent();
      } else {
        const candidateSlots = journalBoundSlot === null ? slot.slots : [journalBoundSlot];
        for (const candidate of candidateSlots) {
          try {
            await this.bindBiometricSlot({ slot: candidate, scope: expectedScope, prompt });
            openedVault = await this.dependencies.openVault({
              slot: candidate,
              expectedScope,
              secretStore: this.secrets,
              vaultOpeningAuthority: this.vaultOpeningAuthority,
            });
            await assertUnlockCurrent();
            selectedSlot = candidate;
            break;
          } catch (error) {
            await assertUnlockCurrent();
            if (!(error instanceof VaultError) || error.code !== 'VAULT_SCOPE_MISMATCH') throw error;
          }
        }
        if (!openedVault) {
          if (journalBoundSlot !== null) {
            throw new VaultError('VAULT_SCOPE_MISMATCH', 'The signing adoption journal vault slot is unavailable');
          }
          let created: string | null = null;
          for (let attempt = 0; attempt < 16; attempt += 1) {
            const candidate = this.randomId();
            if (!slot.slots.includes(candidate)) {
              created = candidate;
              break;
            }
          }
          if (!created) throw new Error('ACTIVE_VAULT_SLOT_GENERATION_FAILED');
          selectedSlot = created;
          slot = reserveVaultSlot(slot, created);
          await persistActiveVaultSlot(this.secrets, slot);
          await assertUnlockCurrent();
          await this.bindBiometricSlot({ slot: created, scope: expectedScope, prompt });
          openedVault = await this.dependencies.openVault({
            slot: created,
            expectedScope,
            secretStore: this.secrets,
            vaultOpeningAuthority: this.vaultOpeningAuthority,
          });
          await assertUnlockCurrent();
        }
      }
      if (!openedVault || !selectedSlot) throw new Error('ACTIVE_VAULT_SLOT_MISSING');
      const vault = openedVault;
      const signingBinding = this.currentSigningBindingMetadata();
      await this.bindBiometricSlot({
        slot: selectedSlot,
        scope: vault.scope,
        prompt,
        ...(signingBinding ? { signingBinding } : {}),
      });
      await assertUnlockCurrent();
      const pending = this.pendingSigningEnrollmentIdentity;
      if (pending) {
        const currentBootstrap = this.bootstrap;
        const pendingIsCurrent = (): boolean => {
          try {
            return session !== null
              && pending.runtimeGeneration === generation
              && pending.signInAttempt === this.signInAttempt
              && pending.companyId === vault.scope.companyId
              && pending.principalId === vault.scope.principalId
              && pending.installationId === this.loginInstallationId
              && pending.deviceId === this.loginDeviceId
              && currentBootstrap !== null
              && pending.companyId === currentBootstrap.principal.companyId
              && pending.principalId === currentBootstrap.principal.principalId
              && session === this.session
              && session.currentState() === 'AUTHENTICATED'
              && this.sessionAuthorityMatchesBootstrap(session)
              && this.bootstrap === currentBootstrap
              && this.vault === null
              && this.snapshot.principal?.companyId === pending.companyId
              && this.snapshot.principal?.principalId === pending.principalId;
          } catch {
            return false;
          }
        };
        if (!pendingIsCurrent()) {
          this.clearPendingSigningEnrollmentIdentityIfCurrent(pending);
          throw new Error('MOBILE_SIGNING_ENROLLMENT_SCOPE_STALE');
        }
        const openedVaultSessionProof = this.biometricVault.registerOpenedVaultSession(vault, {
          runtimeGeneration: generation,
          isCurrent: () => pendingIsCurrent()
            && this.pendingSigningEnrollmentIdentity === pending
            && this.vault === null
            && this.runtimeGeneration === generation
            && this.signInAttempt === pending.signInAttempt
            && this.session === session
            && this.bootstrap === currentBootstrap,
        });
        signingAdoptionProofAttempted = true;
        const adoptionProof = this.biometricVault.issueOpenedVaultSigningAdoptionProof({
          freshPasswordScopeProof: pending.freshPasswordScopeProof,
          openedVaultSessionProof,
          workspace: pending.workspace,
          identifier: pending.identifier,
          installationId: pending.installationId,
          deviceId: pending.deviceId,
          journal: pending.journal,
        });
        const adoptedSigner = await this.biometricVault.adoptSigningEnrollment(adoptionProof);
        adoptedSigner.destroy();
        await assertUnlockCurrent();
        this.clearPendingSigningEnrollmentIdentityIfCurrent(pending);
      }
      if (this.passwordFallbackAllowed(vault.scope)) {
        await this.biometricVault?.migrateLegacyAliases();
        await this.refreshBiometricState();
      }
      await assertUnlockCurrent();
      let resolvedBootstrap = this.bootstrap;
      if (!this.bootstrap) {
        const cached = await loadBootstrapCache({
          database: vault.database,
          companyId: vault.scope.companyId,
          principalId: vault.scope.principalId,
          wallNow: this.wallNow,
        });
        await assertUnlockCurrent();
        if (!cached) {
          slot = activateVaultSlot(slot, selectedSlot);
          await persistActiveVaultSlot(this.secrets, slot);
          if (slot.slot !== vault.vaultId) throw new Error('MOBILE_VAULT_SLOT_ACTIVATION_FAILED');
          await assertUnlockCurrent();
          this.vault = vault;
          openedVault = null;
          this.publish({ phase: 'OFFLINE_NO_CACHE', errorCode: 'OFFLINE_NO_CACHE' });
          return vault;
        }
        resolvedBootstrap = cached.bootstrap;
      } else {
        try {
          await persistBootstrapCache({
            database: vault.database,
            bootstrap: this.bootstrap,
            receivedMonotonicMs: this.monotonicNow(),
          });
          await assertUnlockCurrent();
        } catch (cause) {
          try { await this.persistOfflineDeny('AUTHORITY_PERSISTENCE_FAILED', slot); } catch { /* Bounded error below. */ }
          await assertUnlockCurrent();
          throw new Error('MOBILE_AUTHORITY_PERSISTENCE_FAILED', { cause });
        }
      }
      if (slot.offlineDeny || this.offlineDenyLatched) {
        const confirmed = await loadBootstrapCache({
          database: vault.database,
          companyId: vault.scope.companyId,
          principalId: vault.scope.principalId,
          wallNow: this.wallNow,
        });
        await assertUnlockCurrent();
        if (!confirmed || !resolvedBootstrap
          || confirmed.bootstrap.accountAccessRevision !== resolvedBootstrap.accountAccessRevision
          || !sameAccountAccess(confirmed.bootstrap.accountAccess, resolvedBootstrap.accountAccess)) {
          throw new Error('MOBILE_AUTHORITY_PERSISTENCE_FAILED');
        }
        slot = await clearOfflineDenyAndActivateVaultSlot(this.secrets, slot, selectedSlot);
        if (slot.slot !== vault.vaultId) throw new Error('MOBILE_VAULT_SLOT_ACTIVATION_FAILED');
        await assertUnlockCurrent();
        this.offlineDenyLatched = false;
        this.passwordSessionMayClearOfflineDeny = false;
        this.refreshTerminalLatched = false;
      } else {
        slot = activateVaultSlot(slot, selectedSlot);
        await persistActiveVaultSlot(this.secrets, slot);
        if (slot.slot !== vault.vaultId) throw new Error('MOBILE_VAULT_SLOT_ACTIVATION_FAILED');
        await assertUnlockCurrent();
        this.passwordSessionMayClearOfflineDeny = false;
      }
      this.vault = vault;
      openedVaultCommitted = true;
      this.bootstrap = resolvedBootstrap;
      if (resolvedBootstrap) this.publishIdentity(resolvedBootstrap);
      if (!this.isRuntimeGenerationCurrent(generation, vault, session)) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      const facilitySelected = await this.resolveActiveFacility(generation);
      if (!this.isRuntimeGenerationCurrent(generation, vault, session)) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      if (!facilitySelected) {
        this.biometricVault?.clearPasswordFallback();
        openedVault = null;
        return vault;
      }
      await this.configureUnlockedRuntime(generation);
      if (!this.isRuntimeGenerationCurrent(generation, vault, session)) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      if (this.snapshot.online) await this.resumeOnline();
      else await this.hydrateWork(false);
      if (!this.isRuntimeGenerationCurrent(generation, vault, session)) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      this.biometricVault?.clearPasswordFallback();
      openedVault = null;
      return vault;
    } catch (error) {
      if (openedVault) {
        const failedVault = openedVault;
        openedVault = null;
        const ownsFailedVault = !openedVaultCommitted || this.vault === failedVault;
        if (this.vault === failedVault) {
          this.vault = null;
          this.authorization = null;
          this.syncEngine = null;
          this.stopSyncProgress();
          this.signer?.destroy();
          this.signer = null;
        }
        this.biometricVault?.clearBinding();
        if (ownsFailedVault) {
          try { await this.closeVaultSession(failedVault); } catch { this.pendingVaultLock = failedVault; }
        }
      }
      if (!openedVault) this.biometricVault?.clearBinding();
      if (signingAdoptionProofAttempted) {
        if (generation === this.runtimeGeneration && !this.logoutFenced) {
          await this.failClosedForSigningReauthentication();
          throw new Error('REAUTHENTICATION_REQUIRED', { cause: error });
        }
      }
      throw error;
    }
  }

  private async refreshPendingAuthorityBeforeUnlock(
    generation: number,
    session: MemoryAccessSession | null,
  ): Promise<void> {
    if (!this.authorityBootstrapRefreshRequired) return;
    if (!session || session !== this.session || session.currentState() !== 'AUTHENTICATED') {
      throw new Error('SIGN_IN_REQUIRED');
    }
    if (!this.snapshot.online) throw new Error('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED');
    try {
      await this.loadAuthoritativeSession(generation);
    } catch (error) {
      if (error instanceof MobileTransportError || errorCode(error) === 'REFRESH_AMBIGUOUS') {
        this.publish({ online: false });
        throw new Error('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED', { cause: error });
      }
      throw error;
    }
    if (!this.isRuntimeGenerationCurrent(generation, null, session)) {
      throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
    }
    if (!this.sessionAuthorityMatchesBootstrap(session)) {
      throw new Error('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED');
    }
    this.authorityBootstrapRefreshRequired = false;
  }

  async lockVault(expectedSession?: PrincipalVaultSession): Promise<void> {
    const active = this.vault;
    if (!active) {
      // A delayed opener may not have published its session yet. Paramless
      // and expected-session locks both fence that opener so it cannot
      // resurrect a vault after the caller has moved to a locked state.
      const pendingUnlock = this.unlockFlight?.promise ?? null;
      if (pendingUnlock) this.fenceWriteRuntime();
      this.clearDraftOrigins();
      this.publish({
        phase: this.snapshot.online ? 'LOCKED' : 'LOCKED_OFFLINE',
        writeAuthority: 'FROZEN',
        draftOrigin: 'NONE',
      });
      this.biometricVault?.clearBinding();
      if (expectedSession) await expectedSession.lock();
      if (pendingUnlock && !await this.quiesceLogoutFlights()) return;
      return;
    }
    if (expectedSession && expectedSession !== active) {
      await expectedSession.lock();
      return;
    }
    this.fenceWriteRuntime();
    this.pendingVaultLock = active;
    this.vault = null;
    this.publish({
      phase: this.snapshot.online ? 'LOCKED' : 'LOCKED_OFFLINE',
      workItems: [], selectedWorkLocalId: null, workSelectionRevision: null,
      cachedWork: null,
      draft: null,
      writeAuthority: this.authorityRefreshRequired
        ? 'VERIFYING'
        : this.snapshot.accountAccess?.mode === 'READ_ONLY' ? 'FROZEN' : 'UNKNOWN',
      leaseState: 'NO_LEASE',
      leaseExpiresAt: null,
      errorCode: this.authorityRefreshRequired ? 'MOBILE_AUTHORITY_REFRESH_REQUIRED' : null,
    });
    this.biometricVault?.clearBinding();
    if (!await this.quiesceLogoutFlights()) return;
    try {
      await this.closeVaultSession(active);
      if (this.pendingVaultLock === active) this.pendingVaultLock = null;
    } catch {
      // Keep the exact handle for the bounded closure retry path.
    }
  }

  private async configureUnlockedRuntime(expectedGeneration = this.runtimeGeneration): Promise<boolean> {
    if (!this.vault || !this.bootstrap || !this.api && this.snapshot.online) throw new Error('MOBILE_RUNTIME_NOT_BOOTSTRAPPED');
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const session = this.session;
    if (!this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)) return false;
    const principal = bootstrap.principal;
    if (this.vault.scope.companyId !== principal.companyId || this.vault.scope.principalId !== principal.principalId) {
      throw new Error('VAULT_SCOPE_MISMATCH');
    }
    if (bootstrap.killSwitches.mobileAccessDisabled) {
      await quarantineBootstrapCache(vault.database, principal.companyId, principal.principalId, 'MOBILE_ACCESS_DISABLED');
      if (!this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)) return false;
      this.publish({
        phase: 'ACCESS_DISABLED', writeAuthority: 'FROZEN', leaseState: 'NO_LEASE', leaseExpiresAt: null,
        errorCode: 'MOBILE_ACCESS_DISABLED',
      });
      return false;
    }
    if (bootstrap.accountAccess.mode !== 'FULL') {
      this.authorization = null;
      this.syncEngine = null;
      this.signer?.destroy();
      this.signer = null;
      this.publish({ writeAuthority: 'FROZEN', leaseState: 'NO_LEASE', leaseExpiresAt: null });
      return false;
    }
    const sessionAccess = session?.currentAccountAccess() ?? null;
    const sessionRevision = session?.currentAccountAccessRevision() ?? null;
    if (this.snapshot.online && (!sessionAccess || sessionAccess.mode !== 'FULL'
      || !sameAccountAccess(sessionAccess, bootstrap.accountAccess)
      || sessionRevision !== bootstrap.accountAccessRevision)) {
      this.publish({ writeAuthority: 'FROZEN', errorCode: 'MOBILE_ACCOUNT_AUTHORITY_MISMATCH' });
      return false;
    }
    const facility = bootstrap.facilities.find((entry) => entry.id === this.snapshot.activeFacility?.id
      && principal.assignedFacilityIds.includes(entry.id));
    if (!facility) {
      this.clearDraftOrigins();
      this.authorization = null;
      this.syncEngine = null;
      this.signer?.destroy();
      this.signer = null;
      this.publish({ writeAuthority: 'FROZEN', leaseState: 'NO_LEASE', leaseExpiresAt: null });
      return false;
    }
    const deviceId = this.loginDeviceId ?? bootstrap.leases[0]?.lease.deviceId;
    if (facility && deviceId) {
      try {
        this.authorization = await loadOfflineAuthorizationContext({
          database: vault.database,
          companyId: principal.companyId,
          principalId: principal.principalId,
          facilityId: facility.id,
          deviceId,
          killSwitches: bootstrap.killSwitches,
          monotonicNow: this.monotonicNow,
          wallNow: this.wallNow,
        });
      } catch {
        this.authorization = null;
      }
    }
    if (!this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)) return false;
    if (!this.authorization) {
      this.publish({
        writeAuthority: 'FROZEN', leaseState: 'NO_LEASE', leaseExpiresAt: null,
        errorCode: 'OFFLINE_AUTHORIZATION_CACHE_MISSING',
      });
      return false;
    }
    this.loginDeviceId ??= this.authorization.deviceId;
    if (!this.activateDeviceLeaseLifecycle(expectedGeneration)) {
      if (this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)) {
        this.publish({ writeAuthority: 'FROZEN' });
      }
      return false;
    }
    const loadedSigner = await DeviceSigningKey.loadOrCreate({
      companyId: principal.companyId,
      principalId: principal.principalId,
      secretStore: this.secrets,
      allowCreate: false,
    });
    if (!this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)) {
      loadedSigner.destroy();
      return false;
    }
    this.signer?.destroy();
    this.signer = loadedSigner;
    if (this.api && this.authorization) {
      this.syncEngine = this.createSyncEngine(expectedGeneration, vault, session);
      if (!this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)) {
        this.syncEngine = null;
        this.signer?.destroy();
        this.signer = null;
        return false;
      }
    }
    if (this.authorityRefreshRequired) {
      this.publish({ writeAuthority: 'VERIFYING', errorCode: 'MOBILE_AUTHORITY_REFRESH_REQUIRED' });
      return true;
    }
    this.publish({
      writeAuthority: 'FULL',
      leaseState: 'VALID',
      leaseExpiresAt: this.authorization.lease.expiresAt,
      errorCode: null,
    });
    this.scheduleSyncProgress();
    return true;
  }

  enableBiometrics(copy: BiometricPromptCopy): Promise<void> {
    return this.startBiometricSettings(async () => {
      const context = this.assertBiometricSettingsContext();
      try {
        this.biometricVault!.clearBinding();
        await this.biometricVault!.bindPrincipal({
          slot: context.vault.vaultId,
          companyId: context.vault.scope.companyId,
          principalId: context.vault.scope.principalId,
          passwordFallbackAllowed: true,
          prompt: copy,
        });
        await this.biometricVault!.migrateLegacyAliases();
        await this.biometricVault!.enable(copy, context.isCurrent);
        if (!context.isCurrent()) {
          try {
            await this.biometricVault!.bindPrincipal({
              slot: context.vault.vaultId,
              companyId: context.vault.scope.companyId,
              principalId: context.vault.scope.principalId,
              passwordFallbackAllowed: true,
              prompt: copy,
            });
            await this.biometricVault!.disable(() => true);
          } catch { /* A later unlock remains fail-closed if compensation cannot finish. */ }
          throw new Error('BIOMETRIC_ENABLE_CONTEXT_STALE');
        }
        this.publish({ biometricState: 'ENABLED', errorCode: null });
      } catch (error) {
        if (context.isCurrent()) {
          let state: BiometricVaultState | null = null;
          try { state = await this.biometricVault!.currentState(); } catch { /* Keep prior safe state. */ }
          this.publish({
            ...(state ? { biometricState: state } : {}),
            errorCode: biometricSettingsErrorCode(error),
          });
        }
        throw error;
      } finally {
        this.biometricVault!.clearPasswordFallback();
      }
    });
  }

  private startBiometricSettings(operation: () => Promise<void>): Promise<void> {
    if (this.biometricSettingsFlight) return Promise.reject(new Error('BIOMETRIC_SETTINGS_BUSY'));
    let tracked!: Promise<void>;
    tracked = Promise.resolve().then(operation).finally(() => {
      if (this.biometricSettingsFlight === tracked) this.biometricSettingsFlight = null;
      if (!this.foreground) this.biometricVault?.clearBinding();
    });
    this.biometricSettingsFlight = tracked;
    return tracked;
  }

  canConfigureBiometrics(): boolean {
    return Boolean(this.biometricVault && !this.biometricSettingsFlight
      && this.snapshot.phase === 'READY' && this.snapshot.online && this.foreground
      && this.vault && this.bootstrap && this.session?.currentState() === 'AUTHENTICATED'
      && this.passwordFallbackAllowed(this.vault.scope));
  }

  disableBiometrics(): Promise<void> {
    return this.startBiometricSettings(async () => {
      const context = this.assertBiometricSettingsContext();
      try {
        this.biometricVault!.clearBinding();
        await this.biometricVault!.bindPrincipal({
          slot: context.vault.vaultId,
          companyId: context.vault.scope.companyId,
          principalId: context.vault.scope.principalId,
          passwordFallbackAllowed: true,
        });
        await this.biometricVault!.disable(context.isCurrent);
        if (!context.isCurrent()) throw new Error('BIOMETRIC_DISABLE_CONTEXT_STALE');
        this.publish({ biometricState: 'OFF', errorCode: null });
      } catch (error) {
        if (context.isCurrent()) {
          let state: BiometricVaultState | null = null;
          try { state = await this.biometricVault!.currentState(); } catch { /* Keep prior safe state. */ }
          this.publish({
            ...(state ? { biometricState: state } : {}),
            errorCode: biometricSettingsErrorCode(error),
          });
        }
        throw error;
      } finally {
        this.biometricVault!.clearPasswordFallback();
      }
    });
  }

  requestBiometricPasswordFallback(): void {
    if (this.snapshot.biometricState === 'OFF') return;
    this.fenceWriteRuntime();
    this.passwordAuthentication = null;
    this.biometricVault?.clearBinding();
    this.publish({
      phase: 'REAUTHENTICATION_REQUIRED',
      writeAuthority: 'FROZEN',
      errorCode: 'BIOMETRIC_PASSWORD_REAUTH_REQUIRED',
    });
  }

  private assertBiometricSettingsContext(): {
    vault: PrincipalVaultSession;
    isCurrent: () => boolean;
  } {
    if (!this.biometricVault) throw new Error('BIOMETRIC_MODULE_UNAVAILABLE');
    if (this.snapshot.phase !== 'READY' || !this.snapshot.online || !this.foreground || !this.vault || !this.bootstrap
      || !this.session || this.session.currentState() !== 'AUTHENTICATED') {
      throw new Error('BIOMETRIC_ONLINE_READY_REQUIRED');
    }
    if (!this.passwordFallbackAllowed(this.vault.scope)) {
      throw new Error('BIOMETRIC_PASSWORD_REAUTH_REQUIRED');
    }
    const vault = this.vault;
    const session = this.session;
    const generation = this.runtimeGeneration;
    return {
      vault,
      isCurrent: () => this.isRuntimeGenerationCurrent(generation, vault, session)
        && this.snapshot.phase === 'READY'
        && this.snapshot.online
        && this.foreground
        && this.passwordFallbackAllowed(vault.scope),
    };
  }

  setOnline(online: boolean): void {
    this.publish({
      online,
      deviceListState: 'IDLE',
      deviceActionDeviceId: null,
    });
    if (online && this.vault && this.foreground && !this.logoutFenced && !this.refreshTerminalLatched) {
      this.activateDeviceLeaseLifecycle();
      void this.resumeOnline();
    }
    if (!online) {
      this.stopSyncProgress();
      if (this.snapshot.phase === 'READY') this.publish({ phase: 'OFFLINE_READY' });
    }
  }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    if (!foreground) {
      this.stopSyncProgress();
      this.deviceLeaseManager.disarm();
      if (!this.biometricSettingsFlight) this.biometricVault?.clearBinding();
      return;
    }
    if (this.snapshot.phase === 'PRIVACY_STATUS_ONLY'
      && this.privacyStatusToken && this.privacyStatusDeadline) {
      if (this.isPrivacyStatusExpired(this.privacyStatusDeadline)) {
        this.expirePrivacyStatusSession();
      } else {
        this.schedulePrivacyStatusExpiry({
          deadline: this.privacyStatusDeadline,
          generation: this.runtimeGeneration,
          token: this.privacyStatusToken,
        });
      }
      return;
    }
    if (this.vault && !this.logoutFenced && !this.refreshTerminalLatched) {
      this.activateDeviceLeaseLifecycle();
    }
    if (this.snapshot.online && this.vault && !this.refreshTerminalLatched) {
      void this.resumeOnline();
      this.scheduleSyncProgress();
    }
  }

  private settlePublicOnlineFlight(
    active: Promise<void>,
    retryDeferredAuthorityRefresh: boolean,
  ): Promise<void> {
    return active.then(async () => {
      const terminal = this.terminalRefreshFlight;
      if (terminal && this.terminalRefreshConcurrentOnlineFlight === active) {
        // The registered online flight has settled, so a terminal flight that
        // was draining it can now finish without creating a circular wait.
        await terminal;
        return;
      }
      if (!retryDeferredAuthorityRefresh) return;
      const pending = this.authorityRefreshRequired;
      const attempt = this.authorityRefreshAttempt;
      if (pending && (!attempt
        || pending.epoch !== attempt.epoch
        || attempt.runtimeGeneration !== this.runtimeGeneration)) {
        await this.resumeOnline();
      }
    });
  }

  resumeOnline(): Promise<void> {
    if (this.refreshTerminalLatched) {
      return this.terminalRefreshFlight ?? Promise.resolve();
    }
    if (!this.evidencePlaintextCleanupConfirmed || this.logoutFenced) {
      return Promise.resolve();
    }
    if (this.facilitySwitchFlight) {
      const switching = this.facilitySwitchFlight.flight;
      return switching.then(
        () => this.resumeOnline(),
        () => this.authorityRefreshRequired ? this.resumeOnline() : undefined,
      );
    }
    if (this.onlineFlight) {
      const active = this.onlineFlight;
      return this.settlePublicOnlineFlight(active, true);
    }
    const active = this.executeOnline().finally(() => {
      if (this.onlineFlight === active) this.onlineFlight = null;
    });
    this.onlineFlight = active;
    return this.settlePublicOnlineFlight(active, false);
  }

  requireAuthorityRefresh(eventType: MobileAuthoritySecurityEvent): void {
    if (this.logoutFenced || this.refreshTerminalLatched || !this.session) return;
    const epoch = ++this.authorityRefreshEpoch;
    this.authorityRefreshRequired = Object.freeze({ epoch, eventType });
    this.fenceWriteRuntime();
    this.publish({ writeAuthority: 'VERIFYING', errorCode: 'MOBILE_AUTHORITY_REFRESH_REQUIRED' });
  }

  handleAuthorityEvent(eventType: MobileRuntimeAuthorityEvent): Promise<void> {
    if (this.logoutFenced) return this.logoutFlight ?? Promise.resolve();
    if (eventType === 'DEVICE_REVOKED' || eventType === 'SESSION_REVOKED') {
      return this.enterTerminalRefreshState(undefined, 'EXPLICIT_AUTH_REJECTION', 'REVOKED');
    }
    if (eventType === 'TOKEN_EXPIRED') {
      return this.enterTerminalRefreshState(undefined, 'TERMINAL_REFRESH', 'NO_LEASE');
    }
    if (this.refreshTerminalLatched) return this.terminalRefreshFlight ?? Promise.resolve();
    const bootstrap = this.bootstrap;
    const key = JSON.stringify([
      eventType,
      bootstrap?.principal.companyId ?? null,
      bootstrap?.principal.principalId ?? null,
      bootstrap?.principal.authzVersion ?? null,
      this.snapshot.activeFacility?.id ?? null,
      this.loginDeviceId,
    ]);
    const existing = this.authorityEventFlights.get(key);
    if (existing) return existing;
    this.requireAuthorityRefresh(eventType);
    const operation = this.resumeOnline();
    let tracked!: Promise<void>;
    tracked = operation.finally(() => {
      if (this.authorityEventFlights.get(key) === tracked) this.authorityEventFlights.delete(key);
    });
    this.authorityEventFlights.set(key, tracked);
    return tracked;
  }

  private async refreshActiveDeviceLease(expectedGeneration: number): Promise<boolean> {
    const api = this.api;
    const bootstrap = this.bootstrap;
    const vault = this.vault;
    const session = this.session;
    const facilityId = this.snapshot.activeFacility?.id;
    const deviceId = this.loginDeviceId;
    if (!api || typeof api.refreshLease !== 'function' || !bootstrap || !vault || !facilityId || !deviceId
      || bootstrap.accountAccess.mode !== 'FULL') return false;
    const response = await api.refreshLease(facilityId);
    if (!this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)
      || this.bootstrap !== bootstrap || this.snapshot.activeFacility?.id !== facilityId) return false;
    if (response.lease.companyId !== bootstrap.principal.companyId
      || response.lease.principalId !== bootstrap.principal.principalId
      || response.lease.authzVersion !== bootstrap.principal.authzVersion
      || response.lease.facilityId !== facilityId
      || response.lease.deviceId !== deviceId
      || response.authorizationRevision !== bootstrap.authorizationRevision
      || response.accountAccessRevision !== bootstrap.accountAccessRevision
      || !sameAccountAccess(response.accountAccess, bootstrap.accountAccess)) {
      throw new Error('MOBILE_DEVICE_LEASE_SCOPE_MISMATCH');
    }
    this.bootstrap = {
      ...bootstrap,
      leases: [
        ...bootstrap.leases.filter(({ lease }) => (
          lease.facilityId !== facilityId || lease.deviceId !== deviceId
        )),
        response,
      ],
    };
    return true;
  }

  private async executeOnline(): Promise<void> {
    if (this.logoutFenced || this.refreshTerminalLatched
      || !this.vault || !this.session || !this.dependencies.authGateway
      || !this.foreground || !this.snapshot.online) return;
    const vault = this.vault;
    const session = this.session;
    const generation = this.runtimeGeneration;
    const authorityRefresh = this.authorityRefreshRequired;
    this.authorityRefreshAttempt = authorityRefresh
      ? Object.freeze({ epoch: authorityRefresh.epoch, runtimeGeneration: generation })
      : null;
    try {
      if (!session.currentAccessToken()) {
        await session.refresh();
      }
      if (!this.isRuntimeGenerationCurrent(generation, vault, session) || !this.foreground) return;
      await this.loadAuthoritativeSession(generation);
      if (!this.isRuntimeGenerationCurrent(generation, vault, session) || !this.foreground) return;
      if (!this.bootstrap) throw new Error('MOBILE_RUNTIME_NOT_BOOTSTRAPPED');
      await persistBootstrapCache({
        database: vault.database,
        bootstrap: this.bootstrap,
        receivedMonotonicMs: this.monotonicNow(),
      });
      if (!this.isRuntimeGenerationCurrent(generation, vault, session) || !this.foreground) return;
      const facilitySelected = await this.resolveActiveFacility(generation);
      if (!this.isRuntimeGenerationCurrent(generation, vault, session) || !this.foreground) return;
      if (!facilitySelected) return;
      const leaseRefreshed = await this.refreshActiveDeviceLease(generation);
      if (!this.isRuntimeGenerationCurrent(generation, vault, session) || !this.foreground) return;
      if (leaseRefreshed) {
        if (!this.bootstrap) throw new Error('MOBILE_RUNTIME_NOT_BOOTSTRAPPED');
        await persistBootstrapCache({
          database: vault.database,
          bootstrap: this.bootstrap,
          receivedMonotonicMs: this.monotonicNow(),
        });
        if (!this.isRuntimeGenerationCurrent(generation, vault, session) || !this.foreground) return;
      }
      const fullAuthorityInstalled = await this.configureUnlockedRuntime(generation);
      if (!this.isRuntimeGenerationCurrent(generation, vault, session) || !this.foreground) return;
      if (authorityRefresh) {
        if (!fullAuthorityInstalled || this.authorityRefreshRequired !== authorityRefresh) return;
        this.authorityRefreshRequired = null;
        this.authorityRefreshAttempt = null;
        this.publish({ writeAuthority: 'FULL', errorCode: null });
        this.scheduleSyncProgress();
      }
      if (this.snapshot.phase === 'ACCESS_DISABLED') return;
      const principal = this.bootstrap.principal;
      let projected = 0;
      let unavailable = 0;
      if (this.api) {
        const puller = new AssignedWorkPuller(vault.database, this.api);
        for (const facility of this.bootstrap.facilities) {
          if (!this.isRuntimeGenerationCurrent(generation, vault, session) || !this.foreground) return;
          const result = await puller.pull({
            companyId: principal.companyId,
            principalId: principal.principalId,
            facilityId: facility.id,
            authzVersion: principal.authzVersion,
            isRuntimeCurrent: () => this.isRuntimeGenerationCurrent(generation, vault, session)
              && this.foreground,
          });
          projected += result.cached;
          unavailable += result.unavailable;
        }
      }
      if (!this.isRuntimeGenerationCurrent(generation, vault, session) || !this.foreground) return;
      await this.hydrateWork(true, unavailable > 0 && projected === 0);
      if (!this.isRuntimeGenerationCurrent(generation, vault, session) || !this.foreground) return;
      await this.resumePendingEvidence();
      if (!this.isRuntimeGenerationCurrent(generation, vault, session) || !this.foreground) return;
      await this.syncEngine?.drainReady();
      if (!this.isRuntimeGenerationCurrent(generation, vault, session) || !this.foreground) return;
      await this.refreshDraftReceipt();
      if (!this.isRuntimeGenerationCurrent(generation, vault, session) || !this.foreground) return;
      this.publish({ lastSuccessfulSync: new Date(this.wallNow()).toISOString() });
      this.scheduleSyncProgress();
    } catch (error) {
      // A subscriber may have started terminal refresh while this online
      // flight is unwinding; that terminal flight waits for this flight.
      if (this.refreshTerminalLatched) {
        const terminal = this.terminalRefreshFlight;
        if (terminal && this.terminalRefreshOriginFlight === this.onlineFlight) await terminal;
        return;
      }
      if (isTerminalRefreshFailure(error)) {
        await this.enterTerminalRefreshState(undefined, 'TERMINAL_REFRESH', 'NO_LEASE', this.onlineFlight ?? undefined);
        return;
      }
      if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
      if (isOrdinaryTransportOutage(error)) {
        this.publish({ online: false });
        await this.hydrateWork(false);
        return;
      }
      if (error instanceof MobileApiError && error.status === 401) {
        await this.enterTerminalRefreshState(
          undefined,
          'EXPLICIT_AUTH_REJECTION',
          isExplicitDeviceRevocation(error) ? 'REVOKED' : 'NO_LEASE',
          this.onlineFlight ?? undefined,
        );
        return;
      }
      if (isExplicitAuthorizationRejection(error)) {
        const principal = this.bootstrap?.principal;
        try {
          await this.persistOfflineDeny('EXPLICIT_AUTH_REJECTION');
          if (principal) {
            await quarantineBootstrapCache(
              vault.database,
              principal.companyId,
              principal.principalId,
              errorCode(error),
            );
          }
        } catch (cause) {
          this.publish({ phase: 'STALE_AUTHORIZATION', writeAuthority: 'FROZEN', errorCode: errorCode(cause) });
          return;
        }
        if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
        this.publish({ phase: 'STALE_AUTHORIZATION', errorCode: errorCode(error) });
        return;
      }
      if ((error instanceof MobileApiError && error.status === 404)
        || errorCode(error).startsWith('ASSIGNED_WORK_')) {
        this.publish({ phase: 'ASSIGNED_WORK_UNAVAILABLE', errorCode: 'ASSIGNED_WORK_PROJECTION_UNAVAILABLE' });
        return;
      }
      if (errorCode(error).includes('AUTHORIZATION') || errorCode(error).includes('SCOPE')) {
        const principal = this.bootstrap?.principal;
        if (principal) {
          try {
            await quarantineBootstrapCache(vault.database, principal.companyId, principal.principalId, errorCode(error));
          } catch (cause) {
            try { await this.persistOfflineDeny('AUTHORITY_PERSISTENCE_FAILED'); } catch { /* In-memory latch remains. */ }
            throw new Error('MOBILE_AUTHORITY_PERSISTENCE_FAILED', { cause });
          }
        }
        if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
        this.publish({ phase: 'STALE_AUTHORIZATION', errorCode: errorCode(error) });
        return;
      }
      this.publish({ phase: 'ERROR', errorCode: errorCode(error) });
    }
  }

  private async hydrateWork(online: boolean, projectionUnavailable = false): Promise<void> {
    if (!this.vault || !this.bootstrap) return;
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const session = this.session;
    const generation = this.runtimeGeneration;
    const facility = bootstrap.facilities.find((entry) => entry.id === this.snapshot.activeFacility?.id
      && bootstrap.principal.assignedFacilityIds.includes(entry.id));
    if (!facility) {
      const selectionRequired = bootstrap.facilities.length > 0;
      this.publish({
        phase: selectionRequired ? 'FACILITY_SELECTION_REQUIRED' : 'STALE_AUTHORIZATION',
        activeFacility: null,
        facilitySelection: {
          status: selectionRequired ? 'REQUIRED' : 'UNAVAILABLE',
          selectedFacilityId: null,
          pendingFacilityId: null,
          revision: this.snapshot.facilitySelection.revision,
        },
        workItems: [], selectedWorkLocalId: null, workSelectionRevision: null,
        cachedWork: null,
        draft: null,
        writeAuthority: 'FROZEN',
        errorCode: selectionRequired ? null : 'MOBILE_NO_FACILITY_ACCESS',
      });
      return;
    }
    const view = await this.loadFacilityView(vault, bootstrap, facility.id, online, projectionUnavailable);
    if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
    this.publish(view);
  }

  private async loadFacilityView(
    vault: PrincipalVaultSession,
    bootstrap: ReturnTypeOfBootstrap,
    facilityId: string,
    online: boolean,
    projectionUnavailable = false,
  ): Promise<Pick<MobileRuntimeSnapshot,
    'workItems' | 'selectedWorkLocalId' | 'workSelectionRevision' | 'cachedWork' | 'draft' | 'draftOrigin' | 'phase' | 'errorCode'>> {
    const workItems = await loadCachedAssignedWork({
      database: vault.database,
      companyId: bootstrap.principal.companyId,
      principalId: bootstrap.principal.principalId,
      authzVersion: bootstrap.principal.authzVersion,
      facilityId,
    });
    const selection = await resolveWorkSelection({
      database: vault.database,
      companyId: bootstrap.principal.companyId,
      principalId: bootstrap.principal.principalId,
      authzVersion: bootstrap.principal.authzVersion,
      facilityId,
      workItems,
      now: () => new Date(this.wallNow()).toISOString(),
    });
    const cachedWork = selection.selectedWorkLocalId === null
      ? null
      : workItems.find((work) => work.localId === selection.selectedWorkLocalId) ?? null;
    const draft = cachedWork ? await restoreWorkDraft({
      database: vault.database,
      companyId: cachedWork.companyId,
      principalId: cachedWork.principalId,
      authzVersion: cachedWork.authzVersion,
      facilityId: cachedWork.facilityId,
      localId: cachedWork.localId,
    }) : null;
    return {
      workItems,
      selectedWorkLocalId: cachedWork?.localId ?? null,
      workSelectionRevision: selection.revision,
      cachedWork,
      draft: draft && 'status' in draft ? draft : null,
      draftOrigin: this.draftOriginFor(draft && 'status' in draft ? draft : null),
      phase: workItems.length > 0
        ? online ? 'READY' : 'OFFLINE_READY'
        : online
          ? projectionUnavailable ? 'ASSIGNED_WORK_UNAVAILABLE' : 'READY'
          : 'OFFLINE_NO_CACHE',
      errorCode: workItems.length > 0 || (online && !projectionUnavailable)
        ? null
        : online ? 'ASSIGNED_WORK_PROJECTION_UNAVAILABLE' : 'OFFLINE_NO_CACHE',
    };
  }

  private assertWorkMutationAuthorized(scope: {
    companyId: string;
    principalId: string;
    facilityId: string;
  }): {
    vault: PrincipalVaultSession;
    bootstrap: ReturnTypeOfBootstrap;
    authorization: MobileOfflineAuthorizationContext;
    generation: number;
    session: MemoryAccessSession | null;
  } {
    if (this.logoutFenced || !this.vault || !this.bootstrap) throw new Error('MOBILE_VAULT_LOCKED');
    if (this.snapshot.phase !== 'READY' && this.snapshot.phase !== 'OFFLINE_READY') {
      throw new Error('WORK_EXECUTION_AUTHORIZATION_STALE');
    }
    const principal = this.bootstrap.principal;
    if (!canExecuteAssignedWork(principal.role)) throw new Error('WORK_EXECUTION_ROLE_FORBIDDEN');
    const sessionAccess = this.session?.currentAccountAccess() ?? null;
    const sessionRevision = this.session?.currentAccountAccessRevision() ?? null;
    if (this.snapshot.writeAuthority !== 'FULL'
      || this.snapshot.accountAccess?.mode !== 'FULL'
      || this.bootstrap.accountAccess.mode !== 'FULL'
      || !sameAccountAccess(this.snapshot.accountAccess, this.bootstrap.accountAccess)
      || this.snapshot.accountAccessRevision !== this.bootstrap.accountAccessRevision
      || (this.snapshot.online && (!sessionAccess || sessionAccess.mode !== 'FULL'
        || !sameAccountAccess(sessionAccess, this.bootstrap.accountAccess)
        || sessionRevision !== this.bootstrap.accountAccessRevision))) {
      throw new Error('WORK_EXECUTION_AUTHORIZATION_STALE');
    }
    if (this.bootstrap.killSwitches.mobileAccessDisabled || this.bootstrap.killSwitches.offlineWritesDisabled) {
      throw new Error('MOBILE_OFFLINE_KILL_SWITCH');
    }
    if (scope.companyId !== principal.companyId
      || scope.principalId !== principal.principalId
      || !principal.assignedFacilityIds.includes(scope.facilityId)) {
      throw new Error('WORK_EXECUTION_SCOPE_MISMATCH');
    }
    const authorization = this.authorization;
    if (!authorization
      || authorization.principal.companyId !== principal.companyId
      || authorization.principal.principalId !== principal.principalId
      || authorization.principal.authzVersion !== principal.authzVersion
      || authorization.principal.role !== principal.role) {
      throw new Error('WORK_EXECUTION_AUTHORIZATION_STALE');
    }
    const leaseScope = this.currentDeviceLeaseScope(authorization);
    if (!leaseScope) throw new Error('WORK_EXECUTION_AUTHORIZATION_STALE');
    this.deviceLeaseManager.assertOperationAllowed(leaseScope, authorization, 'WORK_ORDER_START');
    assertOfflineAuthorized({
      principal: authorization.principal,
      lease: authorization.lease,
      clock: authorization.clock,
      facilityId: scope.facilityId,
      operationType: 'WORK_ORDER_START',
    });
    return {
      vault: this.vault,
      bootstrap: this.bootstrap,
      authorization,
      generation: this.runtimeGeneration,
      session: this.session,
    };
  }

  selectWork(localId: string): Promise<void> {
    const bootstrap = this.bootstrap;
    const vault = this.vault;
    const session = this.session;
    const facilityId = this.snapshot.activeFacility?.id;
    if (this.logoutFenced || !bootstrap || !vault || !facilityId
      || (this.snapshot.phase !== 'READY' && this.snapshot.phase !== 'OFFLINE_READY')) {
      return Promise.reject(new Error('MOBILE_WORK_SELECTION_UNAVAILABLE'));
    }
    const target = this.snapshot.workItems.find((work) => work.localId === localId
      && work.companyId === bootstrap.principal.companyId
      && work.principalId === bootstrap.principal.principalId
      && work.authzVersion === bootstrap.principal.authzVersion
      && work.facilityId === facilityId);
    if (!target) return Promise.reject(new Error('MOBILE_WORK_SELECTION_TARGET_INVALID'));
    if (this.snapshot.selectedWorkLocalId === localId) return Promise.resolve();
    const scopeKey = `${target.companyId}:${target.principalId}:${target.authzVersion}:${target.facilityId}:${localId}`;
    const active = this.workSelectionFlights.get(scopeKey);
    if (active) return active;
    const selectionGeneration = ++this.workSelectionGeneration;
    const runtimeGeneration = this.runtimeGeneration;
    const isCurrent = () => selectionGeneration === this.workSelectionGeneration
      && this.isRuntimeGenerationCurrent(runtimeGeneration, vault, session)
      && this.snapshot.activeFacility?.id === facilityId;
    const execute = async () => {
      let persisted = await readWorkSelection({
        database: vault.database,
        companyId: target.companyId,
        principalId: target.principalId,
        authzVersion: target.authzVersion,
        facilityId: target.facilityId,
      });
      if (!isCurrent()) return;
      let committed: Awaited<ReturnType<typeof commitWorkSelection>>;
      try {
        committed = await commitWorkSelection({
          database: vault.database,
          companyId: target.companyId,
          principalId: target.principalId,
          authzVersion: target.authzVersion,
          facilityId: target.facilityId,
          selectedWorkLocalId: target.localId,
          expectedRevision: persisted?.revision ?? null,
          now: () => new Date(this.wallNow()).toISOString(),
        });
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'MOBILE_WORK_SELECTION_CAS_CONFLICT') throw error;
        if (!isCurrent()) return;
        persisted = await readWorkSelection({
          database: vault.database,
          companyId: target.companyId,
          principalId: target.principalId,
          authzVersion: target.authzVersion,
          facilityId: target.facilityId,
        });
        if (!isCurrent()) return;
        committed = await commitWorkSelection({
          database: vault.database,
          companyId: target.companyId,
          principalId: target.principalId,
          authzVersion: target.authzVersion,
          facilityId: target.facilityId,
          selectedWorkLocalId: target.localId,
          expectedRevision: persisted?.revision ?? null,
          now: () => new Date(this.wallNow()).toISOString(),
        });
      }
      if (!isCurrent()) return;
      const draft = await restoreWorkDraft({
        database: vault.database,
        companyId: target.companyId,
        principalId: target.principalId,
        authzVersion: target.authzVersion,
        facilityId: target.facilityId,
        localId: target.localId,
      });
      if (!isCurrent()) return;
      this.publish({
        selectedWorkLocalId: target.localId,
        workSelectionRevision: committed.revision,
        cachedWork: target,
        draft,
        draftOrigin: this.draftOriginFor(draft),
        errorCode: null,
      });
    };
    const flight = execute().finally(() => {
      if (this.workSelectionFlights.get(scopeKey) === flight) this.workSelectionFlights.delete(scopeKey);
    });
    this.workSelectionFlights.set(scopeKey, flight);
    return flight;
  }

  private isSelectedWorkScopeCurrent(work: Pick<WorkExecutionDraft,
    'companyId' | 'principalId' | 'authzVersion' | 'facilityId' | 'localId' | 'workOrderId'>): boolean {
    const selected = this.snapshot.cachedWork;
    return selected !== null
      && this.snapshot.selectedWorkLocalId === work.localId
      && this.snapshot.activeFacility?.id === work.facilityId
      && selected.companyId === work.companyId
      && selected.principalId === work.principalId
      && selected.authzVersion === work.authzVersion
      && selected.facilityId === work.facilityId
      && selected.localId === work.localId
      && selected.workOrderId === work.workOrderId;
  }

  persistDraft(draft: WorkExecutionDraft, expected: WorkExecutionDraft | null): Promise<void> {
    return this.trackVaultOperation(async () => {
    const { vault, generation, session } = this.assertWorkMutationAuthorized(draft);
    if (this.snapshot.selectedWorkLocalId !== draft.localId
      || draft.authzVersion !== this.bootstrap?.principal.authzVersion) {
      throw new Error('WORK_EXECUTION_SELECTION_STALE');
    }
    if (draft.status !== 'LOCAL_DRAFT') throw new Error('WORK_DRAFT_STATE_INVALID');
    let persistenceExpectation: WorkDraftPersistenceExpectation;
    if (expected) {
      if (expected.status !== 'LOCAL_DRAFT'
        || !sameWorkDraftScope(expected, draft)) {
        throw new Error('WORK_DRAFT_MUTATION_STALE');
      }
      persistenceExpectation = {
        syncState: 'LOCAL_DRAFT',
        baseVersion: expected.baseVersion,
        updatedAt: expected.updatedAt,
      };
    } else {
      const cached = this.snapshot.cachedWork;
      if (this.snapshot.draft !== null || !cached
        || cached.companyId !== draft.companyId
        || cached.principalId !== draft.principalId
        || cached.authzVersion !== draft.authzVersion
        || cached.facilityId !== draft.facilityId
        || cached.localId !== draft.localId
        || cached.workOrderId !== draft.workOrderId) {
        throw new Error('WORK_DRAFT_MUTATION_STALE');
      }
      persistenceExpectation = {
        syncState: 'CACHED',
        baseVersion: cached.baseVersion,
        updatedAt: cached.updatedAt,
      };
    }
    await persistWorkDraft(
      vault.database,
      draft,
      () => this.isRuntimeGenerationCurrent(generation, vault, session)
        && this.snapshot.writeAuthority === 'FULL',
      persistenceExpectation,
    );
    if (!this.isRuntimeGenerationCurrent(generation, vault, session)) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
    this.markDraftCurrent(draft);
    if (this.isSelectedWorkScopeCurrent(draft)) this.publish({ draft });
    });
  }

  prepareSyncCorrection(
    operationId: string,
    expectedState: WorkCorrectionExpectedState,
  ): Promise<WorkExecutionDraft> {
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const session = this.session;
    const facilityId = this.snapshot.activeFacility?.id;
    if (this.logoutFenced || !vault || !bootstrap || !facilityId || !this.snapshot.online
      || !this.signer || !this.authorization
      || !['READY', 'OFFLINE_READY'].includes(this.snapshot.phase)) {
      return Promise.reject(new Error('WORK_CORRECTION_UNAVAILABLE'));
    }
    const correctionKey = JSON.stringify([
      bootstrap.principal.companyId,
      bootstrap.principal.principalId,
      bootstrap.principal.authzVersion,
      facilityId,
      this.authorization.deviceId,
      operationId,
      expectedState,
    ]);
    const active = this.workCorrectionFlights.get(correctionKey);
    if (active) return active;
    const generation = this.runtimeGeneration;
    const isCurrent = () => this.isRuntimeGenerationCurrent(generation, vault, session)
      && this.snapshot.writeAuthority === 'FULL'
      && this.snapshot.activeFacility?.id === facilityId;
    const execute = async (): Promise<WorkExecutionDraft> => {
      const candidate = await loadWorkCorrectionDraft({
        database: vault.database,
        companyId: bootstrap.principal.companyId,
        principalId: bootstrap.principal.principalId,
        authzVersion: bootstrap.principal.authzVersion,
        facilityId,
        operationId,
        expectedState,
      });
      if (!isCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      this.assertWorkMutationAuthorized(candidate);
      await this.selectWork(candidate.localId);
      if (!isCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      const durable = await restoreWorkDraft({
        database: vault.database,
        companyId: candidate.companyId,
        principalId: candidate.principalId,
        authzVersion: candidate.authzVersion,
        facilityId: candidate.facilityId,
        localId: candidate.localId,
      });
      if (!durable || !sameWorkDraftRevision(durable, candidate)) {
        throw new Error('WORK_CORRECTION_DRAFT_STALE');
      }
      if (!this.isSelectedWorkScopeCurrent(durable)) throw new Error('WORK_CORRECTION_SELECTION_STALE');
      if (durable.status === 'LOCAL_DRAFT' && durable.correctionForOpId === operationId) {
        this.markDraftCurrent(durable);
        if (this.isSelectedWorkScopeCurrent(durable)) this.publish({ draft: durable, errorCode: null });
        return durable;
      }
      const detail = await this.field.getWorkOrder(durable.workOrderId);
      if (!isCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      if (!this.isSelectedWorkScopeCurrent(durable)) throw new Error('WORK_CORRECTION_SELECTION_STALE');
      if (detail.workOrder.id !== durable.workOrderId
        || (detail.workOrder.facility && detail.workOrder.facility.id !== durable.facilityId)) {
        throw new Error('WORK_CORRECTION_PROJECTION_SCOPE_MISMATCH');
      }
      const corrected = await prepareConflictCorrectionDraft({
        database: vault.database,
        signer: this.signer!,
        authorization: this.authorization!,
        protocolVersion: 2,
        schemaVersion: 1,
        deviceId: this.authorization!.deviceId,
        authzVersion: bootstrap.principal.authzVersion,
        offlineLeaseToken: this.authorization!.leaseToken,
        role: bootstrap.principal.role as WorkExecutionRole,
        now: () => new Date(this.wallNow()),
        isRuntimeCurrent: isCurrent,
      }, durable, operationId, expectedState, correctionProjection(detail));
      if (!isCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      this.markDraftCurrent(corrected);
      if (this.isSelectedWorkScopeCurrent(corrected)) this.publish({ draft: corrected, errorCode: null });
      return corrected;
    };
    let flight!: Promise<WorkExecutionDraft>;
    flight = execute().finally(() => {
      if (this.workCorrectionFlights.get(correctionKey) === flight) {
        this.workCorrectionFlights.delete(correctionKey);
      }
    });
    this.workCorrectionFlights.set(correctionKey, flight);
    return flight;
  }

  recoverSyncAttention(
    item: SyncAttentionItem,
    action: MobileSyncRecoveryAction,
  ): Promise<MobileSyncRecoveryCommandResponse> {
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const session = this.session;
    const authorization = this.authorization;
    const facilityId = this.snapshot.activeFacility?.id;
    if (this.logoutFenced || !vault || !bootstrap || !authorization || !facilityId
      || !this.snapshot.online || this.snapshot.writeAuthority !== 'FULL'
      || this.snapshot.accountAccess?.mode !== 'FULL'
      || !['READY', 'OFFLINE_READY'].includes(this.snapshot.phase)
      || !item.allowedActions.includes(action)) {
      return Promise.reject(new Error('MOBILE_SYNC_RECOVERY_UNAVAILABLE'));
    }
    const scope: SyncRecoveryScope = Object.freeze({
      companyId: bootstrap.principal.companyId,
      principalId: bootstrap.principal.principalId,
      authzVersion: bootstrap.principal.authzVersion,
      facilityId,
      deviceId: authorization.deviceId,
    });
    const flightKey = JSON.stringify([
      scope.companyId, scope.principalId, scope.authzVersion, scope.facilityId, scope.deviceId,
      item.recordId, action, item.state, item.baseVersion,
    ]);
    const active = this.syncRecoveryFlights.get(flightKey);
    if (active) return active;
    const generation = this.runtimeGeneration;
    const isCurrent = () => this.isRuntimeGenerationCurrent(generation, vault, session)
      && !this.logoutFenced
      && this.bootstrap === bootstrap
      && this.authorization === authorization
      && this.snapshot.activeFacility?.id === facilityId
      && this.snapshot.writeAuthority === 'FULL';
    const execute = async (): Promise<MobileSyncRecoveryCommandResponse> => {
      const idempotencyKey = `recovery-${this.randomId()}`;
      const base = {
        protocolVersion: 2,
        schemaVersion: 1,
        facilityId,
        operationId: item.recordId,
        expectedState: item.state,
        expectedBaseVersion: item.baseVersion,
        idempotencyKey,
      } as const;
      const candidate: MobileSyncRecoveryCommand = action === 'DEFER'
        ? { ...base, action, deferUntil: new Date(this.wallNow() + 24 * 60 * 60_000).toISOString() }
        : { ...base, action };
      const receipt = await executeDurableSyncRecovery({
        database: vault.database,
        scope,
        candidateCommand: candidate,
        intentId: this.randomId(),
        now: () => new Date(this.wallNow()).toISOString(),
        isRuntimeCurrent: isCurrent,
        dispatch: async (command) => {
          const { protocolVersion, schemaVersion, facilityId: commandFacilityId, ...clientCommand } = command;
          if (protocolVersion !== 2 || schemaVersion !== 1 || commandFacilityId !== facilityId) {
            throw new Error('MOBILE_SYNC_RECOVERY_JOURNAL_INVALID');
          }
          return this.field.recoverSyncOperation(clientCommand as MobileClientSyncRecoveryCommand);
        },
      });
      if (!isCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      return receipt.response;
    };
    let flight!: Promise<MobileSyncRecoveryCommandResponse>;
    flight = execute().finally(() => {
      if (this.syncRecoveryFlights.get(flightKey) === flight) this.syncRecoveryFlights.delete(flightKey);
    });
    this.syncRecoveryFlights.set(flightKey, flight);
    return flight;
  }

  syncRecoveryReceipts(): Promise<readonly DurableSyncRecoveryReceipt[]> {
    return this.trackVaultOperation(async () => {
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const session = this.session;
    const facilityId = this.snapshot.activeFacility?.id;
    const deviceId = this.loginDeviceId;
    if (this.logoutFenced || !vault || !bootstrap || !facilityId || !deviceId
      || !['READY', 'OFFLINE_READY'].includes(this.snapshot.phase)) {
      throw new Error('MOBILE_SYNC_RECOVERY_HISTORY_UNAVAILABLE');
    }
    const generation = this.runtimeGeneration;
    const scope: SyncRecoveryScope = Object.freeze({
      companyId: bootstrap.principal.companyId,
      principalId: bootstrap.principal.principalId,
      authzVersion: bootstrap.principal.authzVersion,
      facilityId,
      deviceId,
    });
    const receipts = await listSyncRecoveryReceipts(vault.database, scope);
    if (!this.isRuntimeGenerationCurrent(generation, vault, session)
      || this.snapshot.activeFacility?.id !== facilityId
      || this.loginDeviceId !== deviceId) {
      throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
    }
      return receipts;
    });
  }

  protectPhoto(sourceUri: string, workOrderId: string, facilityId: string): Promise<EvidenceRecord> {
    return this.trackVaultOperation(async () => {
    if (!this.bootstrap) throw new Error('MOBILE_VAULT_LOCKED');
    const { vault, bootstrap, generation, session } = this.assertWorkMutationAuthorized({
      companyId: this.bootstrap.principal.companyId,
      principalId: this.bootstrap.principal.principalId,
      facilityId,
    });
    const record = await protectCapturedEvidence({
      database: vault.database,
      files: nativeEvidenceFiles,
      keys: this.evidenceKeys,
      crypto: nativeEvidenceCrypto,
      reencodeJpeg: reencodeCapturedJpeg,
      sourceUri,
      isRuntimeCurrent: () => this.isRuntimeGenerationCurrent(generation, vault, session)
        && this.snapshot.writeAuthority === 'FULL',
      scope: {
        companyId: bootstrap.principal.companyId,
        principalId: bootstrap.principal.principalId,
        authzVersion: bootstrap.principal.authzVersion,
        facilityId,
        workOrderId,
      },
    });
    if (!this.isRuntimeGenerationCurrent(generation, vault, session)) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      return record;
    });
  }

  async protectDocument(workOrderId: string, facilityId: string): Promise<EvidenceRecord | null> {
    return this.trackEvidenceCaptureFlight(async () => {
      if (!this.bootstrap) throw new Error('MOBILE_VAULT_LOCKED');
      const { vault, bootstrap, generation, session } = this.assertWorkMutationAuthorized({
        companyId: this.bootstrap.principal.companyId,
        principalId: this.bootstrap.principal.principalId,
        facilityId,
      });
      const pickDocument = this.dependencies.pickOwnedPdfDocument ?? pickOwnedPdfDocument;
      const document = await pickDocument();
      if (!document) return null;
      const record = await protectOwnedEvidence({
        database: vault.database,
        files: nativeEvidenceFiles,
        keys: this.evidenceKeys,
        crypto: nativeEvidenceCrypto,
        sourceUri: document.ownedUri,
        kind: 'FILE',
        mimeType: document.mimeType,
        displayName: document.displayName,
        isRuntimeCurrent: () => this.isRuntimeGenerationCurrent(generation, vault, session)
          && this.snapshot.writeAuthority === 'FULL',
        scope: {
          companyId: bootstrap.principal.companyId,
          principalId: bootstrap.principal.principalId,
          authzVersion: bootstrap.principal.authzVersion,
          facilityId,
          workOrderId,
        },
      });
      if (!this.isRuntimeGenerationCurrent(generation, vault, session)) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      return record;
    });
  }

  async protectSignature(
    target: Parameters<typeof captureOwnedSignaturePng>[0],
    workOrderId: string,
    facilityId: string,
  ): Promise<EvidenceRecord> {
    return this.trackEvidenceCaptureFlight(async () => {
      if (!this.bootstrap) throw new Error('MOBILE_VAULT_LOCKED');
      const { vault, bootstrap, generation, session } = this.assertWorkMutationAuthorized({
        companyId: this.bootstrap.principal.companyId,
        principalId: this.bootstrap.principal.principalId,
        facilityId,
      });
      const sourceUri = await captureOwnedSignaturePng(target);
      const record = await protectOwnedEvidence({
        database: vault.database,
        files: nativeEvidenceFiles,
        keys: this.evidenceKeys,
        crypto: nativeEvidenceCrypto,
        sourceUri,
        kind: 'SIGNATURE',
        mimeType: 'image/png',
        displayName: 'signature.png',
        isRuntimeCurrent: () => this.isRuntimeGenerationCurrent(generation, vault, session)
          && this.snapshot.writeAuthority === 'FULL',
        scope: {
          companyId: bootstrap.principal.companyId,
          principalId: bootstrap.principal.principalId,
          authzVersion: bootstrap.principal.authzVersion,
          facilityId,
          workOrderId,
        },
      });
      if (!this.isRuntimeGenerationCurrent(generation, vault, session)) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      return record;
    });
  }

  private trackEvidenceCaptureFlight<T>(operation: () => Promise<T>): Promise<T> {
    let tracked!: Promise<T>;
    tracked = Promise.resolve().then(operation).finally(() => {
      this.evidenceCaptureFlights.delete(tracked);
    });
    this.evidenceCaptureFlights.add(tracked);
    return tracked;
  }

  discardEvidence(record: EvidenceRecord): Promise<void> {
    return this.trackVaultOperation(async () => {
    const { vault, generation, session } = this.assertWorkMutationAuthorized(record);
    await discardOwnedReadyEvidence({
      database: vault.database,
      files: nativeEvidenceFiles,
      scope: record,
      record,
      reason: 'CANCELLED',
      isRuntimeCurrent: () => this.isRuntimeGenerationCurrent(generation, vault, session)
        && this.snapshot.writeAuthority === 'FULL',
    });
      if (!this.isRuntimeGenerationCurrent(generation, vault, session)) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
    });
  }

  queueWork(draft: WorkExecutionDraft): Promise<WorkExecutionDraft> {
    let authorized: ReturnType<ProductionMobileRuntime['assertWorkMutationAuthorized']>;
    try {
      authorized = this.assertWorkMutationAuthorized(draft);
      if (this.snapshot.selectedWorkLocalId !== draft.localId
        || draft.authzVersion !== this.bootstrap?.principal.authzVersion) {
        throw new Error('WORK_EXECUTION_SELECTION_STALE');
      }
      if (draft.status !== 'LOCAL_DRAFT') throw new Error('WORK_DRAFT_STATE_INVALID');
      if (!this.snapshot.draft || !sameWorkDraftRevision(this.snapshot.draft, draft)) {
        throw new Error('WORK_DRAFT_MUTATION_STALE');
      }
    } catch (error) {
      return Promise.reject(error);
    }
    const { vault, generation, session } = authorized;
    const scopeKey = workDraftScopeKey(draft);
    const sourceRevision = workDraftRevisionFingerprint(draft);
    const active = this.workQueueFlights.get(scopeKey);
    if (active) {
      return active.sourceRevision === sourceRevision
        ? active.flight
        : Promise.reject(new Error('WORK_QUEUE_FLIGHT_CONFLICT'));
    }
    const isCurrent = () => this.isRuntimeGenerationCurrent(generation, vault, session)
      && this.snapshot.writeAuthority === 'FULL';
    const execute = async (): Promise<WorkExecutionDraft> => {
      const durable = await restoreWorkDraft({
        database: vault.database,
        companyId: draft.companyId,
        principalId: draft.principalId,
        authzVersion: draft.authzVersion,
        facilityId: draft.facilityId,
        localId: draft.localId,
      });
      if (!isCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      if (!durable || !sameWorkDraftRevision(durable, draft)
        || !this.snapshot.draft || !sameWorkDraftRevision(this.snapshot.draft, draft)
        || !this.isSelectedWorkScopeCurrent(draft)) {
        throw new Error('WORK_DRAFT_MUTATION_STALE');
      }
      const queued = await queueWorkDraftOffline(
        vault.database,
        draft,
        new Date(this.wallNow()),
        this.randomId,
        isCurrent,
      );
      if (!isCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      this.markDraftCurrent(queued);
      if (this.isSelectedWorkScopeCurrent(draft)) this.publish({ draft: queued });
      if (this.snapshot.online) {
        // Register the whole detached resume lifecycle before this queue
        // flight settles. In particular, the initial durable draft load must
        // quiesce before logout or terminal closure can lock the vault.
        void this.trackVaultOperation(() => this.resumePendingEvidence()).catch((error) => {
          if (this.isSelectedWorkScopeCurrent(draft)) this.publish({ errorCode: errorCode(error) });
        });
      }
      this.scheduleSyncProgress();
      return queued;
    };
    let flight!: Promise<WorkExecutionDraft>;
    flight = execute().finally(() => {
      if (this.workQueueFlights.get(scopeKey)?.flight === flight) this.workQueueFlights.delete(scopeKey);
    });
    this.workQueueFlights.set(scopeKey, { sourceRevision, flight });
    return flight;
  }

  private stopSyncProgress(): void {
    this.syncProgressGeneration += 1;
    if (this.syncProgressTimer) clearTimeout(this.syncProgressTimer);
    this.syncProgressTimer = null;
    this.syncProgressFailures = 0;
  }

  private canProgressSync(vault: PrincipalVaultSession | null = this.vault): vault is PrincipalVaultSession {
    return !this.logoutFenced
      && vault !== null
      && vault === this.vault
      && this.foreground
      && this.snapshot.online
      && this.snapshot.writeAuthority === 'FULL'
      && this.snapshot.accountAccess?.mode === 'FULL'
      && this.syncEngine !== null
      && (this.snapshot.phase === 'READY' || this.snapshot.phase === 'OFFLINE_READY');
  }

  private scheduleSyncProgress(delayMs = MIN_SYNC_PROGRESS_DELAY_MS): void {
    const vault = this.vault;
    if (!this.canProgressSync(vault) || this.syncProgressFlight || this.syncProgressTimer) return;
    const generation = this.syncProgressGeneration;
    const boundedDelay = Math.max(
      MIN_SYNC_PROGRESS_DELAY_MS,
      Math.min(MAX_SYNC_PROGRESS_FAILURE_DELAY_MS, Math.floor(delayMs)),
    );
    this.syncProgressTimer = setTimeout(() => {
      this.syncProgressTimer = null;
      if (generation !== this.syncProgressGeneration || !this.canProgressSync(vault)) return;
      const flight = this.progressSync(vault, generation);
      this.syncProgressFlight = flight;
      void flight.then((nextDelay) => {
        if (this.syncProgressFlight === flight) this.syncProgressFlight = null;
        if (nextDelay !== null && generation === this.syncProgressGeneration && this.canProgressSync(vault)) {
          this.scheduleSyncProgress(nextDelay);
        }
      });
    }, boundedDelay);
  }

  private async progressSync(vault: PrincipalVaultSession, generation: number): Promise<number | null> {
    try {
      if (!this.canProgressSync(vault) || generation !== this.syncProgressGeneration) return null;
      await this.syncEngine!.drainReady();
      if (!this.canProgressSync(vault) || generation !== this.syncProgressGeneration) return null;
      await this.refreshDraftReceipt();
      if (!this.canProgressSync(vault) || generation !== this.syncProgressGeneration) return null;
      this.syncProgressFailures = 0;
      const nextAt = await this.syncEngine!.nextProgressAt();
      return nextAt === null
        ? null
        : Math.min(MAX_SYNC_PROGRESS_DELAY_MS, Math.max(0, nextAt - this.wallNow()));
    } catch (error) {
      if (!this.canProgressSync(vault) || generation !== this.syncProgressGeneration) return null;
      this.syncProgressFailures += 1;
      const delay = Math.min(
        MAX_SYNC_PROGRESS_FAILURE_DELAY_MS,
        2_000 * (2 ** Math.min(7, this.syncProgressFailures - 1)),
      );
      this.publish({ errorCode: errorCode(error) });
      return delay;
    }
  }

  private clearEvidenceRetryTimers(): void {
    for (const timer of this.evidenceRetryTimers.values()) clearTimeout(timer);
    this.evidenceRetryTimers.clear();
  }

  private scheduleEvidenceRetry(
    key: string,
    vault: PrincipalVaultSession,
    retryAt: number,
    draft: WorkExecutionDraft,
  ): void {
    if (this.logoutFenced) return;
    const generation = this.runtimeGeneration;
    const session = this.session;
    const existing = this.evidenceRetryTimers.get(key);
    if (existing) clearTimeout(existing);
    const delay = Math.max(0, Math.min(2_147_483_647, retryAt - this.wallNow()));
    const timer = setTimeout(() => {
      this.evidenceRetryTimers.delete(key);
      if (!this.isRuntimeGenerationCurrent(generation, vault, session)
        || !this.snapshot.online || this.snapshot.writeAuthority !== 'FULL') return;
      void this.trackVaultOperation(async () => {
        try {
          await this.resumePendingEvidenceDraft(draft);
        } catch (error) {
          await this.quarantineFailedEvidenceDraft(draft, error);
        }
      }).catch(() => undefined);
    }, delay);
    this.evidenceRetryTimers.set(key, timer);
  }

  private async quarantineFailedEvidenceDraft(draft: WorkExecutionDraft, _error: unknown): Promise<void> {
    let mutation: ReturnType<ProductionMobileRuntime['assertWorkMutationAuthorized']>;
    try {
      mutation = this.assertWorkMutationAuthorized(draft);
    } catch {
      return;
    }
    const { vault, generation, session } = mutation;
    const terminal: WorkExecutionDraft = {
      ...draft,
      status: 'QUARANTINED',
      updatedAt: new Date(this.wallNow()).toISOString(),
    };
    try {
      await persistWorkDraft(
        vault.database,
        terminal,
        () => this.isRuntimeGenerationCurrent(generation, vault, session)
          && this.snapshot.writeAuthority === 'FULL',
      );
    } catch {
      if (this.isRuntimeGenerationCurrent(generation, vault, session)
        && this.isSelectedWorkScopeCurrent(draft)) {
        this.publish({ errorCode: 'WORK_EVIDENCE_QUARANTINE_FAILED' });
      }
      return;
    }
    if (this.isRuntimeGenerationCurrent(generation, vault, session)) {
      this.markDraftCurrent(terminal);
      if (this.isSelectedWorkScopeCurrent(draft)) {
        this.publish({ draft: terminal, errorCode: 'WORK_EVIDENCE_INVALID' });
      }
    }
  }

  private async resumePendingEvidence(): Promise<void> {
    if (this.logoutFenced || !this.vault || !this.api || !this.bootstrap || !this.authorization || !this.signer
      || !this.snapshot.activeFacility) return;
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const generation = this.runtimeGeneration;
    const session = this.session;
    const drafts = await loadDurableWorkDrafts({
      database: vault.database,
      companyId: bootstrap.principal.companyId,
      principalId: bootstrap.principal.principalId,
      authzVersion: bootstrap.principal.authzVersion,
      facilityId: this.snapshot.activeFacility.id,
    });
    if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
    await Promise.all(drafts
      .filter((draft) => draft.status === 'PENDING_EVIDENCE' && workDraftEvidenceItems(draft).length > 0)
      .map(async (draft) => {
        try {
          await this.resumePendingEvidenceDraft(draft);
        } catch (error) {
          await this.quarantineFailedEvidenceDraft(draft, error);
        }
      }));
  }

  private async resumePendingEvidenceDraft(draft: WorkExecutionDraft): Promise<void> {
    const evidenceItems = workDraftEvidenceItems(draft);
    if (this.logoutFenced || draft.status !== 'PENDING_EVIDENCE' || evidenceItems.length < 1 || !this.vault || !this.api
      || !this.bootstrap || !this.authorization || !this.signer) return;
    const mutation = this.assertWorkMutationAuthorized(draft);
    const { vault, generation, session } = mutation;
    const api = this.api;
    const bootstrap = this.bootstrap;
    const authorization = this.authorization;
    const signer = this.signer;
    const syncEngine = this.syncEngine;
    const key = `${draft.companyId}:${draft.principalId}:${draft.authzVersion}:${draft.facilityId}:${draft.localId}`;
    for (const evidence of evidenceItems) {
      const durableRetryAt = await readEvidenceUploadRetryAt(vault.database, evidence);
      if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
      if (durableRetryAt !== null && durableRetryAt > this.wallNow()) {
        this.scheduleEvidenceRetry(key, vault, durableRetryAt, draft);
        return;
      }
    }
    const existing = this.uploadFlights.get(key);
    if (existing) return existing;
    let activeEvidence = evidenceItems[0]!;
    const flight = (async () => {
      const receipts = [];
      for (const evidence of evidenceItems) {
        activeEvidence = evidence;
        const plaintext = await readProtectedEvidence({
          database: vault.database,
          files: nativeEvidenceFiles,
          keys: this.evidenceKeys,
          crypto: nativeEvidenceCrypto,
          scope: evidence,
          record: evidence,
        });
        if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
        const receipt = await uploadSanitizedEvidence({
          transport: (this.dependencies.createAttachmentTransport ?? ((client) => new HttpAttachmentTransport(client)))(api),
          request: buildEvidenceInitRequest({ protocolVersion: 2, schemaVersion: 1, evidence }),
          plaintext,
          database: vault.database,
          evidence,
          maxStatusPolls: 5,
          waitForPoll: () => new Promise((resolve) => setTimeout(resolve, 2_000)),
          isRuntimeCurrent: () => this.isRuntimeGenerationCurrent(generation, vault, session)
            && this.snapshot.writeAuthority === 'FULL',
        });
        if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
        if (!isAvailableAttachmentReceipt(receipt)) {
          if (receipt.state === 'REJECTED' || receipt.state === 'QUARANTINED') {
            const terminal: WorkExecutionDraft = {
              ...draft,
              status: receipt.state,
              updatedAt: new Date(this.wallNow()).toISOString(),
            };
            await persistWorkDraft(
              vault.database,
              terminal,
              () => this.isRuntimeGenerationCurrent(generation, vault, session)
                && this.snapshot.writeAuthority === 'FULL',
            );
            if (this.isRuntimeGenerationCurrent(generation, vault, session)) {
              this.markDraftCurrent(terminal);
              if (this.isSelectedWorkScopeCurrent(draft)) {
                this.publish({ draft: terminal, errorCode: `ATTACHMENT_${receipt.state}` });
              }
            }
            return;
          }
          const retryAt = await readEvidenceUploadRetryAt(vault.database, evidence);
          if (retryAt === null) throw new Error('ATTACHMENT_UPLOAD_RETRY_MISSING');
          this.scheduleEvidenceRetry(key, vault, retryAt, draft);
          return;
        }
        receipts.push(receipt);
      }
      const sealed = await sealQueuedWorkForSync({
        database: vault.database,
        signer,
        authorization,
        protocolVersion: 2,
        schemaVersion: 1,
        deviceId: authorization.deviceId,
        authzVersion: bootstrap.principal.authzVersion,
        offlineLeaseToken: authorization.leaseToken,
        role: bootstrap.principal.role as WorkExecutionRole,
        isRuntimeCurrent: () => this.isRuntimeGenerationCurrent(generation, vault, session)
          && this.snapshot.writeAuthority === 'FULL',
      }, draft, receipts);
      if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
      this.markDraftCurrent(sealed);
      if (this.isSelectedWorkScopeCurrent(draft)) this.publish({ draft: sealed });
      await syncEngine?.kick(sealed.batchId!);
      await this.refreshDraftReceipt();
      this.scheduleSyncProgress();
    })().catch(async (error) => {
      if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
      if (!isRetryableEvidenceUploadError(error)) throw error;
      let retryAt = this.wallNow() + 30_000;
      try {
        retryAt = await scheduleEvidenceUploadRetry({
          database: vault.database,
          evidence: activeEvidence,
          errorCode: errorCode(error),
          now: () => new Date(this.wallNow()),
          isRuntimeCurrent: () => this.isRuntimeGenerationCurrent(generation, vault, session)
            && this.snapshot.writeAuthority === 'FULL',
        });
      } catch (retryError) {
        if (errorCode(retryError) !== 'ATTACHMENT_UPLOAD_RETRY_PERSISTENCE_FAILED') throw retryError;
      }
      if (this.isRuntimeGenerationCurrent(generation, vault, session)) {
        this.scheduleEvidenceRetry(key, vault, retryAt, draft);
        if (this.isSelectedWorkScopeCurrent(draft)) this.publish({ errorCode: errorCode(error) });
      }
    }).finally(() => { this.uploadFlights.delete(key); });
    this.uploadFlights.set(key, flight);
    return flight;
  }

  private async refreshDraftReceipt(): Promise<void> {
    if (this.logoutFenced || !this.vault || !this.bootstrap || !this.snapshot.activeFacility) return;
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const generation = this.runtimeGeneration;
    const session = this.session;
    const drafts = await loadDurableWorkDrafts({
      database: vault.database,
      companyId: bootstrap.principal.companyId,
      principalId: bootstrap.principal.principalId,
      authzVersion: bootstrap.principal.authzVersion,
      facilityId: this.snapshot.activeFacility.id,
    });
    if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
    await Promise.all(drafts.filter((draft) => draft.batchId).map((draft) => {
      const key = `${draft.companyId}:${draft.principalId}:${draft.authzVersion}:${draft.facilityId}:${draft.localId}`;
      const existing = this.receiptFlights.get(key);
      if (existing) return existing;
      const flight = this.refreshOneDraftReceipt(draft).finally(() => {
        if (this.receiptFlights.get(key) === flight) this.receiptFlights.delete(key);
      });
      this.receiptFlights.set(key, flight);
      return flight;
    }));
  }

  private async refreshOneDraftReceipt(draft: WorkExecutionDraft): Promise<void> {
    if (!draft.batchId || this.logoutFenced) return;
    const { vault, generation, session } = this.assertWorkMutationAuthorized(draft);
    const status = await readWorkReceiptState({ database: vault.database, batchId: draft.batchId });
    if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
    if (status === draft.status) return;
    let updated = { ...draft, status, updatedAt: new Date(this.wallNow()).toISOString() };
    if (status === 'APPLIED' && this.authorization && this.signer && this.bootstrap) {
      updated = await advanceQueuedWorkForSync({
        database: vault.database,
        signer: this.signer,
        authorization: this.authorization,
        protocolVersion: 2,
        schemaVersion: 1,
        deviceId: this.authorization.deviceId,
        authzVersion: this.bootstrap.principal.authzVersion,
        offlineLeaseToken: this.authorization.leaseToken,
        role: this.bootstrap.principal.role as WorkExecutionRole,
        isRuntimeCurrent: () => this.isRuntimeGenerationCurrent(generation, vault, session)
          && this.snapshot.writeAuthority === 'FULL',
      }, updated);
      if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
      this.markDraftCurrent(updated);
      if (this.isSelectedWorkScopeCurrent(draft)) this.publish({ draft: updated });
      if (this.isRuntimeGenerationCurrent(generation, vault, session)
        && updated.status === 'QUEUED' && updated.batchId) {
        await this.syncEngine?.kick(updated.batchId);
        await this.refreshOneDraftReceipt(updated);
      }
      return;
    }
    await persistWorkDraft(
      vault.database,
      updated,
      () => this.isRuntimeGenerationCurrent(generation, vault, session)
        && this.snapshot.writeAuthority === 'FULL',
    );
    if (!this.isRuntimeGenerationCurrent(generation, vault, session)) return;
    this.markDraftCurrent(updated);
    if (this.isSelectedWorkScopeCurrent(draft)) this.publish({ draft: updated });
  }

  private beginLogoutFence(deletionClosureMarker: DurableDeletionClosureMarker | null = null): void {
    this.logoutFenced = true;
    this.logoutCredentialFence = this.credentialPublicationCoordinator.fence();
    this.clearDraftOrigins();
    this.signInAttempt += 1;
    this.pendingSigningEnrollmentIdentity = null;
    this.runtimeGeneration += 1;
    this.clearPrivacyStatusCredentials();
    this.passwordAuthentication = null;
    this.biometricVault?.clearBinding();
    this.logoutOfflineDenyCommitted = false;
    this.logoutRefreshSecretRemoved = false;
    this.logoutIntentReceipt = null;
    this.logoutIntentGeneration = null;
    this.logoutIntentAttempt = null;
    this.logoutIntentClearedState = null;
    this.deletionClosureMarker = deletionClosureMarker;
    this.deletionClosureRecoveryBlocked = false;
    this.coldStartLogoutNeedsDeletionResolution = false;
    this.unbindAuthoritySession();
    this.stopSyncProgress();
    this.clearEvidenceRetryTimers();
    this.loginInstallationId = null;
    this.loginDeviceId = null;
    this.publish({
      ...INITIAL_SNAPSHOT,
      phase: 'SIGNING_OUT',
      online: this.snapshot.online,
      writeAuthority: 'FROZEN',
      logout: logoutPresentation('IN_PROGRESS', [], null),
    });
  }

  private async settleLogoutFlights(
    exclusion?: Promise<unknown> | readonly Promise<unknown>[],
  ): Promise<void> {
    while (true) {
      const flights: Promise<unknown>[] = [
        ...this.uploadFlights.values(),
        ...this.receiptFlights.values(),
        ...this.workSelectionFlights.values(),
        ...[...this.workQueueFlights.values()].map(({ flight }) => flight),
        ...this.workCorrectionFlights.values(),
        ...this.syncRecoveryFlights.values(),
        ...this.evidenceCaptureFlights,
        ...this.vaultOperationFlights,
      ];
      flights.push(...this.authorityFlights);
      flights.push(...this.credentialPublicationCoordinator.pendingFlights());
      if (this.syncProgressFlight) flights.push(this.syncProgressFlight);
      if (this.onlineFlight) flights.push(this.onlineFlight);
      if (this.biometricSettingsFlight) flights.push(this.biometricSettingsFlight);
      if (this.unlockFlight?.promise) flights.push(this.unlockFlight.promise);
      if (this.facilitySwitchFlight?.flight) flights.push(this.facilitySwitchFlight.flight);
      const excluded = exclusion
        ? new Set(Array.isArray(exclusion) ? exclusion : [exclusion])
        : null;
      const pending = excluded ? flights.filter((flight) => !excluded.has(flight)) : flights;
      if (pending.length === 0) return;
      await Promise.allSettled(pending);
    }
  }

  private async settleAuthorityFlights(): Promise<void> {
    while (this.authorityFlights.size > 0) {
      await Promise.allSettled([...this.authorityFlights]);
    }
  }

  private async quiesceAuthorityFlights(): Promise<boolean> {
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const deadline = new Promise<false>((resolve) => {
      timeout = setTimeout(() => resolve(false), this.logoutQuiescenceTimeoutMs);
    });
    const settled = await Promise.race([this.settleAuthorityFlights().then(() => true as const), deadline]);
    if (timeout) clearTimeout(timeout);
    return settled;
  }

  private async quiesceLogoutFlights(
    exclusion?: Promise<unknown> | readonly Promise<unknown>[],
  ): Promise<boolean> {
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const deadline = new Promise<false>((resolve) => {
      timeout = setTimeout(() => resolve(false), this.logoutQuiescenceTimeoutMs);
    });
    const settled = await Promise.race([this.settleLogoutFlights(exclusion).then(() => true as const), deadline]);
    if (timeout) clearTimeout(timeout);
    return settled;
  }

  logout(): Promise<void> {
    if (this.logoutFlight) return this.logoutFlight;
    if (this.logoutRecoveryFlight) return this.logoutRecoveryFlight;
    if (this.snapshot.phase === 'LOGOUT_RECOVERY_REQUIRED'
      || this.snapshot.phase === 'SERVER_REVOKE_UNCONFIRMED') {
      return this.retryLogoutRecovery();
    }
    if (this.snapshot.phase === 'SIGNING_OUT' && this.logoutFenced) return Promise.resolve();
    this.beginLogoutFence();
    const flight = this.executeLogout().finally(() => {
      if (this.logoutFlight === flight) this.logoutFlight = null;
    });
    this.logoutFlight = flight;
    return flight;
  }

  private revokeCurrentDeviceAndClose(api: MobileApiClient, deviceId: string): Promise<void> {
    if (this.terminalRefreshFlight) return this.terminalRefreshFlight;
    if (this.refreshTerminalLatched) return Promise.resolve();
    if (this.logoutFlight) return this.logoutFlight;
    if (this.logoutRecoveryFlight) return this.logoutRecoveryFlight;
    if (this.snapshot.phase === 'LOGOUT_RECOVERY_REQUIRED'
      || this.snapshot.phase === 'SERVER_REVOKE_UNCONFIRMED') {
      return this.retryLogoutRecovery();
    }
    if (this.snapshot.phase === 'SIGNING_OUT' && this.logoutFenced) return Promise.resolve();
    const revokeCurrent: MobileServerRevocationTask = async (signal) => {
      try {
        return await api.revokeDevice(deviceId, signal);
      } catch (error) {
        if (error instanceof MobileApiError
          && ((error.status === 404 && error.code === 'MOBILE_DEVICE_NOT_FOUND')
            || (error.status === 401 && error.code === 'MOBILE_DEVICE_REVOKED'))) {
          return Object.freeze({ revoked: true as const });
        }
        throw error;
      }
    };
    this.beginLogoutFence();
    const flight = this.executeLogout(revokeCurrent).finally(() => {
      if (this.logoutFlight === flight) this.logoutFlight = null;
    });
    this.logoutFlight = flight;
    return flight;
  }

  private async executeLogout(serverRevocation?: MobileServerRevocationTask): Promise<void> {
    const apiAtIntent = this.api;
    const sessionAtIntent = this.session;
    const vaultAtIntent = this.vault;
    const bootstrapAtIntent = this.bootstrap;
    const signerAtIntent = this.signer;
    const queryScopeCleanerAtIntent = this.queryScopeCleaner;
    if (!await this.ensureLogoutIntentFence()) {
      this.pendingDurableLogoutContinuation = () => this.executeLogout(serverRevocation);
      this.publishLogoutDurableFenceRecovery();
      return;
    }
    const serverLogoutTask = serverRevocation
      ?? (apiAtIntent ? (signal?: AbortSignal) => apiAtIntent.logout(signal) : null);
    let serverLogoutFlight: Promise<unknown> | null = null;
    if (serverLogoutTask) {
      try { serverLogoutFlight = Promise.resolve(serverLogoutTask()); } catch (error) {
        serverLogoutFlight = Promise.reject(error);
      }
    }
    // A rejected immediate revocation remains observable by the coordinator,
    // while this handler prevents an unhandled rejection during quiescence.
    void serverLogoutFlight?.catch(() => undefined);
    const onlineAtClosure = this.snapshot.online;
    this.unbindAuthoritySession();
    this.session = null;
    this.api = null;
    this.vault = null;
    this.bootstrap = null;
    this.authorityBootstrapRefreshRequired = false;
    this.authorityRefreshRequired = null;
    this.authorityRefreshAttempt = null;
    this.authorization = null;
    this.syncEngine = null;
    this.signer = null;
    this.loginDeviceId = null;
    this.privacyStatusToken = null;
    this.queryScopeCleaner = () => undefined;

    const completeClosure = sessionAtIntent && vaultAtIntent && bootstrapAtIntent
      && signerAtIntent && apiAtIntent
      ? () => this.completeScopedLogout({
        api: apiAtIntent,
        bootstrap: bootstrapAtIntent,
        queryScopeCleaner: queryScopeCleanerAtIntent,
        serverLogoutTask: serverLogoutTask!,
        serverLogoutFlight,
        session: sessionAtIntent,
        signer: signerAtIntent,
        vault: vaultAtIntent,
      })
      : () => this.completeSparseLogout({
        api: apiAtIntent,
        bootstrap: bootstrapAtIntent,
        queryScopeCleaner: queryScopeCleanerAtIntent,
        serverLogoutTask,
        serverLogoutFlight,
        session: sessionAtIntent,
        signer: signerAtIntent,
        vault: vaultAtIntent,
      });
    // AccessSession owns refresh-token publication/removal through the shared
    // coordinator. Wrapping this closure again would self-deadlock when the
    // closure invokes session.logout().
    const serializedClosure = completeClosure;
    this.pendingLogoutClosure = serializedClosure;

    if (!await this.quiesceLogoutFlights()) {
      const pendingSteps: MobileLogoutRetryStep[] = sessionAtIntent && vaultAtIntent
        && bootstrapAtIntent && signerAtIntent && apiAtIntent
        ? ['PENDING_QUEUE', 'EVIDENCE', 'SESSION_SECRET', 'SIGNING_KEY', 'QUERY_SCOPE', 'VAULT', 'SERVER']
        : [
          ...(vaultAtIntent ? ['PENDING_QUEUE' as const, 'EVIDENCE' as const] : []),
          ...(sessionAtIntent ? ['SESSION_SECRET' as const] : []),
          ...(signerAtIntent ? ['SIGNING_KEY' as const] : []),
          'QUERY_SCOPE',
          ...(vaultAtIntent ? ['VAULT' as const] : []),
          ...(apiAtIntent ? ['SERVER' as const] : []),
        ];
      await this.publishLogoutRecovery({
        ...INITIAL_SNAPSHOT,
        phase: 'LOGOUT_RECOVERY_REQUIRED',
        online: onlineAtClosure,
        writeAuthority: 'FROZEN',
        logout: logoutPresentation('LOCAL_RECOVERY_REQUIRED', pendingSteps, null),
        errorCode: 'MOBILE_LOGOUT_QUIESCENCE_TIMEOUT',
      }, vaultAtIntent);
      return;
    }
    this.pendingLogoutClosure = null;
    try {
      await serializedClosure();
    } catch {
      this.pendingLogoutClosure = serializedClosure;
      await this.publishLogoutRecovery({
        phase: 'LOGOUT_RECOVERY_REQUIRED',
        logout: logoutPresentation('LOCAL_RECOVERY_REQUIRED', [], null),
        errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
      }, vaultAtIntent);
    }
  }

  private async completeScopedLogout(input: {
    api: MobileApiClient;
    bootstrap: ReturnTypeOfBootstrap;
    queryScopeCleaner: () => Promise<void> | void;
    serverLogoutTask: MobileServerRevocationTask;
    serverLogoutFlight: Promise<unknown> | null;
    session: MemoryAccessSession;
    signer: DeviceSigningKey;
    vault: PrincipalVaultSession;
  }): Promise<void> {
    const principal = input.bootstrap.principal;
    const scope = input.vault.scope;
    if (principal.companyId !== scope.companyId || principal.principalId !== scope.principalId) {
      await this.completeSparseLogout(input);
      return;
    }
    let initialServerLogoutFlight = input.serverLogoutFlight;
    const coordinator = new MobileLogoutCoordinator({
      companyId: scope.companyId,
      principalId: scope.principalId,
      database: input.vault.database,
      session: input.session,
      signingKey: input.signer,
      serverLogout: (signal) => {
        const initialFlight = initialServerLogoutFlight;
        initialServerLogoutFlight = null;
        return initialFlight ?? input.serverLogoutTask(signal);
      },
      lockVault: async (fence) => {
        await this.closeVaultSession(input.vault);
        fence.commitIfCurrent(() => undefined);
      },
      clearQueryScope: async (fence) => {
        await input.queryScopeCleaner();
        fence.commitIfCurrent(() => undefined);
      },
      evidenceLifecycle: {
        prepareForCredentialPurge: (_reason, isGenerationCurrent) => prepareEvidenceCredentialPurge({
          database: input.vault.database,
          keys: this.evidenceKeys,
          scope,
          reason: 'LOGOUT',
          isGenerationCurrent,
        }),
      },
    });
    await this.applyLogoutResult(await coordinator.logout());
  }

  private async completeSparseLogout(input: {
    api: MobileApiClient | null;
    bootstrap: ReturnTypeOfBootstrap | null;
    queryScopeCleaner: () => Promise<void> | void;
    serverLogoutTask: MobileServerRevocationTask | null;
    serverLogoutFlight: Promise<unknown> | null;
    session: MemoryAccessSession | null;
    signer: DeviceSigningKey | null;
    vault: PrincipalVaultSession | null;
  }): Promise<void> {
    if (this.sparseLogoutSteps.size === 0) {
      if (input.vault) {
        const scope = input.vault.scope;
        const bootstrapCoherent = !input.bootstrap
          || (input.bootstrap.principal.companyId === scope.companyId
            && input.bootstrap.principal.principalId === scope.principalId);
        const assertScopeCoherent = () => {
          if (!bootstrapCoherent) throw new Error('MOBILE_LOGOUT_SCOPE_MISMATCH');
        };
        this.sparsePreservationRequired = true;
        this.sparsePendingPreserved = false;
        this.sparseLogoutSteps.set('PENDING_QUEUE', () => {
          assertScopeCoherent();
          return freezePendingOperationsForLogout({
            database: input.vault!.database,
            companyId: scope.companyId,
            principalId: scope.principalId,
            isGenerationCurrent: () => this.logoutFenced,
          });
        });
        this.sparseLogoutSteps.set('EVIDENCE', async () => {
          assertScopeCoherent();
          const result = await prepareEvidenceCredentialPurge({
            database: input.vault!.database,
            keys: this.evidenceKeys,
            scope,
            reason: 'LOGOUT',
            isGenerationCurrent: () => this.logoutFenced,
          });
          if (!result.pendingPreserved) throw new Error('EVIDENCE_PENDING_NOT_PRESERVED');
        });
      }
      this.sparseLogoutSteps.set('SESSION_SECRET', () => input.session?.logout()
        ?? this.removeRefreshCredentialThroughFence(
          this.logoutCredentialFence ?? this.credentialPublicationCoordinator.fence(),
        ).then(() => undefined));
      if (input.signer) this.sparseLogoutSteps.set('SIGNING_KEY', async () => input.signer!.destroy());
      this.sparseLogoutSteps.set('QUERY_SCOPE', () => Promise.resolve(input.queryScopeCleaner()));
      if (input.vault) this.sparseLogoutSteps.set('VAULT', () => input.vault!.lock());
      if (input.serverLogoutTask) {
        this.sparseLogoutSteps.set(
          'SERVER',
          this.createSparseServerLogoutTask(input.serverLogoutTask, input.serverLogoutFlight),
        );
      }
    }
    await this.retrySparseLogoutSteps();
  }

  private createSparseServerLogoutTask(
    serverLogoutTask: MobileServerRevocationTask,
    initialFlight: Promise<unknown> | null,
  ): () => Promise<void> {
    type Attempt = {
      confirmed: boolean;
      controller: AbortController | null;
      flight: Promise<unknown>;
      settled: boolean;
    };
    const observe = (flight: Promise<unknown>, controller: AbortController | null): Attempt => {
      const attempt: Attempt = { confirmed: false, controller, flight, settled: false };
      void flight.then(
        () => { attempt.confirmed = true; attempt.settled = true; },
        () => { attempt.settled = true; },
      );
      return attempt;
    };
    let attempt: Attempt | null = initialFlight ? observe(initialFlight, null) : null;
    return async () => {
      if (attempt?.settled) {
        if (attempt.confirmed) {
          this.sparseServerStatus = 'CONFIRMED';
          return;
        }
        attempt = null;
        this.sparseServerStatus = 'REJECTED';
        throw new Error('MOBILE_SERVER_REVOKE_UNCONFIRMED');
      }
      if (!attempt) {
        const controller = new AbortController();
        const flight = Promise.resolve().then(() => serverLogoutTask(controller.signal));
        attempt = observe(flight, controller);
      }
      const current = attempt;
      let timeout: ReturnType<typeof setTimeout> | null = null;
      const outcome = await Promise.race([
        current.flight.then(
          () => 'CONFIRMED' as const,
          () => 'REJECTED' as const,
        ),
        new Promise<'TIMED_OUT'>((resolve) => {
          timeout = setTimeout(() => resolve('TIMED_OUT'), DEFAULT_LOGOUT_SERVER_TIMEOUT_MS);
        }),
      ]);
      if (timeout) clearTimeout(timeout);
      if (outcome === 'CONFIRMED') {
        this.sparseServerStatus = 'CONFIRMED';
        return;
      }
      if (outcome === 'REJECTED' && current.settled && attempt === current) attempt = null;
      if (outcome === 'TIMED_OUT') current.controller?.abort('SERVER_LOGOUT_TIMEOUT');
      this.sparseServerStatus = outcome;
      throw new Error('MOBILE_SERVER_REVOKE_UNCONFIRMED');
    };
  }

  private async retrySparseLogoutSteps(): Promise<void> {
    for (const [step, task] of [...this.sparseLogoutSteps]) {
      if (step === 'VAULT' && (this.sparseLogoutSteps.has('PENDING_QUEUE')
        || this.sparseLogoutSteps.has('EVIDENCE'))) continue;
      try {
        await task();
        this.sparseLogoutSteps.delete(step);
      } catch { /* The exact failed step remains owned for retry. */ }
    }
    if (!await this.ensureLogoutDurableFence()) {
      this.pendingDurableLogoutContinuation = () => this.retrySparseLogoutSteps();
      this.publishLogoutDurableFenceRecovery();
      return;
    }
    this.pendingDurableLogoutContinuation = null;
    const pending = [...this.sparseLogoutSteps.keys()];
    if (this.sparsePreservationRequired) {
      this.sparsePendingPreserved = !this.sparseLogoutSteps.has('PENDING_QUEUE')
        && !this.sparseLogoutSteps.has('EVIDENCE');
    }
    const localPending = pending.filter((step) => step !== 'SERVER');
    if (localPending.length > 0) {
      await this.publishLogoutRecovery({
        ...INITIAL_SNAPSHOT,
        phase: 'LOGOUT_RECOVERY_REQUIRED',
        online: this.snapshot.online,
        writeAuthority: 'FROZEN',
        logout: logoutPresentation(
          'LOCAL_RECOVERY_REQUIRED',
          pending,
          this.sparsePendingPreserved,
          this.sparseServerStatus,
        ),
        errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
      });
      return;
    }
    if (pending.includes('SERVER')) {
      await this.publishLogoutRecovery({
        ...INITIAL_SNAPSHOT,
        phase: 'SERVER_REVOKE_UNCONFIRMED',
        online: this.snapshot.online,
        writeAuthority: 'FROZEN',
        logout: logoutPresentation(
          'SERVER_UNCONFIRMED',
          ['SERVER'],
          this.sparsePendingPreserved,
          this.sparseServerStatus,
        ),
        errorCode: 'MOBILE_SERVER_REVOKE_UNCONFIRMED',
      });
      return;
    }
    await this.finishLocalLogout();
  }

  private async applyLogoutResult(result: MobileLogoutResult): Promise<void> {
    this.logoutRecoveryHandle = result.recovery;
    if (!await this.ensureLogoutDurableFence()) {
      this.pendingDurableLogoutContinuation = () => this.applyLogoutResult(result);
      this.publishLogoutDurableFenceRecovery();
      return;
    }
    this.pendingDurableLogoutContinuation = null;
    if (!result.localClosed) {
      await this.publishLogoutRecovery({
        ...INITIAL_SNAPSHOT,
        phase: 'LOGOUT_RECOVERY_REQUIRED',
        online: this.snapshot.online,
        writeAuthority: 'FROZEN',
        logout: logoutPresentation(
          'LOCAL_RECOVERY_REQUIRED',
          result.recovery?.pendingSteps() ?? [],
          result.pendingPreserved,
          result.steps.server.status,
        ),
        errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
      });
      return;
    }
    if (result.serverUnconfirmed) {
      await this.publishLogoutRecovery({
        ...INITIAL_SNAPSHOT,
        phase: 'SERVER_REVOKE_UNCONFIRMED',
        online: this.snapshot.online,
        writeAuthority: 'FROZEN',
        logout: logoutPresentation(
          'SERVER_UNCONFIRMED',
          ['SERVER'],
          result.pendingPreserved,
          result.steps.server.status,
        ),
        errorCode: 'MOBILE_SERVER_REVOKE_UNCONFIRMED',
      });
      return;
    }
    await this.finishLocalLogout();
  }

  private async finishLocalLogout(): Promise<void> {
    try {
      await this.ensureEvidencePlaintextCleanup(true);
    } catch {
      this.pendingDurableLogoutContinuation = () => this.finishLocalLogout();
      this.publishLogoutDurableFenceRecovery();
      this.publish({ errorCode: 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED' });
      return;
    }
    let completedDeletion: DurableDeletionReceipt | null = null;
    let deletionCredential: DurablePrivacyStatusCredential | null = null;
    const deletionClosureMarker = this.deletionClosureMarker;
    if (this.deletionClosureRecoveryBlocked) {
      this.pendingDurableLogoutContinuation = () => this.finishLocalLogout();
      this.publishLogoutDurableFenceRecovery();
      this.publish({ errorCode: 'MOBILE_DELETION_AUTHORITY_QUARANTINED' });
      return;
    }
    if (deletionClosureMarker) {
      try {
        completedDeletion = await this.deletionReceiptStore.completeLocalClosure(deletionClosureMarker);
        const deletionAuthority = await this.deletionReceiptStore.loadForScope({
          companyId: deletionClosureMarker.companyId,
          principalId: deletionClosureMarker.principalId,
        });
        if (deletionAuthority.state !== 'READY' || deletionAuthority.authority.kind !== 'RECEIPT'
          || deletionAuthority.authority.deletionRequest.deletionRequestId
            !== deletionClosureMarker.deletionRequestId) {
          throw new Error('MOBILE_DELETION_CLOSURE_MARKER_STALE');
        }
        deletionCredential = deletionAuthority.credential;
      } catch {
        this.pendingDurableLogoutContinuation = () => this.finishLocalLogout();
        this.publishLogoutDurableFenceRecovery();
        return;
      }
    }
    const intentFenceCleared = !this.logoutIntentReceipt
      && this.logoutIntentClearedState?.generation === this.runtimeGeneration;
    if (!intentFenceCleared && !await this.clearLogoutIntentFence()) {
      this.pendingDurableLogoutContinuation = () => this.finishLocalLogout();
      this.publishLogoutDurableFenceRecovery();
      return;
    }
    if (deletionClosureMarker) {
      try {
        await this.deletionReceiptStore.clearLocalClosure(deletionClosureMarker);
      } catch {
        this.pendingDurableLogoutContinuation = () => this.finishLocalLogout();
        this.publishLogoutDurableFenceRecovery();
        return;
      }
    }
    this.logoutRecoveryHandle = null;
    this.pendingDurableLogoutContinuation = null;
    this.pendingLogoutClosure = null;
    this.sparseLogoutSteps.clear();
    this.sparsePreservationRequired = false;
    this.sparsePendingPreserved = null;
    this.sparseServerStatus = null;
    this.logoutIntentAttempt = null;
    this.logoutFenced = false;
    this.logoutIntentClearedState = null;
    this.deletionClosureMarker = null;
    this.deletionClosureRecoveryBlocked = false;
    this.coldStartLogoutNeedsDeletionResolution = false;
    if (completedDeletion) {
      this.activatePrivacyReceipt(completedDeletion, deletionCredential);
      return;
    }
    this.publish({
      ...INITIAL_SNAPSHOT,
      phase: 'SIGNED_OUT',
      online: this.snapshot.online,
      writeAuthority: 'FROZEN',
      logout: null,
      errorCode: null,
    });
  }

  retryLogoutRecovery(): Promise<void> {
    if (this.logoutRecoveryFlight) return this.logoutRecoveryFlight;
    const flight = this.executeLogoutRecovery().finally(() => {
      if (this.logoutRecoveryFlight === flight) this.logoutRecoveryFlight = null;
    });
    this.logoutRecoveryFlight = flight;
    return flight;
  }

  private async resolveColdStartDeletionClosure(): Promise<boolean> {
    const generation = this.runtimeGeneration;
    const isCurrent = () => generation === this.runtimeGeneration
      && this.logoutFenced && this.coldStartLogoutNeedsDeletionResolution;
    const armedOutcome = await this.boundedLogoutOperation(
      this.deletionReceiptStore.loadArmedLocalClosure(),
    );
    if (!armedOutcome.settled || !isCurrent()) {
      this.publishLogoutDurableFenceRecovery();
      return false;
    }
    const armed = armedOutcome.value;
    if (armed.state === 'QUARANTINED') {
      this.deletionClosureRecoveryBlocked = true;
      this.publishLogoutDurableFenceRecovery();
      this.publish({ errorCode: 'MOBILE_DELETION_AUTHORITY_QUARANTINED' });
      return false;
    }
    if (armed.state === 'NONE') {
      this.coldStartLogoutNeedsDeletionResolution = false;
      return true;
    }
    const locatorOutcome = await this.boundedLogoutOperation(loadActiveVaultSlot(this.secrets));
    if (!locatorOutcome.settled || !isCurrent()
      || !locatorOutcome.value?.slots.includes(armed.marker.vaultSlot)) {
      this.publishLogoutDurableFenceRecovery();
      return false;
    }
    const openFlight = this.dependencies.openVault({
      slot: armed.marker.vaultSlot,
      expectedScope: {
        companyId: armed.marker.companyId,
        principalId: armed.marker.principalId,
      },
      secretStore: this.secrets,
      vaultOpeningAuthority: this.vaultOpeningAuthority,
    });
    const vaultOutcome = await this.boundedLogoutOperation(openFlight);
    if (!vaultOutcome.settled) {
      void openFlight.then((lateVault) => lateVault.lock()).catch(() => undefined);
      this.publishLogoutDurableFenceRecovery();
      return false;
    }
    if (!isCurrent()) {
      await vaultOutcome.value.lock().catch(() => undefined);
      return false;
    }
    if (vaultOutcome.value.scope.companyId !== armed.marker.companyId
      || vaultOutcome.value.scope.principalId !== armed.marker.principalId) {
      await vaultOutcome.value.lock().catch(() => undefined);
      this.deletionClosureRecoveryBlocked = true;
      this.publishLogoutDurableFenceRecovery();
      return false;
    }
    this.vault = vaultOutcome.value;
    this.deletionClosureMarker = armed.marker;
    this.deletionClosureRecoveryBlocked = false;
    this.coldStartLogoutNeedsDeletionResolution = false;
    this.pendingDurableLogoutContinuation = () => this.executeLogout(
      async () => Object.freeze({ deletionAccepted: true }),
    );
    return true;
  }

  private async executeLogoutRecovery(): Promise<void> {
    const durableFenceRetry = this.snapshot.phase === 'SIGNING_OUT'
      && this.snapshot.logout?.state === 'LOCAL_RECOVERY_REQUIRED';
    if (!durableFenceRetry && this.snapshot.phase !== 'LOGOUT_RECOVERY_REQUIRED'
      && this.snapshot.phase !== 'SERVER_REVOKE_UNCONFIRMED') return;
    const recoveryPresentation = this.snapshot.logout;
    this.publish({
      phase: 'SIGNING_OUT',
      logout: logoutPresentation(
        'IN_PROGRESS',
        this.logoutRecoveryHandle?.pendingSteps() ?? [],
        recoveryPresentation?.pendingPreserved ?? null,
      ),
      errorCode: null,
    });
    if (!await this.ensureLogoutIntentFence()) {
      this.publishLogoutDurableFenceRecovery();
      return;
    }
    if (!await this.ensureLogoutDurableFence()) {
      this.publishLogoutDurableFenceRecovery();
      return;
    }
    if (this.coldStartLogoutNeedsDeletionResolution
      && !await this.resolveColdStartDeletionClosure()) return;
    if (this.pendingDurableLogoutContinuation) {
      const continuation = this.pendingDurableLogoutContinuation;
      this.pendingDurableLogoutContinuation = null;
      await continuation();
      return;
    }
    if (this.pendingLogoutClosure) {
      if (!await this.quiesceLogoutFlights()) {
        await this.publishLogoutRecovery({
          phase: 'LOGOUT_RECOVERY_REQUIRED',
          logout: recoveryPresentation ?? logoutPresentation('LOCAL_RECOVERY_REQUIRED', [], null),
          errorCode: 'MOBILE_LOGOUT_QUIESCENCE_TIMEOUT',
        });
        return;
      }
      const closure = this.pendingLogoutClosure;
      this.pendingLogoutClosure = null;
      try {
        await closure();
      } catch {
        this.pendingLogoutClosure = closure;
        await this.publishLogoutRecovery({
          phase: 'LOGOUT_RECOVERY_REQUIRED',
          logout: recoveryPresentation ?? logoutPresentation('LOCAL_RECOVERY_REQUIRED', [], null),
          errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
        });
      }
      return;
    }
    if (this.logoutRecoveryHandle) {
      try {
        await this.applyLogoutResult(await this.logoutRecoveryHandle.retry());
      } catch {
        await this.publishLogoutRecovery({
          phase: recoveryPresentation?.state === 'SERVER_UNCONFIRMED'
            ? 'SERVER_REVOKE_UNCONFIRMED'
            : 'LOGOUT_RECOVERY_REQUIRED',
          logout: recoveryPresentation ?? logoutPresentation('LOCAL_RECOVERY_REQUIRED', [], null),
          errorCode: 'MOBILE_LOGOUT_RECOVERY_RETRY_FAILED',
        });
        throw new Error('MOBILE_LOGOUT_RECOVERY_RETRY_FAILED');
      }
      return;
    }
    if (this.sparseLogoutSteps.size > 0) {
      await this.retrySparseLogoutSteps();
      return;
    }
    const serverRecovery = recoveryPresentation?.state === 'SERVER_UNCONFIRMED';
    await this.publishLogoutRecovery({
      phase: serverRecovery ? 'SERVER_REVOKE_UNCONFIRMED' : 'LOGOUT_RECOVERY_REQUIRED',
      logout: recoveryPresentation ?? logoutPresentation('LOCAL_RECOVERY_REQUIRED', [], null),
      errorCode: serverRecovery
        ? 'MOBILE_SERVER_REVOKE_UNCONFIRMED'
        : 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
    });
  }

  requestAccountDeletion(currentPasswordInput: string, reasonInput?: string): Promise<{
    deletionRequestId: string;
    status: string;
    requestedAt: string;
  }> {
    if (this.deletionRequestFlight) return this.deletionRequestFlight;
    const flight = this.executeAccountDeletion(currentPasswordInput, reasonInput).finally(() => {
      if (this.deletionRequestFlight === flight) this.deletionRequestFlight = null;
    });
    this.deletionRequestFlight = flight;
    return flight;
  }

  private async executeAccountDeletion(currentPasswordInput: string, reasonInput?: string): Promise<{
    deletionRequestId: string;
    status: string;
    requestedAt: string;
  }> {
    if (this.snapshot.privacyStatus?.requestState === 'STATUS_RECOVERY_REQUIRED') {
      throw new Error('MOBILE_DELETION_STATUS_RECOVERY_REQUIRED');
    }
    if (!this.api || !this.session || !this.vault || !this.bootstrap
      || this.snapshot.phase !== 'READY' || !this.snapshot.online || !this.foreground
      || this.session.currentState() !== 'AUTHENTICATED') {
      throw new Error('MOBILE_DELETION_UNLOCKED_ONLINE_REQUIRED');
    }
    if (typeof currentPasswordInput !== 'string' || currentPasswordInput.length < 1
      || currentPasswordInput.length > 1_024) {
      throw new Error('MOBILE_DELETION_CURRENT_PASSWORD_REQUIRED');
    }
    const principal = this.bootstrap.principal;
    const scope = { companyId: principal.companyId, principalId: principal.principalId };
    if (this.vault.scope.companyId !== scope.companyId
      || this.vault.scope.principalId !== scope.principalId
      || this.snapshot.principal?.companyId !== scope.companyId
      || this.snapshot.principal.principalId !== scope.principalId
      || this.snapshot.principal.authzVersion !== principal.authzVersion
      || this.snapshot.accountAccessRevision !== this.bootstrap.accountAccessRevision
      || !this.loginDeviceId) {
      throw new Error('MOBILE_DELETION_AUTHORITY_STALE');
    }
    const existing = await this.deletionReceiptStore.loadForScope(scope);
    if (existing.state !== 'NONE') {
      this.publishDeletionIntentRecovery();
      throw new Error('MOBILE_DELETION_STATUS_RECOVERY_REQUIRED');
    }
    const api = this.api;
    const session = this.session;
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const generation = this.runtimeGeneration;
    const loginDeviceId = this.loginDeviceId;
    const isCurrent = () => this.runtimeGeneration === generation
      && this.api === api
      && this.session === session
      && this.vault === vault
      && this.bootstrap === bootstrap
      && this.loginDeviceId === loginDeviceId
      && this.snapshot.phase === 'READY'
      && this.snapshot.online
      && this.foreground
      && this.snapshot.principal?.authzVersion === principal.authzVersion
      && this.snapshot.accountAccessRevision === bootstrap.accountAccessRevision;
    const intent = await this.deletionReceiptStore.beginIntent(scope, this.randomId(), vault.vaultId);
    if (!isCurrent()) {
      this.publishDeletionIntentRecovery();
      throw new Error('MOBILE_DELETION_AUTHORITY_STALE');
    }
    let currentPassword = currentPasswordInput;
    let reason = reasonInput?.trim() ?? '';
    if (reason.length > 1_000) {
      await this.deletionReceiptStore.clearIntent(intent);
      currentPassword = '';
      reason = '';
      throw new Error('MOBILE_DELETION_REASON_INVALID');
    }
    try {
      const result = await api.createDeletionRequest({
        protocolVersion: 2,
        schemaVersion: 1,
        confirmation: 'DELETE_MY_ACCOUNT',
        currentPassword,
        ...(reason ? { reason } : {}),
      });
      currentPassword = '';
      reason = '';
      const { receipt } = await this.deletionReceiptStore.accept(intent, result);
      if (!isCurrent()) {
        throw new Error('MOBILE_DELETION_AUTHORITY_STALE');
      }
      const marker = await this.deletionReceiptStore.armLocalClosure(
        receipt,
        this.randomId(),
      );
      if (!isCurrent()) {
        throw new Error('MOBILE_DELETION_AUTHORITY_STALE');
      }
      this.beginLogoutFence(marker);
      await this.executeLogout(async () => Object.freeze({ deletionAccepted: true }));
      return result;
    } catch (error) {
      currentPassword = '';
      reason = '';
      if (error instanceof MobileApiError
        && error.status === 401 && error.code === 'MOBILE_CURRENT_PASSWORD_INVALID') {
        await this.deletionReceiptStore.clearIntent(intent).catch(() => undefined);
      } else if (this.runtimeGeneration === generation) {
        this.publishDeletionIntentRecovery();
      }
      throw error;
    }
  }
}

export function createProductionMobileRuntime(input: {
  apiOrigin: string | undefined;
  openVault: MobileRuntimeDependencies['openVault'];
  platform: 'IOS' | 'ANDROID';
  deviceName: string;
  osVersion?: string;
  appVersion?: string;
  secretStore?: SecureSecretStore;
  evidenceKeys?: EvidenceKeyStore;
  fetcher?: typeof fetch;
  captureCameraFixture?: MobileRuntimeDependencies['captureCameraFixture'];
  pickOwnedPdfDocument?: MobileRuntimeDependencies['pickOwnedPdfDocument'];
}): ProductionMobileRuntime {
  let gateway: MobilePublicAuthGateway | null = null;
  let privacyStatusApi: MobileApiClient | null = null;
  if (input.apiOrigin) {
    try {
      gateway = new MobilePublicAuthGateway(input.apiOrigin, input.fetcher);
      privacyStatusApi = new MobileApiClient(input.apiOrigin, {
        currentAccessToken: () => null,
        accessTokenAfterUnauthorized: async () => {
          throw new Error('MOBILE_PRIVACY_STATUS_AUTH_RETRY_FORBIDDEN');
        },
      } as unknown as MemoryAccessSession, input.fetcher);
    } catch {
      gateway = null;
      privacyStatusApi = null;
    }
  }
  const credentialPublicationCoordinator = processSharedActiveRefreshCredentialCoordinator();
  const vaultOpeningAuthority = createVaultOpeningAuthority();
  const biometricVault = new BiometricVaultController(
    input.secretStore ?? expoSecureSecretStore,
    undefined,
    undefined,
    undefined,
    {
      ...(gateway ? { passwordSessionOwner: gateway } : {}),
      vaultOpeningAuthority,
    },
  );
  return new ProductionMobileRuntime({
    authGateway: gateway,
    credentialPublicationCoordinator,
    logoutIntentFence: nativeLogoutIntentFence,
    ...(privacyStatusApi ? { privacyStatusGateway: privacyStatusApi } : {}),
    openVault: (vaultInput) => input.openVault({
      ...vaultInput,
      secretStore: biometricVault,
      vaultOpeningAuthority,
    }),
    biometricVault,
    vaultOpeningAuthority,
    createApi: (session) => new MobileApiClient(input.apiOrigin!, session, input.fetcher),
    createAttachmentTransport: (api) => new HttpAttachmentTransport(api, input.fetcher),
    sweepEvidencePlaintext: sweepOwnedEvidenceTransients,
    secretStore: biometricVault,
    ...(input.evidenceKeys ? { evidenceKeys: input.evidenceKeys } : {}),
    ...(input.captureCameraFixture ? { captureCameraFixture: input.captureCameraFixture } : {}),
    ...(input.pickOwnedPdfDocument ? { pickOwnedPdfDocument: input.pickOwnedPdfDocument } : {}),
    platform: input.platform,
    deviceName: input.deviceName,
    ...(input.osVersion ? { osVersion: input.osVersion } : {}),
    ...(input.appVersion ? { appVersion: input.appVersion } : {}),
  });
}
