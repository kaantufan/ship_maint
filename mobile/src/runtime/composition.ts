import { type SyncProgressPoint, type SyncProgressSink } from '@/sync/progressDiagnostics';
import { createEvidenceDiagnostics, type EvidenceDiagnostic, type EvidenceDiagnosticSink } from '@/evidence/diagnostics';
import * as Crypto from 'expo-crypto';
import type {
  FacilityCapabilityManifest,
  MobileAccountAccess,
  MobileCurrentPrincipalDevice,
  MobileInboxItem,
  MobileLoginV2Response,
  MobileMeV2Response,
  MobilePrincipalSnapshot,
  MobileSyncRecoveryAction,
  MobileSyncRecoveryCommand,
  MobileSyncRecoveryCommandResponse,
  MobileWorkOrderDetailResponse,
} from '@neryth/shared/mobile';
import { MobileBootstrapV2ResponseSchema } from '@neryth/shared/mobile';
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
  loadUnsentWork,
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
  type UnsentWork,
  type WorkDraftPersistenceExpectation,
  type WorkExecutionDraft,
  type WorkExecutionRole,
  type WorkCorrectionExpectedState,
} from '@/features/work-execution';
import { DeviceSigningKey, type SigningAdoptionJournalRecord } from '@/security/deviceSigning';
import type { SecureSecretStore } from '@/security/secureStore';
import { expoSecureSecretStore, scopedSecretName } from '@/security/secureStore';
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
  type LogoutIntentDescriptor,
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
  isTerminalWorkReceiptFailure,
  loadTerminalWorkReceipt,
  type TerminalWorkReceipt,
} from '@/sync/terminalWorkReceipt';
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
import {
  MobilePublicAuthGateway,
  createRetryablePreDispatchAuthTransportError,
  isRetryablePreDispatchTransportError,
} from './authGateway';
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
  loadLastSuccessfulSync,
  persistLastSuccessfulSync,
  type RuntimeSyncCheckpointScope,
} from './syncCheckpoint';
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
type PendingSessionLoginResult = Extract<MobileLoginV2Response, { outcome: 'SESSION' }>;
type PendingSessionLogin = Readonly<{
  result: Promise<PendingSessionLoginResult | null>;
  isSettled: () => boolean;
  requestRevoke: () => void;
  revoke: MobileServerRevocationTask;
}>;

/**
 * Redacted progress markers for one online runtime reconciliation.
 *
 * These values deliberately describe only the local pipeline boundary. They
 * must never grow scope, tenant, device, credential, or request payload data.
 */
export type MobileOnlineSyncStage =
  | 'AUTHORITATIVE_SESSION'
  | 'CACHE_PRE_LEASE'
  | 'FACILITY_RESOLVE'
  | 'LEASE_REFRESH'
  | 'CACHE_POST_LEASE'
  | 'AUTHORIZATION_LOAD'
  | 'ASSIGNED_PULL'
  | 'HYDRATE'
  | 'EVIDENCE'
  | 'SYNC_DRAIN'
  | 'RECEIPT'
  | 'COMPLETE';

export type MobileOnlineSyncState =
  | 'IDLE'
  | 'RUNNING'
  | 'BLOCKED'
  | 'COMPLETE'
  | 'FAILED'
  | 'CANCELLED_STALE';

/** Authority state for the projection belonging to the active facility. */
export type MobileAssignedProjectionState =
  | 'UNCONFIRMED'
  | 'LOADING'
  | 'CURRENT'
  | 'STALE'
  | 'UNAVAILABLE';

type MobileOnlineAttempt = {
  readonly id: string;
  readonly connectivityEpoch: number;
  stage: MobileOnlineSyncStage;
};

type AuthoritativeOnlineSinkCapability = Readonly<{
  /** A capability is minted only after the exact marker owner is durable. */
  kind: 'VERIFIED_CANDIDATE' | 'ONLINE_ATTEMPT';
  /** READ_ONLY candidates may refresh the read projection, but never carry mutation sinks. */
  accessMode: 'FULL' | 'READ_ONLY';
  attempt: MobileOnlineAttempt | null;
  pendingOwner: PendingAuthoritativeAuthorityOwner;
  startOwner: object;
  processOwnerClaim: PendingAuthoritativeAuthorityProcessOwner;
  vault: PrincipalVaultSession;
  bootstrap: ReturnTypeOfBootstrap;
  authorization: MobileOfflineAuthorizationContext | null;
  signer: DeviceSigningKey | null;
  syncEngine: MobileSyncEngine | null;
  generation: number;
  session: MemoryAccessSession | null;
  facilityId: string | null;
  connectivityEpoch: number;
  lifecycleGeneration: number;
  mutationSnapshot: Readonly<{ epoch: number; inFlight: number }>;
}>;

type AuthoritativeOnlineSinkOptions = Readonly<{
  /** Keep intermediate hydration/evidence/receipt patches private until final authority publication. */
  suppressPublications?: boolean;
  /** Private, frozen capability for the exact pending-authority continuation. */
  capability?: AuthoritativeOnlineSinkCapability;
}>;

type AuthoritativeSinkFlight = Readonly<{
  flight: Promise<unknown>;
  capability: AuthoritativeOnlineSinkCapability | null;
  generation: number;
  vault: PrincipalVaultSession;
  bootstrap: ReturnTypeOfBootstrap;
  session: MemoryAccessSession | null;
  facilityId: string;
  pendingOwner: PendingAuthoritativeAuthorityOwner | null;
  processOwnerClaim: PendingAuthoritativeAuthorityProcessOwner | null;
  attempt: MobileOnlineAttempt | null;
  mutationEpoch: number;
}>;

type AuthoritativeSinkFlightOwner = Omit<AuthoritativeSinkFlight, 'flight'>;

type HydratedWorkView = Omit<Pick<MobileRuntimeSnapshot,
  'workItems' | 'selectedWorkLocalId' | 'workSelectionRevision' | 'cachedWork' | 'draft' | 'draftOrigin'
  | 'phase' | 'errorCode' | 'terminalWorkReceipt' | 'lastSuccessfulSync' | 'assignedProjectionState'>,
  'assignedProjectionState'> & {
  assignedProjectionState: MobileAssignedProjectionState;
};

type AuthoritativeOnlineSinkResult = Readonly<{
  completed: boolean;
  activeFacilityPullCompleted: boolean;
  projectionState: MobileAssignedProjectionState;
  completedAt: string;
  hydrated: HydratedWorkView | null;
}>;

type PendingEvidenceRecoveryOutcome = Readonly<{
  status: 'NOOP' | 'COMPLETE' | 'PENDING' | 'TERMINAL' | 'STALE' | 'BLOCKED';
}>;

type PendingEvidenceDraftOutcome = 'COMPLETE' | 'PENDING' | 'TERMINAL' | 'STALE';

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
  /**
   * Redacted progress state for the current/last online runtime attempt.
   * These remain optional at the type boundary because older component test
   * doubles construct partial snapshots; INITIAL_SNAPSHOT and every runtime
   * publish path always provide all four fields.
   */
  onlineSyncState?: MobileOnlineSyncState;
  onlineStage?: MobileOnlineSyncStage | null;
  onlineAttemptId?: string | null;
  /** Facility-scoped assigned-work freshness; never infer it from the global timestamp. */
  assignedProjectionState?: MobileAssignedProjectionState;
  /** Read-only terminal completion projection, independent of assigned-work rows. */
  terminalWorkReceipt: TerminalWorkReceipt | null;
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
  /**
   * Stable process identity for wrappers backed by the same native
   * credential namespace. Production passes the underlying SecureStore
   * adapter so independently constructed biometric wrappers cannot each
   * claim the same durable pending-authority marker.
   */
  credentialStoreProcessScope?: object;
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
  createApi(session: MemoryAccessSession, diagnostic?: (point: SyncProgressPoint) => void): MobileApiClient;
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
  evidenceDiagnostic?: EvidenceDiagnosticSink;
  syncProgressDiagnostic?: SyncProgressSink;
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
  onlineSyncState: 'IDLE',
  onlineStage: null,
  onlineAttemptId: null,
  assignedProjectionState: 'UNAVAILABLE',
  terminalWorkReceipt: null,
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
const PENDING_AUTHORITATIVE_AUTHORITY_KEY = 'neryth.pending-authority.v1';
const LOGOUT_CLOSURE_MARKER_KEY = 'neryth.logout-closure.v1';
const LOGOUT_CLOSURE_STAGE_PENDING_QUEUE = 1;
const LOGOUT_CLOSURE_STAGE_EVIDENCE = 2;
const LOGOUT_CLOSURE_STAGE_VAULT = 4;
const LOGOUT_CLOSURE_REQUIRED_STAGES =
  LOGOUT_CLOSURE_STAGE_PENDING_QUEUE
  | LOGOUT_CLOSURE_STAGE_EVIDENCE
  | LOGOUT_CLOSURE_STAGE_VAULT;
const OPAQUE_LOGOUT_CLOSURE_SLOT_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type PendingAuthoritativeAuthorityScope = Readonly<{
  vaultSlot: string;
  companyId: string;
  principalId: string;
  authzVersion: number;
  authorizationRevision: string;
  accountAccessRevision: string;
  role: MobilePrincipalSnapshot['role'];
  assignedFacilityIds: readonly string[];
  authorityFingerprint: string;
}>;

type DurableLogoutClosureMarker = Readonly<{
  version: 1;
  kind: 'LOGOUT_CLOSURE';
  /** Runtime-generated closure identity, created before native intent begin. */
  closureId: string;
  /** Native intent nonce after the marker is bound; null while PREPARED. */
  nativeNonce: string | null;
  vaultSlot: string;
  companyId: string;
  principalId: string;
  completedStages: number;
}>;

type PendingAuthoritativeAuthorityScopedMarkerV1 = Readonly<{
  version: 1;
  nonce: string;
}> & PendingAuthoritativeAuthorityScope;

type PendingAuthoritativeAuthorityUnscopedMarker = Readonly<{
  version: 2;
  kind: 'VERIFYING_UNSCOPED';
  nonce: string;
  vaultSlot: string;
}>;

type PendingAuthoritativeAuthorityScopedMarkerV2 = Readonly<{
  version: 2;
  kind: 'SCOPED_CANDIDATE';
  nonce: string;
}> & PendingAuthoritativeAuthorityScope;

type PendingAuthoritativeAuthorityScopedMarker =
  | PendingAuthoritativeAuthorityScopedMarkerV1
  | PendingAuthoritativeAuthorityScopedMarkerV2;

type PendingAuthoritativeAuthorityMarker =
  | PendingAuthoritativeAuthorityScopedMarker
  | PendingAuthoritativeAuthorityUnscopedMarker;

type PendingAuthoritativeAuthorityOwnerOrigin =
  | 'CREATED_THIS_RUNTIME'
  | 'ADOPTED_ORPHAN';

function isPendingAuthoritativeAuthorityUnscopedMarker(
  marker: PendingAuthoritativeAuthorityMarker,
): marker is PendingAuthoritativeAuthorityUnscopedMarker {
  return marker.version === 2 && marker.kind === 'VERIFYING_UNSCOPED';
}

function isPendingAuthoritativeAuthorityScopedMarker(
  marker: PendingAuthoritativeAuthorityMarker,
): marker is PendingAuthoritativeAuthorityScopedMarker {
  return !isPendingAuthoritativeAuthorityUnscopedMarker(marker);
}

type PendingAuthoritativeAuthorityOwner = Readonly<{
  marker: PendingAuthoritativeAuthorityMarker;
  encoded: string;
  origin: PendingAuthoritativeAuthorityOwnerOrigin;
  runtimeOwner?: object;
  startOwner?: object;
}>;

type PendingAuthoritativeAuthorityTransportFallbackOutcome =
  | 'NOT_APPLICABLE'
  | 'REMOVED'
  | 'PRESERVE'
  | 'RECOVERY_REQUIRED';

type PendingAuthoritativeAuthorityProcessOwner = Readonly<{
  owner: object;
  encoded: string;
  origin: PendingAuthoritativeAuthorityOwnerOrigin;
  runtimeOwner?: object;
  startOwner?: object;
  /** Opaque capability for the live runtime that currently owns the marker. */
  claimToken: object;
  /** Synchronous fence used by a later writer before its first native await. */
  fence: () => boolean;
}>;

function pendingAuthoritativeAuthorityProcessOwnerClaimEquals(
  left: PendingAuthoritativeAuthorityProcessOwner | null | undefined,
  right: PendingAuthoritativeAuthorityProcessOwner | null | undefined,
): boolean {
  return Boolean(left && right
    && left.owner === right.owner
    && left.claimToken === right.claimToken
    && left.encoded === right.encoded
    && left.fence === right.fence);
}

const PROCESS_PENDING_AUTHORITATIVE_AUTHORITY_OWNERS_KEY = Symbol.for(
  'neryth.mobile.pending-authority-process-owners.v1',
);

function processPendingAuthoritativeAuthorityOwners(): WeakMap<object, PendingAuthoritativeAuthorityProcessOwner> {
  const host = globalThis as object;
  let existing: unknown;
  try {
    existing = Reflect.get(host, PROCESS_PENDING_AUTHORITATIVE_AUTHORITY_OWNERS_KEY);
    if (existing instanceof WeakMap) {
      return existing as WeakMap<object, PendingAuthoritativeAuthorityProcessOwner>;
    }
    if (existing !== undefined) throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
    const registry = new WeakMap<object, PendingAuthoritativeAuthorityProcessOwner>();
    const installed = Reflect.defineProperty(host, PROCESS_PENDING_AUTHORITATIVE_AUTHORITY_OWNERS_KEY, {
      configurable: false,
      enumerable: false,
      value: registry,
      writable: false,
    });
    if (!installed || Reflect.get(host, PROCESS_PENDING_AUTHORITATIVE_AUTHORITY_OWNERS_KEY) !== registry) {
      throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
    }
    return registry;
  } catch (cause) {
    if (cause instanceof Error && cause.message === 'MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT') throw cause;
    throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT', { cause });
  }
}

type PendingAuthoritativeAuthorityMutationState = {
  epoch: number;
  inFlight: number;
  writer: object | null;
  peer: PendingAuthoritativeAuthorityMutationPeer | null;
  logoutFence: PendingAuthoritativeAuthorityLogoutFence | null;
};

type PendingAuthoritativeAuthorityLogoutDelegate = Readonly<{
  runtimeOwner: object;
  claimToken: object;
  fence: () => boolean;
}>;

type PendingAuthoritativeAuthorityLogoutCleanupClaim = {
  runtimeOwner: object;
  claimToken: object;
  depth: number;
};

type PendingAuthoritativeAuthorityLogoutOperation = {
  readonly operationToken: object;
  readonly mutationWriter: object;
  readonly fenceToken: object;
  ticket: PendingAuthoritativeAuthorityMutationTicket | null;
  startEpoch: number | null;
  receipt: LogoutIntentReceipt | null;
  delegate: PendingAuthoritativeAuthorityLogoutDelegate | null;
  cleanupClaim: PendingAuthoritativeAuthorityLogoutCleanupClaim | null;
};

type PendingAuthoritativeAuthorityLogoutFence = {
  owner: object;
  token: object;
  operation: PendingAuthoritativeAuthorityLogoutOperation;
};

type PendingAuthoritativeAuthorityMutationPeer = Readonly<{
  owner: object;
  token: object;
  fence: () => boolean;
  vaultSlot: string | null;
  vaultHandle: object | null;
}>;

type PendingAuthoritativeAuthorityMutationPeerClaim = Readonly<{
  owner: object;
  token: object;
  vaultSlot: string;
  vaultHandle: object;
  fence: () => boolean;
}>;

const PROCESS_PENDING_AUTHORITATIVE_AUTHORITY_MUTATIONS_KEY = Symbol.for(
  'neryth.mobile.pending-authority-process-mutations.v1',
);

function processPendingAuthoritativeAuthorityMutations(): WeakMap<
  object,
  PendingAuthoritativeAuthorityMutationState
> {
  const host = globalThis as object;
  let existing: unknown;
  try {
    existing = Reflect.get(host, PROCESS_PENDING_AUTHORITATIVE_AUTHORITY_MUTATIONS_KEY);
    if (existing instanceof WeakMap) {
      return existing as WeakMap<object, PendingAuthoritativeAuthorityMutationState>;
    }
    if (existing !== undefined) throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
    const registry = new WeakMap<object, PendingAuthoritativeAuthorityMutationState>();
    const installed = Reflect.defineProperty(host, PROCESS_PENDING_AUTHORITATIVE_AUTHORITY_MUTATIONS_KEY, {
      configurable: false,
      enumerable: false,
      value: registry,
      writable: false,
    });
    if (!installed || Reflect.get(host, PROCESS_PENDING_AUTHORITATIVE_AUTHORITY_MUTATIONS_KEY) !== registry) {
      throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
    }
    return registry;
  } catch (cause) {
    if (cause instanceof Error && cause.message === 'MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT') throw cause;
    throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT', { cause });
  }
}

function pendingAuthoritativeAuthorityMutationState(scope: object): PendingAuthoritativeAuthorityMutationState {
  const registry = processPendingAuthoritativeAuthorityMutations();
  let state = registry.get(scope);
  if (!state) {
    state = { epoch: 0, inFlight: 0, writer: null, peer: null, logoutFence: null };
    registry.set(scope, state);
  }
  return state;
}

type PendingAuthoritativeAuthorityMutationReceipt = Readonly<{
  scope: object;
  writer: object;
  ticket: object;
  startEpoch: number;
  endEpoch: number;
}>;

/**
 * Private handoff state for the unlock-owned online continuation.  It is
 * deliberately opaque to public callers: a receipt is valid only when this
 * exact unlock, attempt, vault, session, lifecycle, connectivity, and
 * process-mutation chain reaches a terminal online publication.
 */
type UnlockOnlineHandoffContext = {
  readonly token: object;
  readonly exclusion: Promise<unknown>;
  readonly unlockFlight: object;
  readonly fromGeneration: number;
  readonly vault: PrincipalVaultSession;
  readonly session: MemoryAccessSession;
  readonly mutationBaseline: Readonly<{ epoch: number; inFlight: number }>;
  readonly startupLifecycleGeneration: number;
  readonly connectivityEpoch: number;
  attempt: MobileOnlineAttempt | null;
  fencedGeneration: number | null;
  lastOwnedGeneration: number | null;
  finalGeneration: number | null;
  outcome: 'COMPLETE' | 'ACCESS_DISABLED' | 'EVIDENCE_PENDING' | null;
  pendingEvidenceCapability: AuthoritativeOnlineSinkCapability | null;
  invalid: boolean;
  mutationReceipts: PendingAuthoritativeAuthorityMutationReceipt[];
};

type UnlockOnlineHandoffReceipt = Readonly<{
  token: object;
  exclusion: Promise<unknown>;
  unlockFlight: object;
  attempt: MobileOnlineAttempt;
  fromGeneration: number;
  fencedGeneration: number;
  finalGeneration: number;
  vault: PrincipalVaultSession;
  session: MemoryAccessSession;
  mutationBaseline: Readonly<{ epoch: number; inFlight: number }>;
  mutationReceipts: readonly PendingAuthoritativeAuthorityMutationReceipt[];
  startupLifecycleGeneration: number;
  connectivityEpoch: number;
  outcome: 'COMPLETE' | 'ACCESS_DISABLED' | 'EVIDENCE_PENDING';
  pendingEvidenceCapability: AuthoritativeOnlineSinkCapability | null;
}>;

type PendingAuthoritativeAuthorityMutationTicket = Readonly<{
  startEpoch: number;
  commitPeerClaim: (claim: PendingAuthoritativeAuthorityMutationPeerClaim) => void;
  isCurrent: () => boolean;
  end: () => PendingAuthoritativeAuthorityMutationReceipt;
}>;

type PendingAuthoritativeAuthorityMutationOptions = Readonly<{
  transferPeerToken?: object;
  newPeerClaim?: PendingAuthoritativeAuthorityMutationPeerClaim;
  logoutFenceToken?: object;
}>;

function beginPendingAuthoritativeAuthorityMutation(
  scope: object,
  writer: object,
  options?: PendingAuthoritativeAuthorityMutationOptions,
): PendingAuthoritativeAuthorityMutationTicket {
  const state = pendingAuthoritativeAuthorityMutationState(scope);
  const transferPeerToken = options?.transferPeerToken;
  const newPeerClaim = options?.newPeerClaim;
  const logoutFenceToken = options?.logoutFenceToken;
  if (transferPeerToken !== undefined && newPeerClaim !== undefined) {
    throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
  }
  if (state.logoutFence
    ? state.logoutFence.owner !== writer || state.logoutFence.token !== logoutFenceToken
    : logoutFenceToken !== undefined) {
    throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
  }
  if (newPeerClaim !== undefined
    && (newPeerClaim.owner !== writer
      || typeof newPeerClaim.vaultSlot !== 'string'
      || newPeerClaim.vaultSlot.length === 0
      || typeof newPeerClaim.vaultHandle !== 'object'
      || newPeerClaim.vaultHandle === null
      || typeof newPeerClaim.token !== 'object'
      || newPeerClaim.token === null
      || typeof newPeerClaim.fence !== 'function')) {
    throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
  }
  const existingPeer = state.peer;
  if (transferPeerToken !== undefined
    && (!existingPeer || existingPeer.owner !== writer || existingPeer.token !== transferPeerToken)) {
    throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
  }
  if (state.writer !== null || state.inFlight !== 0) {
    throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
  }
  state.writer = writer;
  state.inFlight += 1;
  state.epoch += 1;
  const startEpoch = state.epoch;
  let ticket!: PendingAuthoritativeAuthorityMutationTicket;
  const logoutOperation = state.logoutFence
    && state.logoutFence.owner === writer
    && state.logoutFence.token === logoutFenceToken
    ? state.logoutFence.operation
    : null;
  if (logoutOperation && (logoutOperation.ticket !== null
    || logoutOperation.mutationWriter !== writer
    || logoutOperation.fenceToken !== logoutFenceToken)) {
    state.inFlight = Math.max(0, state.inFlight - 1);
    state.epoch += 1;
    if (state.inFlight === 0 && state.writer === writer) state.writer = null;
    throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
  }
  const reservationIsCurrent = (): boolean => state.writer === writer
    && state.inFlight === 1
    && state.epoch === startEpoch
    && (state.logoutFence
      ? state.logoutFence.owner === writer && state.logoutFence.token === logoutFenceToken
      : logoutFenceToken === undefined);
  const abortReservation = (): void => {
    if (state.writer !== writer || state.inFlight < 1) return;
    if (logoutOperation?.ticket === ticket) {
      logoutOperation.ticket = null;
      logoutOperation.startEpoch = null;
    }
    state.inFlight = Math.max(0, state.inFlight - 1);
    state.epoch += 1;
    if (state.inFlight === 0 && state.writer === writer) state.writer = null;
  };
  // The reservation is synchronous. A scope has one active privileged peer;
  // copy its callback before invoking it because the peer unregisters itself
  // while fencing. No SecureStore await may occur before it loses authority.
  const peer = state.peer;
  let transferredPeer: PendingAuthoritativeAuthorityMutationPeer | null = null;
  if (peer && transferPeerToken !== undefined) {
    // The writer owns this exact peer claim. Transfer it synchronously before
    // the first SecureStore await; do not invoke the fence callback or create
    // a privileged gap between unregister and durable marker work.
    state.peer = null;
    transferredPeer = peer;
  } else if (peer) {
    let fenced = false;
    try {
      fenced = peer.fence();
    } catch {
      fenced = false;
    }
    // Do not let a callback that threw, declined, or failed to unregister its
    // exact claim leave a second writer racing the still-privileged graph.
    // The callback may synchronously publish to a reentrant listener which
    // raises a logout fence or otherwise advances the shared epoch. Recheck
    // the complete reservation before exposing a ticket to any async caller.
    if (!fenced || state.peer === peer || !reservationIsCurrent()) {
      abortReservation();
      throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
    }
  }
  if (!reservationIsCurrent()) {
    abortReservation();
    throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
  }
  let ended = false;
  let peerClaimed = false;
  let receipt: PendingAuthoritativeAuthorityMutationReceipt | null = null;
  const isCurrent = (): boolean => !ended
    && state.writer === writer
    && state.inFlight === 1
    && state.epoch === startEpoch
    && (state.logoutFence
      ? state.logoutFence.owner === writer && state.logoutFence.token === logoutFenceToken
      : logoutFenceToken === undefined);
  ticket = Object.freeze({
    startEpoch,
    commitPeerClaim: (claim: PendingAuthoritativeAuthorityMutationPeerClaim): void => {
      if (!isCurrent()
        || (!transferredPeer && !newPeerClaim)
        || peerClaimed
        || state.peer !== null
        || claim.owner !== (transferredPeer?.owner ?? newPeerClaim?.owner)
        || claim.token !== (transferredPeer?.token ?? newPeerClaim?.token)
        || claim.vaultSlot !== (transferredPeer?.vaultSlot ?? newPeerClaim?.vaultSlot)
        || claim.vaultHandle !== (transferredPeer?.vaultHandle ?? newPeerClaim?.vaultHandle)
        || claim.fence !== (transferredPeer?.fence ?? newPeerClaim?.fence)) {
        throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
      }
      state.peer = Object.freeze({
        owner: claim.owner,
        token: claim.token,
        fence: claim.fence,
        vaultSlot: claim.vaultSlot,
        vaultHandle: claim.vaultHandle,
      });
      peerClaimed = true;
    },
    isCurrent,
    end: () => {
      if (ended) return receipt!;
      const abortClaim = transferredPeer ?? newPeerClaim;
      if (abortClaim && !peerClaimed) {
        // A preallocated peer may not survive an aborted marker mutation. The
        // exact callback is the only safe way to close that graph before
        // releasing the writer reservation; for a new claim it also closes
        // the staged runtime even though the registry has not claimed it yet.
        try { abortClaim.fence(); } catch { /* The core fence is best effort. */ }
        if (transferredPeer && state.peer === transferredPeer) state.peer = null;
      }
      ended = true;
      state.inFlight = Math.max(0, state.inFlight - 1);
      state.epoch += 1;
      if (state.inFlight === 0 && state.writer === writer) state.writer = null;
      receipt = Object.freeze({
        scope,
        writer,
        ticket,
        startEpoch,
        endEpoch: state.epoch,
      });
      return receipt;
    },
  });
  if (logoutOperation) {
    logoutOperation.ticket = ticket;
    logoutOperation.startEpoch = startEpoch;
  }
  return ticket;
}

function registerPendingAuthoritativeAuthorityMutationPeer(
  scope: object,
  owner: object,
  token: object,
  fence: () => boolean,
  expected?: Readonly<{ epoch: number; inFlight: number }>,
  metadata?: Readonly<{ vaultSlot: string; vaultHandle: object }>,
): boolean {
  const state = pendingAuthoritativeAuthorityMutationState(scope);
  if (state.logoutFence !== null
    || state.writer !== null || state.inFlight !== 0
      || (expected !== undefined
        && (state.epoch !== expected.epoch || state.inFlight !== expected.inFlight))) return false;
  // Claiming a privileged peer is deliberately not a replacement path. A
  // replacement must first begin the exact pending-authority mutation; that
  // synchronous reservation fences the old peer before any durable await.
  // Returning false for every existing claim also prevents a second runtime
  // sharing the process owner object from replacing the active token.
  if (state.peer) return false;
  state.peer = {
    owner,
    token,
    fence,
    vaultSlot: metadata?.vaultSlot ?? null,
    vaultHandle: metadata?.vaultHandle ?? null,
  };
  return true;
}

function unregisterPendingAuthoritativeAuthorityMutationPeer(
  scope: object,
  owner: object,
  token: object,
): void {
  const state = pendingAuthoritativeAuthorityMutationState(scope);
  if (state.peer?.owner === owner && state.peer.token === token) state.peer = null;
}

function pendingAuthoritativeAuthorityMutationSnapshot(scope: object): Readonly<{
  epoch: number;
  inFlight: number;
}> {
  const state = pendingAuthoritativeAuthorityMutationState(scope);
  return Object.freeze({ epoch: state.epoch, inFlight: state.inFlight });
}

/**
 * Reserve the process-scope logout fence synchronously.  This is deliberately
 * independent of the mutation writer: logout poisons the shared epoch before
 * waiting for a foreign writer to settle, while preserving that writer's exact
 * ownership until the special logout ticket can fence it.  Peer fencing is
 * intentionally left to beginPendingAuthoritativeAuthorityMutation so the
 * caller can invoke its native logout intent before any peer callback runs.
 */
function reservePendingAuthoritativeAuthorityLogoutFence(
  scope: object,
  owner: object,
): object {
  const state = pendingAuthoritativeAuthorityMutationState(scope);
  if (state.logoutFence) {
    if (state.logoutFence.owner !== owner) {
      throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
    }
    return state.logoutFence.token;
  }
  const token = Object.freeze({});
  state.logoutFence = {
    owner,
    token,
    operation: {
      operationToken: Object.freeze({}),
      mutationWriter: owner,
      fenceToken: token,
      ticket: null,
      startEpoch: null,
      receipt: null,
      delegate: null,
      cleanupClaim: null,
    },
  };
  state.epoch += 1;
  return token;
}

function pendingAuthoritativeAuthorityLogoutOperation(
  scope: object,
): PendingAuthoritativeAuthorityLogoutOperation | null {
  return pendingAuthoritativeAuthorityMutationState(scope).logoutFence?.operation ?? null;
}

function logoutIntentReceiptEquals(
  left: LogoutIntentReceipt | null | undefined,
  right: LogoutIntentReceipt | null | undefined,
): boolean {
  return Boolean(left && right
    && left.version === right.version
    && left.nonce === right.nonce
    && left.purpose === right.purpose
    && left.closureId === right.closureId
    && left.vaultSlot === right.vaultSlot
    && left.companyId === right.companyId
    && left.principalId === right.principalId);
}

function transferPendingAuthoritativeAuthorityLogoutDelegate(
  scope: object,
  receipt: LogoutIntentReceipt,
  newDelegate: PendingAuthoritativeAuthorityLogoutDelegate,
): PendingAuthoritativeAuthorityLogoutOperation | null {
  const state = pendingAuthoritativeAuthorityMutationState(scope);
  const operation = state.logoutFence?.operation;
  const oldDelegate = operation?.delegate;
  if (!operation || !oldDelegate || operation.receipt === null
    || !logoutIntentReceiptEquals(operation.receipt, receipt)
    || operation.cleanupClaim !== null
    || !operation.ticket || operation.startEpoch === null
    || operation.mutationWriter !== state.writer
    || state.inFlight !== 1
    || state.epoch !== operation.startEpoch
    || !operation.ticket.isCurrent()) return null;
  if (oldDelegate.runtimeOwner === newDelegate.runtimeOwner) {
    operation.delegate = newDelegate;
    return operation;
  }
  let fenced = false;
  try { fenced = oldDelegate.fence(); } catch { fenced = false; }
  if (!fenced) return null;
  // The delegate is the only mutable part of the operation identity.  The
  // writer, fence token, ticket, start epoch, operation token, and epoch must
  // all remain the exact values that the original logout reserved.
  if (operation.delegate !== oldDelegate
    || operation.cleanupClaim !== null
    || !operation.ticket.isCurrent()
    || state.writer !== operation.mutationWriter
    || state.inFlight !== 1
    || state.epoch !== operation.startEpoch) return null;
  operation.delegate = newDelegate;
  return operation;
}

function releasePendingAuthoritativeAuthorityLogoutFence(
  scope: object,
  owner: object,
  token: object,
  operationToken?: object,
): boolean {
  const state = pendingAuthoritativeAuthorityMutationState(scope);
  const fence = state.logoutFence;
  const operation = fence?.operation;
  if (!fence || fence.owner !== owner || fence.token !== token
    || (operationToken !== undefined && operation?.operationToken !== operationToken)
    || operation?.cleanupClaim !== null
    || state.writer !== null
    || state.inFlight !== 0
    || state.peer !== null) return false;
  state.logoutFence = null;
  state.epoch += 1;
  return true;
}

function pendingAuthoritativeAuthorityLogoutFenceToken(
  scope: object,
  owner: object,
): object | null {
  const fence = pendingAuthoritativeAuthorityMutationState(scope).logoutFence;
  return fence?.owner === owner ? fence.token : null;
}

function canonicalizeAuthorityValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeAuthorityValue);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalizeAuthorityValue(entry)]),
  );
}

async function pendingAuthoritativeAuthorityFingerprint(input: {
  principal: MobilePrincipalSnapshot;
  accountAccess: MobileAccountAccess;
  accountAccessRevision: string;
  authorizationRevision: string;
  facilities: MobileMeV2Response['facilities'];
  protocolSupport: MobileMeV2Response['protocolSupport'];
  killSwitches: ReturnTypeOfBootstrap['killSwitches'];
  deliveryReadiness: MobileMeV2Response['deliveryReadiness'];
  offlineLeasePolicy: MobileMeV2Response['offlineLeasePolicy'];
}): Promise<string> {
  // The receipt is compared across two independently parsed wire responses.
  // Canonicalize every object recursively so an equivalent response cannot
  // acquire a different owner merely because a server changed object-key
  // insertion order.  Arrays that represent sets are sorted explicitly.
  const canonicalAuthorityGraph = JSON.stringify(canonicalizeAuthorityValue({
    principal: {
      protocolVersion: input.principal.protocolVersion,
      schemaVersion: input.principal.schemaVersion,
      companyId: input.principal.companyId,
      principalId: input.principal.principalId,
      role: input.principal.role,
      assignedFacilityIds: [...input.principal.assignedFacilityIds].sort(),
      authzVersion: input.principal.authzVersion,
    },
    accountAccess: input.accountAccess,
    accountAccessRevision: input.accountAccessRevision,
    authorizationRevision: input.authorizationRevision,
    facilities: [...input.facilities]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(({ id, manifest }) => ({
        id,
        manifest: {
          protocolVersion: manifest.protocolVersion,
          schemaVersion: manifest.schemaVersion,
          companyId: manifest.companyId,
          facilityId: manifest.facilityId,
          sector: manifest.sector,
          capabilities: manifest.capabilities,
          terminology: manifest.terminology,
          authzVersion: manifest.authzVersion,
        },
      })),
    protocolSupport: {
      current: input.protocolSupport.current,
      minimum: input.protocolSupport.minimum,
      supported: [...input.protocolSupport.supported].sort((left, right) => left - right),
    },
    killSwitches: {
      mobileAccessDisabled: input.killSwitches.mobileAccessDisabled,
      offlineWritesDisabled: input.killSwitches.offlineWritesDisabled,
      pushRegistrationDisabled: input.killSwitches.pushRegistrationDisabled,
      pushDeliveryDisabled: input.killSwitches.pushDeliveryDisabled,
      fieldOperationsDisabled: input.killSwitches.fieldOperationsDisabled,
      realtimeDisabled: input.killSwitches.realtimeDisabled,
    },
    deliveryReadiness: input.deliveryReadiness,
    offlineLeasePolicy: input.offlineLeasePolicy,
  }));
  return Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    `neryth-mobile-authority-v1\u0000${canonicalAuthorityGraph}`,
    { encoding: Crypto.CryptoEncoding.HEX },
  );
}

async function pendingAuthoritativeAuthorityScopeFrom(input: {
  vaultSlot: string;
  principal: MobilePrincipalSnapshot;
  accountAccess: MobileAccountAccess;
  accountAccessRevision: string;
  authorizationRevision: string;
  facilities: MobileMeV2Response['facilities'];
  protocolSupport: MobileMeV2Response['protocolSupport'];
  killSwitches: ReturnTypeOfBootstrap['killSwitches'];
  deliveryReadiness: MobileMeV2Response['deliveryReadiness'];
  offlineLeasePolicy: MobileMeV2Response['offlineLeasePolicy'];
}): Promise<PendingAuthoritativeAuthorityScope> {
  return {
    vaultSlot: input.vaultSlot,
    companyId: input.principal.companyId,
    principalId: input.principal.principalId,
    authzVersion: input.principal.authzVersion,
    authorizationRevision: input.authorizationRevision,
    accountAccessRevision: input.accountAccessRevision,
    role: input.principal.role,
    assignedFacilityIds: Object.freeze([...input.principal.assignedFacilityIds].sort()),
    authorityFingerprint: await pendingAuthoritativeAuthorityFingerprint(input),
  };
}

function parsePendingAuthoritativeAuthorityMarker(
  encoded: string,
): PendingAuthoritativeAuthorityMarker {
  try {
    const parsed = JSON.parse(encoded) as Record<string, unknown>;
    const keys = Object.keys(parsed);
    const hasBoundedString = (key: string, maxLength: number): boolean => {
      const value = parsed[key];
      return typeof value === 'string' && value.length >= 1 && value.length <= maxLength;
    };
    const isUnscoped = parsed.version === 2 && parsed.kind === 'VERIFYING_UNSCOPED';
    const isScoped = parsed.version === 1
      || (parsed.version === 2 && parsed.kind === 'SCOPED_CANDIDATE');
    if (isUnscoped) {
      if (!hasBoundedString('nonce', 256)
        || !hasBoundedString('vaultSlot', 256)
        || keys.some((key) => !['version', 'kind', 'nonce', 'vaultSlot'].includes(key))) {
        throw new Error('invalid');
      }
      return Object.freeze({
        version: 2,
        kind: 'VERIFYING_UNSCOPED' as const,
        nonce: parsed.nonce as string,
        vaultSlot: parsed.vaultSlot as string,
      });
    }
    if (!isScoped
      || !hasBoundedString('nonce', 256)
      || !hasBoundedString('vaultSlot', 256)
      || (parsed.version === 1 && Object.prototype.hasOwnProperty.call(parsed, 'kind'))
      || (parsed.version === 2 && parsed.kind !== 'SCOPED_CANDIDATE')
      || typeof parsed.companyId !== 'string' || parsed.companyId.length < 1 || parsed.companyId.length > 256
      || typeof parsed.principalId !== 'string' || parsed.principalId.length < 1 || parsed.principalId.length > 256
      || !Number.isSafeInteger(parsed.authzVersion) || (parsed.authzVersion as number) < 0
      || typeof parsed.authorizationRevision !== 'string'
      || parsed.authorizationRevision.length < 1 || parsed.authorizationRevision.length > 512
      || typeof parsed.accountAccessRevision !== 'string'
      || !/^[a-f0-9]{64}$/.test(parsed.accountAccessRevision)
      || !['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER'].includes(parsed.role as string)
      || !Array.isArray(parsed.assignedFacilityIds)
      || parsed.assignedFacilityIds.length < 1
      || parsed.assignedFacilityIds.some((facilityId) => typeof facilityId !== 'string'
        || facilityId.length < 1 || facilityId.length > 256)
      || new Set(parsed.assignedFacilityIds as string[]).size !== parsed.assignedFacilityIds.length
      || typeof parsed.authorityFingerprint !== 'string'
      || !/^[a-f0-9]{64}$/.test(parsed.authorityFingerprint)
      || keys.some((key) => ![
        'version', 'kind', 'nonce', 'vaultSlot', 'companyId', 'principalId', 'authzVersion', 'authorizationRevision',
        'accountAccessRevision', 'role', 'assignedFacilityIds', 'authorityFingerprint',
      ].includes(key))) {
      throw new Error('invalid');
    }
    if (parsed.version === 1) {
      return Object.freeze({
        version: 1 as const,
        nonce: parsed.nonce as string,
        vaultSlot: parsed.vaultSlot as string,
        companyId: parsed.companyId as string,
        principalId: parsed.principalId as string,
        authzVersion: parsed.authzVersion as number,
        authorizationRevision: parsed.authorizationRevision as string,
        accountAccessRevision: parsed.accountAccessRevision as string,
        role: parsed.role as MobilePrincipalSnapshot['role'],
        assignedFacilityIds: Object.freeze([...(parsed.assignedFacilityIds as string[])]),
        authorityFingerprint: parsed.authorityFingerprint as string,
      });
    }
    return Object.freeze({
      version: 2 as const,
      kind: 'SCOPED_CANDIDATE' as const,
      nonce: parsed.nonce as string,
      vaultSlot: parsed.vaultSlot as string,
      companyId: parsed.companyId as string,
      principalId: parsed.principalId as string,
      authzVersion: parsed.authzVersion as number,
      authorizationRevision: parsed.authorizationRevision as string,
      accountAccessRevision: parsed.accountAccessRevision as string,
      role: parsed.role as MobilePrincipalSnapshot['role'],
      assignedFacilityIds: Object.freeze([...(parsed.assignedFacilityIds as string[])]),
      authorityFingerprint: parsed.authorityFingerprint as string,
    });
  } catch {
    throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_INVALID');
  }
}

function parseLogoutClosureMarker(encoded: string): DurableLogoutClosureMarker {
  try {
    const parsed = JSON.parse(encoded) as Record<string, unknown>;
    const boundedString = (key: string, maxLength: number): boolean => {
      const value = parsed[key];
      return typeof value === 'string' && value.length >= 1 && value.length <= maxLength;
    };
    if (parsed.version !== 1 || parsed.kind !== 'LOGOUT_CLOSURE'
      || !boundedString('vaultSlot', 256)
      || !OPAQUE_LOGOUT_CLOSURE_SLOT_PATTERN.test(parsed.vaultSlot as string)
      || !boundedString('companyId', 256)
      || !boundedString('principalId', 256)
      || !Number.isSafeInteger(parsed.completedStages)
      || (parsed.completedStages as number) < 0
      || (parsed.completedStages as number) > LOGOUT_CLOSURE_REQUIRED_STAGES
      || ((parsed.completedStages as number) & ~LOGOUT_CLOSURE_REQUIRED_STAGES) !== 0) {
      throw new Error('invalid');
    }
    // Accept the first candidate's six-field marker as a legacy bound record.
    // It was never released, but normalizing it here keeps a partially
    // upgraded process from losing a valid native nonce. New records use the
    // explicit PREPARED/BOUND pair below and reject unknown fields.
    const legacyKeys = ['version', 'kind', 'nonce', 'vaultSlot', 'companyId', 'principalId', 'completedStages'];
    const currentKeys = [
      'version', 'kind', 'closureId', 'nativeNonce', 'vaultSlot', 'companyId', 'principalId', 'completedStages',
    ];
    const keys = Object.keys(parsed);
    const isLegacy = keys.every((key) => legacyKeys.includes(key))
      && keys.length === legacyKeys.length
      && boundedString('nonce', 256);
    const isCurrent = keys.every((key) => currentKeys.includes(key))
      && keys.length === currentKeys.length
      && boundedString('closureId', 256)
      && (parsed.nativeNonce === null
        || (typeof parsed.nativeNonce === 'string' && parsed.nativeNonce.length >= 1
          && parsed.nativeNonce.length <= 256));
    if (!isLegacy && !isCurrent) throw new Error('invalid');
    return Object.freeze({
      version: 1,
      kind: 'LOGOUT_CLOSURE' as const,
      closureId: isLegacy ? parsed.nonce as string : parsed.closureId as string,
      nativeNonce: isLegacy ? parsed.nonce as string : parsed.nativeNonce as string | null,
      vaultSlot: parsed.vaultSlot as string,
      companyId: parsed.companyId as string,
      principalId: parsed.principalId as string,
      completedStages: parsed.completedStages as number,
    });
  } catch {
    throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_INVALID');
  }
}

function logoutClosureMarkerEquals(
  left: DurableLogoutClosureMarker | null | undefined,
  right: DurableLogoutClosureMarker | null | undefined,
): boolean {
  return Boolean(left && right
    && left.version === right.version
    && left.kind === right.kind
    && left.closureId === right.closureId
    && left.nativeNonce === right.nativeNonce
    && left.vaultSlot === right.vaultSlot
    && left.companyId === right.companyId
    && left.principalId === right.principalId
    && left.completedStages === right.completedStages);
}

function logoutIntentDescriptorMatchesReceipt(
  descriptor: LogoutIntentDescriptor,
  receipt: LogoutIntentReceipt,
): boolean {
  return receipt.purpose === descriptor.purpose
    && receipt.closureId === descriptor.closureId
    && receipt.vaultSlot === descriptor.vaultSlot
    && receipt.companyId === descriptor.companyId
    && receipt.principalId === descriptor.principalId;
}

function logoutClosureMarkerFromReceipt(
  receipt: LogoutIntentReceipt,
): DurableLogoutClosureMarker | null {
  if (receipt.purpose !== 'LOGOUT_CLOSURE'
    || !receipt.closureId
    || !receipt.vaultSlot
    || !receipt.companyId
    || !receipt.principalId) return null;
  return Object.freeze({
    version: 1 as const,
    kind: 'LOGOUT_CLOSURE' as const,
    closureId: receipt.closureId,
    nativeNonce: receipt.nonce,
    vaultSlot: receipt.vaultSlot,
    companyId: receipt.companyId,
    principalId: receipt.principalId,
    completedStages: 0,
  });
}

function logoutIntentDescriptorFromClosureMarker(
  marker: DurableLogoutClosureMarker,
): LogoutIntentDescriptor {
  return Object.freeze({
    purpose: 'LOGOUT_CLOSURE' as const,
    closureId: marker.closureId,
    vaultSlot: marker.vaultSlot,
    companyId: marker.companyId,
    principalId: marker.principalId,
  });
}

function pendingAuthoritativeAuthorityMarkerMatchesScope(
  marker: PendingAuthoritativeAuthorityMarker,
  scope: PendingAuthoritativeAuthorityScope,
): boolean {
  if (!isPendingAuthoritativeAuthorityScopedMarker(marker)) return false;
  return marker.companyId === scope.companyId
    && marker.vaultSlot === scope.vaultSlot
    && marker.principalId === scope.principalId
    && marker.authzVersion === scope.authzVersion
    && marker.authorizationRevision === scope.authorizationRevision
    && marker.accountAccessRevision === scope.accountAccessRevision
    && marker.role === scope.role
    && marker.assignedFacilityIds.length === scope.assignedFacilityIds.length
    && marker.assignedFacilityIds.every((facilityId, index) => facilityId === scope.assignedFacilityIds[index])
    && marker.authorityFingerprint === scope.authorityFingerprint;
}

async function pendingAuthoritativeAuthorityMarkerMatches(
  marker: PendingAuthoritativeAuthorityMarker,
  bootstrap: ReturnTypeOfBootstrap,
): Promise<boolean> {
  return pendingAuthoritativeAuthorityMarkerMatchesScope(marker, await pendingAuthoritativeAuthorityScopeFrom({
    vaultSlot: marker.vaultSlot,
    principal: bootstrap.principal,
    accountAccess: bootstrap.accountAccess,
    accountAccessRevision: bootstrap.accountAccessRevision,
    authorizationRevision: bootstrap.authorizationRevision,
    facilities: bootstrap.facilities,
    protocolSupport: bootstrap.protocolSupport,
    killSwitches: bootstrap.killSwitches,
    deliveryReadiness: bootstrap.deliveryReadiness,
    offlineLeasePolicy: bootstrap.offlineLeasePolicy,
  }));
}

function pendingAuthoritativeAuthorityMarkerEquals(
  left: PendingAuthoritativeAuthorityMarker,
  right: PendingAuthoritativeAuthorityMarker,
): boolean {
  if (isPendingAuthoritativeAuthorityUnscopedMarker(left)
    || isPendingAuthoritativeAuthorityUnscopedMarker(right)) {
    return isPendingAuthoritativeAuthorityUnscopedMarker(left)
      && isPendingAuthoritativeAuthorityUnscopedMarker(right)
      && left.nonce === right.nonce
      && left.vaultSlot === right.vaultSlot;
  }
  return left.nonce === right.nonce
    && pendingAuthoritativeAuthorityMarkerMatchesScope(left, right);
}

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

type AuthorizationDurableBarrierOutcome = Readonly<{
  offlineDenyConfirmed: boolean;
  bootstrapQuarantineConfirmed: boolean;
}>;

type TrackedDeletionClosureArm = Readonly<{
  observed: Promise<DurableDeletionClosureMarker>;
  flight: Promise<void>;
  isSettled: () => boolean;
  markStale: () => void;
}>;

type LogoutIntentReadOutcome =
  | Readonly<{ status: 'READ'; receipt: LogoutIntentReceipt | null }>
  | Readonly<{ status: 'FAILED' }>;

type AuthoritativeSessionLoadResult = Readonly<{
  scopeContracted: boolean;
  authorityFenced: boolean;
  generation: number;
  securityFacilityId: string | null;
  pendingAuthorityMarker: PendingAuthoritativeAuthorityOwner | null;
}>;

type PendingAuthoritativeAuthorityStartContext = Readonly<{
  owner: PendingAuthoritativeAuthorityOwner;
  startOwner: object;
}>;

type AuthoritativeTransitionOutcome = Readonly<{
  committed: boolean;
  recoveryRequired: boolean;
  /**
   * The exact successful pending-authority mutation performed by the
   * transition. Callers may advance their lifecycle snapshot only with this
   * receipt; failed transitions deliberately carry no receipt.
   */
  pendingAuthorityMutationReceipt?: PendingAuthoritativeAuthorityMutationReceipt | null;
}>;

type AuthoritativeTransitionOwner = {
  readonly oldVault: PrincipalVaultSession;
  readonly oldScope: Readonly<{ companyId: string; principalId: string }>;
  candidateBootstrap: ReturnTypeOfBootstrap | null;
  generation: number;
  readonly session: MemoryAccessSession | null;
  readonly queryScopeCleaner: () => Promise<void> | void;
  readonly attempt: MobileOnlineAttempt | null;
  readonly authorityRefreshEpoch: number | null;
  pendingAuthorityMarker: PendingAuthoritativeAuthorityOwner | null;
  readonly completion: Promise<AuthoritativeTransitionOutcome>;
  readonly resolveCompletion: (outcome: AuthoritativeTransitionOutcome) => void;
  transitionFlight: Promise<AuthoritativeTransitionOutcome> | null;
  lockRequested: boolean;
  closeRequested: boolean;
  completed: boolean;
  closeFlight: Promise<void> | null;
};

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

function assertTerminalReceiptDrain(
  settled: readonly PromiseSettledResult<void>[] | undefined,
): void {
  const failure = settled?.find((result): result is PromiseRejectedResult =>
    result.status === 'rejected' && isTerminalWorkReceiptFailure(result.reason));
  if (failure) throw failure.reason;
}

function safeAuthorizationErrorCode(error: unknown, fallback: string): string {
  const candidate = errorCode(error);
  return /^MOBILE_[A-Z0-9_]{1,127}$/.test(candidate) ? candidate : fallback;
}

function isPendingAuthorityOwnerConflict(error: unknown): boolean {
  return errorCode(error) === 'MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT';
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
    'MOBILE_AUTHORITY_SINKS_INCOMPLETE',
    'MOBILE_AUTHORITY_EVIDENCE_PENDING',
    'MOBILE_AUTHORIZATION_REJECTED',
    'MOBILE_AUTHORIZATION_SCOPE_MISMATCH',
    'MOBILE_ACCESS_DISABLED',
    'ASSIGNED_WORK_PROJECTION_UNAVAILABLE',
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

function isPendingEvidenceStaleError(error: unknown): boolean {
  return [
    'MOBILE_PENDING_AUTHORITY_SINK_STALE',
    'MOBILE_RUNTIME_GENERATION_STALE',
    'WORK_EXECUTION_AUTHORIZATION_STALE',
    'OFFLINE_AUTHORIZATION_STALE',
  ].includes(errorCode(error));
}

function pendingEvidenceOperationTypes(draft: WorkExecutionDraft): readonly string[] {
  const operationTypes = new Set<string>();
  if (draft.correctionForOpId !== null) {
    operationTypes.add('WORK_ORDER_COMPLETION_SUBMIT');
  } else {
    operationTypes.add('WORK_ORDER_START');
    if (draft.checklist.length > 0) operationTypes.add('CHECKLIST_ITEM_CAS');
    if (draft.meter !== null) operationTypes.add('MEASUREMENT_APPEND');
    if (draft.captureTimeEntry && draft.elapsedSeconds > 0) operationTypes.add('TIME_ENTRY_APPEND');
    if (draft.comment.trim().length > 0) operationTypes.add('COMMENT_APPEND');
    if (draft.inventoryConsumptions.length > 0) operationTypes.add('INVENTORY_CONSUMPTION_APPEND');
    if (workDraftEvidenceItems(draft).length > 0) operationTypes.add('EVIDENCE_DESCRIPTOR_APPEND');
    operationTypes.add('WORK_ORDER_COMPLETION_SUBMIT');
  }
  return Object.freeze([...operationTypes]);
}

function isExplicitAuthorizationRejection(error: unknown): error is MobileApiError {
  return error instanceof MobileApiError && (error.status === 401 || error.status === 403);
}

function isMobileAccessDisabledRejection(error: unknown): error is MobileApiError {
  return error instanceof MobileApiError
    && error.status === 403
    && error.code === 'MOBILE_ACCESS_DISABLED';
}

function isExplicitDeviceRevocation(error: unknown): error is MobileApiError {
  return error instanceof MobileApiError && error.code === 'MOBILE_DEVICE_REVOKED';
}

function isOrdinaryTransportOutage(error: unknown): boolean {
  return error instanceof MobileTransportError || errorCode(error) === 'MOBILE_TRANSPORT_UNAVAILABLE';
}

function isPreResponseAuthorityTransportFailure(error: unknown): boolean {
  return isRetryablePreDispatchTransportError(error);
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

type AuthoritativePrincipalScope = Readonly<Pick<MobilePrincipalSnapshot,
  'companyId' | 'principalId' | 'authzVersion' | 'role' | 'assignedFacilityIds'>>;

type AuthoritativeScopeComparison = Readonly<{
  identityChanged: boolean;
  authorizationVersionChanged: boolean;
  authorizationRevisionChanged: boolean;
  roleChanged: boolean;
  assignedFacilitySetContracted: boolean;
  selectedFacilityLost: boolean;
  accountAccessChanged: boolean;
  accountAccessRevisionChanged: boolean;
  accountAccessModeChanged: boolean;
  mobileAccessDisabled: boolean;
  fieldOperationsDisabled: boolean;
  offlineWritesDisabled: boolean;
  requiresContraction: boolean;
  requiresFence: boolean;
}>;

function compareAuthoritativePrincipalScope(input: {
  previous: AuthoritativePrincipalScope | null;
  next: AuthoritativePrincipalScope;
  previousAuthorizationRevision: string | null;
  nextAuthorizationRevision: string;
  previousAccountAccess: MobileAccountAccess | null;
  nextAccountAccess: MobileAccountAccess;
  previousAccountAccessRevision: string | null;
  nextAccountAccessRevision: string;
  previousKillSwitches: ReturnTypeOfBootstrap['killSwitches'] | null;
  nextKillSwitches: ReturnTypeOfBootstrap['killSwitches'];
  selectedFacilityId: string | null;
  nextFacilityIds: readonly string[];
}): AuthoritativeScopeComparison {
  const previousAssigned = new Set(input.previous?.assignedFacilityIds ?? []);
  const nextAssigned = new Set(input.next.assignedFacilityIds);
  const identityChanged = input.previous !== null
    && (input.previous.companyId !== input.next.companyId
      || input.previous.principalId !== input.next.principalId);
  const authorizationVersionChanged = input.previous !== null
    && input.previous.authzVersion !== input.next.authzVersion;
  const authorizationRevisionChanged = input.previousAuthorizationRevision !== null
    && input.previousAuthorizationRevision !== input.nextAuthorizationRevision;
  const roleChanged = input.previous !== null && input.previous.role !== input.next.role;
  const assignedFacilitySetContracted = input.previous !== null
    && [...previousAssigned].some((facilityId) => !nextAssigned.has(facilityId));
  const nextFacilityCatalog = new Set(input.nextFacilityIds);
  const selectedFacilityLost = input.selectedFacilityId !== null
    && (!nextAssigned.has(input.selectedFacilityId)
      || !nextFacilityCatalog.has(input.selectedFacilityId));
  const accountAccessChanged = input.previousAccountAccess !== null
    && !sameAccountAccess(input.previousAccountAccess, input.nextAccountAccess);
  const accountAccessRevisionChanged = input.previousAccountAccessRevision !== null
    && input.previousAccountAccessRevision !== input.nextAccountAccessRevision;
  const accountAccessModeChanged = input.previousAccountAccess?.mode !== undefined
    && input.previousAccountAccess.mode !== input.nextAccountAccess.mode;
  const mobileAccessDisabled = input.previousKillSwitches !== null
    && !input.previousKillSwitches.mobileAccessDisabled
    && input.nextKillSwitches.mobileAccessDisabled;
  const fieldOperationsDisabled = input.previousKillSwitches !== null
    && !input.previousKillSwitches.fieldOperationsDisabled
    && input.nextKillSwitches.fieldOperationsDisabled;
  const offlineWritesDisabled = input.previousKillSwitches !== null
    && !input.previousKillSwitches.offlineWritesDisabled
    && input.nextKillSwitches.offlineWritesDisabled;
  const requiresContraction = identityChanged
    || authorizationVersionChanged
    || authorizationRevisionChanged
    || roleChanged
    || assignedFacilitySetContracted
    || selectedFacilityLost
    || mobileAccessDisabled
    || fieldOperationsDisabled;
  return Object.freeze({
    identityChanged,
    authorizationVersionChanged,
    authorizationRevisionChanged,
    roleChanged,
    assignedFacilitySetContracted,
    selectedFacilityLost,
    accountAccessChanged,
    accountAccessRevisionChanged,
    accountAccessModeChanged,
    mobileAccessDisabled,
    fieldOperationsDisabled,
    offlineWritesDisabled,
    requiresContraction,
    requiresFence: requiresContraction
      || accountAccessChanged
      || accountAccessRevisionChanged
      || accountAccessModeChanged
      || offlineWritesDisabled,
  });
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

/**
 * The shared helper protects the principal identity, but the runtime also
 * needs the complete authority graph before it can install a candidate over
 * a fenced vault.  Issuance timestamps are response freshness metadata: the
 * API creates a new timestamp for each request, so compare them within each
 * response (every manifest must be issued with its principal) rather than
 * treating two sequential requests as different authorization scopes.
 */
async function assertAuthoritativeMeBootstrapCoherent(
  me: MobileMeV2Response,
  bootstrap: ReturnTypeOfBootstrap,
): Promise<void> {
  assertMeBootstrapCoherent(me, bootstrap);
  const meIssuedAt = me.principal.issuedAt;
  const bootstrapIssuedAt = bootstrap.principal.issuedAt;
  if (me.facilities.some(({ manifest }) => manifest.issuedAt !== meIssuedAt)
    || bootstrap.facilities.some(({ manifest }) => manifest.issuedAt !== bootstrapIssuedAt)
    || me.authorizationRevision !== bootstrap.authorizationRevision
    || me.accountAccessRevision !== bootstrap.accountAccessRevision
    || await pendingAuthoritativeAuthorityFingerprint({
      principal: me.principal,
      accountAccess: me.accountAccess,
      accountAccessRevision: me.accountAccessRevision,
      authorizationRevision: me.authorizationRevision,
      facilities: me.facilities,
      protocolSupport: me.protocolSupport,
      killSwitches: me.killSwitches,
      deliveryReadiness: me.deliveryReadiness,
      offlineLeasePolicy: me.offlineLeasePolicy,
    }) !== await pendingAuthoritativeAuthorityFingerprint({
      principal: bootstrap.principal,
      accountAccess: bootstrap.accountAccess,
      accountAccessRevision: bootstrap.accountAccessRevision,
      authorizationRevision: bootstrap.authorizationRevision,
      facilities: bootstrap.facilities,
      protocolSupport: bootstrap.protocolSupport,
      killSwitches: bootstrap.killSwitches,
      deliveryReadiness: bootstrap.deliveryReadiness,
      offlineLeasePolicy: bootstrap.offlineLeasePolicy,
    })) {
    throw new Error('MOBILE_BOOTSTRAP_AUTHORIZATION_MISMATCH');
  }
}

export class ProductionMobileRuntime {
  private snapshot: MobileRuntimeSnapshot = INITIAL_SNAPSHOT;
  private readonly listeners = new Set<() => void>();
  private readonly secrets: SecureSecretStore;
  private readonly credentialSecretStore: SecureSecretStore;
  private readonly credentialStoreProcessScope: object;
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
  /**
   * Sign-in owns shared vault, biometric, locator, and session-transition state.
   * Reserve that ownership synchronously, before the first await, so a second
   * public call cannot stale the first attempt by incrementing signInAttempt.
   */
  private signInInProgress = false;
  /**
   * A password SESSION can be accepted by the server while its sign-in
   * continuation is fenced locally. Keep the exact response alive until the
   * logout intent can compensate that newly-created device session.
   */
  private pendingSessionLogin: PendingSessionLogin | null = null;
  private pendingSigningEnrollmentIdentity: PendingSigningEnrollmentIdentity | null = null;
  private api: MobileApiClient | null = null;
  private vault: PrincipalVaultSession | null = null;
  private bootstrap: ReturnTypeOfBootstrap | null = null;
  private signer: DeviceSigningKey | null = null;
  private authorization: MobileOfflineAuthorizationContext | null = null;
  private syncEngine: MobileSyncEngine | null = null;
  private onlineAttemptSerial = 0;
  /** Invalidates an online continuation whenever connectivity toggles. */
  private onlineConnectivityEpoch = 0;
  /** Coalesced reconnect intent consumed only after the cancelled flight settles. */
  private onlineReplacementRequested = false;
  /**
   * Identity for the online pipeline currently allowed to publish progress.
   * Snapshot fields contain only the opaque attempt id and stage; scope data
   * remains private and is still enforced by the existing runtime guards.
   */
  private onlineAttempt: MobileOnlineAttempt | null = null;
  private onlineFlight: Promise<void> | null = null;
  private onlineLifecycleGeneration: number | null = null;
  private syncProgressFlight: Promise<number | null> | null = null;
  private syncProgressTimer: ReturnType<typeof setTimeout> | null = null;
  private syncProgressGeneration = 0;
  private syncProgressFailures = 0;
  private syncProgressRearmOwner: Readonly<{
    generation: number;
    vault: PrincipalVaultSession;
    engine: MobileSyncEngine;
  }> | null = null;
  private logoutFenced = false;
  private logoutFlight: Promise<void> | null = null;
  private logoutRecoveryFlight: Promise<void> | null = null;
  /**
   * The authority objects captured before a peer takeover fences this runtime.
   * A peer fence must synchronously detach the live fields, but logout still
   * needs the exact objects to perform their already-owned durable closure.
   */
  private logoutFencedAuthority: Readonly<{
    api: MobileApiClient | null;
    session: MemoryAccessSession | null;
    /** Exact access credential captured before the synchronous peer fence. */
    accessToken: string | null;
    vault: PrincipalVaultSession | null;
    bootstrap: ReturnTypeOfBootstrap | null;
    signer: DeviceSigningKey | null;
    queryScopeCleaner: () => Promise<void> | void;
  }> | null = null;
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
  /** `undefined` means uncaptured; `null` is an exact confirmed absence. */
  private logoutPendingAuthorityMarker: string | null | undefined;
  private logoutPendingAuthorityMarkerRemovalAttempted = false;
  private logoutIntentReceipt: LogoutIntentReceipt | null = null;
  private logoutIntentGeneration: number | null = null;
  /**
   * A failed native begin is terminal for the current poisoned generation.
   * Keep that outcome latched so cold-start/recovery re-entry cannot invoke a
   * second native begin for the same logout transition.
   */
  private logoutIntentFailureGeneration: number | null = null;
  private logoutIntentAttempt: Promise<boolean> | null = null;
  private logoutIntentReadAttempt: Promise<LogoutIntentReadOutcome> | null = null;
  private logoutIntentClearAttempt: Readonly<{
    generation: number;
    nonce: string;
    flight: Promise<boolean>;
  }> | null = null;
  /** Native receipt descriptor captured before its synchronous begin call. */
  private logoutClosureDescriptor: LogoutIntentDescriptor | null = null;
  private logoutIntentClearedState: Readonly<{
    generation: number;
    nonce: string;
  }> | null = null;
  private offlineDenyLatched = false;
  private refreshTerminalLatched = false;
  /**
   * Synchronous latch for a security rejection whose durable barriers are
   * still settling.  Unlike the snapshot phase, this closes authority races
   * in the same turn in which the exact response owner is confirmed.
   */
  private terminalSecurityTransitionInProgress = false;
  private authoritativeTransitionOwner: AuthoritativeTransitionOwner | null = null;
  private terminalRefreshFlight: Promise<void> | null = null;
  private terminalRefreshOriginFlight: Promise<unknown> | null = null;
  private terminalRefreshConcurrentOnlineFlight: Promise<void> | null = null;
  private startFlight: Promise<void> | null = null;
  /**
   * Invalidates stale cold-start continuations when the app backgrounds.
   * This is intentionally separate from runtimeGeneration: backgrounding must
   * not tear down an already-authorized runtime or regress its authority
   * snapshot, while an already-dispatched credential rotation is allowed to
   * settle atomically before later API/vault work is resumed in foreground.
   */
  private startupLifecycleGeneration = 0;
  private startupSession: MemoryAccessSession | null = null;
  private startupSessionLifecycleGeneration: number | null = null;
  private readonly foregroundWaiters = new Set<() => void>();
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
  private pendingAuthoritativeAuthorityOwner: PendingAuthoritativeAuthorityOwner | null = null;
  private readonly pendingAuthoritativeAuthorityProcessOwner = Object.freeze({});
  /**
   * The process-owner claim that this runtime has already synchronously
   * fenced.  A mutation takeover may encounter both a peer callback and the
   * process-owner callback; retaining the opaque token makes that double
   * callback idempotent without weakening the exact-owner check.
   */
  private pendingAuthoritativeAuthorityProcessOwnerFenceClaim: object | null = null;
  private pendingAuthoritativeAuthorityMutationPeerRegistered = false;
  private pendingAuthoritativeAuthorityMutationPeerToken: object | null = null;
  private pendingAuthoritativeAuthorityMutationPeerFence: (() => boolean) | null = null;
  private pendingAuthoritativeAuthorityStartOwner: object | null = null;
  /**
   * Logout owns one process-scope mutation from its synchronous fence until
   * the final durable closure has completed.  Keeping the ticket on the
   * runtime prevents a retry from opening a second clear/remove window.
  */
  private logoutPendingAuthorityMutation: PendingAuthoritativeAuthorityMutationTicket | null = null;
  private logoutPendingAuthorityMutationConflict = false;
  private logoutPendingAuthorityFenceToken: object | null = null;
  /** Shared identity for the exact process-scope logout operation. */
  private logoutOperation: PendingAuthoritativeAuthorityLogoutOperation | null = null;
  /** Exact foreign process-owner claim fenced by this logout transition. */
  private logoutCapturedPendingAuthorityProcessOwner: PendingAuthoritativeAuthorityProcessOwner | null = null;
  private logoutCapturedPendingAuthorityProcessOwnerFenced = false;
  /** Exact runtime generation captured by the process-scope logout poison. */
  private logoutProcessFenceGeneration: number | null = null;
  /** A same-runtime exact remove that committed before a native readback throw. */
  private pendingAuthoritativeAuthorityMarkerRemovalAttempted = false;
  private pendingAuthoritativeAuthorityMarkerRemovalEncoded: string | null = null;
  /** Exact vault-scoped local preservation receipt bound to the native logout nonce. */
  private logoutClosureMarker: DurableLogoutClosureMarker | null = null;
  private logoutClosureMarkerRequired = false;
  private pendingVaultLock: PrincipalVaultSession | null = null;
  private pendingDeletionRecoveryFlight: Promise<void> | null = null;
  private pendingQueryScopeCleanup: (() => Promise<void> | void) | null = null;
  private foreground = true;
  private readonly deviceLeaseManager: DeviceLeaseManager;
  private uploadFlights = new Map<string, AuthoritativeSinkFlight>();
  private receiptFlights = new Map<string, AuthoritativeSinkFlight>();
  private readonly evidenceCaptureFlights = new Set<Promise<unknown>>();
  private evidenceRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pendingEvidenceInlineWaitCancellers = new Set<() => void>();
  private readonly pendingEvidenceAuthorityRetryAt = new Map<string, Readonly<{
    retryAt: number; capability: AuthoritativeOnlineSinkCapability;
  }>>();
  private loginInstallationId: string | null = null;
  private loginDeviceId: string | null = null;
  private queryScopeCleaner: () => Promise<void> | void = () => undefined;
  private unlockFlight: {
    generation: number;
    scopeKey: string;
    promise: Promise<PrincipalVaultSession>;
  } | null = null;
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
    this.credentialStoreProcessScope = dependencies.credentialStoreProcessScope
      ?? this.credentialSecretStore as object;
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

  recordEvidenceDiagnostic(event: EvidenceDiagnostic): void {
    try { this.dependencies.evidenceDiagnostic?.(event); } catch { /* Optional diagnostics never affect work. */ }
  }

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
    isCurrent?: () => boolean;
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
    if (input.isCurrent && !input.isCurrent()) {
      throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
    }
    this.publish({ biometricState: state });
    if (state === 'INVALIDATED' && !fallbackAllowed) throw new Error('BIOMETRIC_KEY_INVALIDATED');
    if (state === 'ENABLED' && !fallbackAllowed && !input.prompt) {
      throw new Error('BIOMETRIC_PROMPT_REQUIRED');
    }
  }

  private async refreshBiometricState(isCurrent?: () => boolean): Promise<void> {
    if (!this.biometricVault) return;
    const state = await this.biometricVault.currentState();
    if (isCurrent && !isCurrent()) return;
    this.publish({ biometricState: state });
  }

  private publish(
    patch: Partial<MobileRuntimeSnapshot>,
    options: { allowLoadedTerminalWorkReceipt?: boolean } = {},
  ): void {
    let normalized: Partial<MobileRuntimeSnapshot> = { ...patch };
    if (Object.prototype.hasOwnProperty.call(patch, 'draft')) {
      if (patch.draft === null) {
        normalized = { ...normalized, draftOrigin: 'NONE' };
      } else if (patch.draft && patch.draftOrigin === undefined) {
        this.markDraftCurrent(patch.draft);
        normalized = { ...normalized, draftOrigin: 'CURRENT' };
      }
    }

    // Receipt state is a projection of an immutable, exact-scope binding. It
    // must be sanitized against the *merged* snapshot, after all patch
    // normalization. This prevents a later draft branch or a partial
    // transition patch from reintroducing a receipt that was just cleared.
    const next = { ...this.snapshot, ...normalized };
    const receipt = next.terminalWorkReceipt;
    const bootstrap = this.bootstrap;
    const principal = next.principal;
    const activeFacility = next.activeFacility;
    const receiptScopeIsCurrent = receipt !== null
      && bootstrap !== null
      && principal !== null
      && activeFacility !== null
      && principal.companyId === bootstrap.principal.companyId
      && principal.principalId === bootstrap.principal.principalId
      && principal.authzVersion === bootstrap.principal.authzVersion
      && receipt.companyId === principal.companyId
      && receipt.principalId === principal.principalId
      && receipt.authzVersion === principal.authzVersion
      && receipt.facilityId === activeFacility.id
      && receipt.authorizationRevision === bootstrap.authorizationRevision;
    const receiptPatchIsExplicit = Object.prototype.hasOwnProperty.call(patch, 'terminalWorkReceipt');
    const receiptPresentationIsSafe = receipt === null || (
      receiptScopeIsCurrent
      && (next.phase === 'READY' || next.phase === 'OFFLINE_READY')
      && next.errorCode === null
      && next.writeAuthority === 'FULL'
      && (!receiptPatchIsExplicit || options.allowLoadedTerminalWorkReceipt === true)
    );
    normalized = {
      ...normalized,
      terminalWorkReceipt: receiptPresentationIsSafe ? receipt : null,
    };
    this.snapshot = { ...this.snapshot, ...normalized };
    for (const listener of this.listeners) listener();
  }

  /**
   * Starts an online attempt without notifying listeners yet. The caller
   * installs `onlineFlight` before publishing this initial state so a
   * listener cannot synchronously start a competing attempt while the
   * pipeline is reaching its first await.
   */
  private beginOnlineAttempt(): MobileOnlineAttempt {
    this.onlineAttemptSerial = this.onlineAttemptSerial >= Number.MAX_SAFE_INTEGER
      ? 1
      : this.onlineAttemptSerial + 1;
    const attempt: MobileOnlineAttempt = {
      id: `online-${this.onlineAttemptSerial}`,
      connectivityEpoch: this.onlineConnectivityEpoch,
      stage: 'AUTHORITATIVE_SESSION',
    };
    this.onlineAttempt = attempt;
    this.snapshot = {
      ...this.snapshot,
      onlineSyncState: 'RUNNING',
      onlineStage: attempt.stage,
      onlineAttemptId: attempt.id,
      assignedProjectionState: this.snapshot.activeFacility ? 'LOADING' : 'UNAVAILABLE',
      errorCode: null,
      terminalWorkReceipt: null,
    };
    return attempt;
  }

  private ownsOnlineAttemptIdentity(attempt: MobileOnlineAttempt): boolean {
    return this.onlineAttempt === attempt
      && this.snapshot.onlineAttemptId === attempt.id
      && !this.logoutFenced
      && !this.refreshTerminalLatched;
  }

  private ownsOnlineAttempt(attempt: MobileOnlineAttempt): boolean {
    return this.ownsOnlineAttemptIdentity(attempt)
      && attempt.connectivityEpoch === this.onlineConnectivityEpoch
      && this.snapshot.onlineSyncState === 'RUNNING';
  }

  /**
   * Security responses keep their own authority boundary.  Connectivity and
   * RUNNING state are intentionally excluded: a server denial received after
   * a disconnect still has to fence the exact attempt that issued it, while a
   * replacement attempt, identity, vault, or session must be protected from
   * an older response.
   */
  private ownsOnlineSecurityResponse(input: {
    attempt: MobileOnlineAttempt;
    generation: number;
    vault: PrincipalVaultSession;
    session: MemoryAccessSession;
    facilityId: string | null;
  }): boolean {
    return this.ownsOnlineAttemptIdentity(input.attempt)
      && input.generation === this.runtimeGeneration
      && input.vault === this.vault
      && input.session === this.session
      && (this.snapshot.activeFacility?.id ?? null) === input.facilityId;
  }

  /** Publishes only progress for the still-authoritative attempt. */
  private markOnlineStage(
    attempt: MobileOnlineAttempt,
    stage: MobileOnlineSyncStage,
  ): boolean {
    if (!this.ownsOnlineAttempt(attempt)) return false;
    const changed = attempt.stage !== stage
      || this.snapshot.onlineStage !== stage
      || this.snapshot.assignedProjectionState
        !== (this.snapshot.activeFacility ? 'LOADING' : 'UNAVAILABLE');
    attempt.stage = stage;
    if (changed) {
      this.publish({
        onlineSyncState: 'RUNNING',
        onlineStage: stage,
        onlineAttemptId: attempt.id,
        assignedProjectionState: this.snapshot.activeFacility ? 'LOADING' : 'UNAVAILABLE',
      });
    }
    return true;
  }

  /**
   * Reports a guard return only when this attempt still owns the snapshot.
   * A newer attempt (or terminal fence) therefore cannot be overwritten by a
   * late continuation from this attempt.
   */
  private cancelOnlineAttemptIfCurrent(attempt: MobileOnlineAttempt): boolean {
    if (!this.ownsOnlineAttempt(attempt)) return false;
    this.publish({
      onlineSyncState: 'CANCELLED_STALE',
      onlineStage: attempt.stage,
      onlineAttemptId: attempt.id,
      assignedProjectionState: this.activeFacilityRetainedProjectionState(),
    });
    return true;
  }

  private failOnlineAttempt(
    attempt: MobileOnlineAttempt,
    failure: unknown,
    patch: Partial<Pick<MobileRuntimeSnapshot,
      'phase' | 'online' | 'writeAuthority' | 'leaseState' | 'assignedProjectionState'>> = {},
    allowCancelledStale = false,
  ): boolean {
    const ownsAttempt = allowCancelledStale
      ? this.ownsOnlineAttemptIdentity(attempt)
        && (this.snapshot.onlineSyncState === 'RUNNING'
          || this.snapshot.onlineSyncState === 'CANCELLED_STALE')
      : this.ownsOnlineAttempt(attempt);
    if (!ownsAttempt) return false;
    this.publish({
      ...patch,
      onlineSyncState: 'FAILED',
      onlineStage: attempt.stage,
      onlineAttemptId: attempt.id,
      assignedProjectionState: patch.assignedProjectionState
        ?? this.activeFacilityRetainedProjectionState(),
      errorCode: errorCode(failure),
    });
    return true;
  }

  private completeOnlineAttempt(
    attempt: MobileOnlineAttempt,
    completedAt: string,
    activeFacilityPullCompleted: boolean,
    sinkResult?: AuthoritativeOnlineSinkResult | null,
  ): boolean {
    if (!this.ownsOnlineAttempt(attempt)) return false;
    attempt.stage = 'COMPLETE';
    const projectionState = sinkResult?.projectionState
      ?? this.onlineCompletionProjectionState(activeFacilityPullCompleted);
    const hydrated = sinkResult?.hydrated;
    const projectionIsCurrent = projectionState === 'CURRENT';
    const fullAuthority = this.bootstrap?.accountAccess.mode === 'FULL';
    this.publish({
      ...(hydrated ?? {}),
      phase: projectionIsCurrent ? 'READY' : 'ASSIGNED_WORK_UNAVAILABLE',
      onlineSyncState: 'COMPLETE',
      onlineStage: 'COMPLETE',
      onlineAttemptId: attempt.id,
      assignedProjectionState: projectionState,
      ...(projectionIsCurrent
        ? { lastSuccessfulSync: completedAt, errorCode: null }
        : { errorCode: 'ASSIGNED_WORK_PROJECTION_UNAVAILABLE' }),
      ...(fullAuthority
        ? {
          writeAuthority: 'FULL' as const,
          leaseState: 'VALID' as const,
          leaseExpiresAt: this.authorization?.lease.expiresAt ?? null,
        }
        : {}),
    }, { allowLoadedTerminalWorkReceipt: hydrated?.terminalWorkReceipt !== undefined });
    return true;
  }

  private onlineCompletionProjectionState(
    activeFacilityPullCompleted: boolean,
  ): MobileAssignedProjectionState {
    return this.snapshot.activeFacility
      && activeFacilityPullCompleted
      && this.snapshot.phase !== 'ASSIGNED_WORK_UNAVAILABLE'
      && this.snapshot.errorCode !== 'ASSIGNED_WORK_PROJECTION_UNAVAILABLE'
      ? 'CURRENT'
      : this.activeFacilityRetainedProjectionState();
  }

  /**
   * Classifies only rows retained for the exact active facility.  A terminal
   * online guard cannot claim stale work merely because some other facility
   * is selected or because an active facility exists without cached rows.
   */
  private activeFacilityRetainedProjectionState(
    workItems: readonly CachedAssignedWork[] = this.snapshot.workItems,
    cachedWork: CachedAssignedWork | null = this.snapshot.cachedWork,
  ): MobileAssignedProjectionState {
    const activeFacilityId = this.snapshot.activeFacility?.id;
    if (activeFacilityId === undefined) return 'UNAVAILABLE';
    const hasRetainedProjection = cachedWork?.facilityId === activeFacilityId
      || workItems.some((item) => item.facilityId === activeFacilityId);
    return hasRetainedProjection ? 'STALE' : 'UNAVAILABLE';
  }

  /**
   * Finishes an online attempt that cannot claim authoritative completion.
   * Retained work for the active facility stays visibly stale; without an
   * active facility-scoped view the projection is unavailable. No cached data
   * is mutated or relabeled by this terminal transition.
   */
  private blockOnlineAttempt(attempt: MobileOnlineAttempt): boolean {
    if (!this.ownsOnlineAttempt(attempt)) return false;
    this.publish({
      onlineSyncState: 'BLOCKED',
      onlineStage: attempt.stage,
      onlineAttemptId: attempt.id,
      assignedProjectionState: this.activeFacilityRetainedProjectionState(),
    });
    return true;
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

  private requestSessionRefresh(
    refreshToken: string,
    lifecycleGuard?: () => boolean,
  ): Promise<unknown> {
    return (async () => {
      if (this.logoutFenced) throw new Error('MOBILE_LOGOUT_RECOVERY_REQUIRED');
      if (this.refreshTerminalLatched) throw new Error('REAUTHENTICATION_REQUIRED');
      if (lifecycleGuard && !lifecycleGuard()) {
        await this.waitForForegroundOrInvalidation();
        if (this.logoutFenced) throw new Error('MOBILE_LOGOUT_RECOVERY_REQUIRED');
        if (this.refreshTerminalLatched) throw new Error('REAUTHENTICATION_REQUIRED');
        if (!lifecycleGuard()) {
          // The request reached the refresh callback after its owning online
          // or startup lifecycle had been fenced. Report a retryable
          // pre-dispatch outcome so MemoryAccessSession keeps its authority
          // instead of interpreting a stale callback as token compromise.
          throw createRetryablePreDispatchAuthTransportError();
        }
      }
      if (!this.dependencies.authGateway) throw new Error('MOBILE_API_ORIGIN_REQUIRED');
      // This callback is the last common boundary before the public refresh
      // gateway.  If an encrypted graph or an existing pending owner exists,
      // require the same V2 write-ahead receipt used by cold start/online
      // reconciliation.  A registered peer is detached synchronously before
      // the marker helper reaches its first SecureStore await.
      if (this.vault !== null || this.pendingAuthoritativeAuthorityOwner !== null) {
        if (this.pendingAuthoritativeAuthorityMutationPeerRegistered) {
          this.unregisterPendingAuthoritativeAuthorityMutationPeer();
          this.fenceWriteRuntime(false);
        }
        await this.ensurePendingAuthorityBeforeNetwork(
          this.vault,
          Object.freeze({}),
        );
      }
      return this.dependencies.authGateway.refresh(refreshToken);
    })();
  }

  private isSessionRefreshLifecycleCurrent(): boolean {
    if (!this.foreground || this.logoutFenced || this.refreshTerminalLatched) return false;
    if (this.onlineLifecycleGeneration !== null) {
      return this.onlineLifecycleGeneration === this.startupLifecycleGeneration;
    }
    if (this.startupSessionLifecycleGeneration !== null) {
      return this.startupSessionLifecycleGeneration === this.startupLifecycleGeneration;
    }
    return true;
  }

  private waitForForegroundOrInvalidation(): Promise<void> {
    if (this.foreground || this.logoutFenced || this.refreshTerminalLatched) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.foregroundWaiters.add(resolve);
    });
  }

  private releaseForegroundWaiters(): void {
    if (this.foregroundWaiters.size === 0) return;
    const waiters = [...this.foregroundWaiters];
    this.foregroundWaiters.clear();
    for (const resolve of waiters) resolve();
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
    this.terminalSecurityTransitionInProgress = true;
    this.fenceWriteRuntime(false, true);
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
    this.terminalSecurityTransitionInProgress = false;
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

  /**
   * An authoritative transition owns the old vault even after a synchronous
   * listener asks us to lock it.  That lifecycle action must not make the
   * already-dispatched me/bootstrap pair look stale before its captured
   * old-scope barrier has settled.
   */
  private isAuthoritativeLoadOwnerCurrent(
    generation: number,
    vault: PrincipalVaultSession | null,
    session: MemoryAccessSession | null,
  ): boolean {
    if (this.isRuntimeGenerationCurrent(generation, vault, session)) return true;
    const owner = this.authoritativeTransitionOwner;
    return owner !== null
      && !owner.completed
      && owner.closeRequested
      && owner.oldVault === vault
      && owner.generation === generation
      && owner.session === session
      && this.vault === null
      && !this.logoutFenced;
  }

  private isTerminalSecurityPhase(phase = this.snapshot.phase): boolean {
    return phase === 'ACCESS_DISABLED'
      || phase === 'STALE_AUTHORIZATION'
      || phase === 'REAUTHENTICATION_REQUIRED'
      || phase === 'LOGOUT_RECOVERY_REQUIRED'
      || phase === 'SERVER_REVOKE_UNCONFIRMED'
      || phase === 'SIGNING_OUT'
      || phase === 'SIGNED_OUT';
  }

  /**
   * A terminal security phase remains a boundary after the short-lived
   * transition latch is cleared.  Otherwise a lifecycle retry or a direct
   * facility switch could immediately rebuild FULL authority on a state that
   * already told the caller it must recover or reauthenticate.
   */
  private isTerminalSecurityTransitionActive(): boolean {
    return this.terminalSecurityTransitionInProgress
      || this.refreshTerminalLatched
      || this.isTerminalSecurityPhase();
  }

  /**
   * A generic runtime ERROR is recoverable through an explicit online retry,
   * but a facility switch must not rebuild authority on any terminal snapshot
   * until the caller has crossed the recovery boundary deliberately.
   */
  private isFacilitySwitchBlocked(): boolean {
    return this.isTerminalSecurityTransitionActive() || this.snapshot.phase === 'ERROR';
  }

  /**
   * The no-facility screen is an intentional device-recovery boundary.  It
   * has no active facility or write lease, so principal-scoped list/revoke
   * operations may still run while the rest of the runtime stays frozen.
   * Keep every recovery marker exact so a forged STALE snapshot cannot use
   * this carve-out.
   */
  private isNoFacilityDeviceRecoveryState(): boolean {
    const selection = this.snapshot.facilitySelection;
    return this.snapshot.phase === 'STALE_AUTHORIZATION'
      && this.snapshot.activeFacility === null
      && selection.status === 'UNAVAILABLE'
      && selection.selectedFacilityId === null
      && selection.pendingFacilityId === null
      && selection.revision === null
      && this.snapshot.errorCode === 'MOBILE_NO_FACILITY_ACCESS'
      && this.snapshot.writeAuthority === 'FROZEN'
      && this.snapshot.leaseState === 'NO_LEASE'
      && this.snapshot.leaseExpiresAt === null;
  }

  private deviceRecoveryErrorCode(fallback: string | null): string | null {
    return this.isNoFacilityDeviceRecoveryState()
      ? 'MOBILE_NO_FACILITY_ACCESS'
      : fallback;
  }

  /**
   * Device management remains available in ACCESS_DISABLED for principal
   * recovery, but it must stop as soon as an authorization transition owns
   * the runtime or a security terminal phase has been published.
   */
  private isDeviceManagementSecurityBlocked(): boolean {
    if (this.terminalSecurityTransitionInProgress
      || this.refreshTerminalLatched
      || this.pendingAuthoritativeAuthorityOwner !== null) return true;
    return (this.snapshot.phase === 'STALE_AUTHORIZATION'
      || this.snapshot.phase === 'REAUTHENTICATION_REQUIRED'
      || this.snapshot.phase === 'LOGOUT_RECOVERY_REQUIRED'
      || this.snapshot.phase === 'SERVER_REVOKE_UNCONFIRMED'
      || this.snapshot.phase === 'SIGNING_OUT'
      || this.snapshot.phase === 'SIGNED_OUT')
      && !this.isNoFacilityDeviceRecoveryState();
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
    if (this.logoutFenced || this.isTerminalSecurityTransitionActive()
      || !this.authorization || !this.vault) return;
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

  private activateDeviceLeaseLifecycle(
    expectedGeneration = this.runtimeGeneration,
    allowAuthoritativeTransition = false,
    publishLease = true,
  ): boolean {
    const authorization = this.authorization;
    const scope = this.currentDeviceLeaseScope(authorization);
    const vault = this.vault;
    const session = this.session;
    if ((this.isTerminalSecurityTransitionActive() && !allowAuthoritativeTransition)
      || !authorization || !scope || !vault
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
    if (publishLease) {
      this.publish({
        leaseState: 'VALID',
        leaseExpiresAt: authorization.lease.expiresAt,
      });
    }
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

  /**
   * Publishes a privileged graph only after the pending-authority receipt has
   * been retired and the exact process-scope mutation is quiescent.  The
   * caller must invoke this immediately after its successful marker-clear
   * receipt; a fresh snapshot/epoch is not sufficient to launder a foreign
   * writer that ran between clear and publication.
   */
  private publishCommittedAuthorityIfCurrent(
    expectedGeneration: number,
    isCurrent: () => boolean,
    publishAuthority = true,
  ): boolean {
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const failClosed = (): boolean => {
      try { this.fenceWriteRuntime(false); } catch { /* Core fields are fenced below. */ }
      this.publishPendingAuthorityRecovery();
      return false;
    };
    if (!vault || !bootstrap || !this.authorization
      || this.pendingAuthoritativeAuthorityOwner !== null
      || this.authorityRefreshRequired !== null
      || !isCurrent()) {
      return failClosed();
    }
    // The finalizer must preallocate and commit the peer claim while the
    // marker-removal mutation is still reserved.  Never register a fresh
    // token here: doing so reopens the exact clear-null-to-claim race this
    // helper is meant to close.
    const peerToken = this.pendingAuthoritativeAuthorityMutationPeerToken;
    const peerFence = this.pendingAuthoritativeAuthorityMutationPeerFence;
    if (!this.pendingAuthoritativeAuthorityMutationPeerRegistered
      || !peerToken
      || !peerFence) return failClosed();
    const state = pendingAuthoritativeAuthorityMutationState(this.credentialStoreProcessScope);
    if (state.writer !== null
      || state.inFlight !== 0
      || !state.peer
      || state.peer.owner !== this.pendingAuthoritativeAuthorityProcessOwner
      || state.peer.token !== peerToken
      || state.peer.fence !== peerFence
      || state.peer.vaultSlot !== vault.vaultId
      || state.peer.vaultHandle !== vault) return failClosed();
    if (!isCurrent() || this.vault !== vault || this.bootstrap !== bootstrap
      || this.pendingAuthoritativeAuthorityOwner !== null) {
      this.fencePendingAuthoritativeAuthorityMutationPeer();
      return false;
    }
    if (!this.activateDeviceLeaseLifecycle(expectedGeneration, false, false)) {
      this.fencePendingAuthoritativeAuthorityMutationPeer();
      return false;
    }
    if (!isCurrent() || this.vault !== vault || this.bootstrap !== bootstrap
      || this.pendingAuthoritativeAuthorityOwner !== null) {
      this.fencePendingAuthoritativeAuthorityMutationPeer();
      return false;
    }
    this.authorityBootstrapRefreshRequired = false;
    if (publishAuthority) {
      this.publish({
        writeAuthority: 'FULL',
        leaseState: 'VALID',
        leaseExpiresAt: this.authorization.lease.expiresAt,
        errorCode: null,
      });
    }
    if (!isCurrent() || this.vault !== vault || this.bootstrap !== bootstrap
      || this.pendingAuthoritativeAuthorityOwner !== null) {
      this.fencePendingAuthoritativeAuthorityMutationPeer();
      return false;
    }
    if (publishAuthority) this.scheduleSyncProgress();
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

  /**
   * Establish the process-death fence before an authority network request.
   *
   * Cold start and password sign-in already carry their own start context. The
   * online/reconcile/refresh paths must use the same exact marker contract so
   * a rotated credential cannot outlive an uncommitted authoritative graph.
   * Existing local ownership is only revalidated; it is never silently
   * replaced with a new nonce.
   */
  private async ensurePendingAuthorityBeforeNetwork(
    vault: PrincipalVaultSession | null,
    startOwner: object,
    onMutationCompleted?: (receipt: PendingAuthoritativeAuthorityMutationReceipt) => void,
  ): Promise<PendingAuthoritativeAuthorityStartContext | null> {
    const locator = await this.trackCredentialPublication(
      () => loadActiveVaultSlot(this.secrets),
    );
    const candidateSlot = vault?.vaultId ?? locator?.slot ?? locator?.slots[0] ?? null;
    if (!candidateSlot) return null;
    const allowedVaultSlots = locator?.slots.length ? locator.slots : [candidateSlot];
    if (vault && locator && !locator.slots.includes(vault.vaultId)) {
      throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_OWNER_CONFLICT');
    }

    const existingOwner = this.pendingAuthoritativeAuthorityOwner;
    const existingStartOwner = this.pendingAuthoritativeAuthorityStartOwner;
    if (existingOwner && existingStartOwner) {
      const encoded = await this.trackCredentialPublication(
        () => this.credentialSecretStore.get(
          PENDING_AUTHORITATIVE_AUTHORITY_KEY,
          'PROVISIONING_MARKER',
        ),
      );
      if (encoded === null || encoded !== existingOwner.encoded) {
        throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
      }
      const confirmed = parsePendingAuthoritativeAuthorityMarker(encoded);
      if (!pendingAuthoritativeAuthorityMarkerEquals(confirmed, existingOwner.marker)
        || !allowedVaultSlots.includes(confirmed.vaultSlot)) {
        throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
      }
      // Preserve object identity when the exact bytes are unchanged.  A
      // refresh callback may revalidate the owner between the initial arm and
      // /me; replacing the in-memory wrapper would make the captured attempt
      // look foreign even though its nonce/bytes are identical.
      const adopted = pendingAuthoritativeAuthorityMarkerEquals(confirmed, existingOwner.marker)
        ? existingOwner
        : Object.freeze({
          ...existingOwner,
          marker: confirmed,
          encoded,
        });
      this.pendingAuthoritativeAuthorityOwner = adopted;
      return Object.freeze({ owner: adopted, startOwner: adopted.startOwner ?? existingStartOwner });
    }

    const owner = await this.ensurePendingAuthoritativeAuthorityUnscopedMarker(
      candidateSlot,
      startOwner,
      allowedVaultSlots,
      onMutationCompleted,
    );
    return Object.freeze({ owner, startOwner });
  }

  private publishPendingAuthorityRecovery(): void {
    this.authorityBootstrapRefreshRequired = true;
    this.publish({
      phase: this.snapshot.online ? 'LOCKED' : 'LOCKED_OFFLINE',
      online: this.snapshot.online,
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
      assignedProjectionState: 'UNAVAILABLE',
      accountAccess: null,
      accountAccessRevision: null,
      writeAuthority: 'FROZEN',
      leaseState: 'NO_LEASE',
      leaseExpiresAt: null,
      errorCode: 'MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED',
    });
  }

  /**
   * A cold-start authority response can arrive before a vault is mounted.  A
   * small, opaque SecureStore receipt closes the process-death window between
   * publishing that response and committing its encrypted bootstrap graph.
   * It is intentionally separate from logout/active-slot markers: the
   * pending receipt means "online authority recovery required", not logout.
   */
  private async readPendingAuthoritativeAuthorityMarker(): Promise<PendingAuthoritativeAuthorityMarker | null> {
    return this.trackCredentialPublication(async () => {
      let encoded = await this.credentialSecretStore.get(
        PENDING_AUTHORITATIVE_AUTHORITY_KEY,
        'PROVISIONING_MARKER',
      );
      return encoded === null ? null : parsePendingAuthoritativeAuthorityMarker(encoded);
    });
  }

  private createPendingAuthoritativeAuthorityProcessOwner(
    input: Readonly<{
      encoded: string;
      origin: PendingAuthoritativeAuthorityOwnerOrigin;
      runtimeOwner?: object;
      startOwner?: object;
      claimToken?: object;
      fence?: () => boolean;
    }>,
  ): PendingAuthoritativeAuthorityProcessOwner {
    const claimToken = input.claimToken ?? Object.freeze({});
    const fence = input.fence ?? (() => this.fencePendingAuthoritativeAuthorityProcessOwner(claimToken));
    return Object.freeze({
      owner: this.pendingAuthoritativeAuthorityProcessOwner,
      encoded: input.encoded,
      origin: input.origin,
      ...(input.runtimeOwner ? { runtimeOwner: input.runtimeOwner } : {}),
      ...(input.startOwner ? { startOwner: input.startOwner } : {}),
      claimToken,
      fence,
    });
  }

  /**
   * Fence a live process-owner runtime synchronously before a replacement
   * writer reaches its first native SecureStore await.  The callback is
   * capability-based: a stale callback cannot fence a newer owner, while a
   * repeated callback for the same exact claim is harmless.
   */
  private fencePendingAuthoritativeAuthorityProcessOwner(claimToken: object): boolean {
    const owners = processPendingAuthoritativeAuthorityOwners();
    const activeOwner = owners.get(this.credentialStoreProcessScope);
    if (!activeOwner
      || activeOwner.owner !== this.pendingAuthoritativeAuthorityProcessOwner
      || activeOwner.claimToken !== claimToken) return false;
    if (this.pendingAuthoritativeAuthorityProcessOwnerFenceClaim === claimToken) return true;

    const activeVault = this.vault;
    const previousSession = this.session;
    const previousSigner = this.signer;
    this.pendingAuthoritativeAuthorityProcessOwnerFenceClaim = claimToken;

    // The runtime generation and credential coordinator are both fenced in
    // this synchronous callback.  No native call or Promise settlement is
    // awaited before the replacement writer owns the process mutation.
    try { this.fenceWriteRuntime(false, true); } catch { /* Core fields are fenced below. */ }
    this.signInAttempt += 1;
    this.vault = null;
    this.bootstrap = null;
    this.api = null;
    this.authorization = null;
    this.syncEngine = null;
    this.signer = null;
    this.unbindAuthoritySession();
    this.session = null;
    this.loginInstallationId = null;
    this.loginDeviceId = null;
    this.authorityBootstrapRefreshRequired = true;
    this.authorityRefreshRequired = null;
    this.authorityRefreshAttempt = null;
    this.pendingVaultLock = activeVault;
    try { previousSession?.requireSignIn(); } catch { /* Core fields are already detached. */ }
    if (!previousSession) {
      try { this.credentialPublicationCoordinator.fence(); } catch { /* The generation fence still stands. */ }
    }
    try { previousSigner?.destroy(); } catch { /* Bounded cleanup below. */ }

    let published = true;
    try { this.publishPendingAuthorityRecovery(); } catch { published = false; }
    const deferVaultCloseToLogout = this.logoutFencedAuthority?.vault === activeVault;
    if (activeVault && !deferVaultCloseToLogout) {
      void this.closeVaultSession(activeVault).then(() => {
        if (this.pendingVaultLock === activeVault) this.pendingVaultLock = null;
      }).catch(() => {
        this.pendingVaultLock = activeVault;
      });
    }
    return published
      && this.vault === null
      && this.bootstrap === null
      && this.api === null
      && this.session === null
      && this.authorization === null
      && this.syncEngine === null
      && this.signer === null
      && this.snapshot.writeAuthority === 'FROZEN'
      && this.snapshot.leaseState === 'NO_LEASE';
  }

  /**
   * Reserve the pending-authority key before any cold-start network work.
   * This receipt is intentionally unscoped: until /me is validated, no
   * server-provided principal or facility data is trusted.  Creation is
   * strictly from an absent key and the exact bytes are retained as the
   * process owner tuple for the later CAS upgrade.
   */
  private async ensurePendingAuthoritativeAuthorityUnscopedMarker(
    vaultSlot: string,
    startOwner: object,
    allowedVaultSlots: readonly string[] = [vaultSlot],
    onMutationCompleted?: (receipt: PendingAuthoritativeAuthorityMutationReceipt) => void,
  ): Promise<PendingAuthoritativeAuthorityOwner> {
    const nonce = this.randomId();
    if (typeof nonce !== 'string' || nonce.length < 1 || nonce.length > 256
      || typeof vaultSlot !== 'string' || vaultSlot.length < 1 || vaultSlot.length > 256) {
      throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_INVALID');
    }
    const marker: PendingAuthoritativeAuthorityUnscopedMarker = Object.freeze({
      version: 2,
      kind: 'VERIFYING_UNSCOPED',
      nonce,
      vaultSlot,
    });
    const encoded = JSON.stringify(marker);
    // A different live runtime may own the durable receipt.  Keep its exact
    // owner record as the takeover CAS witness; the mutation reservation below
    // fences that owner synchronously before the first native await instead of
    // rejecting B at a read-only precheck.
    const existingProcessOwner = processPendingAuthoritativeAuthorityOwners()
      .get(this.credentialStoreProcessScope);
    const foreignProcessOwner = existingProcessOwner
      && existingProcessOwner.owner !== this.pendingAuthoritativeAuthorityProcessOwner
      ? existingProcessOwner
      : null;
    const endMutation = beginPendingAuthoritativeAuthorityMutation(
      this.credentialStoreProcessScope,
      this.pendingAuthoritativeAuthorityProcessOwner,
    );
    try {
    const owners = processPendingAuthoritativeAuthorityOwners();
    const assertMutationCurrent = (
      expectedForeignOwner: PendingAuthoritativeAuthorityProcessOwner | null = foreignProcessOwner,
    ): void => {
      if (!endMutation.isCurrent()) {
        throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
      }
      const activeOwner = owners.get(this.credentialStoreProcessScope);
      if (expectedForeignOwner) {
        if (!pendingAuthoritativeAuthorityProcessOwnerClaimEquals(activeOwner, expectedForeignOwner)) {
          throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
        }
      } else if (activeOwner && activeOwner.owner !== this.pendingAuthoritativeAuthorityProcessOwner) {
        throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
      }
    };
    if (foreignProcessOwner && !foreignProcessOwner.fence()) {
      throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
    }
    // A process-owner fence is allowed to synchronously reenter the runtime
    // through a listener. Revalidate both the ticket and the exact claim
    // before any SecureStore operation can begin.
    assertMutationCurrent();
    const owner = await this.trackCredentialPublication(async () => {
      assertMutationCurrent();
      const existing = await this.credentialSecretStore.get(
        PENDING_AUTHORITATIVE_AUTHORITY_KEY,
        'PROVISIONING_MARKER',
      );
      assertMutationCurrent();
      if (foreignProcessOwner) {
        // This is the only foreign-owner replacement path.  The old owner
        // and its exact encoded bytes must still be present after the
        // synchronous fence.  A scoped candidate may be rotated to B's fresh
        // unscoped receipt only through this explicit fenced old-owner CAS;
        // it is never silently adopted or downgraded by an ordinary start.
        const activeOwner = owners.get(this.credentialStoreProcessScope);
        if (!pendingAuthoritativeAuthorityProcessOwnerClaimEquals(activeOwner, foreignProcessOwner)
          || existing !== foreignProcessOwner.encoded) {
          throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
        }
        const existingMarker = parsePendingAuthoritativeAuthorityMarker(existing);
        if (!allowedVaultSlots.includes(existingMarker.vaultSlot)) {
          throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
        }
        await this.credentialSecretStore.set(
          PENDING_AUTHORITATIVE_AUTHORITY_KEY,
          encoded,
          'PROVISIONING_MARKER',
        );
        assertMutationCurrent(foreignProcessOwner);
        const readback = await this.credentialSecretStore.get(
          PENDING_AUTHORITATIVE_AUTHORITY_KEY,
          'PROVISIONING_MARKER',
        );
        assertMutationCurrent(foreignProcessOwner);
        if (readback !== encoded) {
          throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_COMMIT_FAILED');
        }
        const confirmed = parsePendingAuthoritativeAuthorityMarker(readback);
        if (!isPendingAuthoritativeAuthorityUnscopedMarker(confirmed)
          || !pendingAuthoritativeAuthorityMarkerEquals(confirmed, marker)) {
          throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
        }
        const owned = Object.freeze({
          marker: confirmed,
          encoded: readback,
          origin: 'CREATED_THIS_RUNTIME' as const,
          runtimeOwner: this.pendingAuthoritativeAuthorityProcessOwner,
          startOwner,
        });
        owners.set(
          this.credentialStoreProcessScope,
          this.createPendingAuthoritativeAuthorityProcessOwner({
            encoded: readback,
            origin: 'CREATED_THIS_RUNTIME',
            runtimeOwner: this.pendingAuthoritativeAuthorityProcessOwner,
            startOwner,
          }),
        );
        if (!endMutation.isCurrent()) {
          throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
        }
        return owned;
      }
      const activeOwner = owners.get(this.credentialStoreProcessScope);
      if (existing !== null) {
        const existingMarker = parsePendingAuthoritativeAuthorityMarker(existing);
        // Same owner/bytes may coalesce across a repeated start call.  A
        // different live runtime is never allowed to overwrite the receipt.
        if (activeOwner
          && activeOwner.owner === this.pendingAuthoritativeAuthorityProcessOwner
          && activeOwner.encoded === existing
          && this.pendingAuthoritativeAuthorityOwner?.encoded === existing
          && pendingAuthoritativeAuthorityMarkerEquals(
            this.pendingAuthoritativeAuthorityOwner.marker,
            existingMarker,
          )) {
          // Preserve the live opaque claim and its fence callback when a
          // repeated start coalesces the exact same marker.
          owners.set(this.credentialStoreProcessScope, activeOwner);
          return Object.freeze({
            marker: existingMarker,
            encoded: existing,
            origin: activeOwner.origin,
            runtimeOwner: this.pendingAuthoritativeAuthorityProcessOwner,
            startOwner,
          });
        }
        if (activeOwner) throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_OWNER_CONFLICT');
        // A marker left by a prior process is recoverable online, but the
        // replacement process must remember that it did not create the
        // bytes.  This distinction prevents a pre-response transport failure
        // from deleting an orphan it cannot safely own.  A scoped candidate
        // is already a valid write-ahead fence; it must not be downgraded to
        // a newly generated unscoped nonce merely because this is a new
        // process.
        if (!allowedVaultSlots.includes(existingMarker.vaultSlot)) {
          throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_OWNER_CONFLICT');
        }
        const orphanOwner = Object.freeze({
          marker: existingMarker,
          encoded: existing,
          origin: 'ADOPTED_ORPHAN' as const,
          runtimeOwner: this.pendingAuthoritativeAuthorityProcessOwner,
          startOwner,
        });
        owners.set(
          this.credentialStoreProcessScope,
          this.createPendingAuthoritativeAuthorityProcessOwner({
            encoded: existing,
            origin: 'ADOPTED_ORPHAN',
            runtimeOwner: this.pendingAuthoritativeAuthorityProcessOwner,
            startOwner,
          }),
        );
        return orphanOwner;
      }
      if (activeOwner) {
        // An owner cannot silently replace a receipt that disappeared outside
        // this coordinator. Treat the absence as an ambiguous ownership loss.
        throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_OWNER_MISSING');
      }
      assertMutationCurrent(null);
      await this.credentialSecretStore.set(
        PENDING_AUTHORITATIVE_AUTHORITY_KEY,
        encoded,
        'PROVISIONING_MARKER',
      );
      assertMutationCurrent(null);
      const readback = await this.credentialSecretStore.get(
        PENDING_AUTHORITATIVE_AUTHORITY_KEY,
        'PROVISIONING_MARKER',
      );
      assertMutationCurrent(null);
      if (readback !== encoded) throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_COMMIT_FAILED');
      const confirmed = parsePendingAuthoritativeAuthorityMarker(readback);
      if (!isPendingAuthoritativeAuthorityUnscopedMarker(confirmed)
        || !pendingAuthoritativeAuthorityMarkerEquals(confirmed, marker)) {
        throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
      }
      const owned = Object.freeze({
        marker: confirmed,
        encoded: readback,
        origin: 'CREATED_THIS_RUNTIME' as const,
        runtimeOwner: this.pendingAuthoritativeAuthorityProcessOwner,
        startOwner,
      });
      owners.set(
        this.credentialStoreProcessScope,
        this.createPendingAuthoritativeAuthorityProcessOwner({
          encoded: readback,
          origin: 'CREATED_THIS_RUNTIME',
          runtimeOwner: this.pendingAuthoritativeAuthorityProcessOwner,
          startOwner,
        }),
      );
      return owned;
    });
    const committedOwner = owners.get(this.credentialStoreProcessScope);
    if (!endMutation.isCurrent()
      || !committedOwner
      || committedOwner.owner !== this.pendingAuthoritativeAuthorityProcessOwner
      || committedOwner.encoded !== owner.encoded) {
      throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
    }
    this.pendingAuthoritativeAuthorityOwner = owner;
    this.pendingAuthoritativeAuthorityStartOwner = startOwner;
    return owner;
    } finally {
      const receipt = endMutation.end();
      onMutationCompleted?.(receipt);
    }
  }

  /**
   * Upgrade the exact unscoped receipt after /me validation. The nonce and
   * slot are immutable across this CAS; only the validated scope is added.
   */
  private async upgradePendingAuthoritativeAuthorityMarker(
    scope: PendingAuthoritativeAuthorityScope,
    owner: PendingAuthoritativeAuthorityOwner,
    onMutationCompleted?: (receipt: PendingAuthoritativeAuthorityMutationReceipt) => void,
  ): Promise<PendingAuthoritativeAuthorityOwner> {
    if (!isPendingAuthoritativeAuthorityUnscopedMarker(owner.marker)
      || owner.marker.vaultSlot !== scope.vaultSlot) {
      throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
    }
    const endMutation = beginPendingAuthoritativeAuthorityMutation(
      this.credentialStoreProcessScope,
      this.pendingAuthoritativeAuthorityProcessOwner,
    );
    try {
    const upgraded = await this.trackCredentialPublication(async () => {
      const owners = processPendingAuthoritativeAuthorityOwners();
      const activeOwner = owners.get(this.credentialStoreProcessScope);
      const existing = await this.credentialSecretStore.get(
        PENDING_AUTHORITATIVE_AUTHORITY_KEY,
        'PROVISIONING_MARKER',
      );
      if (!activeOwner
        || activeOwner.owner !== this.pendingAuthoritativeAuthorityProcessOwner
        || activeOwner.encoded !== owner.encoded
        || existing !== owner.encoded) {
        throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
      }
      const confirmed = parsePendingAuthoritativeAuthorityMarker(existing);
      if (!pendingAuthoritativeAuthorityMarkerEquals(confirmed, owner.marker)
        || !isPendingAuthoritativeAuthorityUnscopedMarker(confirmed)) {
        throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
      }
      const marker: PendingAuthoritativeAuthorityScopedMarkerV2 = Object.freeze({
        version: 2,
        kind: 'SCOPED_CANDIDATE',
        nonce: confirmed.nonce,
        ...scope,
        assignedFacilityIds: Object.freeze([...scope.assignedFacilityIds]),
      });
      const encoded = JSON.stringify(marker);
      await this.credentialSecretStore.set(
        PENDING_AUTHORITATIVE_AUTHORITY_KEY,
        encoded,
        'PROVISIONING_MARKER',
      );
      const readback = await this.credentialSecretStore.get(
        PENDING_AUTHORITATIVE_AUTHORITY_KEY,
        'PROVISIONING_MARKER',
      );
      if (readback !== encoded) throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_COMMIT_FAILED');
      const readbackMarker = parsePendingAuthoritativeAuthorityMarker(readback);
      if (!isPendingAuthoritativeAuthorityScopedMarker(readbackMarker)
        || readbackMarker.version !== 2
        || readbackMarker.kind !== 'SCOPED_CANDIDATE'
        || readbackMarker.nonce !== confirmed.nonce
        || readbackMarker.vaultSlot !== confirmed.vaultSlot
        || !pendingAuthoritativeAuthorityMarkerMatchesScope(readbackMarker, scope)) {
        throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
      }
      owners.set(
        this.credentialStoreProcessScope,
        this.createPendingAuthoritativeAuthorityProcessOwner({
          encoded: readback,
          origin: activeOwner.origin,
          runtimeOwner: activeOwner.runtimeOwner ?? this.pendingAuthoritativeAuthorityProcessOwner,
          ...(activeOwner.startOwner ? { startOwner: activeOwner.startOwner } : {}),
          claimToken: activeOwner.claimToken,
          fence: activeOwner.fence,
        }),
      );
      return Object.freeze({
        marker: readbackMarker,
        encoded: readback,
        origin: activeOwner.origin,
        runtimeOwner: activeOwner.runtimeOwner ?? this.pendingAuthoritativeAuthorityProcessOwner,
        ...(activeOwner.startOwner ? { startOwner: activeOwner.startOwner } : {}),
      });
    });
    this.pendingAuthoritativeAuthorityOwner = upgraded;
    this.pendingAuthoritativeAuthorityStartOwner = upgraded.startOwner ?? null;
    return upgraded;
    } finally {
      const receipt = endMutation.end();
      onMutationCompleted?.(receipt);
    }
  }

  /**
   * Adopt an already persisted marker for a password-authenticated attempt.
   * The bytes are never replaced during adoption: an unscoped receipt is
   * upgraded only after the exact authoritative scope is validated, while a
   * scoped receipt must match that scope through an exact SecureStore
   * readback.  This keeps a refresh-less sign-in behind the same write-ahead
   * fence as cold start and leaves mismatched/orphaned bytes fail closed.
   */
  private async adoptPendingAuthoritativeAuthorityForScope(
    scope: PendingAuthoritativeAuthorityScope,
    startContext: PendingAuthoritativeAuthorityStartContext,
  ): Promise<PendingAuthoritativeAuthorityOwner> {
    const localOwner = this.pendingAuthoritativeAuthorityOwner;
    if (localOwner !== startContext.owner
      || localOwner?.encoded !== startContext.owner.encoded
      || localOwner?.startOwner !== startContext.startOwner) {
      throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
    }
    if (isPendingAuthoritativeAuthorityUnscopedMarker(startContext.owner.marker)) {
      return this.upgradePendingAuthoritativeAuthorityMarker(scope, startContext.owner);
    }
    const encoded = await this.trackCredentialPublication(
      () => this.credentialSecretStore.get(
        PENDING_AUTHORITATIVE_AUTHORITY_KEY,
        'PROVISIONING_MARKER',
      ),
    );
    if (encoded === null || encoded !== startContext.owner.encoded) {
      throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
    }
    const confirmed = parsePendingAuthoritativeAuthorityMarker(encoded);
    if (!isPendingAuthoritativeAuthorityScopedMarker(confirmed)
      || !pendingAuthoritativeAuthorityMarkerEquals(confirmed, startContext.owner.marker)
      || !pendingAuthoritativeAuthorityMarkerMatchesScope(confirmed, scope)) {
      throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
    }
    const adopted = Object.freeze({
      ...startContext.owner,
      marker: confirmed,
      encoded,
    });
    this.pendingAuthoritativeAuthorityOwner = adopted;
    this.pendingAuthoritativeAuthorityStartOwner = adopted.startOwner ?? null;
    return adopted;
  }

  /**
   * A pre-response transport failure may fall back to the existing offline
   * path only when this runtime still owns the write-ahead receipt it created.
   * Orphaned/scoped receipts are durable recovery fences: deleting either one
   * on a transport error would turn a process-death or post-/me ambiguity into
   * an apparently ordinary offline session.  Every SecureStore mutation is
   * guarded by the coordinator and exact bytes/readback; local owner cleanup
   * happens only after confirmed absence.
   */
  private async removePendingAuthoritativeAuthorityMarkerForTransportFallback(
    owner: PendingAuthoritativeAuthorityOwner | null,
    startOwner: object | null,
    isCurrent: () => boolean,
  ): Promise<PendingAuthoritativeAuthorityTransportFallbackOutcome> {
    if (owner === null) return 'NOT_APPLICABLE';
    if (!isCurrent()
      || owner.origin !== 'CREATED_THIS_RUNTIME'
      || !isPendingAuthoritativeAuthorityUnscopedMarker(owner.marker)
      || owner.runtimeOwner !== this.pendingAuthoritativeAuthorityProcessOwner
      || startOwner === null
      || owner.startOwner !== startOwner
      || this.pendingAuthoritativeAuthorityOwner !== owner
      || this.pendingAuthoritativeAuthorityStartOwner !== startOwner) {
      return 'PRESERVE';
    }

    const endMutation = beginPendingAuthoritativeAuthorityMutation(
      this.credentialStoreProcessScope,
      this.pendingAuthoritativeAuthorityProcessOwner,
    );
    try {
      try {
        return await this.trackCredentialPublication(async () => {
        if (!isCurrent()
          || this.pendingAuthoritativeAuthorityOwner !== owner
          || this.pendingAuthoritativeAuthorityStartOwner !== startOwner) {
          return 'PRESERVE' as const;
        }
        const owners = processPendingAuthoritativeAuthorityOwners();
        const activeOwner = owners.get(this.credentialStoreProcessScope);
        if (!activeOwner
          || activeOwner.owner !== this.pendingAuthoritativeAuthorityProcessOwner
          || activeOwner.runtimeOwner !== this.pendingAuthoritativeAuthorityProcessOwner
          || activeOwner.startOwner !== startOwner
          || activeOwner.encoded !== owner.encoded) {
          return 'PRESERVE' as const;
        }
        const encoded = await this.credentialSecretStore.get(
          PENDING_AUTHORITATIVE_AUTHORITY_KEY,
          'PROVISIONING_MARKER',
        );
        if (!isCurrent() || encoded !== owner.encoded) return 'PRESERVE' as const;
        const confirmed = parsePendingAuthoritativeAuthorityMarker(encoded);
        if (!isPendingAuthoritativeAuthorityUnscopedMarker(confirmed)
          || !pendingAuthoritativeAuthorityMarkerEquals(confirmed, owner.marker)) {
          return 'PRESERVE' as const;
        }
        await this.credentialSecretStore.remove(PENDING_AUTHORITATIVE_AUTHORITY_KEY);
        const readback = await this.credentialSecretStore.get(
          PENDING_AUTHORITATIVE_AUTHORITY_KEY,
          'PROVISIONING_MARKER',
        );
        if (readback !== null) {
          throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_REMOVE_FAILED');
        }
        // The exact-null readback is the commit point. A lifecycle change
        // while the native remove/readback was in flight cannot recreate the
        // already-removed marker; clean only the same exact owner record so a
        // later attempt is free to establish a fresh receipt.
        const latestOwner = owners.get(this.credentialStoreProcessScope);
        if (!latestOwner
          || latestOwner.owner !== this.pendingAuthoritativeAuthorityProcessOwner
          || latestOwner.encoded !== owner.encoded
          || latestOwner.startOwner !== startOwner
          || this.pendingAuthoritativeAuthorityOwner !== owner
          || this.pendingAuthoritativeAuthorityStartOwner !== startOwner) {
          return 'PRESERVE' as const;
        }
        owners.delete(this.credentialStoreProcessScope);
        this.pendingAuthoritativeAuthorityOwner = null;
        this.pendingAuthoritativeAuthorityStartOwner = null;
        return 'REMOVED' as const;
        });
      } catch {
        return 'RECOVERY_REQUIRED';
      }
    } finally {
      endMutation.end();
    }
  }

  private async ensurePendingAuthoritativeAuthorityMarker(
    scope: PendingAuthoritativeAuthorityScope,
    onMutationCompleted?: (receipt: PendingAuthoritativeAuthorityMutationReceipt) => void,
  ): Promise<PendingAuthoritativeAuthorityOwner> {
    const nonce = this.randomId();
    if (typeof nonce !== 'string' || nonce.length < 1 || nonce.length > 256) {
      throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_INVALID');
    }
    const marker: PendingAuthoritativeAuthorityMarker = Object.freeze({
      version: 1,
      nonce,
      vaultSlot: scope.vaultSlot,
      companyId: scope.companyId,
      principalId: scope.principalId,
      authzVersion: scope.authzVersion,
      authorizationRevision: scope.authorizationRevision,
      accountAccessRevision: scope.accountAccessRevision,
      role: scope.role,
      assignedFacilityIds: Object.freeze([...scope.assignedFacilityIds]),
      authorityFingerprint: scope.authorityFingerprint,
    });
    const encoded = JSON.stringify(marker);
    // Keep a losing runtime's owner-conflict path read-only.  Reserving and
    // releasing the shared epoch for a mutation that cannot touch the marker
    // would make the live owner stale without any durable state change.
    const existingProcessOwner = processPendingAuthoritativeAuthorityOwners()
      .get(this.credentialStoreProcessScope);
    if (existingProcessOwner
      && existingProcessOwner.owner !== this.pendingAuthoritativeAuthorityProcessOwner) {
      throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
    }
    const endMutation = beginPendingAuthoritativeAuthorityMutation(
      this.credentialStoreProcessScope,
      this.pendingAuthoritativeAuthorityProcessOwner,
    );
    try {
    return await this.trackCredentialPublication(async () => {
      const owners = processPendingAuthoritativeAuthorityOwners();
      const activeOwner = owners.get(this.credentialStoreProcessScope);
      if (activeOwner && activeOwner.owner !== this.pendingAuthoritativeAuthorityProcessOwner) {
        throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
      }
      const existing = await this.credentialSecretStore.get(
        PENDING_AUTHORITATIVE_AUTHORITY_KEY,
        'PROVISIONING_MARKER',
      );
      if (existing !== null) {
        const existingMarker = parsePendingAuthoritativeAuthorityMarker(existing);
        if (activeOwner && activeOwner.encoded !== existing) {
          throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
        }
        if (!pendingAuthoritativeAuthorityMarkerMatchesScope(existingMarker, scope)) {
          // A same-session refresh can publish a new account-access revision
          // after the previous /me already scoped this runtime's write-ahead
          // receipt. Rebind that exact live owner's nonce only when the
          // principal/authz scope is unchanged; a different identity or
          // authorization graph must remain a hard mismatch. The validated
          // /me response is the authority for the replacement scope, and the
          // marker stays durable throughout this CAS/readback boundary.
          const canRebindSamePrincipal = Boolean(activeOwner
            && isPendingAuthoritativeAuthorityScopedMarker(existingMarker)
            && existingMarker.vaultSlot === scope.vaultSlot
            && existingMarker.companyId === scope.companyId
            && existingMarker.principalId === scope.principalId
            && existingMarker.authzVersion === scope.authzVersion
            && existingMarker.authorizationRevision === scope.authorizationRevision
            && existingMarker.role === scope.role
            && existingMarker.assignedFacilityIds.length === scope.assignedFacilityIds.length
            && existingMarker.assignedFacilityIds.every(
              (facilityId, index) => facilityId === scope.assignedFacilityIds[index],
            ));
          if (!canRebindSamePrincipal || !activeOwner) {
            throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
          }
          const reboundMarker: PendingAuthoritativeAuthorityMarker = existingMarker.version === 2
            ? Object.freeze({
              version: 2 as const,
              kind: 'SCOPED_CANDIDATE' as const,
              nonce: existingMarker.nonce,
              ...scope,
              assignedFacilityIds: Object.freeze([...scope.assignedFacilityIds]),
            })
            : Object.freeze({
              version: 1 as const,
              nonce: existingMarker.nonce,
              ...scope,
              assignedFacilityIds: Object.freeze([...scope.assignedFacilityIds]),
            });
          const reboundEncoded = JSON.stringify(reboundMarker);
          await this.credentialSecretStore.set(
            PENDING_AUTHORITATIVE_AUTHORITY_KEY,
            reboundEncoded,
            'PROVISIONING_MARKER',
          );
          const reboundReadback = await this.credentialSecretStore.get(
            PENDING_AUTHORITATIVE_AUTHORITY_KEY,
            'PROVISIONING_MARKER',
          );
          if (reboundReadback !== reboundEncoded) {
            throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_COMMIT_FAILED');
          }
          const confirmedRebound = parsePendingAuthoritativeAuthorityMarker(reboundReadback);
          if (!pendingAuthoritativeAuthorityMarkerEquals(confirmedRebound, reboundMarker)
            || !pendingAuthoritativeAuthorityMarkerMatchesScope(confirmedRebound, scope)) {
            throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
          }
          const origin = activeOwner.origin;
          const runtimeOwner = activeOwner.runtimeOwner ?? this.pendingAuthoritativeAuthorityProcessOwner;
          const startOwner = activeOwner.startOwner ?? this.pendingAuthoritativeAuthorityStartOwner;
          const reboundOwner = Object.freeze({
            marker: confirmedRebound,
            encoded: reboundReadback,
            origin,
            runtimeOwner,
            ...(startOwner ? { startOwner } : {}),
          });
          processPendingAuthoritativeAuthorityOwners().set(
            this.credentialStoreProcessScope,
            this.createPendingAuthoritativeAuthorityProcessOwner({
              encoded: reboundReadback,
              origin,
              runtimeOwner,
              ...(startOwner ? { startOwner } : {}),
              claimToken: activeOwner.claimToken,
              fence: activeOwner.fence,
            }),
          );
          if (this.pendingAuthoritativeAuthorityOwner?.encoded === existing) {
            this.pendingAuthoritativeAuthorityOwner = reboundOwner;
          }
          if (this.pendingAuthoritativeAuthorityStartOwner === null && startOwner) {
            this.pendingAuthoritativeAuthorityStartOwner = startOwner;
          }
          return reboundOwner;
        }
        const origin = activeOwner?.origin ?? 'ADOPTED_ORPHAN' as const;
        const runtimeOwner = activeOwner?.runtimeOwner ?? this.pendingAuthoritativeAuthorityProcessOwner;
        const startOwner = activeOwner?.startOwner ?? this.pendingAuthoritativeAuthorityStartOwner;
        const processOwner = activeOwner ?? this.createPendingAuthoritativeAuthorityProcessOwner({
          encoded: existing,
          origin,
          runtimeOwner,
          ...(startOwner ? { startOwner } : {}),
        });
        owners.set(this.credentialStoreProcessScope, processOwner);
        return Object.freeze({
          marker: existingMarker,
          encoded: existing,
          origin,
          runtimeOwner,
          ...(startOwner ? { startOwner } : {}),
        });
      }
      if (activeOwner) {
        // An owner cannot silently replace a receipt that disappeared outside
        // the coordinator. Keep the transition behind a bounded recovery path.
        throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_OWNER_MISSING');
      }
      await this.credentialSecretStore.set(
        PENDING_AUTHORITATIVE_AUTHORITY_KEY,
        encoded,
        'PROVISIONING_MARKER',
      );
      const readback = await this.credentialSecretStore.get(
        PENDING_AUTHORITATIVE_AUTHORITY_KEY,
        'PROVISIONING_MARKER',
      );
      if (readback !== encoded) throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_COMMIT_FAILED');
      const confirmed = parsePendingAuthoritativeAuthorityMarker(readback);
      if (!pendingAuthoritativeAuthorityMarkerMatchesScope(confirmed, scope)) {
        throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
      }
      owners.set(
        this.credentialStoreProcessScope,
        this.createPendingAuthoritativeAuthorityProcessOwner({
          encoded: readback,
          origin: 'CREATED_THIS_RUNTIME',
        }),
      );
      return Object.freeze({
        marker: confirmed,
        encoded: readback,
        origin: 'CREATED_THIS_RUNTIME',
      });
    });
    } finally {
      const receipt = endMutation.end();
      onMutationCompleted?.(receipt);
    }
  }

  private async clearPendingAuthoritativeAuthorityMarker(
    bootstrap: ReturnTypeOfBootstrap,
    targetVault: PrincipalVaultSession,
    owner: PendingAuthoritativeAuthorityOwner | null = this.pendingAuthoritativeAuthorityOwner,
    onMutationCompleted?: (receipt: PendingAuthoritativeAuthorityMutationReceipt) => void,
  ): Promise<void> {
    const transferPeerToken = this.pendingAuthoritativeAuthorityMutationPeerRegistered
      && this.pendingAuthoritativeAuthorityMutationPeerToken
      && this.pendingAuthoritativeAuthorityMutationPeerFence
      && this.vault === targetVault
      ? this.pendingAuthoritativeAuthorityMutationPeerToken
      : undefined;
    const transferredPeerFence = transferPeerToken
      ? this.pendingAuthoritativeAuthorityMutationPeerFence
      : null;
    // A staged FULL graph must carry its final peer claim through the same
    // mutation ticket as the marker removal.  Preallocate the opaque token
    // before the first SecureStore await; the ticket will install it at the
    // exact-null readback, leaving no clear-to-register window.
    const newPeerClaim = !transferPeerToken
      && this.vault === targetVault
      && bootstrap.accountAccess.mode === 'FULL'
      ? Object.freeze({
        owner: this.pendingAuthoritativeAuthorityProcessOwner,
        token: Object.freeze({}),
        vaultSlot: targetVault.vaultId,
        vaultHandle: targetVault,
        fence: () => this.fencePendingAuthoritativeAuthorityMutationPeer(),
      })
      : undefined;
    const mutationOptions = transferPeerToken
      ? { transferPeerToken }
      : newPeerClaim
        ? { newPeerClaim }
        : undefined;
    const endMutation = beginPendingAuthoritativeAuthorityMutation(
      this.credentialStoreProcessScope,
      this.pendingAuthoritativeAuthorityProcessOwner,
      mutationOptions,
    );
    try {
    await this.trackCredentialPublication(async () => {
      const owners = processPendingAuthoritativeAuthorityOwners();
      const activeOwner = owners.get(this.credentialStoreProcessScope);
      let encoded = await this.credentialSecretStore.get(
        PENDING_AUTHORITATIVE_AUTHORITY_KEY,
        'PROVISIONING_MARKER',
      );
      if (encoded === null) {
        const localOwner = this.pendingAuthoritativeAuthorityOwner;
        const confirmedPriorRemoval = owner !== null
          && this.pendingAuthoritativeAuthorityMarkerRemovalAttempted
          && this.pendingAuthoritativeAuthorityMarkerRemovalEncoded === owner.encoded
          && localOwner?.encoded === owner.encoded
          && (!activeOwner || (activeOwner.owner === this.pendingAuthoritativeAuthorityProcessOwner
            && activeOwner.encoded === owner.encoded));
        if (confirmedPriorRemoval) {
          if (!owner || !isPendingAuthoritativeAuthorityScopedMarker(owner.marker)
            || !await pendingAuthoritativeAuthorityMarkerMatches(owner.marker, bootstrap)) {
            throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
          }
          // A previous invocation proved only that the native marker remove
          // reached an exact-null readback.  Before reusing its preallocated
          // peer claim, revalidate the target vault, locator membership, and
          // durable bootstrap/quarantine barrier in this invocation too.
          const locator = await loadActiveVaultSlot(this.secrets);
          const candidatePersisted = bootstrap.killSwitches.mobileAccessDisabled
            ? await this.confirmBootstrapQuarantineBarrier(targetVault, targetVault.scope)
            : await this.confirmBootstrapCandidatePersisted(targetVault, bootstrap);
          if (!locator
            || locator.slot !== targetVault.vaultId
            || !locator.slots.includes(owner.marker.vaultSlot)
            || !locator.slots.includes(targetVault.vaultId)
            || targetVault.scope.companyId !== owner.marker.companyId
            || targetVault.scope.principalId !== owner.marker.principalId
            || !candidatePersisted) {
            throw new Error('MOBILE_PENDING_AUTHORITY_TARGET_MISMATCH');
          }
          // A prior remove/readback cycle may have committed the durable
          // deletion before a native readback error.  Reuse the claim that
          // was preallocated for this finalizer rather than letting end()
          // abort it and fence the freshly staged graph a second time.
          if (transferPeerToken && transferredPeerFence) {
            endMutation.commitPeerClaim({
              owner: this.pendingAuthoritativeAuthorityProcessOwner,
              token: transferPeerToken,
              vaultSlot: targetVault.vaultId,
              vaultHandle: targetVault,
              fence: transferredPeerFence,
            });
          } else if (newPeerClaim) {
            endMutation.commitPeerClaim(newPeerClaim);
            this.pendingAuthoritativeAuthorityMutationPeerRegistered = true;
            this.pendingAuthoritativeAuthorityMutationPeerToken = newPeerClaim.token;
            this.pendingAuthoritativeAuthorityMutationPeerFence = newPeerClaim.fence;
          }
          if (activeOwner?.owner === this.pendingAuthoritativeAuthorityProcessOwner
            && activeOwner.encoded === owner.encoded) {
            owners.delete(this.credentialStoreProcessScope);
          }
          this.pendingAuthoritativeAuthorityOwner = null;
          this.pendingAuthoritativeAuthorityStartOwner = null;
          this.pendingAuthoritativeAuthorityMarkerRemovalAttempted = false;
          this.pendingAuthoritativeAuthorityMarkerRemovalEncoded = null;
          return;
        }
        if (owner !== null || activeOwner) throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_OWNER_MISSING');
        return;
      }
      if (!activeOwner
        || activeOwner.owner !== this.pendingAuthoritativeAuthorityProcessOwner
        || !owner
        || activeOwner.encoded !== owner.encoded) {
        throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
      }
      let effectiveOwner = owner;
      let marker = parsePendingAuthoritativeAuthorityMarker(encoded);
      if (!isPendingAuthoritativeAuthorityScopedMarker(marker)
        || !isPendingAuthoritativeAuthorityScopedMarker(owner.marker)) {
        throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
      }
      if (encoded !== effectiveOwner.encoded
        || !pendingAuthoritativeAuthorityMarkerEquals(marker, owner.marker)
        || !await pendingAuthoritativeAuthorityMarkerMatches(marker, bootstrap)) {
        throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
      }
      const locator = await loadActiveVaultSlot(this.secrets);
      const candidatePersisted = bootstrap.killSwitches.mobileAccessDisabled
        ? await this.confirmBootstrapQuarantineBarrier(targetVault, targetVault.scope)
        : await this.confirmBootstrapCandidatePersisted(targetVault, bootstrap);
      if (!locator
        || locator.slot !== targetVault.vaultId
        || !locator.slots.includes(marker.vaultSlot)
        || !locator.slots.includes(targetVault.vaultId)
        || targetVault.scope.companyId !== marker.companyId
        || targetVault.scope.principalId !== marker.principalId
        || !candidatePersisted) {
        throw new Error('MOBILE_PENDING_AUTHORITY_TARGET_MISMATCH');
      }
      if (marker.vaultSlot !== targetVault.vaultId) {
        // A cold principal recovery can only discover the matching opaque
        // slot by opening the locator candidates. Once that vault proves its
        // scope and becomes active, rotate the same nonce to the exact target
        // before removal; a crash between these writes leaves a valid fence.
        const targetScope = await pendingAuthoritativeAuthorityScopeFrom({
          vaultSlot: targetVault.vaultId,
          principal: bootstrap.principal,
          accountAccess: bootstrap.accountAccess,
          accountAccessRevision: bootstrap.accountAccessRevision,
          authorizationRevision: bootstrap.authorizationRevision,
          facilities: bootstrap.facilities,
          protocolSupport: bootstrap.protocolSupport,
          killSwitches: bootstrap.killSwitches,
          deliveryReadiness: bootstrap.deliveryReadiness,
          offlineLeasePolicy: bootstrap.offlineLeasePolicy,
        });
        marker = marker.version === 2
          ? Object.freeze({
            version: 2 as const,
            kind: 'SCOPED_CANDIDATE' as const,
            nonce: marker.nonce,
            ...targetScope,
          })
          : Object.freeze({
            version: 1 as const,
            nonce: marker.nonce,
            ...targetScope,
          });
        encoded = JSON.stringify(marker);
        await this.credentialSecretStore.set(
          PENDING_AUTHORITATIVE_AUTHORITY_KEY,
          encoded,
          'PROVISIONING_MARKER',
        );
        const reboundReadback = await this.credentialSecretStore.get(
          PENDING_AUTHORITATIVE_AUTHORITY_KEY,
          'PROVISIONING_MARKER',
        );
        if (reboundReadback !== encoded
          || !pendingAuthoritativeAuthorityMarkerEquals(
            parsePendingAuthoritativeAuthorityMarker(reboundReadback ?? ''),
            marker,
          )) {
          throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_COMMIT_FAILED');
        }
        effectiveOwner = Object.freeze({
          marker,
          encoded,
          origin: effectiveOwner.origin,
          ...(effectiveOwner.runtimeOwner ? { runtimeOwner: effectiveOwner.runtimeOwner } : {}),
          ...(effectiveOwner.startOwner ? { startOwner: effectiveOwner.startOwner } : {}),
        });
        owners.set(
          this.credentialStoreProcessScope,
          this.createPendingAuthoritativeAuthorityProcessOwner({
            encoded,
            origin: effectiveOwner.origin,
            ...(effectiveOwner.runtimeOwner ? { runtimeOwner: effectiveOwner.runtimeOwner } : {}),
            ...(effectiveOwner.startOwner ? { startOwner: effectiveOwner.startOwner } : {}),
            ...(activeOwner ? {
              claimToken: activeOwner.claimToken,
              fence: activeOwner.fence,
            } : {}),
          }),
        );
        if (this.pendingAuthoritativeAuthorityOwner?.encoded === owner.encoded) {
          this.pendingAuthoritativeAuthorityOwner = effectiveOwner;
        }
      }
      // Native stores may commit and then reject. Record the exact attempted
      // bytes before awaiting so the next same-runtime unlock can confirm an
      // exact-null readback without mistaking absence for a replacement.
      this.pendingAuthoritativeAuthorityMarkerRemovalAttempted = true;
      this.pendingAuthoritativeAuthorityMarkerRemovalEncoded = effectiveOwner.encoded;
      await this.credentialSecretStore.remove(PENDING_AUTHORITATIVE_AUTHORITY_KEY);
      const readback = await this.credentialSecretStore.get(
        PENDING_AUTHORITATIVE_AUTHORITY_KEY,
        'PROVISIONING_MARKER',
      );
      if (readback !== null) throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_REMOVE_FAILED');
      if (transferPeerToken && transferredPeerFence) {
        endMutation.commitPeerClaim({
          owner: this.pendingAuthoritativeAuthorityProcessOwner,
          token: transferPeerToken,
          vaultSlot: targetVault.vaultId,
          vaultHandle: targetVault,
          fence: transferredPeerFence,
        });
      } else if (newPeerClaim) {
        endMutation.commitPeerClaim(newPeerClaim);
        this.pendingAuthoritativeAuthorityMutationPeerRegistered = true;
        this.pendingAuthoritativeAuthorityMutationPeerToken = newPeerClaim.token;
        this.pendingAuthoritativeAuthorityMutationPeerFence = newPeerClaim.fence;
      }
      owners.delete(this.credentialStoreProcessScope);
      if (this.pendingAuthoritativeAuthorityOwner?.encoded === effectiveOwner.encoded) {
        this.pendingAuthoritativeAuthorityOwner = null;
        this.pendingAuthoritativeAuthorityStartOwner = null;
      }
      this.pendingAuthoritativeAuthorityMarkerRemovalAttempted = false;
      this.pendingAuthoritativeAuthorityMarkerRemovalEncoded = null;
    });
    } finally {
      const receipt = endMutation.end();
      onMutationCompleted?.(receipt);
    }
  }

  /**
   * Logout is the only transition stronger than a pending authority install.
   * Once local closure has removed the refresh credential, deactivated the
   * locator, and closed every vault/query owner, it may retire an orphaned
   * marker without a candidate bootstrap. The exact bytes are captured under
   * the credential coordinator so a retry cannot erase a replacement marker.
   */
  private async clearPendingAuthoritativeAuthorityMarkerForLogout(): Promise<void> {
    if (!this.logoutFenced || !this.logoutOfflineDenyCommitted || !this.logoutRefreshSecretRemoved
      || this.vault !== null || this.pendingVaultLock !== null || this.pendingQueryScopeCleanup !== null) {
      throw new Error('MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE');
    }
    // The outer logout fence owns this process-scope mutation.  Do not start a
    // nested ticket here: a retry must observe the same writer/start epoch
    // until the complete durable closure is finished.
    if (!this.isLogoutPendingAuthorityMutationCurrent()) {
      throw new Error('MOBILE_LOGOUT_MUTATION_OWNER_CONFLICT');
    }
    await this.trackCredentialPublication(async () => {
        if (!this.isLogoutPendingAuthorityMutationCurrent()) {
          throw new Error('MOBILE_LOGOUT_MUTATION_OWNER_CONFLICT');
        }
        if (!this.logoutFenced || !this.logoutOfflineDenyCommitted || !this.logoutRefreshSecretRemoved
          || this.vault !== null || this.pendingVaultLock !== null || this.pendingQueryScopeCleanup !== null) {
          throw new Error('MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE');
        }
        const refreshSecret = await this.credentialSecretStore.get(
          ACTIVE_REFRESH_TOKEN_KEY,
          'REFRESH_TOKEN',
        );
        if (!this.isLogoutPendingAuthorityMutationCurrent()) {
          throw new Error('MOBILE_LOGOUT_MUTATION_OWNER_CONFLICT');
        }
        const locator = await loadActiveVaultSlot(this.secrets);
        if (!this.isLogoutPendingAuthorityMutationCurrent()) {
          throw new Error('MOBILE_LOGOUT_MUTATION_OWNER_CONFLICT');
        }
        if (refreshSecret !== null || locator?.slot) {
          throw new Error('MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE');
        }

        const owners = processPendingAuthoritativeAuthorityOwners();
        const activeOwner = owners.get(this.credentialStoreProcessScope);
        const capturedProcessOwner = this.logoutCapturedPendingAuthorityProcessOwner;
        if (capturedProcessOwner
          && (!this.logoutCapturedPendingAuthorityProcessOwnerFenced
            || !pendingAuthoritativeAuthorityProcessOwnerClaimEquals(activeOwner, capturedProcessOwner))) {
          throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
        }
        const encoded = await this.credentialSecretStore.get(
          PENDING_AUTHORITATIVE_AUTHORITY_KEY,
          'PROVISIONING_MARKER',
        );
        if (!this.isLogoutPendingAuthorityMutationCurrent()) {
          throw new Error('MOBILE_LOGOUT_MUTATION_OWNER_CONFLICT');
        }
        if (this.logoutPendingAuthorityMarker === undefined) {
          // Strong logout is allowed to retire malformed/future bytes after
          // the independent local-closure barriers have committed.  The
          // captured string, not a parsed object, is the CAS identity.
          this.logoutPendingAuthorityMarker = encoded;
        }
        const captured = this.logoutPendingAuthorityMarker;
        const confirmedPriorRemoval = captured !== null
          && this.logoutPendingAuthorityMarkerRemovalAttempted
          && encoded === null;
        if (encoded !== captured && !confirmedPriorRemoval) {
          throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
        }
        if (captured === null) {
          if (activeOwner || this.pendingAuthoritativeAuthorityOwner) {
            throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_OWNER_MISSING');
          }
          return;
        }

        const localOwner = this.pendingAuthoritativeAuthorityOwner;
        if (activeOwner && (activeOwner.owner !== this.pendingAuthoritativeAuthorityProcessOwner
          || activeOwner.encoded !== captured)) {
          throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
        }
        if (localOwner && (!activeOwner || localOwner.encoded !== captured)) {
          throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
        }
        if (!localOwner && activeOwner) {
          throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
        }

        if (encoded !== null) {
          // Native stores may commit and then reject. Record the attempt before
          // awaiting so a later exact-null retry can confirm that partial
          // success without mistaking absence for a replacement marker.
          this.logoutPendingAuthorityMarkerRemovalAttempted = true;
          await this.credentialSecretStore.remove(PENDING_AUTHORITATIVE_AUTHORITY_KEY);
          if (!this.isLogoutPendingAuthorityMutationCurrent()) {
            throw new Error('MOBILE_LOGOUT_MUTATION_OWNER_CONFLICT');
          }
          const readback = await this.credentialSecretStore.get(
            PENDING_AUTHORITATIVE_AUTHORITY_KEY,
            'PROVISIONING_MARKER',
          );
          if (!this.isLogoutPendingAuthorityMutationCurrent()) {
            throw new Error('MOBILE_LOGOUT_MUTATION_OWNER_CONFLICT');
          }
          if (readback !== null) throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_REMOVE_FAILED');
        }
        const ownerAfterRemoval = owners.get(this.credentialStoreProcessScope);
        if (capturedProcessOwner) {
          if (!pendingAuthoritativeAuthorityProcessOwnerClaimEquals(
            ownerAfterRemoval,
            capturedProcessOwner,
          )) {
            throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
          }
          owners.delete(this.credentialStoreProcessScope);
          if (owners.get(this.credentialStoreProcessScope) !== undefined) {
            throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
          }
        } else if (ownerAfterRemoval?.owner === this.pendingAuthoritativeAuthorityProcessOwner
          && ownerAfterRemoval.encoded === captured) {
          owners.delete(this.credentialStoreProcessScope);
        }
        if (localOwner?.encoded === captured) {
          this.pendingAuthoritativeAuthorityOwner = null;
          this.pendingAuthoritativeAuthorityStartOwner = null;
        }
        this.logoutPendingAuthorityMarker = null;
        this.logoutPendingAuthorityMarkerRemovalAttempted = false;
      });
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

  /**
   * A replacement login must not fence an older credential publication while
   * that publication is in its durable set/readback transaction. Waiting for
   * the already-queued flights preserves the atomicity of the older server
   * rotation and lets the new login become the next coordinator owner.
   */
  private async settleCredentialPublicationFlights(): Promise<boolean> {
    while (true) {
      const pending = this.credentialPublicationCoordinator.pendingFlights();
      if (pending.length === 0) return true;
      const outcome = await this.boundedLogoutOperation(Promise.allSettled(pending));
      if (!outcome.settled) {
        // Do not strand a replacement sign-in behind a native operation that
        // never settles. Fence the exact pending queue so a late completion
        // cannot publish the superseded credential after this attempt has
        // failed closed.
        this.credentialPublicationCoordinator.fence();
        return false;
      }
    }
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

  private async closeVaultSessionRetaining(vault: PrincipalVaultSession): Promise<boolean> {
    this.pendingVaultLock = vault;
    try {
      await this.closeVaultSession(vault);
      if (this.pendingVaultLock === vault) this.pendingVaultLock = null;
      return true;
    } catch {
      this.pendingVaultLock = vault;
      return false;
    }
  }

  /**
   * Durable deletion arming is a native/SecureStore transaction, not a
   * cancellable promise. Keep the exact staged vault owned until that
   * transaction settles so a bounded caller cannot retry with a second vault
   * while the first marker write is still in flight.
   */
  private trackDeletionClosureArm(
    receipt: DurableDeletionReceipt,
    vault: PrincipalVaultSession,
  ): TrackedDeletionClosureArm {
    if (this.pendingDeletionRecoveryFlight) {
      throw new Error('MOBILE_DELETION_CLOSURE_BUSY');
    }
    let settled = false;
    let stale = false;
    let staleCloseFlight: Promise<void> | null = null;
    const closeStagedVault = (): Promise<void> => {
      if (!staleCloseFlight) {
        staleCloseFlight = this.closeVaultSessionRetaining(vault).then(() => undefined);
      }
      return staleCloseFlight;
    };
    const armFlight = Promise.resolve().then(() => this.deletionReceiptStore.armLocalClosure(
      receipt,
      this.randomId(),
    ));
    const observed = armFlight.then(
      (marker) => {
        settled = true;
        return marker;
      },
      (error) => {
        settled = true;
        throw error;
      },
    );
    let tracked!: Promise<void>;
    tracked = observed.then(
      () => stale
        ? closeStagedVault()
        : undefined,
      () => stale
        ? closeStagedVault()
        : undefined,
    ).finally(() => {
      if (this.pendingDeletionRecoveryFlight === tracked) {
        this.pendingDeletionRecoveryFlight = null;
      }
    });
    this.pendingDeletionRecoveryFlight = tracked;
    return {
      observed,
      flight: tracked,
      isSettled: () => settled,
      markStale: () => {
        if (stale) return;
        stale = true;
        // Do not wait for a potentially hung marker write before closing the
        // native vault. The marker flight remains tracked for late
        // reconciliation, while this exact handle is fenced immediately.
        void closeStagedVault();
      },
    };
  }

  private stageDeletionRecoveryVault(vault: PrincipalVaultSession): void {
    if (this.vault === vault) this.vault = null;
    this.pendingVaultLock = vault;
    this.authorization = null;
    this.syncEngine = null;
    this.stopSyncProgress();
    this.signer?.destroy();
    this.signer = null;
  }

  private publishDeletionReceiptRecovery(
    receipt: DurableDeletionReceipt,
    error = 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
  ): void {
    this.deletionClosureRecoveryBlocked = true;
    this.activatePrivacyReceipt(receipt, null, 'STATUS_RECOVERY_REQUIRED', true);
    this.publish({ errorCode: error });
  }

  /**
   * Once a deletion receipt has been accepted, no later lifecycle or
   * authority fence may leave the captured SQLCipher handle mounted. Detach
   * the exact handle, fence all capabilities, and retain a bounded close
   * owner for the public recovery retry. The durable receipt remains the
   * source of truth while the local closure is unfinished.
   */
  private async fenceAcceptedDeletionReceipt(
    receipt: DurableDeletionReceipt,
    vault: PrincipalVaultSession,
  ): Promise<void> {
    const ownsVault = this.vault === vault || this.pendingVaultLock === vault;
    if (ownsVault) {
      if (this.vault === vault) this.stageDeletionRecoveryVault(vault);
      else this.pendingVaultLock = vault;
      if (!this.logoutFenced) this.fenceWriteRuntime(false);
      // The accepted receipt is already durable. Do not let a native lock
      // timeout hide the exact handle; closeVaultSessionRetaining keeps it
      // retry-owned for the next foreground/public recovery attempt.
      await this.boundedLogoutOperation(this.closeVaultSessionRetaining(vault));
    } else if (!this.logoutFenced) {
      // lockVault may have detached and successfully closed this exact handle
      // before the server's 202 response arrived. The receipt still owns a
      // security transition even though there is no local pointer left to
      // close, so fence the remaining in-memory authority as well.
      this.fenceWriteRuntime(false);
    }

    this.unbindAuthoritySession();
    try { this.session?.requireSignIn(); } catch { /* The durable fence remains authoritative. */ }
    this.session = null;
    this.api = null;
    this.bootstrap = null;
    this.authorization = null;
    this.syncEngine = null;
    this.signer?.destroy();
    this.signer = null;
    this.loginInstallationId = null;
    this.loginDeviceId = null;

    // Preserve the same durable denial semantics as logout even when the
    // vault owner was already consumed by an earlier lifecycle boundary.
    const fallbackLocator: ActiveVaultSlot = {
      version: 2,
      slot: vault.vaultId,
      slots: [vault.vaultId],
      offlineDeny: null,
    };
    await this.boundedLogoutOperation(
      this.persistOfflineDeny('AUTHORITY_PERSISTENCE_FAILED', fallbackLocator),
    );
    await this.boundedLogoutOperation(
      this.removeRefreshCredentialThroughFence(this.credentialPublicationCoordinator.fence()),
    );
    this.publishDeletionReceiptRecovery(receipt);
  }

  private async retainDeletionRecoveryVault(vault: PrincipalVaultSession): Promise<boolean> {
    if (this.pendingVaultLock && this.pendingVaultLock !== vault) return false;
    if (this.pendingDeletionRecoveryFlight
      && !await this.settlePendingDeletionRecoveryFlight()) return false;
    if (this.pendingDeletionRecoveryFlight) return false;
    const closeAttempt = this.closeVaultSessionRetaining(vault);
    let tracked!: Promise<void>;
    tracked = closeAttempt.then(() => undefined).finally(() => {
      if (this.pendingDeletionRecoveryFlight === tracked) {
        this.pendingDeletionRecoveryFlight = null;
      }
    });
    this.pendingDeletionRecoveryFlight = tracked;
    const outcome = await this.boundedLogoutOperation(closeAttempt);
    return outcome.settled && outcome.value;
  }

  private trackPendingDeletionRecoveryFlight(
    openFlight: Promise<PrincipalVaultSession>,
  ): void {
    if (this.pendingDeletionRecoveryFlight) return;
    let closeFlight!: Promise<void>;
    closeFlight = openFlight.then(
      (lateVault) => this.closeVaultSessionRetaining(lateVault).then(() => undefined),
      () => undefined,
    ).finally(() => {
      if (this.pendingDeletionRecoveryFlight === closeFlight) {
        this.pendingDeletionRecoveryFlight = null;
      }
    });
    this.pendingDeletionRecoveryFlight = closeFlight;
  }

  private async settlePendingDeletionRecoveryFlight(): Promise<boolean> {
    const pending = this.pendingDeletionRecoveryFlight;
    if (!pending) return true;
    return (await this.boundedLogoutOperation(pending)).settled;
  }

  /**
   * A runtime that has published FULL authority is a synchronous peer of any
   * later pending-authority writer in the same process scope. The peer must be
   * detached before the writer reaches its first SecureStore await; otherwise
   * a hot-reload/replacement graph could continue using the old signer while
   * the new graph is being established.
   */
  private registerPendingAuthoritativeAuthorityMutationPeer(
    expected?: Readonly<{ epoch: number; inFlight: number }>,
  ): boolean {
    if (this.pendingAuthoritativeAuthorityMutationPeerRegistered) return true;
    const token = Object.freeze({});
    const fence = () => this.fencePendingAuthoritativeAuthorityMutationPeer();
    const vault = this.vault;
    if (!vault) return false;
    const registered = registerPendingAuthoritativeAuthorityMutationPeer(
      this.credentialStoreProcessScope,
      this.pendingAuthoritativeAuthorityProcessOwner,
      token,
      fence,
      expected,
      { vaultSlot: vault.vaultId, vaultHandle: vault },
    );
    if (registered) {
      this.pendingAuthoritativeAuthorityMutationPeerRegistered = true;
      this.pendingAuthoritativeAuthorityMutationPeerToken = token;
      this.pendingAuthoritativeAuthorityMutationPeerFence = fence;
    }
    return registered;
  }

  private unregisterPendingAuthoritativeAuthorityMutationPeer(): void {
    const token = this.pendingAuthoritativeAuthorityMutationPeerToken;
    if (!this.pendingAuthoritativeAuthorityMutationPeerRegistered || !token) return;
    unregisterPendingAuthoritativeAuthorityMutationPeer(
      this.credentialStoreProcessScope,
      this.pendingAuthoritativeAuthorityProcessOwner,
      token,
    );
    this.pendingAuthoritativeAuthorityMutationPeerRegistered = false;
    this.pendingAuthoritativeAuthorityMutationPeerToken = null;
    this.pendingAuthoritativeAuthorityMutationPeerFence = null;
  }

  private fencePendingAuthoritativeAuthorityMutationPeer(): boolean {
    const active = this.vault;
    const processOwner = processPendingAuthoritativeAuthorityOwners()
      .get(this.credentialStoreProcessScope);
    const processOwnerClaim = processOwner?.owner === this.pendingAuthoritativeAuthorityProcessOwner
      ? processOwner.claimToken
      : null;
    // Detach all core authority synchronously before any cleanup callback or
    // listener can throw.  The pending marker writer must never observe this
    // peer as still privileged while its SecureStore transaction is pending.
    const previousSigner = this.signer;
    const previousSession = this.session;
    const peerToken = this.pendingAuthoritativeAuthorityMutationPeerToken;
    this.vault = null;
    this.bootstrap = null;
    this.api = null;
    this.authorization = null;
    this.syncEngine = null;
    this.signer = null;
    this.unbindAuthoritySession();
    this.session = null;
    this.loginInstallationId = null;
    this.loginDeviceId = null;
    this.authorityBootstrapRefreshRequired = true;
    this.authorityRefreshRequired = null;
    this.authorityRefreshAttempt = null;
    this.pendingVaultLock = active;
    try { previousSession?.requireSignIn(); } catch { /* Core fields are already detached. */ }
    try {
      if (peerToken) {
        unregisterPendingAuthoritativeAuthorityMutationPeer(
          this.credentialStoreProcessScope,
          this.pendingAuthoritativeAuthorityProcessOwner,
          peerToken,
        );
      }
    } catch { /* Exact registry CAS is best-effort. */ }
    this.pendingAuthoritativeAuthorityMutationPeerRegistered = false;
    this.pendingAuthoritativeAuthorityMutationPeerToken = null;
    this.pendingAuthoritativeAuthorityMutationPeerFence = null;
    // A peer and its process-owner claim represent the same runtime graph.
    // Mark the opaque process claim as already fenced so a logout takeover
    // that captures both cannot advance the old runtime generation twice.
    if (processOwnerClaim) {
      this.pendingAuthoritativeAuthorityProcessOwnerFenceClaim = processOwnerClaim;
    }
    let published = true;
    try {
      this.publish({
        phase: this.snapshot.online ? 'LOCKED' : 'LOCKED_OFFLINE',
        principal: null,
        activeFacility: null,
        facilitySelection: {
          status: 'UNAVAILABLE',
          selectedFacilityId: null,
          pendingFacilityId: null,
          revision: null,
        },
        accountAccess: null,
        accountAccessRevision: null,
        workItems: [],
        selectedWorkLocalId: null,
        workSelectionRevision: null,
        cachedWork: null,
        draft: null,
        draftOrigin: 'NONE',
        assignedProjectionState: 'UNAVAILABLE',
        lastSuccessfulSync: null,
        terminalWorkReceipt: null,
        devices: [],
        deviceListState: 'IDLE',
        deviceActionDeviceId: null,
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        leaseExpiresAt: null,
        errorCode: 'MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED',
      });
    } catch {
      published = false;
    }
    // Non-core cleanup is intentionally after the synchronous fence. None of
    // it is allowed to determine whether the replacement may reserve the key.
    // This is a security-owned peer fence.  It is the single generation
    // transition for the takeover; callers must not increment again after the
    // mutation reservation returns.
    try { this.fenceWriteRuntime(false, true); } catch { /* The core fence above stands. */ }
    try { previousSigner?.destroy(); } catch { /* Bounded cleanup retry below. */ }
    try { this.biometricVault?.clearBinding(); } catch { /* Best effort. */ }
    this.stopSyncProgress();
    // Public logout captures this exact vault before fencing its own peer. Let
    // the logout coordinator run preservation transactions before closing the
    // database; an eager close marks SQLite CLOSING and makes those barriers
    // fail. Other takeover/security fences still close eagerly because no
    // logout-owned closure has retained their vault.
    const deferVaultCloseToLogout = this.logoutFencedAuthority?.vault === active;
    if (active && !deferVaultCloseToLogout) {
      void this.closeVaultSession(active).then(() => {
        if (this.pendingVaultLock === active) this.pendingVaultLock = null;
      }).catch(() => {
        this.pendingVaultLock = active;
      });
    }
    return published
      && this.vault === null
      && this.bootstrap === null
      && this.api === null
      && this.session === null
      && this.authorization === null
      && this.syncEngine === null
      && this.signer === null
      && this.snapshot.writeAuthority === 'FROZEN'
      && this.snapshot.leaseState === 'NO_LEASE';
  }

  private fenceWriteRuntime(
    publishState = true,
    securityFence = false,
    // An ordinary sync flight revokes write capability but interrupts nothing: keep the marks of
    // drafts saved in this runtime so they are not reported as recovered work.
    preserveDraftOrigins = false,
  ): number {
    // Once an exact security rejection has synchronously fenced the runtime,
    // unrelated lifecycle callbacks must not advance its owner generation or
    // overwrite the FROZEN snapshot while its durable barriers are pending.
    // Security-owned fences explicitly opt into a new generation; the second
    // parameter is intentionally not a latch-clear switch.
    const securityTransitionAlreadyFenced = this.terminalSecurityTransitionInProgress
      && !securityFence;
    const generation = securityTransitionAlreadyFenced
      ? this.runtimeGeneration
      : ++this.runtimeGeneration;
    this.unregisterPendingAuthoritativeAuthorityMutationPeer();
    this.pendingSigningEnrollmentIdentity = null;
    this.passwordAuthentication = null;
    this.biometricVault?.clearBinding();
    if (!preserveDraftOrigins) this.clearDraftOrigins();
    this.deviceLeaseManager.disarm();
    this.clearPrivacyStatusCredentials();
    this.stopSyncProgress();
    this.clearEvidenceRetryTimers();
    this.authorization = null;
    this.syncEngine = null;
    this.signer?.destroy();
    this.signer = null;
    if (publishState && !securityTransitionAlreadyFenced) {
      this.publish({
        writeAuthority: 'VERIFYING',
        leaseState: 'VERIFYING',
        leaseExpiresAt: null,
        devices: [],
        deviceListState: 'IDLE',
        deviceActionDeviceId: null,
        draftOrigin: 'NONE',
      });
    }
    return generation;
  }

  /**
   * Atomically retires an old assigned-work view when authoritative principal
   * scope contracts.  Durable rows stay in the vault for recovery, but no
   * listener can observe the new identity alongside the old projection or
   * private write authority.
   */
  private createAuthoritativeTransitionOwner(input: {
    oldVault: PrincipalVaultSession;
    generation: number;
    candidateBootstrap?: ReturnTypeOfBootstrap | null;
    session?: MemoryAccessSession | null;
    queryScopeCleaner?: (() => Promise<void> | void) | undefined;
    attempt?: MobileOnlineAttempt | null | undefined;
    authorityRefreshEpoch?: number | null | undefined;
    pendingAuthorityMarker?: PendingAuthoritativeAuthorityOwner | null;
  }): AuthoritativeTransitionOwner {
    let resolveCompletion!: (outcome: AuthoritativeTransitionOutcome) => void;
    const completion = new Promise<AuthoritativeTransitionOutcome>((resolve) => {
      resolveCompletion = resolve;
    });
    return {
      oldVault: input.oldVault,
      oldScope: Object.freeze({ ...input.oldVault.scope }),
      candidateBootstrap: input.candidateBootstrap ?? null,
      generation: input.generation,
      session: input.session ?? this.session,
      queryScopeCleaner: input.queryScopeCleaner ?? this.queryScopeCleaner,
      attempt: input.attempt ?? null,
      authorityRefreshEpoch: input.authorityRefreshEpoch ?? null,
      pendingAuthorityMarker: input.pendingAuthorityMarker ?? null,
      completion,
      resolveCompletion,
      transitionFlight: null,
      lockRequested: false,
      closeRequested: false,
      completed: false,
      closeFlight: null,
    };
  }

  private fenceAuthoritativeScopeContraction(
    bootstrap: ReturnTypeOfBootstrap,
    clearProjection = true,
    publishAuthorityIdentity = true,
    transitionContext?: {
      session?: MemoryAccessSession | null;
      queryScopeCleaner?: (() => Promise<void> | void) | undefined;
      attempt?: MobileOnlineAttempt | null | undefined;
      authorityRefreshEpoch?: number | null | undefined;
      alreadyFencedGeneration?: number;
    },
  ): number {
    const existingOwner = this.authoritativeTransitionOwner;
    const oldVault = this.vault ?? existingOwner?.oldVault ?? null;
    // A verified /me response may have already crossed the security fence
    // before bootstrap returns.  When no vault exists there is no transition
    // owner to carry that generation, so reuse it only when the caller's
    // opaque generation still matches the live runtime.  Every other path
    // keeps the existing owner/CAS or advances a fresh fence.
    const alreadyFencedGeneration = transitionContext?.alreadyFencedGeneration;
    const generation = existingOwner?.generation === this.runtimeGeneration
      ? existingOwner.generation
      : alreadyFencedGeneration !== undefined
        && alreadyFencedGeneration === this.runtimeGeneration
        ? alreadyFencedGeneration
      : this.fenceWriteRuntime(false);
    let owner: AuthoritativeTransitionOwner | null = null;
    if (clearProjection && oldVault && !this.terminalSecurityTransitionInProgress) {
      owner = existingOwner && existingOwner.oldVault === oldVault
        ? existingOwner
        : this.createAuthoritativeTransitionOwner({
          oldVault,
          candidateBootstrap: null,
          generation,
          session: transitionContext?.session ?? this.session,
          queryScopeCleaner: transitionContext?.queryScopeCleaner ?? this.queryScopeCleaner,
          attempt: transitionContext?.attempt ?? null,
          authorityRefreshEpoch: transitionContext?.authorityRefreshEpoch ?? null,
          pendingAuthorityMarker: this.pendingAuthoritativeAuthorityOwner,
        });
      owner.candidateBootstrap = bootstrap;
      owner.pendingAuthorityMarker = this.pendingAuthoritativeAuthorityOwner;
      owner.generation = generation;
      this.authoritativeTransitionOwner = owner;
    }
    const phase = clearProjection && this.vault && !(owner?.closeRequested)
      ? 'STALE_AUTHORIZATION' as const
      : this.snapshot.phase;
    this.publish({
      ...(publishAuthorityIdentity && !(owner?.closeRequested) ? {
        principal: bootstrap.principal,
        accountAccess: bootstrap.accountAccess,
        accountAccessRevision: bootstrap.accountAccessRevision,
      } : {}),
      ...(clearProjection ? {
        activeFacility: null,
        facilitySelection: {
          status: 'UNAVAILABLE' as const,
          selectedFacilityId: null,
          pendingFacilityId: null,
          revision: null,
        },
        workItems: [],
        selectedWorkLocalId: null,
        workSelectionRevision: null,
        cachedWork: null,
        draft: null,
        draftOrigin: 'NONE' as const,
        assignedProjectionState: 'UNAVAILABLE' as const,
        lastSuccessfulSync: null,
      } : {}),
      phase,
      writeAuthority: 'FROZEN',
      leaseState: 'NO_LEASE',
      leaseExpiresAt: null,
      devices: [],
      deviceListState: 'IDLE',
      deviceActionDeviceId: null,
      errorCode: null,
    });
    if (owner && owner.candidateBootstrap) this.beginAuthoritativeTransition(owner);
    return generation;
  }

  private completeAuthoritativeTransition(
    owner: AuthoritativeTransitionOwner,
    outcome: AuthoritativeTransitionOutcome,
  ): void {
    if (owner.completed) return;
    owner.completed = true;
    owner.resolveCompletion(outcome);
    if (!owner.closeRequested && this.authoritativeTransitionOwner === owner) {
      this.authoritativeTransitionOwner = null;
    }
    if (owner.closeRequested) void this.closeAuthoritativeTransitionVault(owner);
  }

  private async runAuthoritativeTransition(
    owner: AuthoritativeTransitionOwner,
  ): Promise<AuthoritativeTransitionOutcome> {
    let outcome: AuthoritativeTransitionOutcome;
    let pendingAuthorityMutationReceipt: PendingAuthoritativeAuthorityMutationReceipt | null = null;
    try {
      const candidateBootstrap = owner.candidateBootstrap;
      if (!candidateBootstrap) {
        // A provisional owner is installed before the first safe /me publish.
        // It cannot commit a candidate graph until bootstrap has been proved;
        // its completion is instead driven by the old-scope barrier in the
        // caller's failure path.
        throw new Error('MOBILE_AUTHORITY_TRANSITION_CANDIDATE_MISSING');
      }
      // The cleaner is part of the old-scope transition owner.  It must settle
      // before durable work begins so a cleanup failure cannot leave an
      // unquarantined candidate graph behind.
      await owner.queryScopeCleaner();
      // Retire the old cache/lease/work authority in its own committed
      // transaction before writing the candidate graph.  A process death
      // between those two transactions therefore sees a quarantined old
      // scope, never an unquarantined cached projection.
      const oldScopeQuarantined = await this.attemptBootstrapQuarantineBarrier({
        vault: owner.oldVault,
        scope: owner.oldScope,
        reason: 'AUTHORITY_PERSISTENCE_FAILED',
      });
      if (!oldScopeQuarantined) {
        const durable = await this.persistAuthorizationFailureBarriers({
          vault: owner.oldVault,
          principal: owner.oldScope,
          denyReason: 'AUTHORITY_PERSISTENCE_FAILED',
          quarantineReason: 'AUTHORITY_PERSISTENCE_FAILED',
        });
        if (!durable.offlineDenyConfirmed && !durable.bootstrapQuarantineConfirmed) {
          this.beginLogoutFence();
          const recoveryIntent = await this.beginConfirmedAuthorizationRecoveryIntent();
          this.enterColdStartLogoutRecovery(
            recoveryIntent,
            null,
            false,
            false,
            'MOBILE_AUTHORITY_PERSISTENCE_FAILED',
          );
          outcome = Object.freeze({
            committed: false,
            recoveryRequired: true,
            pendingAuthorityMutationReceipt: null,
          });
        } else {
          outcome = Object.freeze({
            committed: false,
            recoveryRequired: false,
            pendingAuthorityMutationReceipt: null,
          });
        }
      } else {
        // A terminal mobile-access revocation must not be written back into
        // the retired cache graph.  The candidate's lease IDs may be the
        // same wire IDs as the graph we just quarantined, and reopening that
        // row would make ACCESS_DISABLED depend on a second transaction.
        // The in-memory terminal state is sufficient; the old graph remains
        // durably quarantined and the next relaunch cannot unlock it.
        if (!candidateBootstrap.killSwitches.mobileAccessDisabled) {
          await persistBootstrapCache({
            database: owner.oldVault.database,
            bootstrap: candidateBootstrap,
            receivedMonotonicMs: this.monotonicNow(),
          });
          if (!await this.confirmBootstrapCandidatePersisted(owner.oldVault, candidateBootstrap)) {
            throw new Error('MOBILE_BOOTSTRAP_CACHE_READBACK_FAILED');
          }
        }
        // Keep the pending marker through the complete candidate transition.
        // The caller owns the finalizer after facility, lease, projection and
        // claim work have settled; retiring it here would create a
        // transition-clear-to-configure crash window.
        outcome = Object.freeze({
          committed: true,
          recoveryRequired: false,
          pendingAuthorityMutationReceipt,
        });
      }
    } catch (error) {
      const authorizationFailureCode = safeAuthorizationErrorCode(
        error,
        'MOBILE_AUTHORIZATION_SCOPE_MISMATCH',
      );
      this.terminalSecurityTransitionInProgress = true;
      const durable = await this.persistAuthorizationFailureBarriers({
        vault: owner.oldVault,
        principal: owner.oldScope,
        denyReason: 'AUTHORITY_PERSISTENCE_FAILED',
        quarantineReason: authorizationFailureCode,
      });
      if (!durable.offlineDenyConfirmed && !durable.bootstrapQuarantineConfirmed) {
        this.beginLogoutFence();
        const recoveryIntent = await this.beginConfirmedAuthorizationRecoveryIntent();
        this.enterColdStartLogoutRecovery(
          recoveryIntent,
          null,
          false,
          false,
          'MOBILE_AUTHORITY_PERSISTENCE_FAILED',
        );
        outcome = Object.freeze({
          committed: false,
          recoveryRequired: true,
          pendingAuthorityMutationReceipt: null,
        });
      } else {
        if (!owner.lockRequested && !this.logoutFenced) {
          this.publish({
            phase: 'STALE_AUTHORIZATION',
            writeAuthority: 'FROZEN',
            leaseState: 'NO_LEASE',
            leaseExpiresAt: null,
            lastSuccessfulSync: null,
            errorCode: authorizationFailureCode,
          });
        }
        outcome = Object.freeze({
          committed: false,
          recoveryRequired: false,
          pendingAuthorityMutationReceipt: null,
        });
      }
    } finally {
      if (!this.logoutFenced) this.terminalSecurityTransitionInProgress = false;
    }
    this.completeAuthoritativeTransition(owner, outcome!);
    return outcome!;
  }

  private beginAuthoritativeTransition(owner: AuthoritativeTransitionOwner): Promise<AuthoritativeTransitionOutcome> {
    if (owner.transitionFlight) return owner.transitionFlight;
    let flight!: Promise<AuthoritativeTransitionOutcome>;
    flight = this.runAuthoritativeTransition(owner).finally(() => {
      if (owner.transitionFlight === flight) owner.transitionFlight = null;
    });
    owner.transitionFlight = flight;
    return flight;
  }

  private releaseAuthoritativeTransition(owner: AuthoritativeTransitionOwner): void {
    if (this.authoritativeTransitionOwner === owner) this.authoritativeTransitionOwner = null;
  }

  private requestAuthoritativeTransitionClose(owner: AuthoritativeTransitionOwner): void {
    if (owner.completed) {
      void this.closeAuthoritativeTransitionVault(owner);
      return;
    }
    owner.closeRequested = true;
    if (this.vault === owner.oldVault) {
      this.pendingVaultLock = owner.oldVault;
      this.vault = null;
      this.authorization = null;
      this.syncEngine = null;
      this.stopSyncProgress();
      this.signer?.destroy();
      this.signer = null;
    }
  }

  private async settleProvisionalAuthoritativeTransitionFailure(
    owner: AuthoritativeTransitionOwner,
    error: unknown,
  ): Promise<void> {
    if (owner.completed || owner.candidateBootstrap !== null) return;
    this.terminalSecurityTransitionInProgress = true;
    try {
      try {
        await owner.queryScopeCleaner();
      } catch {
        // The captured cleaner is best-effort here; the durable old-scope
        // barrier below remains mandatory even when query cleanup is broken.
      }
      const durable = await this.persistAuthorizationFailureBarriers({
        vault: owner.oldVault,
        principal: owner.oldScope,
        denyReason: 'AUTHORITY_PERSISTENCE_FAILED',
        quarantineReason: safeAuthorizationErrorCode(
          error,
          'MOBILE_AUTHORIZATION_SCOPE_MISMATCH',
        ),
      });
      if (!durable.offlineDenyConfirmed && !durable.bootstrapQuarantineConfirmed) {
        this.beginLogoutFence();
        const recoveryIntent = await this.beginConfirmedAuthorizationRecoveryIntent();
        this.enterColdStartLogoutRecovery(
          recoveryIntent,
          null,
          false,
          false,
          'MOBILE_AUTHORITY_PERSISTENCE_FAILED',
        );
        this.completeAuthoritativeTransition(owner, { committed: false, recoveryRequired: true });
        return;
      }
      if (!owner.closeRequested && !this.logoutFenced) {
        this.publish({
          phase: 'STALE_AUTHORIZATION',
          writeAuthority: 'FROZEN',
          leaseState: 'NO_LEASE',
          leaseExpiresAt: null,
          lastSuccessfulSync: null,
          errorCode: safeAuthorizationErrorCode(error, 'MOBILE_AUTHORIZATION_SCOPE_MISMATCH'),
        });
      }
      this.completeAuthoritativeTransition(owner, { committed: false, recoveryRequired: false });
    } finally {
      if (!this.logoutFenced) this.terminalSecurityTransitionInProgress = false;
    }
  }

  private async settleAuthoritativeTransition(
    owner: AuthoritativeTransitionOwner,
  ): Promise<AuthoritativeTransitionOutcome> {
    return owner.completion;
  }

  private async closeAuthoritativeTransitionVault(owner: AuthoritativeTransitionOwner): Promise<void> {
    if (owner.closeFlight) return owner.closeFlight;
    let flight!: Promise<void>;
    flight = (async () => {
    const active = owner.oldVault;
    if (this.vault === active) {
      this.pendingVaultLock = active;
      this.vault = null;
      this.authorization = null;
      this.syncEngine = null;
      this.stopSyncProgress();
      this.signer?.destroy();
      this.signer = null;
    }
    this.biometricVault?.clearBinding();
    if (!await this.quiesceLogoutFlights()) return;
    try {
      await this.closeVaultSession(active);
      if (this.pendingVaultLock === active) this.pendingVaultLock = null;
    } catch {
      // Keep the exact handle for the bounded closure retry path.
    }
    })().finally(() => {
      if (owner.closeFlight === flight) owner.closeFlight = null;
      this.releaseAuthoritativeTransition(owner);
    });
    owner.closeFlight = flight;
    return flight;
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
    const hasDeletionClosureRecovery = Boolean(
      this.pendingVaultLock || this.pendingDeletionRecoveryFlight || this.deletionClosureRecoveryBlocked,
    );
    if (this.logoutFenced && hasDeletionClosureRecovery) {
      return this.retryLogoutRecovery();
    }
    // A durable receipt can leave the UI in a privacy-only recovery card
    // without an API/session (for example, a deferred vault close failed).
    // The card's retry action must drive the owned local-closure/start retry;
    // a token refresh is impossible and would strand the exact vault handle.
    if (this.snapshot.phase === 'PRIVACY_STATUS_ONLY'
      && statusSession?.requestState === 'STATUS_RECOVERY_REQUIRED'
      && !token
      && hasDeletionClosureRecovery) {
      return this.start();
    }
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
    const lifecycleGeneration = this.startupLifecycleGeneration;
    const isCurrent = () => generation === this.runtimeGeneration
      && lifecycleGeneration === this.startupLifecycleGeneration
      && this.foreground
      && this.api === api && this.session === session && this.bootstrap === bootstrap && this.vault === vault;
    let stagedVault: PrincipalVaultSession | null = null;
    let recoveredReceipt: DurableDeletionReceipt | null = null;
    const operation = (async () => {
      const durable = await this.deletionReceiptStore.loadForScope(scope);
      if (!isCurrent()) return;
      if (durable.state !== 'READY') throw new Error('MOBILE_DELETION_AUTHORITY_UNAVAILABLE');
      try {
        if (!isCurrent()) return;
        const response = await api.recoverCurrentDeletionRequest();
        if (!isCurrent()) return;
        if (!response.deletionRequest) {
          this.publishDeletionIntentRecovery();
          return;
        }
        const receipt = durable.authority.kind === 'INTENT'
          ? await this.deletionReceiptStore.recoverIntent(durable.authority, response.deletionRequest)
          : await this.deletionReceiptStore.commitStatus(scope, response.deletionRequest);
        recoveredReceipt = receipt;
        if (!isCurrent() && receipt.closureState === 'PENDING' && vault) {
          // The receipt is durable even if an authority listener fenced this
          // operation while /deletion/status was in flight. Close the exact
          // captured vault before exposing retryable privacy recovery.
          await this.fenceAcceptedDeletionReceipt(receipt, vault);
          return;
        }
        if (!isCurrent()) return;
        if (receipt.closureState === 'PENDING' && vault) {
          stagedVault = vault;
          this.stageDeletionRecoveryVault(vault);
          const detachedIsCurrent = () => generation === this.runtimeGeneration
            && lifecycleGeneration === this.startupLifecycleGeneration
            && this.foreground
            && this.api === api
            && this.session === session
            && this.bootstrap === bootstrap
            && this.vault === null
            && this.pendingVaultLock === vault;
          const trackedArm = this.trackDeletionClosureArm(receipt, vault);
          const armOutcome = await this.boundedLogoutOperation(trackedArm.observed);
          if (!armOutcome.settled) {
            // A bounded false outcome covers both a timeout and a settled
            // rejection. Mark the exact staged handle stale for either case
            // before observing the rejection so its close ownership is never
            // lost while the recovery card is published.
            trackedArm.markStale();
            if (trackedArm.isSettled()) await trackedArm.observed;
            if (detachedIsCurrent()) this.publishDeletionReceiptRecovery(receipt);
            return;
          }
          if (!detachedIsCurrent()) {
            trackedArm.markStale();
            await this.retainDeletionRecoveryVault(vault);
            return;
          }
          if (this.pendingDeletionRecoveryFlight === trackedArm.flight) {
            this.pendingDeletionRecoveryFlight = null;
          }
          if (this.pendingVaultLock === vault) this.pendingVaultLock = null;
          const marker = armOutcome.value;
          this.vault = vault;
          stagedVault = null;
          this.logoutClosureDescriptor = null;
          this.prepareLogoutClosureDescriptor();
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
        if (stagedVault) {
          const recoveryVault = stagedVault;
          const lifecycleStillCurrent = generation === this.runtimeGeneration
            && lifecycleGeneration === this.startupLifecycleGeneration
            && this.foreground
            && this.api === api
            && this.session === session
            && this.bootstrap === bootstrap
            && this.vault === null;
          await this.retainDeletionRecoveryVault(recoveryVault);
          stagedVault = null;
          if (lifecycleStillCurrent) {
            const current = recoveredReceipt
              ?? (durable.authority.kind === 'RECEIPT' ? durable.authority : null);
            if (current) this.publishDeletionReceiptRecovery(current);
            else this.publishDeletionIntentRecovery();
            return;
          }
          return;
        }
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

  /**
   * A completed SecureStore call is not enough to prove that the local deny
   * survived a native failure.  Re-read the opaque locator and accept only an
   * absent locator or an explicit offline-deny marker with no active slot.
   */
  private async confirmOfflineDenyBarrier(): Promise<boolean> {
    const outcome = await this.boundedLogoutOperation(
      Promise.resolve().then(() => loadActiveVaultSlot(this.secrets)),
    );
    if (!outcome.settled) return false;
    return outcome.value === null
      || (outcome.value.slot === null && outcome.value.offlineDeny !== null);
  }

  /**
   * Quarantine is confirmed from the exact principal-scoped cache row.  When
   * no cache row exists, require an exact readback showing that no unquarantined
   * offline lease remains; otherwise a missing cache row could hide durable
   * offline authority that was never fenced.
   */
  private async confirmBootstrapQuarantineBarrier(
    vault: PrincipalVaultSession,
    scope: { companyId: string; principalId: string },
  ): Promise<boolean> {
    const cacheOutcome = await this.boundedLogoutOperation(
      vault.database.getFirstAsync<{ quarantined_at: string | null }>(
        `SELECT quarantined_at FROM runtime_bootstrap_cache
         WHERE company_id=? AND principal_id=?`,
        scope.companyId, scope.principalId,
      ),
    );
    if (!cacheOutcome.settled) return false;
    if (cacheOutcome.value !== null) return cacheOutcome.value.quarantined_at !== null;

    const leaseOutcome = await this.boundedLogoutOperation(
      vault.database.getFirstAsync<{ active_leases: number }>(
        `SELECT COUNT(*) AS active_leases FROM offline_lease
         WHERE company_id=? AND principal_id=? AND quarantined_at IS NULL`,
        scope.companyId, scope.principalId,
      ),
    );
    return leaseOutcome.settled
      && leaseOutcome.value !== null
      && leaseOutcome.value.active_leases === 0;
  }

  /**
   * A successful cache transaction is not enough to release an authority
   * marker. Read the exact principal-scoped row back, validate the stored
   * bootstrap graph, and compare every durable field with the candidate that
   * was just installed. This keeps a no-op/partial database adapter from
   * making the next process believe the replacement authority is durable.
   */
  private async confirmBootstrapCandidatePersisted(
    vault: PrincipalVaultSession,
    candidate: ReturnTypeOfBootstrap,
  ): Promise<boolean> {
    const candidateRead = vault.database.getFirstAsync<{
        company_id: string;
        principal_id: string;
        authz_version: number;
        bootstrap_json: string;
        quarantined_at: string | null;
        account_access_mode: string;
        account_access_revision: string | null;
      }>(
        `SELECT company_id,principal_id,authz_version,bootstrap_json,quarantined_at,
         account_access_mode,account_access_revision
         FROM runtime_bootstrap_cache WHERE company_id=? AND principal_id=?`,
        candidate.principal.companyId,
        candidate.principal.principalId,
      );
    const outcome = await this.boundedLogoutOperation(candidateRead);
    const row = outcome.settled ? outcome.value : null;
    if (!row || row.quarantined_at !== null
      || row.company_id !== candidate.principal.companyId
      || row.principal_id !== candidate.principal.principalId
      || row.authz_version !== candidate.principal.authzVersion
      || row.account_access_mode !== candidate.accountAccess.mode
      || row.account_access_revision !== candidate.accountAccessRevision) {
      return false;
    }
    try {
      const persisted = MobileBootstrapV2ResponseSchema.parse(JSON.parse(row.bootstrap_json));
      const expected = MobileBootstrapV2ResponseSchema.parse(candidate);
      // persistBootstrapCache stores the schema-normalized candidate JSON. A
      // JSON equality check therefore covers leases, manifests, capabilities,
      // kill switches, and all other graph fields, not only the marker scope.
      return JSON.stringify(canonicalizeAuthorityValue(persisted))
        === JSON.stringify(canonicalizeAuthorityValue(expected));
    } catch {
      return false;
    }
  }

  private async confirmSessionAuthorityFence(input: {
    vault: PrincipalVaultSession;
    bootstrap: ReturnTypeOfBootstrap;
    accountAccess: MobileAccountAccess;
    accountAccessRevision: string;
  }): Promise<boolean> {
    const { vault, bootstrap, accountAccess, accountAccessRevision } = input;
    const snapshot = await vault.database.getFirstAsync<{
      company_id: string;
      principal_id: string;
      authz_version: number;
      role: string;
      snapshot_json: string;
      account_access_mode: string;
      account_access_revision: string | null;
    }>(
      `SELECT company_id,principal_id,authz_version,role,snapshot_json,
         account_access_mode,account_access_revision
       FROM authorization_snapshot WHERE company_id=? AND principal_id=?`,
      bootstrap.principal.companyId,
      bootstrap.principal.principalId,
    );
    const activeLeases = await vault.database.getFirstAsync<{ active_leases: number }>(
      `SELECT COUNT(*) AS active_leases FROM offline_lease
       WHERE company_id=? AND principal_id=? AND quarantined_at IS NULL`,
      bootstrap.principal.companyId,
      bootstrap.principal.principalId,
    );
    if (!snapshot
      || snapshot.company_id !== bootstrap.principal.companyId
      || snapshot.principal_id !== bootstrap.principal.principalId
      || snapshot.authz_version !== bootstrap.principal.authzVersion
      || snapshot.role !== bootstrap.principal.role
      || snapshot.account_access_mode !== accountAccess.mode
      || snapshot.account_access_revision !== accountAccessRevision
      || !activeLeases
      || activeLeases.active_leases !== 0) return false;
    try {
      return JSON.stringify(canonicalizeAuthorityValue(JSON.parse(snapshot.snapshot_json)))
        === JSON.stringify(canonicalizeAuthorityValue(bootstrap.principal));
    } catch {
      return false;
    }
  }

  private async attemptOfflineDenyBarrier(
    reason: OfflineDenyReason,
    knownLocator?: ActiveVaultSlot | null,
  ): Promise<boolean> {
    await this.boundedLogoutOperation(
      Promise.resolve().then(() => knownLocator === undefined
        ? this.persistOfflineDeny(reason)
        : this.persistOfflineDeny(reason, knownLocator)),
    );
    // Confirmation is deliberately attempted even when the write rejected or
    // timed out: persistOfflineDeny may have completed its clear-alias
    // fail-closed fallback before reporting the bounded failure.
    return this.confirmOfflineDenyBarrier();
  }

  private async attemptBootstrapQuarantineBarrier(input: {
    vault: PrincipalVaultSession;
    scope: { companyId: string; principalId: string } | null;
    reason: string;
  }): Promise<boolean> {
    if (!input.scope) return false;
    await this.boundedLogoutOperation(
      Promise.resolve().then(() => quarantineBootstrapCache(
        input.vault.database,
        input.scope!.companyId,
        input.scope!.principalId,
        input.reason,
      )),
    );
    return this.confirmBootstrapQuarantineBarrier(input.vault, input.scope);
  }

  /**
   * Authorization failures must attempt both durable barriers independently.
   * Each branch confirms its own postcondition, so a resolved promise without
   * durable readback can never authorize a terminal stale-authorization state.
   */
  private async persistAuthorizationFailureBarriers(input: {
    vault: PrincipalVaultSession;
    principal: { companyId: string; principalId: string } | null;
    denyReason: OfflineDenyReason;
    quarantineReason: string;
  }): Promise<AuthorizationDurableBarrierOutcome> {
    const deny = this.attemptOfflineDenyBarrier(input.denyReason).catch(() => false);
    const quarantine = this.attemptBootstrapQuarantineBarrier({
      vault: input.vault,
      scope: input.principal,
      reason: input.quarantineReason,
    }).catch(() => false);
    const [offlineDenyConfirmed, bootstrapQuarantineConfirmed] = await Promise.all([
      deny,
      quarantine,
    ]);
    return Object.freeze({ offlineDenyConfirmed, bootstrapQuarantineConfirmed });
  }

  private async handleVerifiedCandidateAuthorizationScopeFailure(
    error: unknown,
    vault: PrincipalVaultSession,
    options: AuthoritativeOnlineSinkOptions,
    exclusion: Promise<unknown> | undefined,
  ): Promise<string> {
    if (!this.canRunPendingAuthorityInstallSink(options) || this.vault !== vault) {
      throw new Error('MOBILE_PENDING_AUTHORITY_SINK_STALE');
    }
    const code = safeAuthorizationErrorCode(error, 'MOBILE_AUTHORIZATION_SCOPE_MISMATCH');
    const bootstrap = this.bootstrap;
    const session = this.session;
    const pendingOwner = this.pendingAuthoritativeAuthorityOwner;
    const processOwner = processPendingAuthoritativeAuthorityOwners()
      .get(this.credentialStoreProcessScope) ?? null;
    this.terminalSecurityTransitionInProgress = true;
    const terminalGeneration = this.fenceWriteRuntime(false, true);
    this.publish({
      writeAuthority: 'FROZEN', leaseState: 'NO_LEASE', leaseExpiresAt: null,
      devices: [], deviceListState: 'IDLE', deviceActionDeviceId: null, draftOrigin: 'NONE',
    });
    const durable = await this.persistAuthorizationFailureBarriers({
      vault,
      principal: { ...vault.scope },
      denyReason: isExplicitAuthorizationRejection(error)
        ? 'EXPLICIT_AUTH_REJECTION'
        : 'AUTHORITY_PERSISTENCE_FAILED',
      quarantineReason: code,
    });
    if (!durable.offlineDenyConfirmed && !durable.bootstrapQuarantineConfirmed) {
      this.beginLogoutFence();
      const recoveryIntent = await this.beginConfirmedAuthorizationRecoveryIntent();
      this.enterColdStartLogoutRecovery(recoveryIntent, null, false, false, 'MOBILE_AUTHORITY_PERSISTENCE_FAILED');
      return 'MOBILE_AUTHORITY_PERSISTENCE_FAILED';
    }
    if (this.logoutFenced
      || this.runtimeGeneration !== terminalGeneration
      || this.vault !== vault
      || this.bootstrap !== bootstrap
      || this.session !== session
      || this.pendingAuthoritativeAuthorityOwner !== pendingOwner
      || (processOwner !== null && !pendingAuthoritativeAuthorityProcessOwnerClaimEquals(
        processPendingAuthoritativeAuthorityOwners().get(this.credentialStoreProcessScope) ?? null,
        processOwner,
      ))
      || (exclusion && this.unlockFlight?.promise !== exclusion)) {
      return 'MOBILE_PENDING_AUTHORITY_SINK_STALE';
    }
    this.publish({
      phase: 'STALE_AUTHORIZATION', writeAuthority: 'FROZEN', leaseState: 'NO_LEASE',
      leaseExpiresAt: null, errorCode: code,
    });
    this.terminalSecurityTransitionInProgress = false;
    return code;
  }

  private async applyMobileAccessDisabledBarrier(input: {
    vault: PrincipalVaultSession | null;
    scope: { companyId: string; principalId: string } | null;
  }): Promise<{ generation: number; durable: boolean }> {
    this.terminalSecurityTransitionInProgress = true;
    const generation = this.fenceWriteRuntime(false, true);
    const retainedBootstrap = input.vault ? this.bootstrap : null;
    if (!input.vault) this.bootstrap = null;
    this.authorization = null;
    this.syncEngine = null;
    this.stopSyncProgress();
    this.signer?.destroy();
    this.signer = null;
    this.clearDraftOrigins();
    this.publish({
      ...(retainedBootstrap ? {} : {
        principal: null,
        accountAccess: null,
        accountAccessRevision: null,
      }),
      activeFacility: null,
      facilitySelection: {
        status: 'UNAVAILABLE',
        selectedFacilityId: null,
        pendingFacilityId: null,
        revision: null,
      },
      workItems: [],
      selectedWorkLocalId: null,
      workSelectionRevision: null,
      cachedWork: null,
      draft: null,
      draftOrigin: 'NONE',
      assignedProjectionState: 'UNAVAILABLE',
      lastSuccessfulSync: null,
      writeAuthority: 'FROZEN',
      leaseState: 'NO_LEASE',
      leaseExpiresAt: null,
      devices: [],
      deviceListState: 'IDLE',
      deviceActionDeviceId: null,
      errorCode: null,
    });
    let durable = false;
    if (input.vault && input.scope) {
      const barriers = await this.persistAuthorizationFailureBarriers({
        vault: input.vault,
        principal: input.scope,
        denyReason: 'EXPLICIT_AUTH_REJECTION',
        quarantineReason: 'MOBILE_ACCESS_DISABLED',
      });
      durable = barriers.offlineDenyConfirmed || barriers.bootstrapQuarantineConfirmed;
    } else {
      let locator: ActiveVaultSlot | null = null;
      try { locator = await loadActiveVaultSlot(this.secrets); } catch { locator = null; }
      if (locator) durable = await this.attemptOfflineDenyBarrier('EXPLICIT_AUTH_REJECTION', locator);
    }
    if (durable) {
      this.publish({
        phase: 'ACCESS_DISABLED',
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        leaseExpiresAt: null,
        lastSuccessfulSync: null,
        errorCode: 'MOBILE_ACCESS_DISABLED',
      });
    } else {
      this.beginLogoutFence();
      const recoveryIntent = await this.beginConfirmedAuthorizationRecoveryIntent();
      this.enterColdStartLogoutRecovery(
        recoveryIntent,
        null,
        false,
        false,
        'MOBILE_AUTHORITY_PERSISTENCE_FAILED',
      );
    }
    if (!this.logoutFenced) this.terminalSecurityTransitionInProgress = false;
    return { generation, durable };
  }

  /**
   * If both principal-scoped barriers fail, reuse the native begin/read flight
   * established by the synchronous process-poison boundary before exposing
   * local recovery.  No recovery path may schedule a second begin in a later
   * microtask or bind a receipt to a different generation.
   */
  private async beginConfirmedAuthorizationRecoveryIntent(): Promise<LogoutIntentReceipt | null> {
    if (!await this.ensureLogoutIntentFence()) return null;
    const expected = this.logoutIntentReceipt;
    const generation = this.logoutProcessFenceGeneration;
    if (!expected || generation === null || generation !== this.runtimeGeneration) return null;
    const readOutcome = await this.readLogoutIntentFence();
    if (readOutcome.status !== 'READ' || !readOutcome.receipt
      || readOutcome.receipt.version !== expected.version
      || readOutcome.receipt.nonce !== expected.nonce
      || this.logoutIntentGeneration !== generation) {
      return null;
    }
    return expected;
  }

  private boundedLogoutOperation<T>(attempt: Promise<T>): Promise<BoundedLogoutOperation<T>> {
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const deadline = new Promise<BoundedLogoutOperation<T>>((resolve) => {
      timeout = setTimeout(() => resolve({ settled: false }), this.logoutQuiescenceTimeoutMs);
    });
    return Promise.race([
      attempt.then(
        (value): BoundedLogoutOperation<T> => ({ settled: true, value }),
        (): BoundedLogoutOperation<T> => ({ settled: false }),
      ),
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

  private async readLogoutClosureMarker(): Promise<DurableLogoutClosureMarker | null> {
    return this.trackCredentialPublication(async () => {
      const encoded = await this.credentialSecretStore.get(
        LOGOUT_CLOSURE_MARKER_KEY,
        'PROVISIONING_MARKER',
      );
      if (encoded === null) return null;
      return parseLogoutClosureMarker(encoded);
    });
  }

  private async commitLogoutClosureMarker(
    marker: DurableLogoutClosureMarker,
    expectedEncoded?: string,
  ): Promise<void> {
    const encoded = JSON.stringify(marker);
    await this.trackCredentialPublication(async () => {
      const current = await this.credentialSecretStore.get(
        LOGOUT_CLOSURE_MARKER_KEY,
        'PROVISIONING_MARKER',
      );
      // A prior set may have committed the desired bytes before its native
      // promise rejected or its readback response was lost. Treat that exact
      // semantic record as idempotent success before applying the expected
      // old-byte CAS, so a retry cannot mistake our own durable successor for
      // a foreign owner. Any other encoding remains a conflict.
      if (current === encoded) {
        const existing = parseLogoutClosureMarker(current);
        if (!logoutClosureMarkerEquals(existing, marker)) {
          throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_OWNER_CONFLICT');
        }
        return;
      }
      if (expectedEncoded !== undefined) {
        let expectedOwner = current === expectedEncoded;
        if (!expectedOwner && current !== null) {
          // Legacy six-field markers normalize to the current semantic
          // record but retain a different JSON encoding. Once logout owns
          // the process fence, that exact semantic predecessor is safe to
          // migrate as the expected CAS value; unrelated scope/nonce bytes
          // remain a conflict.
          try {
            expectedOwner = logoutClosureMarkerEquals(
              parseLogoutClosureMarker(current),
              parseLogoutClosureMarker(expectedEncoded),
            );
          } catch {
            expectedOwner = false;
          }
        }
        if (!expectedOwner) {
          throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_OWNER_CONFLICT');
        }
      } else if (current !== null) {
        throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_OWNER_CONFLICT');
      }
      await this.credentialSecretStore.set(
        LOGOUT_CLOSURE_MARKER_KEY,
        encoded,
        'PROVISIONING_MARKER',
      );
      const readback = await this.credentialSecretStore.get(
        LOGOUT_CLOSURE_MARKER_KEY,
        'PROVISIONING_MARKER',
      );
      if (readback !== encoded || !logoutClosureMarkerEquals(parseLogoutClosureMarker(readback), marker)) {
        throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_COMMIT_FAILED');
      }
    });
    this.logoutClosureMarker = marker;
  }

  private async armLogoutClosureMarker(
    vault: PrincipalVaultSession,
    nativeNonce: string | null = null,
    closureIdOverride?: string,
  ): Promise<void> {
    const existing = await this.readLogoutClosureMarker();
    const expectedClosureId = closureIdOverride ?? this.logoutClosureDescriptor?.closureId;
    if (existing) {
      if (existing.vaultSlot !== vault.vaultId
        || existing.companyId !== vault.scope.companyId
        || existing.principalId !== vault.scope.principalId
        || (expectedClosureId !== undefined && existing.closureId !== expectedClosureId)
        || (nativeNonce !== null
          && existing.nativeNonce !== null
          && existing.nativeNonce !== nativeNonce)) {
        throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_OWNER_CONFLICT');
      }
      this.logoutClosureMarkerRequired = true;
      this.logoutClosureMarker = existing;
      return;
    }
    const closureId = expectedClosureId ?? this.randomId();
    if (typeof closureId !== 'string' || closureId.length < 1 || closureId.length > 256) {
      throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_INVALID');
    }
    const marker: DurableLogoutClosureMarker = Object.freeze({
      version: 1,
      kind: 'LOGOUT_CLOSURE',
      closureId,
      nativeNonce,
      vaultSlot: vault.vaultId,
      companyId: vault.scope.companyId,
      principalId: vault.scope.principalId,
      completedStages: 0,
    });
    this.logoutClosureMarkerRequired = true;
    // Retain the exact descriptor before the first SecureStore write so a
    // set/readback failure remains retry-owned rather than generating a
    // second closure identity on the next attempt.
    this.logoutClosureMarker = marker;
    await this.commitLogoutClosureMarker(marker);
  }

  private async bindLogoutClosureMarker(receipt: LogoutIntentReceipt): Promise<void> {
    if (!this.logoutClosureMarkerRequired) return;
    const marker = this.logoutClosureMarker;
    if (!marker) throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_MISSING');
    if (marker.nativeNonce === receipt.nonce) return;
    if (marker.nativeNonce !== null) {
      throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_SCOPE_MISMATCH');
    }
    const next = Object.freeze({ ...marker, nativeNonce: receipt.nonce });
    await this.commitLogoutClosureMarker(next, JSON.stringify(marker));
  }

  /**
   * A closure marker is meaningful only when the vault is restart-addressable.
   * Some sparse/in-memory callers provide a vault handle without persisting a
   * locator; writing a marker for those callers would manufacture a recovery
   * obligation that can never be replayed. A persisted locator, on the other
   * hand, is the exact ownership proof that lets cold-start recovery reopen
   * this vault and must therefore be paired with a marker.
   */
  private async shouldArmLogoutClosureMarker(
    vault: PrincipalVaultSession,
  ): Promise<boolean> {
    if (this.logoutClosureMarkerRequired) return true;
    const locator = await this.boundedLogoutOperation(loadActiveVaultSlot(this.secrets));
    if (!locator.settled) throw new Error('MOBILE_LOGOUT_CLOSURE_LOCATOR_UNAVAILABLE');
    if (!locator.value) return false;
    if (!locator.value.slots.includes(vault.vaultId)) {
      // A live runtime can have adopted a vault handle before its locator was
      // refreshed (for example, after an interrupted identity transition).
      // Add that exact opaque slot through the locator's own set/readback
      // contract before arming the marker; otherwise a crash would leave a
      // valid in-memory vault with no restart address.
      await persistActiveVaultSlot(
        this.secrets,
        reserveVaultSlot(locator.value, vault.vaultId),
      );
    }
    return true;
  }

  private async markLogoutClosureStageCompleted(stage: number): Promise<void> {
    if (!this.logoutClosureMarkerRequired) return;
    const marker = this.logoutClosureMarker;
    if (!marker) throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_MISSING');
    if ((marker.completedStages & stage) === stage) return;
    const next = Object.freeze({
      ...marker,
      completedStages: marker.completedStages | stage,
    });
    await this.commitLogoutClosureMarker(next, JSON.stringify(marker));
  }

  private async confirmLogoutClosureMarker(): Promise<void> {
    if (!this.logoutClosureMarkerRequired) return;
    const marker = this.logoutClosureMarker;
    if (!marker) throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_MISSING');
    if (!this.logoutIntentReceipt || marker.nativeNonce !== this.logoutIntentReceipt.nonce) {
      throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_SCOPE_MISMATCH');
    }
    const encoded = JSON.stringify(marker);
    const readback = await this.credentialSecretStore.get(
      LOGOUT_CLOSURE_MARKER_KEY,
      'PROVISIONING_MARKER',
    );
    if (readback !== encoded || !logoutClosureMarkerEquals(parseLogoutClosureMarker(readback), marker)) {
      throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_SCOPE_MISMATCH');
    }
  }

  private async clearLogoutClosureMarker(): Promise<void> {
    if (!this.logoutClosureMarkerRequired) return;
    const marker = this.logoutClosureMarker;
    if (!marker) throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_MISSING');
    const encoded = JSON.stringify(marker);
    const generation = this.logoutProcessFenceGeneration;
    const markCleared = (): boolean => {
      if (!this.logoutFenced || generation === null
        || generation !== this.runtimeGeneration
        || generation !== this.logoutProcessFenceGeneration) return false;
      this.logoutClosureMarker = null;
      this.logoutClosureMarkerRequired = false;
      return true;
    };
    try {
      await this.trackCredentialPublication(async () => {
        const current = await this.credentialSecretStore.get(
          LOGOUT_CLOSURE_MARKER_KEY,
          'PROVISIONING_MARKER',
        );
        if (current === null) throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_MISSING');
        if (current !== encoded || !logoutClosureMarkerEquals(parseLogoutClosureMarker(current), marker)) {
          throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_OWNER_CONFLICT');
        }
        await this.credentialSecretStore.remove(LOGOUT_CLOSURE_MARKER_KEY);
        const readback = await this.credentialSecretStore.get(
          LOGOUT_CLOSURE_MARKER_KEY,
          'PROVISIONING_MARKER',
        );
        if (readback !== null) throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_REMOVE_FAILED');
      });
      if (!markCleared()) throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_REMOVE_FAILED');
    } catch {
      // SecureStore implementations can commit remove and then reject (or
      // lose the readback response). Reconcile once under the same bounded
      // publication contract: null is idempotent success, the exact old
      // bytes remain retry-owned, and any other bytes are a foreign-owner
      // conflict. Never clear the in-memory requirement on an unconfirmed
      // or scope-changed read.
      const readback = await this.boundedLogoutOperation(
        this.trackCredentialPublication(() => this.credentialSecretStore.get(
          LOGOUT_CLOSURE_MARKER_KEY,
          'PROVISIONING_MARKER',
        )),
      );
      if (readback.settled && readback.value === null && markCleared()) return;
      if (readback.settled && readback.value !== null && readback.value !== encoded) {
        throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_OWNER_CONFLICT');
      }
      throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_REMOVE_FAILED');
    }
  }

  /**
   * Re-read the principal-scoped preservation surfaces that a closure stage
   * owns before that stage becomes durable. The update helpers are
   * intentionally write-only; this readback is the restart-safe proof that a
   * crash cannot advance the marker (or clear native intent) after a partial
   * transaction. Evidence is checked only after its own transaction has run;
   * checking it during PENDING_QUEUE would make an otherwise valid two-stage
   * closure fail while the evidence transaction is still outstanding.
   */
  private async confirmLogoutDatabasePreservation(
    vault: PrincipalVaultSession,
    stage: 'PENDING_QUEUE' | 'EVIDENCE',
  ): Promise<void> {
    const { companyId, principalId } = vault.scope;
    // The preceding stage transaction already owns the logout fence and has
    // committed its writes. Read back through the database facade directly so
    // a failed readback does not masquerade as a failed *next* closure stage
    // (and so retry presentation still names the stage that truly failed).
    const pendingQueue = await vault.database.getFirstAsync<{ count: number }>(
      `SELECT count(*) AS count
       FROM sync_batch_runtime r
       JOIN sync_batch b ON b.batch_id=r.batch_id
       WHERE b.company_id=? AND b.principal_id=?
         AND r.state IN ('QUEUED','ACCEPTED','RETRYABLE')`,
      companyId,
      principalId,
    );
    if ((pendingQueue?.count ?? 0) !== 0) {
      throw new Error('MOBILE_LOGOUT_PENDING_QUEUE_READBACK_FAILED');
    }

    const pendingOperations = await vault.database.getFirstAsync<{ count: number }>(
      `SELECT count(*) AS count
       FROM operation_status s
       JOIN operation_envelope e ON e.op_id=s.op_id
       WHERE e.company_id=? AND e.principal_id=?
         AND s.state IN ('QUEUED','ACCEPTED','RETRYABLE')`,
      companyId,
      principalId,
    );
    if ((pendingOperations?.count ?? 0) !== 0) {
      throw new Error('MOBILE_LOGOUT_OPERATION_READBACK_FAILED');
    }

    if (stage === 'EVIDENCE') {
      const mutableEvidence = await vault.database.getFirstAsync<{ count: number }>(
        `SELECT count(*) AS count
         FROM evidence_metadata
         WHERE company_id=? AND principal_id=? AND tombstone=0
           AND sync_state<>'FROZEN'`,
        companyId,
        principalId,
      );
      if ((mutableEvidence?.count ?? 0) !== 0) {
        throw new Error('MOBILE_LOGOUT_EVIDENCE_READBACK_FAILED');
      }
    }
  }

  private async ensureLogoutIntentFence(
    descriptor: LogoutIntentDescriptor | null = this.logoutClosureDescriptor,
  ): Promise<boolean> {
    const generation = this.logoutProcessFenceGeneration ?? this.runtimeGeneration;
    const sharedOperation = this.currentLogoutOperation()
      ?? pendingAuthoritativeAuthorityLogoutOperation(this.credentialStoreProcessScope);
    if (this.logoutIntentReceipt
      && this.logoutIntentGeneration === generation
      && generation === this.runtimeGeneration
      && this.logoutFenced) {
      return (!descriptor || logoutIntentDescriptorMatchesReceipt(descriptor, this.logoutIntentReceipt))
        && (!sharedOperation?.receipt || logoutIntentReceiptEquals(sharedOperation.receipt, this.logoutIntentReceipt));
    }
    if (this.logoutIntentFailureGeneration === generation && this.logoutFenced) return false;
    if (!this.logoutIntentAttempt) {
      let beginResult: Promise<LogoutIntentReceipt>;
      try {
        // Invoke begin synchronously in the reservation call stack. Wrapping
        // its result handles both a native synchronous throw and a thenable
        // without deferring the native call to a later Promise microtask.
        beginResult = Promise.resolve(this.dependencies.logoutIntentFence.begin(descriptor ?? undefined));
      } catch {
        beginResult = Promise.reject(new Error('NATIVE_LOGOUT_INTENT_BEGIN_FAILED'));
      }
      const operation = beginResult.then((receipt) => {
        const boundGeneration = this.logoutProcessFenceGeneration;
        if (boundGeneration === null
          || boundGeneration !== this.runtimeGeneration
          || !this.logoutFenced) {
          this.logoutIntentFailureGeneration = boundGeneration ?? this.runtimeGeneration;
          return false;
        }
        if (sharedOperation?.receipt && !logoutIntentReceiptEquals(sharedOperation.receipt, receipt)) {
          this.logoutIntentFailureGeneration = boundGeneration ?? this.runtimeGeneration;
          return false;
        }
        if (descriptor && !logoutIntentDescriptorMatchesReceipt(descriptor, receipt)) {
          this.logoutIntentFailureGeneration = boundGeneration ?? this.runtimeGeneration;
          return false;
        }
        if (sharedOperation) sharedOperation.receipt = receipt;
        this.logoutIntentReceipt = receipt;
        this.logoutIntentGeneration = boundGeneration;
        this.logoutIntentFailureGeneration = null;
        this.logoutIntentClearedState = null;
        return true;
      }).catch(() => {
        this.logoutIntentFailureGeneration = this.logoutProcessFenceGeneration ?? this.runtimeGeneration;
        return false;
      });
      let tracked!: Promise<boolean>;
      tracked = operation.finally(() => {
        if (this.logoutIntentAttempt === tracked) this.logoutIntentAttempt = null;
      });
      this.logoutIntentAttempt = tracked;
    }
    await this.boundedLogoutBarrier(this.logoutIntentAttempt);
    const boundGeneration = this.logoutProcessFenceGeneration;
    return Boolean(this.logoutIntentReceipt
      && boundGeneration !== null
      && this.logoutIntentGeneration === boundGeneration
      && boundGeneration === this.runtimeGeneration
      && this.logoutFenced
      && (!descriptor || logoutIntentDescriptorMatchesReceipt(descriptor, this.logoutIntentReceipt))
      && (!sharedOperation?.receipt
        || logoutIntentReceiptEquals(sharedOperation.receipt, this.logoutIntentReceipt)));
  }

  private async ensureLogoutIntentFenceReadback(): Promise<boolean> {
    if (!await this.ensureLogoutIntentFence()) return false;
    const expected = this.logoutIntentReceipt;
    const generation = this.logoutProcessFenceGeneration;
    if (!expected) return false;
    const outcome = await this.readLogoutIntentFence();
    return outcome.status === 'READ'
      && outcome.receipt !== null
      && logoutIntentReceiptEquals(outcome.receipt, expected)
      && generation !== null
      && this.logoutFenced
      && generation === this.runtimeGeneration
      && this.logoutIntentGeneration === generation;
  }

  private async readLogoutIntentFence(): Promise<LogoutIntentReadOutcome> {
    if (!this.logoutIntentReadAttempt) {
      let readResult: Promise<LogoutIntentReceipt | null>;
      try {
        // Like begin(), invoke the native read in the current call stack and
        // retain one shared flight for all recovery callers.
        readResult = Promise.resolve(this.dependencies.logoutIntentFence.read());
      } catch {
        readResult = Promise.reject(new Error('NATIVE_LOGOUT_INTENT_READ_FAILED'));
      }
      const operation = readResult.then(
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
    recoveryErrorCode = 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
    requireLogoutClosureMarker = resolveDeletionClosureOnRetry,
    closureMarker: DurableLogoutClosureMarker | null = null,
    deferClosureMarkerRead = false,
    startNativeIntent = true,
  ): void {
    // Cold-start recovery can be entered without a prior in-memory logout
    // call. Reuse the same process poison/ticket boundary as public logout;
    // when beginLogoutFence already ran this is an idempotent retry, so the
    // native receipt is bound to the original post-reservation generation.
    // A legacy marker can be paired with a descriptorless native receipt from
    // the pre-descriptor protocol.  Keep that receipt opaque for this retry;
    // deriving a descriptor from the legacy marker would make the idempotent
    // native begin reject its own existing receipt.  Current native receipts
    // (or a marker-only recovery) still bind the exact scope descriptor.
    if (!this.logoutClosureDescriptor && closureMarker
      && (!receipt || receipt.purpose === 'LOGOUT_CLOSURE')) {
      this.logoutClosureDescriptor = logoutIntentDescriptorFromClosureMarker(closureMarker);
    }
    this.reserveLogoutProcessFence(receipt, false, startNativeIntent);
    const generation = this.logoutProcessFenceGeneration ?? this.runtimeGeneration;
    this.passwordAuthentication = null;
    this.biometricVault?.clearBinding();
    this.logoutIntentReceipt = receipt;
    const sharedOperation = this.currentLogoutOperation();
    if (sharedOperation && receipt) sharedOperation.receipt = receipt;
    this.logoutIntentGeneration = receipt ? generation : null;
    this.logoutIntentClearAttempt = null;
    this.logoutIntentClearedState = null;
    this.deletionClosureMarker = deletionClosureMarker;
    this.deletionClosureRecoveryBlocked = deletionClosureRecoveryBlocked;
    this.coldStartLogoutNeedsDeletionResolution = resolveDeletionClosureOnRetry;
    this.logoutOfflineDenyCommitted = false;
    this.logoutRefreshSecretRemoved = false;
    this.logoutPendingAuthorityMarker = undefined;
    this.logoutPendingAuthorityMarkerRemovalAttempted = false;
    this.logoutClosureMarker = closureMarker;
    // Only a receipt recovered from the ordinary vault-backed logout path is
    // paired with the closure marker.  Authority-persistence fallbacks also
    // use the native receipt as an independent restart fence, but they never
    // armed a vault closure marker and must therefore retain the legacy
    // finishLocalLogout continuation instead of manufacturing an impossible
    // marker-replay obligation.
    this.logoutClosureMarkerRequired = (requireLogoutClosureMarker || closureMarker !== null)
      && deletionClosureMarker === null
      && (receipt !== null || closureMarker !== null || deferClosureMarkerRead);
    this.offlineDenyLatched = true;
    this.passwordSessionMayClearOfflineDeny = false;
    this.pendingDurableLogoutContinuation = deletionClosureMarker && !deletionClosureRecoveryBlocked
      ? () => this.executeLogout(async () => Object.freeze({ deletionAccepted: true }))
      : this.logoutClosureMarkerRequired
        ? () => this.recoverColdStartLogoutClosure()
      : () => this.finishLocalLogout();
    this.publish({
      ...INITIAL_SNAPSHOT,
      phase: 'LOGOUT_RECOVERY_REQUIRED',
      online: this.snapshot.online,
      writeAuthority: 'FROZEN',
      logout: logoutPresentation('LOCAL_RECOVERY_REQUIRED', ['SESSION_SECRET'], null),
      errorCode: recoveryErrorCode,
    });
  }

  private async recoverColdStartLogoutClosure(): Promise<void> {
    const failClosed = (): void => {
      this.pendingDurableLogoutContinuation = () => this.recoverColdStartLogoutClosure();
      this.publishLogoutDurableFenceRecovery();
    };
    if (!this.logoutClosureMarkerRequired) {
      failClosed();
      return;
    }
    let receipt = this.logoutIntentReceipt;
    let recoveryVault: PrincipalVaultSession | null = null;
    try {
      const locatorHasAddressableVault = (locator: ActiveVaultSlot | null): boolean => Boolean(
        locator && (locator.slot !== null || locator.slots.length > 0),
      );
      let marker = await this.readLogoutClosureMarker();
      // Marker-only recovery is the legacy reverse half of the two-store
      // boundary.  Re-read the native fence only after the explicit retry has
      // acquired the process ticket, and require an exact null result before
      // resetting the marker's old nonce.  Startup discovery never mutates the
      // marker and a concurrent native writer remains a hard fail-closed
      // conflict.
      if (!receipt && marker) {
        const nativeProbe = await this.readLogoutIntentFence();
        if (nativeProbe.status !== 'READ' || nativeProbe.receipt !== null) {
          throw new Error('MOBILE_LOGOUT_CLOSURE_NATIVE_PROBE_UNCONFIRMED');
        }
        if (marker.nativeNonce !== null) {
          const reset = Object.freeze({ ...marker, nativeNonce: null });
          await this.commitLogoutClosureMarker(reset, JSON.stringify(marker));
          marker = reset;
          this.logoutClosureMarker = marker;
          this.logoutClosureDescriptor = logoutIntentDescriptorFromClosureMarker(marker);
        }
      }
      if (!receipt) {
        if (!await this.ensureLogoutIntentFence(this.logoutClosureDescriptor)) {
          failClosed();
          return;
        }
        receipt = this.logoutIntentReceipt;
      }
      if (!receipt) {
        failClosed();
        return;
      }
      if (!marker) {
        marker = logoutClosureMarkerFromReceipt(receipt);
        if (marker) {
          // A native descriptor may have been committed synchronously before
          // the SecureStore marker was armed.  If the exact active-vault
          // locator is absent, there is no restart-addressable vault to replay:
          // finish the markerless credential/native closure through the same
          // fenced sparse path.  A locator read error or a non-empty locator
          // is never treated as this safe no-vault case.
          const locatorOutcome = await this.boundedLogoutOperation(loadActiveVaultSlot(this.secrets));
          if (!locatorOutcome.settled) throw new Error('MOBILE_LOGOUT_CLOSURE_LOCATOR_UNAVAILABLE');
          if (!locatorHasAddressableVault(locatorOutcome.value)) {
            this.logoutClosureMarker = null;
            this.logoutClosureMarkerRequired = false;
            await this.completeSparseLogout({
              api: null,
              bootstrap: null,
              queryScopeCleaner: () => undefined,
              serverLogoutTask: null,
              serverLogoutFlight: null,
              session: null,
              signer: null,
              vault: null,
            });
            return;
          }
          this.logoutClosureMarker = marker;
          await this.commitLogoutClosureMarker(marker);
        } else {
          // A descriptorless receipt is the legacy authority-persistence
          // fallback. It carries no vault scope and therefore cannot create a
          // scoped marker-replay obligation. Once the marker read itself has
          // an exact null result, finish through the fenced sparse path even
          // when an old locator alias remains: ensureLogoutDurableFence will
          // write the offline deny and remove the refresh credential without
          // opening that unbound vault. A descriptor-bound receipt follows
          // the branch above and still requires exact scope replay.
          this.logoutClosureMarker = null;
          this.logoutClosureMarkerRequired = false;
          await this.completeSparseLogout({
            api: null,
            bootstrap: null,
            queryScopeCleaner: () => undefined,
            serverLogoutTask: null,
            serverLogoutFlight: null,
            session: null,
            signer: null,
            vault: null,
          });
          return;
        }
      }
      this.logoutClosureMarker = marker;
      // A transient native-read failure can leave a legacy marker on disk,
      // followed by a fresh descriptorless probe receipt on retry.  Never
      // bind that new nonce directly to the old marker: first confirm and
      // clear the probe, reset the marker's nonce through its exact CAS, then
      // reserve a new scope-bound native descriptor and bind it back. A
      // descriptor-bound receipt with a mismatching marker remains a hard
      // conflict and is never rewritten.
      if (receipt.purpose !== 'LOGOUT_CLOSURE'
        && marker.nativeNonce !== null
        && marker.nativeNonce !== receipt.nonce) {
        if (!await this.ensureLogoutIntentFenceReadback()
          || !await this.clearLogoutIntentFence()) {
          throw new Error('MOBILE_LOGOUT_CLOSURE_PROBE_UNCONFIRMED');
        }
        const reset = Object.freeze({ ...marker, nativeNonce: null });
        await this.commitLogoutClosureMarker(reset, JSON.stringify(marker));
        marker = reset;
        this.logoutClosureMarker = marker;
        const descriptor = logoutIntentDescriptorFromClosureMarker(marker);
        this.logoutClosureDescriptor = descriptor;
        if (!await this.ensureLogoutIntentFence(descriptor)
          || !await this.ensureLogoutIntentFenceReadback()) {
          throw new Error('MOBILE_LOGOUT_CLOSURE_DESCRIPTOR_UNCONFIRMED');
        }
        receipt = this.logoutIntentReceipt;
        if (!receipt) throw new Error('MOBILE_LOGOUT_CLOSURE_RECEIPT_MISSING');
      }
      if (marker.nativeNonce === null) {
        await this.bindLogoutClosureMarker(receipt);
        marker = this.logoutClosureMarker ?? marker;
      }
      if (marker.nativeNonce !== receipt.nonce
        || (receipt.purpose === 'LOGOUT_CLOSURE'
          && (!receipt.closureId || marker.closureId !== receipt.closureId
            || marker.vaultSlot !== receipt.vaultSlot
            || marker.companyId !== receipt.companyId
            || marker.principalId !== receipt.principalId))) {
        throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_SCOPE_MISMATCH');
      }
      if (!this.isLogoutPendingAuthorityMutationCurrent()) {
        throw new Error('MOBILE_LOGOUT_MUTATION_OWNER_CONFLICT');
      }
      if (marker.completedStages !== LOGOUT_CLOSURE_REQUIRED_STAGES) {
        const locatorOutcome = await this.boundedLogoutOperation(loadActiveVaultSlot(this.secrets));
        if (!locatorOutcome.settled
          || !locatorOutcome.value
          || !locatorOutcome.value.slots.includes(marker.vaultSlot)) {
          throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_SCOPE_MISMATCH');
        }
        const openFlight = Promise.resolve().then(() => this.dependencies.openVault({
          slot: marker.vaultSlot,
          expectedScope: {
            companyId: marker.companyId,
            principalId: marker.principalId,
          },
          secretStore: this.secrets,
          vaultOpeningAuthority: this.vaultOpeningAuthority,
        }));
        const vaultOutcome = await this.boundedLogoutOperation(openFlight);
        if (!vaultOutcome.settled) {
          this.trackPendingDeletionRecoveryFlight(openFlight);
          failClosed();
          return;
        }
        recoveryVault = vaultOutcome.value;
        if (recoveryVault.vaultId !== marker.vaultSlot
          || recoveryVault.scope.companyId !== marker.companyId
          || recoveryVault.scope.principalId !== marker.principalId) {
          await this.retainDeletionRecoveryVault(recoveryVault);
          recoveryVault = null;
          throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_SCOPE_MISMATCH');
        }
      }
      if (!this.logoutFenced || this.logoutIntentReceipt?.nonce !== receipt.nonce) {
        if (recoveryVault) {
          await this.retainDeletionRecoveryVault(recoveryVault);
          recoveryVault = null;
        }
        throw new Error('MOBILE_LOGOUT_MUTATION_OWNER_CONFLICT');
      }
      this.logoutClosureMarker = marker;
      await this.completeSparseLogout({
        api: null,
        bootstrap: null,
        queryScopeCleaner: () => undefined,
        serverLogoutTask: null,
        serverLogoutFlight: null,
        session: null,
        signer: null,
        vault: recoveryVault,
        forceVaultClose: recoveryVault !== null,
      });
    } catch {
      if (recoveryVault) await this.retainDeletionRecoveryVault(recoveryVault);
      failClosed();
    }
  }

  private async clearLogoutIntentFence(): Promise<boolean> {
    const receipt = this.logoutIntentReceipt;
    const generation = this.logoutIntentGeneration;
    const operation = this.currentLogoutOperation();
    if (!receipt || generation === null
      || generation !== this.runtimeGeneration
      || generation !== this.logoutProcessFenceGeneration
      || !this.logoutFenced
      || !operation
      || operation.receipt === null
      || !logoutIntentReceiptEquals(operation.receipt, receipt)
      || !this.isLogoutPendingAuthorityMutationCurrent()
      || operation.cleanupClaim === null
      || operation.cleanupClaim.runtimeOwner !== this.pendingAuthoritativeAuthorityProcessOwner) {
      return false;
    }
    const applyCleared = (): boolean => {
      if (generation !== this.runtimeGeneration || !this.logoutFenced
        || generation !== this.logoutProcessFenceGeneration) return false;
      this.logoutIntentClearedState = Object.freeze({ generation, nonce: receipt.nonce });
      this.logoutIntentReceipt = null;
      this.logoutIntentGeneration = null;
      if (operation.receipt && logoutIntentReceiptEquals(operation.receipt, receipt)) {
        // A retained logout operation may need a fresh native reservation on a
        // later cleanup retry (for example after a private deletion pointer
        // clear failure). Do not leave the completed receipt attached and make
        // that exact retry look like a conflicting foreign operation.
        operation.receipt = null;
      }
      return true;
    };
    const reconcileClear = async (): Promise<boolean> => {
      const readback = await this.readLogoutIntentFence();
      if (readback.status !== 'READ') return false;
      if (readback.receipt === null) return applyCleared();
      // The exact receipt is still present: the clear is retry-owned. Any
      // different receipt is a foreign native owner and remains fail-closed;
      // neither case may clear the in-memory fence.
      if (!logoutIntentReceiptEquals(readback.receipt, receipt)) {
        this.logoutIntentFailureGeneration = generation;
      }
      return false;
    };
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
    if (!outcome.settled) {
      // A timed-out native clear may still commit after its Promise was
      // abandoned. Read the durable receipt once, but retain the in-flight
      // attempt while it is unresolved so a retry cannot issue a duplicate
      // clear. A confirmed null readback is enough to retire the fence.
      return await reconcileClear();
    }
    if (!outcome.value) {
      if (this.logoutIntentClearAttempt === attempt) this.logoutIntentClearAttempt = null;
      return await reconcileClear();
    }
    if (this.logoutIntentClearAttempt === attempt) this.logoutIntentClearAttempt = null;
    return applyCleared();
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
    const preservePlaintextFailure = this.snapshot.errorCode === 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED';
    this.publish({
      ...INITIAL_SNAPSHOT,
      phase: 'SIGNING_OUT',
      online: this.snapshot.online,
      writeAuthority: 'FROZEN',
      logout: logoutPresentation('LOCAL_RECOVERY_REQUIRED', ['SESSION_SECRET'], false),
      errorCode: preservePlaintextFailure
        ? 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED'
        : 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
    });
  }

  private enterTerminalRefreshState(
    knownLocator?: ActiveVaultSlot | null,
    reason: 'EXPLICIT_AUTH_REJECTION' | 'TERMINAL_REFRESH' = 'TERMINAL_REFRESH',
    leaseState: MobileDeviceLeaseState = 'NO_LEASE',
    callerFlight?: Promise<unknown>,
  ): Promise<void> {
    this.terminalSecurityTransitionInProgress = true;
    this.refreshTerminalLatched = true;
    this.releaseForegroundWaiters();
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
    const quiescenceCallerFlight = callerFlight
      && (callerFlight === this.onlineFlight || callerFlight === this.unlockFlight?.promise)
      ? callerFlight
      : null;
    const concurrentOnlineFlight = this.onlineFlight;
    this.terminalRefreshOriginFlight = originatingOnlineFlight;
    this.terminalRefreshConcurrentOnlineFlight = concurrentOnlineFlight;

    this.fenceWriteRuntime(true, true);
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
        quiescenceCallerFlight
          ? [flight, quiescenceCallerFlight]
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
      this.terminalSecurityTransitionInProgress = false;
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
    const pendingQueryCleanup = this.pendingQueryScopeCleanup;
    if (!this.pendingVaultLock && !pendingQueryCleanup && !this.pendingDeletionRecoveryFlight) return;
    if (!await this.quiesceLogoutFlights(exclusion)) throw new Error('MOBILE_VAULT_CLOSURE_QUIESCENCE_TIMEOUT');
    // A bounded late open may have completed while the quiescence barrier was
    // draining. Re-read ownership after the barrier so a failed late close
    // cannot be overwritten by a fresh vault open.
    const pendingVault = this.pendingVaultLock;
    let cleanupFailure: unknown = null;
    if (pendingQueryCleanup) {
      const cleanupOutcome = await this.boundedLogoutOperation(
        Promise.resolve().then(() => pendingQueryCleanup()),
      );
      if (cleanupOutcome.settled) {
        if (this.pendingQueryScopeCleanup === pendingQueryCleanup) this.pendingQueryScopeCleanup = null;
      } else {
        cleanupFailure = new Error('MOBILE_QUERY_SCOPE_CLEANUP_RETRY_FAILED');
      }
    }
    if (pendingVault) {
      const closeOutcome = await this.boundedLogoutOperation(
        this.closeVaultSession(pendingVault),
      );
      if (closeOutcome.settled) {
        if (this.pendingVaultLock === pendingVault) this.pendingVaultLock = null;
      } else {
        cleanupFailure ??= new Error('MOBILE_VAULT_CLOSURE_RETRY_FAILED');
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
      // An exact authorization rejection already owns the transition.  A
      // subscription callback is not allowed to fence its generation again or
      // start a competing authority-reconciliation flight while the durable
      // deny/quarantine barriers are settling.
      if (this.terminalSecurityTransitionInProgress) return;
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
      const lifecycleGeneration = this.startupLifecycleGeneration;
      const generation = this.fenceWriteRuntime();
      if (!this.foreground || !this.sessionAuthorityMatchesBootstrap(session)) {
        this.authorityBootstrapRefreshRequired = true;
      }
      // Credential rotation and in-memory session authority have already
      // committed atomically. Defer authoritative API/cache publication until
      // the app is foreground again in this same lifecycle epoch.
      if (!this.foreground) return;
      const vault = this.vault;
      const lifecycleGuard = () => this.foreground
        && lifecycleGeneration === this.startupLifecycleGeneration;
      const flight = this.reconcileSessionAuthority(
        session,
        generation,
        accountAccess,
        revision,
        lifecycleGuard,
      )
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
    lifecycleGuard?: () => boolean,
  ): Promise<void> {
    const vault = this.vault;
    const oldVaultScope = vault ? { ...vault.scope } : null;
    let currentGeneration = generation;
    let authoritativeGraphTransitionPending = false;
    // A synchronous subscriber may replace the registered cleaner while the
    // safe authoritative snapshot is being published.  Retain the cleaner
    // belonging to the scope that was active at the transition boundary.
    const queryScopeCleanerAtAuthority = this.queryScopeCleaner;
    let pendingAuthorityMutationSnapshot = pendingAuthoritativeAuthorityMutationSnapshot(
      this.credentialStoreProcessScope,
    );
    const completedPendingAuthorityMutations: PendingAuthoritativeAuthorityMutationReceipt[] = [];
    const capturePendingAuthorityMutation = (
      receipt: PendingAuthoritativeAuthorityMutationReceipt,
    ): void => {
      completedPendingAuthorityMutations.push(receipt);
    };
    const rebindPendingAuthorityMutationSnapshot = (
      baseline: Readonly<{ epoch: number; inFlight: number }>,
    ): void => {
      if (completedPendingAuthorityMutations.length === 0) return;
      let expectedStartEpoch = baseline.epoch + 1;
      let expectedEndEpoch = baseline.epoch;
      const seenTickets = new Set<object>();
      for (const receipt of completedPendingAuthorityMutations) {
        if (seenTickets.has(receipt.ticket)
          || receipt.scope !== this.credentialStoreProcessScope
          || receipt.writer !== this.pendingAuthoritativeAuthorityProcessOwner
          || receipt.startEpoch !== expectedStartEpoch
          || receipt.endEpoch !== receipt.startEpoch + 1
          || receipt.startEpoch !== expectedEndEpoch + 1) {
          completedPendingAuthorityMutations.length = 0;
          return;
        }
        seenTickets.add(receipt.ticket);
        expectedEndEpoch = receipt.endEpoch;
        expectedStartEpoch = receipt.endEpoch + 1;
      }
      const current = pendingAuthoritativeAuthorityMutationState(this.credentialStoreProcessScope);
      if (current.epoch !== expectedEndEpoch || current.inFlight !== 0 || current.writer !== null) {
        completedPendingAuthorityMutations.length = 0;
        return;
      }
      pendingAuthorityMutationSnapshot = Object.freeze({ epoch: expectedEndEpoch, inFlight: 0 });
      completedPendingAuthorityMutations.length = 0;
    };
    const isPendingAuthorityMutationCurrent = (): boolean => {
      const current = pendingAuthoritativeAuthorityMutationState(this.credentialStoreProcessScope);
      return current.epoch === pendingAuthorityMutationSnapshot.epoch && current.inFlight === 0;
    };
    const isCurrent = () => this.isRuntimeGenerationCurrent(currentGeneration, vault, session)
      && (lifecycleGuard?.() ?? true)
      && isPendingAuthorityMutationCurrent();
    let pendingAuthorityStartContext: PendingAuthoritativeAuthorityStartContext | null = null;
    let preDispatchAuthorityAttemptStarted = false;
    let preDispatchAuthorityAttemptCommitted = false;
    let pendingAuthorityMarkerForFinalization: PendingAuthoritativeAuthorityOwner | null = null;
    const reconcileStartOwner = Object.freeze({});
    try {
      if (!isCurrent()) return;
      const installedBootstrap = this.bootstrap;
      const sessionAuthorityChanged = installedBootstrap !== null
        && (!sameAccountAccess(accountAccess, installedBootstrap.accountAccess)
          || accountAccessRevision !== installedBootstrap.accountAccessRevision);
      // A 401 can rotate the session credential without changing its wire
      // authority. During an unlock, that refresh still crosses the durable
      // authority boundary: start the same transaction before the opener's
      // final hydration can close the vault, otherwise a deferred persistence
      // failure would leave the refresh unobserved by the unlock fence.
      const unlockAuthorityRefresh = this.unlockFlight !== null
        && this.snapshot.phase === 'UNLOCKING';
      if (vault && installedBootstrap && (sessionAuthorityChanged || unlockAuthorityRefresh)) {
        // AccessSession has already committed the rotated credential and its
        // account authority before notifying this subscriber. Fence the
        // encrypted graph before any /me or /bootstrap await so a delayed
        // verification (or process loss) cannot reopen the previous FULL
        // lease. The verified bootstrap later replaces this conservative
        // empty-lease graph in one exact transaction.
        authoritativeGraphTransitionPending = true;
        const fenceLeases = unlockAuthorityRefresh && !sessionAuthorityChanged
          ? installedBootstrap.leases
          : [];
        await persistAuthorization({
          database: vault.database,
          principal: installedBootstrap.principal,
          accountAccess,
          accountAccessRevision,
          leases: fenceLeases,
          receivedMonotonicMs: this.monotonicNow(),
        });
        if (sessionAuthorityChanged) {
          const authorityFenceConfirmed = await this.confirmSessionAuthorityFence({
            vault,
            bootstrap: installedBootstrap,
            accountAccess,
            accountAccessRevision,
          });
          if (!authorityFenceConfirmed) {
            throw new Error('MOBILE_AUTHORITY_PERSISTENCE_FAILED');
          }
        }
        if (!isCurrent()) return;
      }
      let authoritativeTransitionHandled = false;
      // Reconciliation is another authoritative /me entry point.  Establish
      // the write-ahead marker before it dispatches, even when a previously
      // mounted vault made the caller look like a harmless local refresh.
      if (!isCurrent()) return;
      this.unregisterPendingAuthoritativeAuthorityMutationPeer();
      // bindAuthoritySession fenced this callback synchronously before the
      // reconciliation flight was created. Reusing that exact generation is
      // important: fencing again here would turn one authority transition
      // into two lifecycle generations and make already-started local work
      // look stale without any intervening owner change.
      if (this.runtimeGeneration !== currentGeneration) return;
      preDispatchAuthorityAttemptStarted = true;
      const markerMutationBaseline = pendingAuthorityMutationSnapshot;
      pendingAuthorityStartContext = await this.ensurePendingAuthorityBeforeNetwork(
        vault,
        reconcileStartOwner,
        capturePendingAuthorityMutation,
      );
      rebindPendingAuthorityMutationSnapshot(markerMutationBaseline);
      preDispatchAuthorityAttemptCommitted = pendingAuthorityStartContext !== null;
      if (!isCurrent()) return;
      const authoritativeSession = await this.loadAuthoritativeSession(
        currentGeneration,
        () => this.isRuntimeGenerationCurrent(currentGeneration, vault, session)
          && (lifecycleGuard?.() ?? true),
        this.api,
        {
          queryScopeCleaner: queryScopeCleanerAtAuthority,
          pendingAuthorityStartContext,
          preDispatchAuthorityFenceGeneration: currentGeneration,
          onPendingAuthorityMutationCompleted: capturePendingAuthorityMutation,
          onAuthoritativeContraction: () => { authoritativeGraphTransitionPending = true; },
        },
      );
      const mutationBaselineAfterAuthorityLoad = pendingAuthorityMutationSnapshot;
      rebindPendingAuthorityMutationSnapshot(mutationBaselineAfterAuthorityLoad);
      if (!authoritativeSession) return;
      currentGeneration = authoritativeSession.generation;
      authoritativeGraphTransitionPending = authoritativeSession.authorityFenced;
      const transitionOwner = this.authoritativeTransitionOwner;
      if (authoritativeSession.scopeContracted
        && transitionOwner?.candidateBootstrap === this.bootstrap) {
        const transitionMutationBaseline = pendingAuthorityMutationSnapshot;
        const transition = await this.settleAuthoritativeTransition(transitionOwner);
        if (transition.committed && transition.pendingAuthorityMutationReceipt) {
          completedPendingAuthorityMutations.push(transition.pendingAuthorityMutationReceipt);
          rebindPendingAuthorityMutationSnapshot(transitionMutationBaseline);
        }
        authoritativeTransitionHandled = true;
        pendingAuthorityMarkerForFinalization = transitionOwner.pendingAuthorityMarker
          ?? authoritativeSession.pendingAuthorityMarker;
        authoritativeGraphTransitionPending = false;
        if (!transition.committed || transitionOwner.closeRequested || this.vault !== vault) return;
      }
      if (!isCurrent()) return;

      const bootstrap = this.bootstrap;
      if (!bootstrap) throw new Error('MOBILE_RUNTIME_NOT_BOOTSTRAPPED');
      if (!sameAccountAccess(accountAccess, bootstrap.accountAccess)
        || accountAccessRevision !== bootstrap.accountAccessRevision) {
        throw new Error('MOBILE_ACCOUNT_AUTHORITY_MISMATCH');
      }
      if (vault && !authoritativeTransitionHandled) {
        // Persist the verified candidate graph only after the safe in-memory
        // install.  This keeps the listener boundary identical to the online
        // path while ensuring a failed write cannot revive the old authority.
        await persistBootstrapCache({
          database: vault.database,
          bootstrap,
          receivedMonotonicMs: this.monotonicNow(),
        });
        if (!await this.confirmBootstrapCandidatePersisted(vault, bootstrap)) {
          throw new Error('MOBILE_BOOTSTRAP_CACHE_READBACK_FAILED');
        }
        pendingAuthorityMarkerForFinalization = authoritativeSession.pendingAuthorityMarker;
        if (authoritativeSession.authorityFenced && !authoritativeSession.scopeContracted) {
          this.publishIdentity(bootstrap);
        }
        authoritativeGraphTransitionPending = false;
        this.authorityBootstrapRefreshRequired = authoritativeSession.pendingAuthorityMarker !== null
          && this.pendingAuthoritativeAuthorityOwner !== null;
        if (!isCurrent()) return;
      }
      if (!isCurrent()) return;
      if (!vault) {
        if (authoritativeSession.authorityFenced && !authoritativeSession.scopeContracted) {
          this.publishIdentity(bootstrap);
        }
        // A no-vault response may only live in memory while its pending
        // receipt is present.  Do not clear the refresh fence until unlock
        // proves the exact candidate graph in the encrypted vault.
        this.authorityBootstrapRefreshRequired = authoritativeSession.pendingAuthorityMarker !== null;
        this.publish({
          accountAccess: bootstrap.accountAccess,
          accountAccessRevision: bootstrap.accountAccessRevision,
          writeAuthority: bootstrap.accountAccess.mode === 'FULL' ? 'UNKNOWN' : 'FROZEN',
          errorCode: null,
        });
        return;
      }
      if (!await this.resolveActiveFacility(currentGeneration, isCurrent)) return;
      if (!isCurrent()) return;
      // The pre-dispatch fence clears the biometric binding together with the
      // signer. Re-bind the exact already-open slot before configure stages
      // the signer again; otherwise the biometric-backed SecureStore wrapper
      // deliberately treats the signing aliases as unavailable.
      await this.bindBiometricSlot({
        slot: vault.vaultId,
        scope: {
          companyId: bootstrap.principal.companyId,
          principalId: bootstrap.principal.principalId,
        },
        prompt: null,
        isCurrent,
      });
      if (!isCurrent()) return;
      await this.configureUnlockedRuntime(
        currentGeneration,
        isCurrent,
        authoritativeSession.scopeContracted,
      );
      if (!isCurrent()) return;
      // A read-only authority graph deliberately freezes in-flight draft rows.
      // Keep the already-mounted draft visible as a stale local recovery view;
      // re-hydrating it from the newly frozen partition would erase that view
      // before the user can finish the online recovery flow.  A runtime with
      // no mounted draft may still refresh its read-only cached projection.
      if (bootstrap.accountAccess.mode !== 'FULL' && this.snapshot.draft !== null) {
        const draft = this.snapshot.draft;
        const evidenceItems = workDraftEvidenceItems(draft);
        if (draft.evidenceItems.length !== evidenceItems.length) {
          this.publish({ draft: { ...draft, evidenceItems } });
        }
      }
      if (bootstrap.accountAccess.mode === 'FULL' || this.snapshot.draft === null) {
        await this.hydrateWork(this.snapshot.online, false, isCurrent);
        if (!isCurrent()) return;
      }
      // Reconcile may have opened a contracted or freshly verified graph, but
      // its marker is still the process-death fence until all facility,
      // lease, projection and claim work above has settled.  Keep this as the
      // single normal finalizer so a crash cannot reopen the old vault between
      // marker retirement and the rest of the authority install.
      if (pendingAuthorityMarkerForFinalization
        && this.pendingAuthoritativeAuthorityOwner !== null) {
        const mutationBaselineBeforeClear = pendingAuthorityMutationSnapshot;
        completedPendingAuthorityMutations.length = 0;
        await this.clearPendingAuthoritativeAuthorityMarker(
          bootstrap,
          vault,
          pendingAuthorityMarkerForFinalization,
          capturePendingAuthorityMutation,
        );
        rebindPendingAuthorityMutationSnapshot(mutationBaselineBeforeClear);
        if (!isCurrent()) return;
        if (this.pendingAuthoritativeAuthorityOwner === null) {
          this.authorityBootstrapRefreshRequired = false;
        }
      }
      if (bootstrap.accountAccess.mode === 'FULL'
        && !this.publishCommittedAuthorityIfCurrent(currentGeneration, isCurrent)) {
        return;
      }
    } catch (error) {
      if (preDispatchAuthorityAttemptStarted && !preDispatchAuthorityAttemptCommitted) {
        if (this.vault === vault && this.session === session) this.publishPendingAuthorityRecovery();
        return;
      }
      const code = errorCode(error);
      if (isPendingAuthorityOwnerConflict(error)) {
        const provisionalTransition = this.authoritativeTransitionOwner;
        if (provisionalTransition?.candidateBootstrap === null
          && provisionalTransition.oldVault === vault) {
          this.completeAuthoritativeTransition(provisionalTransition, {
            committed: false,
            recoveryRequired: false,
          });
        }
        if (this.vault === vault && this.session === session) {
          this.publish({
            phase: 'STALE_AUTHORIZATION',
            writeAuthority: 'FROZEN',
            leaseState: 'NO_LEASE',
            leaseExpiresAt: null,
            errorCode: 'MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED',
          });
        }
        return;
      }
      if (isMobileAccessDisabledRejection(error)) {
        await this.applyMobileAccessDisabledBarrier({
          vault,
          scope: oldVaultScope,
        });
        return;
      }
      const requiresDurableBarrier = authoritativeGraphTransitionPending
        || code.includes('AUTHORIZATION')
        || code.includes('SCOPE');
      if (!requiresDurableBarrier) throw error;

      // Reconcile owns the same fail-closed boundary as executeOnline.  Use
      // only the captured old-vault scope for durable readback; a candidate
      // response must never redirect quarantine to a new principal.
      this.terminalSecurityTransitionInProgress = true;
      const provisionalTransition = this.authoritativeTransitionOwner;
      if (provisionalTransition?.candidateBootstrap === null
        && provisionalTransition.oldVault === vault) {
        // The safe /me publish already fenced the in-memory graph and the
        // provisional owner retained the old vault.  Do not turn the old
        // bootstrap back into a candidate merely because bootstrap failed.
        currentGeneration = provisionalTransition.generation;
      } else if (this.bootstrap) {
        currentGeneration = this.fenceAuthoritativeScopeContraction(this.bootstrap, true);
      } else {
        currentGeneration = this.fenceWriteRuntime(false, true);
        this.publish({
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
          assignedProjectionState: 'UNAVAILABLE',
          lastSuccessfulSync: null,
          phase: 'STALE_AUTHORIZATION',
          writeAuthority: 'FROZEN',
          leaseState: 'NO_LEASE',
          leaseExpiresAt: null,
        });
      }
      const authorizationFailureCode = safeAuthorizationErrorCode(
        error,
        'MOBILE_AUTHORIZATION_SCOPE_MISMATCH',
      );
      try {
        if (vault && oldVaultScope) {
          const durable = await this.persistAuthorizationFailureBarriers({
            vault,
            principal: oldVaultScope,
            denyReason: 'AUTHORITY_PERSISTENCE_FAILED',
            quarantineReason: authorizationFailureCode,
          });
          if (!durable.offlineDenyConfirmed && !durable.bootstrapQuarantineConfirmed) {
            this.beginLogoutFence();
            const recoveryIntent = await this.beginConfirmedAuthorizationRecoveryIntent();
            this.enterColdStartLogoutRecovery(
              recoveryIntent,
              null,
              false,
              false,
              'MOBILE_AUTHORITY_PERSISTENCE_FAILED',
            );
            if (provisionalTransition?.candidateBootstrap === null) {
              this.completeAuthoritativeTransition(provisionalTransition, {
                committed: false,
                recoveryRequired: true,
              });
            }
            return;
          }
        }
        if (provisionalTransition?.candidateBootstrap === null) {
          this.completeAuthoritativeTransition(provisionalTransition, {
            committed: false,
            recoveryRequired: false,
          });
        }
        if (this.isRuntimeGenerationCurrent(currentGeneration, vault, session)) {
          this.publish({
            phase: 'STALE_AUTHORIZATION',
            writeAuthority: 'FROZEN',
            leaseState: 'NO_LEASE',
            leaseExpiresAt: null,
            errorCode: authorizationFailureCode,
          });
        }
      } finally {
        if (!this.logoutFenced) this.terminalSecurityTransitionInProgress = false;
      }
    }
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
      quiesced && previousVault
        ? this.closeVaultSession(previousVault)
        : Promise.resolve(),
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
    if (this.refreshTerminalLatched) {
      return this.terminalRefreshFlight ?? Promise.resolve();
    }
    if (this.startFlight) return this.startFlight;
    const flight = this.executeStart().finally(() => {
      if (this.startFlight === flight) this.startFlight = null;
      this.startupSession = null;
      this.startupSessionLifecycleGeneration = null;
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
    while (true) {
      const startupLifecycleGeneration = this.startupLifecycleGeneration;
      await this.executeStartAttempt(startupLifecycleGeneration);
      if (this.logoutFenced || this.refreshTerminalLatched) return;
      if (startupLifecycleGeneration === this.startupLifecycleGeneration && this.foreground) return;
      await this.waitForForegroundOrInvalidation();
      if (this.logoutFenced || this.refreshTerminalLatched) return;
    }
  }

  private async executeStartAttempt(startupLifecycleGeneration: number): Promise<void> {
    this.startupSessionLifecycleGeneration = startupLifecycleGeneration;
    if (this.refreshTerminalLatched) {
      await this.terminalRefreshFlight;
      return;
    }
    let startGeneration = this.runtimeGeneration;
    const isStartLifecycleCurrent = () => startGeneration === this.runtimeGeneration
      && startupLifecycleGeneration === this.startupLifecycleGeneration
      && !this.logoutFenced;
    const isStartCurrent = () => isStartLifecycleCurrent() && this.foreground;
    // A dispatched authoritative request remains a security signal after the
    // app backgrounds. Keep that signal tied to the exact startup owner while
    // leaving ordinary startup continuations foreground-cancellable. The
    // startup session lifecycle generation is the attempt identity: a later
    // foreground retry replaces it before an older continuation can settle.
    let slot: Awaited<ReturnType<typeof loadActiveVaultSlot>> = null;
    const startupAttemptOwner = Object.freeze({});
    let startupPendingAuthorityContext: PendingAuthoritativeAuthorityStartContext | null = null;
    let startupSecurityOwner: Readonly<{
      generation: number;
      lifecycleGeneration: number;
      session: MemoryAccessSession;
      slot: string;
    }> | null = null;
    const isStartSecurityOwnerCurrent = (): boolean => {
      const owner = startupSecurityOwner;
      return owner !== null
        && !this.logoutFenced
        && !this.refreshTerminalLatched
        && this.runtimeGeneration === owner.generation
        && this.session === owner.session
        && this.startupSession === owner.session
        && this.startupSessionLifecycleGeneration === owner.lifecycleGeneration
        && slot?.slot === owner.slot;
    };
    const isStartCatchCurrent = (): boolean => isStartCurrent()
      && (startupSecurityOwner === null
        || (this.session === startupSecurityOwner.session
          && this.startupSession === startupSecurityOwner.session));
    if (!isStartLifecycleCurrent()) return;
    const pendingLogout = await this.readLogoutIntentFence();
    if (!isStartLifecycleCurrent()) return;
    let plaintextCleanupFailed = false;
    try {
      await this.ensureEvidencePlaintextCleanup();
    } catch {
      plaintextCleanupFailed = true;
    }
    if (!isStartLifecycleCurrent()) return;
    if (pendingLogout.status === 'FAILED') {
      // An unreadable, corrupt, or timed-out native fence is ambiguous. Do not
      // inspect SecureStore until retry owns a canonical durable intent. The
      // retry deliberately reads the marker only after native begin and the
      // process mutation ticket have been re-established.
      this.enterColdStartLogoutRecovery(
        null,
        null,
        false,
        true,
        'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
        true,
        null,
        true,
      );
      if (plaintextCleanupFailed) this.publish({ errorCode: 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED' });
      return;
    }
    const pendingReceipt = pendingLogout.receipt;
    if (pendingReceipt && !plaintextCleanupFailed) {
      // A committed native receipt is already the durable startup signal.
      // Defer SecureStore marker inspection until the explicit recovery owns
      // the process ticket; this keeps startup read-only and closes the
      // receipt/marker split-brain window.
      const receiptClosureMarker = logoutClosureMarkerFromReceipt(pendingReceipt);
      this.enterColdStartLogoutRecovery(
        pendingReceipt,
        null,
        false,
        true,
        'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
        true,
        receiptClosureMarker,
        true,
      );
      return;
    }
    if (plaintextCleanupFailed) {
      // A native receipt is retained even when the plaintext sweep failed;
      // marker reads are deferred until the explicit recovery retry so this
      // startup path never performs credential writes before its fence.
      const receiptClosureMarker = pendingReceipt
        ? logoutClosureMarkerFromReceipt(pendingReceipt)
        : null;
      if (pendingReceipt) {
        this.enterColdStartLogoutRecovery(
          pendingReceipt,
          null,
          false,
          true,
          'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
          true,
          receiptClosureMarker,
          true,
        );
        this.publish({ errorCode: 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED' });
      } else {
        this.publish({
          phase: 'SIGNED_OUT',
          writeAuthority: 'FROZEN',
          errorCode: 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED',
        });
      }
      return;
    }
    // SecureStore closure-marker inspection is an authoritative startup read.
    // Defer it until the lifecycle is foregrounded so a background provider
    // cannot touch credential storage before its explicit retry boundary.
    if (!isStartCurrent()) return;
    let startupClosureMarker: DurableLogoutClosureMarker | null = null;
    try {
      const markerOutcome = await this.boundedLogoutOperation(this.readLogoutClosureMarker());
      if (!markerOutcome.settled) throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_READ_TIMEOUT');
      startupClosureMarker = markerOutcome.value;
    } catch {
      // A malformed or unreadable closure marker is itself a durable logout
      // signal. Keep any native receipt that was read first: a descriptor-bound
      // receipt is enough to reconstruct the marker on the retry path, while a
      // descriptorless receipt remains the legacy authority-persistence
      // fallback. Never drop the receipt and accidentally resume sign-in.
      const receiptClosureMarker = pendingReceipt
        ? logoutClosureMarkerFromReceipt(pendingReceipt)
        : null;
      this.enterColdStartLogoutRecovery(
        pendingReceipt,
        null,
        false,
        true,
        'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
        true,
        receiptClosureMarker,
        true,
      );
      return;
    }
    if (!isStartLifecycleCurrent()) return;
    if (startupClosureMarker) {
      // A marker without a native receipt is the reverse half of the durable
      // two-store boundary (for example, a process death after native clear
      // but before SecureStore marker removal). Startup discovery is strictly
      // read-only: defer the old-nonce reset and descriptor-bound native
      // rebinding until an explicit recovery retry owns the process ticket
      // and performs a fresh native-null readback.
      this.enterColdStartLogoutRecovery(
        null,
        null,
        false,
        false,
        'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
        true,
        startupClosureMarker,
        false,
        false,
      );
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
      const deletionReceipt = deletionAuthority.authority;
      if (deletionAuthority.authority.closureState === 'COMPLETE') {
        try {
          await this.removeRefreshCredentialIfCurrent(isStartCurrent);
        } catch { /* Receipt still denies normal session. */ }
        if (!isStartCurrent()) return;
        this.activatePrivacyReceipt(deletionAuthority.authority, deletionAuthority.credential);
        return;
      }
      try {
        await this.retryPendingVaultClosure();
      } catch {
        this.deletionClosureRecoveryBlocked = true;
        try {
          await this.removeRefreshCredentialIfCurrent(isStartCurrent);
        } catch { /* Receipt remains fail closed. */ }
        if (!isStartCurrent()) return;
        this.activatePrivacyReceipt(deletionAuthority.authority, null, 'STATUS_RECOVERY_REQUIRED', true);
        this.publish({ errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE' });
        return;
      }
      if (!isStartCurrent()) return;
      let recoveredVault: PrincipalVaultSession | null = null;
      const retainRecoveredVault = async (): Promise<boolean> => {
        const opened = recoveredVault;
        if (!opened) return true;
        const closed = await this.retainDeletionRecoveryVault(opened);
        recoveredVault = null;
        return closed;
      };
      let deletionClosureMarker: DurableDeletionClosureMarker | null = null;
      try {
        const locator = await loadActiveVaultSlot(this.secrets);
        if (!isStartCurrent()) return;
        if (!locator?.slot || locator.offlineDeny) throw new Error('MOBILE_DELETION_VAULT_RECOVERY_REQUIRED');
        const slot = locator.slot;
        const openFlight = Promise.resolve().then(() => this.dependencies.openVault({
          slot,
          expectedScope: {
            companyId: deletionAuthority.authority.companyId,
            principalId: deletionAuthority.authority.principalId,
          },
          secretStore: this.secrets,
          vaultOpeningAuthority: this.vaultOpeningAuthority,
        }));
        let openSettled = false;
        const observedOpen = openFlight.then(
          (opened) => { openSettled = true; return opened; },
          (error) => { openSettled = true; throw error; },
        );
        const openOutcome = await this.boundedLogoutOperation(observedOpen);
        if (!openOutcome.settled) {
          if (!openSettled) {
            // Keep the unresolved native opener single-flight. If it later
            // returns a handle, the tracker owns and closes that exact handle
            // before any public retry can start another open.
            this.trackPendingDeletionRecoveryFlight(observedOpen);
            this.deletionClosureRecoveryBlocked = true;
            try {
              await this.removeRefreshCredentialIfCurrent(isStartCurrent);
            } catch { /* Receipt remains fail closed. */ }
            if (!isStartCurrent()) return;
            this.activatePrivacyReceipt(deletionAuthority.authority, null, 'STATUS_RECOVERY_REQUIRED', true);
            this.publish({ errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE' });
            return;
          }
          // A settled rejection is handled by the surrounding recovery catch;
          // awaiting it here preserves the original failure boundary.
          await observedOpen;
        }
        const openedVault = openOutcome.settled ? openOutcome.value : await observedOpen;
        recoveredVault = openedVault;
        // The handle is staged before armLocalClosure. Background and retry
        // paths can therefore close/retain it even while durable arming is
        // still in flight.
        this.pendingVaultLock = openedVault;
        if (!isStartCurrent()) {
          await retainRecoveredVault();
          return;
        }
        if (openedVault.scope.companyId !== deletionAuthority.authority.companyId
          || openedVault.scope.principalId !== deletionAuthority.authority.principalId) {
          this.deletionClosureRecoveryBlocked = true;
          const closed = await retainRecoveredVault();
          if (!closed) {
            throw new Error('MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE');
          }
          throw new Error('MOBILE_DELETION_VAULT_SCOPE_MISMATCH');
        }
        const trackedArm = this.trackDeletionClosureArm(deletionReceipt, openedVault);
        const armOutcome = await this.boundedLogoutOperation(trackedArm.observed);
        if (!armOutcome.settled) {
          // A bounded false outcome covers both a timeout and a settled
          // rejection. The exact handle must enter tracked close ownership in
          // either case; otherwise a fast native rejection can leave the vault
          // open while the recovery card has already been published.
          trackedArm.markStale();
          if (!trackedArm.isSettled()) {
            this.deletionClosureRecoveryBlocked = true;
            try {
              await this.removeRefreshCredentialIfCurrent(isStartCurrent);
            } catch { /* Receipt remains fail closed. */ }
            if (!isStartCurrent()) return;
            this.activatePrivacyReceipt(deletionAuthority.authority, null, 'STATUS_RECOVERY_REQUIRED', true);
            this.publish({ errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE' });
            return;
          }
          // A settled rejection is handled by the surrounding recovery catch.
          await trackedArm.observed;
        }
        if (this.pendingDeletionRecoveryFlight === trackedArm.flight) {
          this.pendingDeletionRecoveryFlight = null;
        }
        if (this.pendingVaultLock === openedVault) this.pendingVaultLock = null;
        deletionClosureMarker = armOutcome.settled ? armOutcome.value : await trackedArm.observed;
        if (!isStartCurrent()) {
          trackedArm.markStale();
          await retainRecoveredVault();
          return;
        }
      } catch {
        await retainRecoveredVault();
        this.deletionClosureRecoveryBlocked = true;
        try {
          await this.removeRefreshCredentialIfCurrent(isStartCurrent);
        } catch { /* Receipt remains fail closed. */ }
        if (!isStartCurrent()) return;
        this.activatePrivacyReceipt(deletionAuthority.authority, null, 'STATUS_RECOVERY_REQUIRED', true);
        this.publish({ errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE' });
        return;
      }
      if (!recoveredVault || !deletionClosureMarker || !isStartCurrent()) {
        await retainRecoveredVault();
        return;
      }
      this.vault = recoveredVault;
      recoveredVault = null;
      this.beginLogoutFence(deletionClosureMarker);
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
      let pendingAuthorityMarker: PendingAuthoritativeAuthorityMarker | null = null;
      try {
        pendingAuthorityMarker = await this.readPendingAuthoritativeAuthorityMarker();
      } catch {
        // A corrupt/unreadable pending receipt is ambiguous.  Keep the
        // process behind the native recovery fence rather than attempting an
        // offline vault open with an unknown authority transition.
        this.beginLogoutFence();
        const recoveryIntent = await this.beginConfirmedAuthorizationRecoveryIntent();
        this.enterColdStartLogoutRecovery(
          recoveryIntent,
          null,
          false,
          false,
          'MOBILE_AUTHORITY_PERSISTENCE_FAILED',
        );
        return;
      }
      // A durable offline-deny is the terminal recovery authority.  Resolve
      // it before the generic pending-authority marker branch so a marker
      // left by an interrupted online transition cannot downgrade the
      // password/journal reauthentication contract on cold start.
      if (slot?.offlineDeny) {
        await this.enterTerminalRefreshState(slot);
        return;
      }
      if (pendingAuthorityMarker && !this.snapshot.online) {
        this.authorityBootstrapRefreshRequired = true;
        this.publish({
          phase: 'LOCKED_OFFLINE',
          online: false,
          principal: null,
          activeFacility: null,
          facilitySelection: {
            status: 'UNAVAILABLE', selectedFacilityId: null, pendingFacilityId: null, revision: null,
          },
          workItems: [], selectedWorkLocalId: null, workSelectionRevision: null,
          cachedWork: null,
          draft: null,
          assignedProjectionState: 'UNAVAILABLE',
          lastSuccessfulSync: null,
          accountAccess: null,
          accountAccessRevision: null,
          writeAuthority: 'UNKNOWN',
          leaseState: 'NO_LEASE',
          leaseExpiresAt: null,
          errorCode: 'MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED',
        });
        return;
      }
      if (this.refreshTerminalLatched) {
        await this.terminalRefreshFlight;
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
      if (this.snapshot.online && slot.slot && !slot.offlineDeny) {
        try {
          const owner = await this.ensurePendingAuthoritativeAuthorityUnscopedMarker(
            slot.slot,
            startupAttemptOwner,
            slot.slots,
          );
          if (!isStartCurrent()) return;
          startupPendingAuthorityContext = Object.freeze({
            owner,
            startOwner: startupAttemptOwner,
          });
        } catch {
          // The write-ahead receipt is a prerequisite for online authority
          // verification. A failed or ambiguous set/readback must not rotate
          // the refresh credential or dispatch /me without a restart fence.
          if (!isStartLifecycleCurrent()) return;
          this.publishPendingAuthorityRecovery();
          return;
        }
      }
      const session = this.startupSession ?? new AccessSession(
        null,
        this.credentialSecretStore,
        (refreshToken) => this.requestSessionRefresh(
          refreshToken,
          () => this.isSessionRefreshLifecycleCurrent(),
        ),
        ACTIVE_REFRESH_TOKEN_KEY,
        this.credentialPublicationCoordinator,
      );
      this.session = session;
      if (!this.startupSession) this.startupSession = session;
      if (!this.snapshot.online) {
        // Bind the restored session without dispatching or refreshing offline.
        // A later online unlock configures its cached vault before the normal
        // authority reconciliation, which requires this session's API client.
        this.api = this.createSessionApi(session);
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
      if (!session.currentAccessToken()) await session.refresh();
      if (!isStartCurrent() || this.session !== session) return;
      startupSecurityOwner = Object.freeze({
        generation: startGeneration,
        lifecycleGeneration: startupLifecycleGeneration,
        session,
        slot: slot.slot,
      });
      const authoritativeSession = await this.loadAuthoritativeSession(
        startGeneration,
        isStartCurrent,
        undefined,
        {
          activeVaultSlot: slot,
          pendingAuthorityStartContext: startupPendingAuthorityContext,
        },
      );
      if (authoritativeSession) {
        startGeneration = authoritativeSession.generation;
        // The marker itself gates offline unlock.  A normal online cold start
        // can proceed directly to the vault commit; forcing a second /me
        // refresh here would turn a harmless first install into a duplicate
        // authority flight before the vault is even opened.
        this.authorityBootstrapRefreshRequired = false;
      }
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
      const explicitAuthorizationRejection = isExplicitAuthorizationRejection(error);
      const securityOwnerCurrent = explicitAuthorizationRejection && isStartSecurityOwnerCurrent();
      if (!isStartCatchCurrent() && !securityOwnerCurrent) return;
      const preResponseTransportFailure = isPreResponseAuthorityTransportFailure(error);
      if (preResponseTransportFailure
        && startupSecurityOwner === null
        && slot?.slot && !this.offlineDenyLatched && !slot.offlineDeny) {
        const transportFallback = await this
          .removePendingAuthoritativeAuthorityMarkerForTransportFallback(
            startupPendingAuthorityContext?.owner ?? this.pendingAuthoritativeAuthorityOwner,
            startupPendingAuthorityContext?.startOwner ?? this.pendingAuthoritativeAuthorityStartOwner,
            isStartCatchCurrent,
          );
        if (transportFallback === 'REMOVED') {
          if (!isStartCatchCurrent()) return;
          this.publish({ phase: 'LOCKED_OFFLINE', online: false, errorCode: 'MOBILE_TRANSPORT_UNAVAILABLE' });
          return;
        }
        if (transportFallback === 'PRESERVE' || transportFallback === 'RECOVERY_REQUIRED') {
          if (!isStartCatchCurrent()) return;
          this.publishPendingAuthorityRecovery();
          return;
        }
      }
      // Once refresh has produced an authenticated session, a transport
      // failure in /me or bootstrap is no longer pre-authority. Keep the
      // write-ahead marker as the restart fence; an ordinary offline fallback
      // here could reopen a cached FULL graph while the replacement authority
      // is unknown. A dispatched refresh that got no server decision is the
      // same case: the request may have reached the server, so the marker stays.
      if ((startupSecurityOwner !== null || !preResponseTransportFailure)
        && this.pendingAuthoritativeAuthorityOwner !== null
        && isOrdinaryTransportOutage(error)) {
        if (!isStartCatchCurrent()) return;
        this.publishPendingAuthorityRecovery();
        return;
      }
      if (isTerminalRefreshFailure(error)
        || (explicitAuthorizationRejection && this.session?.currentState() === 'SIGN_IN_REQUIRED')) {
        await this.enterTerminalRefreshState(
          slot,
          explicitAuthorizationRejection ? 'EXPLICIT_AUTH_REJECTION' : 'TERMINAL_REFRESH',
        );
        return;
      }
      if (isOrdinaryTransportOutage(error)) {
        if (slot?.slot && !this.offlineDenyLatched && !slot.offlineDeny) {
          this.publish({ phase: 'LOCKED_OFFLINE', online: false, errorCode: 'MOBILE_TRANSPORT_UNAVAILABLE' });
          return;
        }
      }
      if (explicitAuthorizationRejection) {
        const durable = await this.attemptOfflineDenyBarrier(
          'EXPLICIT_AUTH_REJECTION',
          slot,
        ).catch(() => false);
        // The barrier may await native SecureStore work. Do not let a logout,
        // newer generation, superseding startup attempt, or session replacement
        // make this old rejection publish over the new owner.
        if (!isStartCatchCurrent() && !isStartSecurityOwnerCurrent()) return;
        if (!durable) {
          // A rejected deny write/readback leaves the old locator eligible for
          // offline unlock.  Establish the independent native restart fence
          // before exposing local recovery; never downgrade this ambiguity to
          // a routable SIGNED_OUT snapshot.
          this.beginLogoutFence();
          const recoveryIntent = await this.beginConfirmedAuthorizationRecoveryIntent();
          if (!recoveryIntent) {
            // The native intent is the preferred restart fence, but an
            // unconfirmed begin/read cannot be treated as durable authority.
            // Remove the refresh credential through the already-owned fence as
            // an independent exact-null fallback.  If that barrier also fails,
            // remain in the bounded durable-fence state below without
            // claiming a confirmed restart receipt.
            const refreshCredentialRemoved = await this
              .removeRefreshCredentialThroughFence(this.logoutCredentialFence!)
              .catch(() => false);
            if (!refreshCredentialRemoved) {
              this.pendingDurableLogoutContinuation = () => this.finishLocalLogout();
              this.publishLogoutDurableFenceRecovery();
              return;
            }
          }
          this.enterColdStartLogoutRecovery(
            recoveryIntent,
            null,
            false,
            false,
            'MOBILE_AUTHORITY_PERSISTENCE_FAILED',
          );
          return;
        }
      }
      this.publish({ phase: 'SIGNED_OUT', errorCode: errorCode(error) });
    }
  }

  async signIn(input: SignInInput): Promise<void> {
    if (this.signInInProgress) throw new Error('MOBILE_AUTHENTICATION_IN_PROGRESS');
    this.signInInProgress = true;
    let pendingSessionLogin: PendingSessionLogin | null = null;
    try {
    if (this.logoutFlight) await this.logoutFlight;
    if (this.logoutFenced || this.pendingLogoutClosure || this.logoutRecoveryHandle
      || this.sparseLogoutSteps.size > 0
      || this.snapshot.phase === 'LOGOUT_RECOVERY_REQUIRED'
      || this.snapshot.phase === 'SERVER_REVOKE_UNCONFIRMED'
      || this.snapshot.phase === 'SIGNING_OUT') {
      throw new Error('MOBILE_LOGOUT_RECOVERY_REQUIRED');
    }
    if (this.terminalSecurityTransitionInProgress) {
      throw new Error('MOBILE_SECURITY_TRANSITION_IN_PROGRESS');
    }
    if (!this.foreground) throw new Error('MOBILE_SIGN_IN_FOREGROUND_REQUIRED');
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
    let signInLifecycleGeneration = this.startupLifecycleGeneration;
    const signInAttemptOwnsLifecycle = () => signInAttempt === this.signInAttempt && !this.logoutFenced;
    const signInAttemptIsCurrent = () => signInAttemptOwnsLifecycle()
      && signInRuntimeGeneration === this.runtimeGeneration;
    const signInDispatchIsCurrent = () => signInAttemptIsCurrent()
      && this.foreground
      && signInLifecycleGeneration === this.startupLifecycleGeneration;
    const resumeSignInAfterNetwork = async (): Promise<boolean> => {
      if (signInDispatchIsCurrent()) return true;
      if (!signInAttemptOwnsLifecycle()) return false;
      await this.waitForForegroundOrInvalidation();
      if (!signInAttemptOwnsLifecycle() || !this.foreground) return false;
      signInLifecycleGeneration = this.startupLifecycleGeneration;
      return true;
    };
    if (this.terminalRefreshFlight) await this.terminalRefreshFlight;
    if (!signInDispatchIsCurrent()) return;
    try {
      await this.retryPendingVaultClosure();
    } catch (error) {
      if (!signInAttemptOwnsLifecycle()) return;
      this.publish({ phase: 'SIGNED_OUT', writeAuthority: 'FROZEN', errorCode: errorCode(error) });
      return;
    }
    if (!signInDispatchIsCurrent()) return;
    if (!this.dependencies.authGateway) {
      this.publish({ phase: 'SIGNED_OUT', errorCode: 'MOBILE_API_ORIGIN_REQUIRED' });
      return;
    }
    const previousSnapshot = this.snapshot;
    const previousLoginInstallationId = this.loginInstallationId;
    const previousLoginDeviceId = this.loginDeviceId;
    const cancelPreDispatchSignIn = (): void => {
      enrollmentChallenge?.challengeKey.destroy();
      enrollmentChallenge = null;
      this.biometricVault.clearBinding();
      this.loginInstallationId = previousLoginInstallationId;
      this.loginDeviceId = previousLoginDeviceId;
      if (!signInAttemptOwnsLifecycle()) return;
      // Do not overwrite a newer authority/recovery publication that raced
      // the stale pre-login continuation.
      if (this.snapshot.phase !== 'AUTHENTICATING') return;
      this.publish({
        ...previousSnapshot,
        phase: previousSnapshot.phase === 'STARTING' || previousSnapshot.phase === 'AUTHENTICATING'
          ? 'SIGNED_OUT' : previousSnapshot.phase,
        errorCode: null,
      });
    };
    this.publish({ phase: 'AUTHENTICATING', errorCode: null, online: true });
    let enrollmentChallenge: Awaited<ReturnType<BiometricVaultController['loadOrCreateSigningEnrollment']>> | null = null;
    let nonSessionCleanupStarted = false;
    let identityTransitionStarted = false;
    let previousVaultToClose: PrincipalVaultSession | null = null;
    let previousVaultClosed = true;
    let previousFlightsQuiesced = false;
    let previousSessionClosed = true;
    let previousSessionToClose: MemoryAccessSession | null = null;
    let loginSession: AccessSession | null = null;
    let loginApi: MobileApiClient | null = null;
    let identityTransitionGeneration = this.runtimeGeneration;
    let loginCredentialCommitStarted = false;
    let loginCredentialCommitted = false;
    let identityDenyCommitted = false;
    let existingLocator: ActiveVaultSlot | null = null;
    let candidateVaultSlot: string | null = null;
    let pendingAuthorityMarker: PendingAuthoritativeAuthorityMarker | null = null;
    let pendingAuthorityStartContext: PendingAuthoritativeAuthorityStartContext | null = null;
    let preDispatchAuthorityAttemptStarted = false;
    let preDispatchAuthorityAttemptCommitted = false;
    try {
      existingLocator = await loadActiveVaultSlot(this.secrets);
      if (!signInDispatchIsCurrent()) {
        cancelPreDispatchSignIn();
        return;
      }
      pendingAuthorityMarker = await this.readPendingAuthoritativeAuthorityMarker();
      if (pendingAuthorityMarker && !existingLocator) {
        throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_OWNER_CONFLICT');
      }
      const installationId = await loadOrCreateInstallationId(this.secrets, this.randomId);
      if (!signInDispatchIsCurrent()) {
        cancelPreDispatchSignIn();
        return;
      }
      enrollmentChallenge = await this.biometricVault.loadOrCreateSigningEnrollment({
        workspace: input.workspace,
        identifier: input.identifier,
      });
      if (!signInDispatchIsCurrent()) {
        cancelPreDispatchSignIn();
        return;
      }
      const workspace = await this.dependencies.authGateway.discoverWorkspace(input.workspace);
      if (!signInAttemptIsCurrent() || !this.foreground
        || signInLifecycleGeneration !== this.startupLifecycleGeneration) {
        cancelPreDispatchSignIn();
        return;
      }
      if (!signInDispatchIsCurrent()) {
        cancelPreDispatchSignIn();
        return;
      }
      let challenge: Awaited<ReturnType<MobilePublicAuthGateway['challenge']>>;
      try {
        if (!signInDispatchIsCurrent()) {
          cancelPreDispatchSignIn();
          return;
        }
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
      if (!signInAttemptIsCurrent()) {
        // Challenge is the last pre-login network boundary. If the app was
        // fenced while it was in flight, unwind the AUTHENTICATING marker so
        // a stale promise cannot leave the sign-in surface spinning forever.
        if (!this.foreground || signInLifecycleGeneration !== this.startupLifecycleGeneration) {
          cancelPreDispatchSignIn();
        }
        return;
      }
      if (!signInDispatchIsCurrent()) {
        cancelPreDispatchSignIn();
        return;
      }
      // Challenge is the last pre-login network boundary.  Only after it has
      // succeeded may password authentication reserve a future vault slot and
      // arm its write-ahead marker; a rejected/aborted challenge must not leave
      // a new durable owner behind.
      existingLocator = await loadActiveVaultSlot(this.secrets);
      pendingAuthorityMarker = await this.readPendingAuthoritativeAuthorityMarker();
      if (pendingAuthorityMarker && !existingLocator) {
        throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_OWNER_CONFLICT');
      }
      candidateVaultSlot = existingLocator?.slot ?? existingLocator?.slots[0] ?? null;
      if (candidateVaultSlot === null) {
        // A first password login still needs a write-ahead slot before the
        // server can accept a SESSION. Reserve the opaque future vault slot
        // durably and carry it through the marker and later unlock; otherwise
        // a process replacement could reopen a newly rotated credential with
        // no slot-bound restart fence.
        const baseLocator = existingLocator ?? {
          version: 2 as const,
          slot: null,
          slots: [] as readonly string[],
          offlineDeny: null,
        };
        let reservedLocator: ActiveVaultSlot | null = null;
        for (let attempt = 0; attempt < 16 && reservedLocator === null; attempt += 1) {
          const candidate = this.randomId();
          try {
            reservedLocator = reserveVaultSlot(baseLocator, candidate);
            candidateVaultSlot = candidate;
          } catch {
            // Keep generation bounded; invalid/random collisions never reach
            // the authentication network boundary.
          }
        }
        if (!reservedLocator || candidateVaultSlot === null) {
          throw new Error('ACTIVE_VAULT_SLOT_GENERATION_FAILED');
        }
        const reserved = reservedLocator;
        await this.trackCredentialPublication(async () => {
          await persistActiveVaultSlot(this.secrets, reserved);
          const confirmed = await loadActiveVaultSlot(this.secrets);
          if (!confirmed
            || confirmed.slot !== null
            || !confirmed.slots.includes(candidateVaultSlot!)) {
            throw new Error('ACTIVE_VAULT_SLOT_COMMIT_FAILED');
          }
          existingLocator = confirmed;
        });
      }
      if (pendingAuthorityMarker && !existingLocator!.slots.includes(pendingAuthorityMarker.vaultSlot)) {
        throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_OWNER_CONFLICT');
      }
      // Password authentication is itself an authority transition.  Arm the
      // same opaque V2 write-ahead receipt immediately before login so a
      // process replacement cannot reopen the previous offline graph between
      // SESSION publication and the first authoritative /me response.
      if (pendingAuthorityMarker || candidateVaultSlot) {
        preDispatchAuthorityAttemptStarted = true;
        const startOwner = Object.freeze({});
        const owner = await this.ensurePendingAuthorityBeforeNetwork(
          null,
          startOwner,
        );
        if (!owner) throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_COMMIT_FAILED');
        pendingAuthorityStartContext = owner;
        preDispatchAuthorityAttemptCommitted = true;
      }
      let resolvePendingSessionLogin!: (result: PendingSessionLoginResult | null) => void;
      let pendingSessionLoginSettled = false;
      let pendingSessionLoginResult: PendingSessionLoginResult | null = null;
      let pendingSessionRevokeRequested = false;
      let pendingSessionRevokeFlight: Promise<unknown> | null = null;
      const pendingSessionResult = new Promise<PendingSessionLoginResult | null>((resolve) => {
        resolvePendingSessionLogin = resolve;
      });
      const authGateway = this.dependencies.authGateway;
      if (!authGateway) throw new Error('MOBILE_API_ORIGIN_REQUIRED');
      const revokeAcceptedSession = (signal?: AbortSignal): Promise<unknown> => {
        const acceptedSession = pendingSessionLoginResult;
        if (!acceptedSession) return Promise.resolve(Object.freeze({ revoked: true as const }));
        if (!pendingSessionRevokeFlight) {
          const flight = (async () => {
            try {
              return await authGateway.logout(acceptedSession.accessToken, signal);
            } catch (error) {
              // The endpoint is exact-session and idempotent: a late retry can
              // observe the already-revoked device after the first response
              // was lost. Do not turn that confirmed terminal state into a
              // second recovery requirement.
              if (error instanceof MobileApiError
                && ((error.status === 404 && error.code === 'MOBILE_DEVICE_NOT_FOUND')
                  || (error.status === 401 && error.code === 'MOBILE_DEVICE_REVOKED'))) {
                return Object.freeze({ revoked: true as const });
              }
              throw error;
            }
          })();
          pendingSessionRevokeFlight = flight;
          void flight.catch(() => {
            if (pendingSessionRevokeFlight === flight) pendingSessionRevokeFlight = null;
          });
        }
        return pendingSessionRevokeFlight;
      };
      pendingSessionLogin = {
        result: pendingSessionResult,
        isSettled: () => pendingSessionLoginSettled,
        requestRevoke: () => {
          pendingSessionRevokeRequested = true;
        },
        revoke: async (signal) => {
          pendingSessionRevokeRequested = true;
          if (!pendingSessionLoginSettled) {
            await pendingSessionResult;
            if (!pendingSessionLoginResult) return Object.freeze({ revoked: true as const });
          }
          return revokeAcceptedSession(signal);
        },
      };
      this.pendingSessionLogin = pendingSessionLogin;
      let login: Awaited<ReturnType<MobilePublicAuthGateway['login']>>;
      try {
        login = await authGateway.login({
          challengeToken: challenge.challengeToken,
          identifier: input.identifier,
          password: input.password,
        });
      } catch (error) {
        pendingSessionLoginSettled = true;
        resolvePendingSessionLogin(null);
        throw error;
      }
      pendingSessionLoginSettled = true;
      pendingSessionLoginResult = login.outcome === 'SESSION' ? login : null;
      resolvePendingSessionLogin(pendingSessionLoginResult);
      // Logout may have already completed its sparse server step while the
      // login response was still pending. A late accepted SESSION still needs
      // its exact server-side compensation, but must never re-enter local
      // authority publication.
      if (pendingSessionRevokeRequested && pendingSessionLoginResult) {
        const lateServerRevoke = this.createSparseServerLogoutTask(revokeAcceptedSession, null);
        void lateServerRevoke().catch(() => {
          void this.publishLateSessionRevocationRecovery(signInAttempt, lateServerRevoke);
        });
      }
      if (!signInAttemptOwnsLifecycle()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      if (login.outcome === 'RESTRICTED') {
        if (!(await resumeSignInAfterNetwork())) return;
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
        if (!(await resumeSignInAfterNetwork())) return;
        this.clearPendingSigningEnrollmentIdentity(signInAttempt);
        nonSessionCleanupStarted = true;
        signInRuntimeGeneration = await this.clearRuntimeForNonSessionOutcome('PRIVACY_ONLY');
        if (!(await resumeSignInAfterNetwork())) return;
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
        if (!(await resumeSignInAfterNetwork())) return;
        if (!signInAttemptIsCurrent() || this.snapshot.phase !== 'PRIVACY_STATUS_ONLY') return;
        await this.refreshPrivacyStatus();
        return;
      }
      // A SESSION response is an accepted credential-rotation boundary. The
      // refresh credential must be durably owned before any foreground waiter:
      // the server may already have invalidated the previous refresh token.
      loginSession = new AccessSession(
        null,
        this.credentialSecretStore,
        (refreshToken) => this.requestSessionRefresh(
          refreshToken,
          () => this.isSessionRefreshLifecycleCurrent(),
        ),
        ACTIVE_REFRESH_TOKEN_KEY,
        this.credentialPublicationCoordinator,
      );
      loginApi = this.createSessionApi(loginSession);
      previousSessionToClose = this.session;
      previousVaultToClose = this.vault;
      previousVaultClosed = previousVaultToClose === null;
      previousSessionClosed = previousSessionToClose === null;
      loginCredentialCommitStarted = true;
      // The shared credential coordinator must fence A before B publishes: an
      // old AccessSession.requireSignIn() itself raises a coordinator fence,
      // so closing A after B would invalidate B's freshly committed owner.
      // This local fence is synchronous and network-free; the accepted B
      // credential is still durably committed before any API continuation.
      identityTransitionGeneration = this.fenceWriteRuntime();
      signInRuntimeGeneration = identityTransitionGeneration;
      identityTransitionStarted = true;
      this.unbindAuthoritySession();
      if (previousSessionToClose) {
        previousSessionToClose.requireSignIn();
        previousSessionClosed = true;
      }
      if (previousVaultToClose) {
        this.pendingVaultLock = previousVaultToClose;
        if (this.vault === previousVaultToClose) this.vault = null;
      }
      this.api = null;
      this.bootstrap = null;
      this.session = null;
      if (!(await this.settleCredentialPublicationFlights())) {
        throw new Error('MOBILE_ACTIVE_REFRESH_CREDENTIAL_QUIESCENCE_TIMEOUT');
      }
      if (!signInAttemptOwnsLifecycle()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      await this.publishSessionLogin(loginSession, login, signInAttemptOwnsLifecycle);
      loginCredentialCommitted = true;
      if (!signInAttemptOwnsLifecycle()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      if (!loginSession || !loginApi) throw new Error('MOBILE_LOGIN_SESSION_UNAVAILABLE');
      const session = loginSession;
      const api = loginApi;
      // Expose only the newly authenticated in-memory owner after its exact
      // durable publication. AppState can now pause the post-login pipeline
      // without losing the credential/session pairing.
      this.session = session;

      if (!(await resumeSignInAfterNetwork())) return;
      if (!signInAttemptIsCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      if (!signInDispatchIsCurrent()) {
        if (!(await resumeSignInAfterNetwork())) return;
        if (!signInDispatchIsCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      const me = await this.dependencies.authGateway.me(login.accessToken);
      if (!(await resumeSignInAfterNetwork())) return;
      if (!signInDispatchIsCurrent()) {
        if (!(await resumeSignInAfterNetwork())) return;
        if (!signInDispatchIsCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      const bootstrap = await this.dependencies.authGateway.bootstrap(login.accessToken);
      if (!(await resumeSignInAfterNetwork())) return;
      await assertAuthoritativeMeBootstrapCoherent(me, bootstrap);
      if (!sameAccountAccess(login.accountAccess, me.accountAccess)
        || !sameAccountAccess(login.accountAccess, bootstrap.accountAccess)
        || login.accountAccessRevision !== me.accountAccessRevision
        || login.accountAccessRevision !== bootstrap.accountAccessRevision) {
        throw new Error('MOBILE_ACCOUNT_AUTHORITY_MISMATCH');
      }
      if (pendingAuthorityStartContext) {
        const pendingAuthorityScope = await pendingAuthoritativeAuthorityScopeFrom({
          vaultSlot: pendingAuthorityStartContext.owner.marker.vaultSlot,
          principal: bootstrap.principal,
          accountAccess: bootstrap.accountAccess,
          accountAccessRevision: bootstrap.accountAccessRevision,
          authorizationRevision: bootstrap.authorizationRevision,
          facilities: bootstrap.facilities,
          protocolSupport: bootstrap.protocolSupport,
          killSwitches: bootstrap.killSwitches,
          deliveryReadiness: bootstrap.deliveryReadiness,
          offlineLeasePolicy: bootstrap.offlineLeasePolicy,
        });
        const adopted = await this.adoptPendingAuthoritativeAuthorityForScope(
          pendingAuthorityScope,
          pendingAuthorityStartContext,
        );
        pendingAuthorityStartContext = Object.freeze({
          owner: adopted,
          startOwner: pendingAuthorityStartContext.startOwner,
        });
      }
      // Fence the previous identity durably before creating any durable state
      // for the next one. A crash can therefore never leave B's signing
      // journal without A's offline deny barrier.
      await this.persistOfflineDeny('IDENTITY_TRANSITION', existingLocator);
      if (!(await resumeSignInAfterNetwork())) return;
      if (!signInDispatchIsCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      this.biometricVault.clearBinding();
      this.loginInstallationId = installationId;
      this.loginDeviceId = login.deviceId;
      identityDenyCommitted = true;
      const quiesced = await this.quiesceLogoutFlights();
      if (!quiesced) throw new Error('MOBILE_IDENTITY_TRANSITION_QUIESCENCE_TIMEOUT');
      previousFlightsQuiesced = true;
      if (!(await resumeSignInAfterNetwork())) return;
      if (!signInDispatchIsCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      this.vault = null;
      this.authorization = null;
      this.syncEngine = null;
      this.stopSyncProgress();
      this.signer?.destroy();
      this.signer = null;
      this.clearEvidenceRetryTimers();
      if (previousVaultToClose) {
        try { await this.closeVaultSession(previousVaultToClose); } catch (cause) {
          this.pendingVaultLock = previousVaultToClose;
          throw new Error('MOBILE_IDENTITY_TRANSITION_VAULT_LOCK_FAILED', { cause });
        }
        if (this.pendingVaultLock === previousVaultToClose) this.pendingVaultLock = null;
        previousVaultClosed = true;
      }
      if (!(await resumeSignInAfterNetwork())) return;
      if (!signInDispatchIsCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      this.biometricVault.bindSigningAdoptionScope({
        kind: 'PASSWORD_SESSION',
        companyId: bootstrap.principal.companyId,
        principalId: bootstrap.principal.principalId,
        installationId,
        deviceId: login.deviceId,
        signInAttempt,
        runtimeGeneration: identityTransitionGeneration,
      });
      const durableJournal = await this.biometricVault.readSigningAdoptionJournal();
      if (!(await resumeSignInAfterNetwork())) return;
      if (!signInAttemptIsCurrent() || !signInDispatchIsCurrent()) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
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
        if (!signInDispatchIsCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
        signingJournal = await this.biometricVault.createSigningAdoptionJournal({
          workspace: input.workspace,
          identifier: input.identifier,
          adoptionId: this.randomId(),
          installationId,
          deviceId: login.deviceId,
          publicKeySpkiBase64Url: enrollmentChallenge.publicKeySpkiBase64Url,
        });
      }
      if (!(await resumeSignInAfterNetwork())) return;
      if (!signInAttemptIsCurrent() || !signInDispatchIsCurrent()) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      if (!(await resumeSignInAfterNetwork())) return;
      if (signingJournal && this.dependencies.authGateway instanceof MobilePublicAuthGateway) {
        const freshPasswordScopeProof = this.biometricVault.issueFreshPasswordScopeProof({
          passwordAuthenticatedSessionResult: login,
          companyId: bootstrap.principal.companyId,
          principalId: bootstrap.principal.principalId,
          installationId,
          deviceId: login.deviceId,
          signInAttempt,
          runtimeGeneration: identityTransitionGeneration,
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
          runtimeGeneration: identityTransitionGeneration,
        });
      }
      if (!this.pendingSigningEnrollmentIdentity) this.biometricVault.clearBinding();
      if (!(await resumeSignInAfterNetwork())) return;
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
        assignedProjectionState: 'UNAVAILABLE',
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
      if (preDispatchAuthorityAttemptStarted && !preDispatchAuthorityAttemptCommitted) {
        // A failed/ambiguous pre-arm is a recovery boundary.  Do not expose a
        // normal SIGNED_OUT result that would invite an offline unlock while
        // the old locator or a partially written marker is still unresolved.
        this.publishPendingAuthorityRecovery();
        return;
      }
      if (loginCredentialCommitStarted && !identityTransitionStarted) {
        // A failed login publication has already crossed the server's
        // credential boundary. Do not restore the old in-memory authority;
        // fence and detach it before reporting the failure.
        identityTransitionGeneration = this.fenceWriteRuntime();
        signInRuntimeGeneration = identityTransitionGeneration;
        identityTransitionStarted = true;
        this.unbindAuthoritySession();
        if (previousSessionToClose) {
          previousSessionToClose.requireSignIn();
          previousSessionClosed = true;
        }
        if (previousVaultToClose && this.vault === previousVaultToClose) {
          this.vault = null;
          this.pendingVaultLock = previousVaultToClose;
        }
        this.session = null;
        this.api = null;
        this.bootstrap = null;
        try {
          await this.persistOfflineDeny('IDENTITY_TRANSITION', existingLocator);
        } catch {
          try { await this.removeRefreshCredentialIfCurrent(() => true); } catch { /* Fail closed below. */ }
        }
      }
      if (loginCredentialCommitStarted && !identityDenyCommitted) {
        try {
          await this.persistOfflineDeny('IDENTITY_TRANSITION', existingLocator);
          identityDenyCommitted = true;
        } catch {
          try { await this.removeRefreshCredentialIfCurrent(() => true); } catch { /* Fail closed below. */ }
        }
      }
      const lifecycleStale = !this.foreground
        || signInLifecycleGeneration !== this.startupLifecycleGeneration;
      // Only a pre-login attempt may restore the snapshot it interrupted.
      // Once non-session cleanup or the identity transition has fenced the
      // old authority, restoring a prior READY snapshot would resurrect a
      // closed/invalid session while that cleanup error is unwinding.
      if (lifecycleStale && !nonSessionCleanupStarted && !identityTransitionStarted
        && !loginCredentialCommitStarted && !loginCredentialCommitted) {
        cancelPreDispatchSignIn();
        return;
      }
      const reportedError = error;
      if (nonSessionCleanupStarted) {
        this.publish({
          ...INITIAL_SNAPSHOT,
          phase: 'SIGNED_OUT',
          online: true,
          writeAuthority: 'FROZEN',
          errorCode: errorCode(reportedError),
        });
      } else if (!identityTransitionStarted && !loginCredentialCommitStarted && !loginCredentialCommitted) {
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
          previousSessionToClose?.requireSignIn();
          previousSessionClosed = true;
        }
        if (loginCredentialCommitted && loginSession) {
          try { loginSession.requireSignIn(); } catch { /* The detached session is cleared below. */ }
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
        if (previousVaultToClose && !previousVaultClosed) {
          if (!previousFlightsQuiesced && !this.hasPendingLogoutFlights()) {
            previousFlightsQuiesced = await this.quiesceLogoutFlights();
          }
          if (previousFlightsQuiesced) {
            try {
              await this.closeVaultSession(previousVaultToClose);
              if (this.pendingVaultLock === previousVaultToClose) this.pendingVaultLock = null;
              previousVaultClosed = true;
            } catch {
              this.pendingVaultLock = previousVaultToClose;
            }
          } else {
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
    } finally {
      if (this.pendingSessionLogin === pendingSessionLogin) this.pendingSessionLogin = null;
      this.signInInProgress = false;
    }
  }

  private async loadAuthoritativeSession(
    expectedGeneration = this.runtimeGeneration,
    lifecycleGuard?: () => boolean,
    apiOverride?: MobileApiClient | null,
    transitionContext?: {
      queryScopeCleaner?: () => Promise<void> | void;
      attempt?: MobileOnlineAttempt | null;
      authorityRefreshEpoch?: number | null;
      activeVaultSlot?: ActiveVaultSlot | null;
      preDispatchAuthorityFenceGeneration?: number;
      pendingAuthorityStartContext?: PendingAuthoritativeAuthorityStartContext | null;
      onPendingAuthorityMutationCompleted?: (receipt: PendingAuthoritativeAuthorityMutationReceipt) => void;
      onAuthoritativeContraction?: () => void;
    },
  ): Promise<AuthoritativeSessionLoadResult | null> {
    if (!this.session) throw new Error('SIGN_IN_REQUIRED');
    const session = this.session;
    const vault = this.vault;
    const api = apiOverride ?? this.createSessionApi(session);
    if (!api || typeof api.me !== 'function' || typeof api.bootstrap !== 'function') {
      throw new Error('MOBILE_RUNTIME_NOT_BOOTSTRAPPED');
    }
    const me = await api.me();
    // Once the authoritative request has dispatched, a lifecycle transition
    // may cancel only the caller's normal online continuation.  It must not
    // discard the verified `me` response before bootstrap can complete the
    // atomic authority install; doing so would leave the old vault scope
    // usable after a contraction.
    if (!this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)) return null;
    const previousBootstrap = this.bootstrap;
    const previousPrincipal = previousBootstrap?.principal ?? this.snapshot.principal;
    // An open vault without an installed bootstrap graph cannot prove that
    // the local projection belongs to the response now in flight.  Treat that
    // partial-resource state as a contraction boundary: the verified
    // candidate may replace it only after the same safe publish and durable
    // old-scope barrier used by a known scope change.
    const unprovenOpenVaultAuthority = Boolean(vault && !previousBootstrap);
    const selectedFacilityId = this.snapshot.facilitySelection.status === 'SELECTED'
      ? this.snapshot.facilitySelection.selectedFacilityId
      : this.snapshot.activeFacility?.id ?? null;
    let activeVaultSlot = transitionContext?.activeVaultSlot ?? null;
    if (!vault && activeVaultSlot === null) {
      activeVaultSlot = await loadActiveVaultSlot(this.secrets);
    }
    const pendingAuthorityOwner = transitionContext?.pendingAuthorityStartContext?.owner
      ?? this.pendingAuthoritativeAuthorityOwner;
    const pendingAuthorityMarkerVaultSlot = pendingAuthorityOwner
      && (vault
        ? this.pendingAuthoritativeAuthorityOwner === pendingAuthorityOwner
        : activeVaultSlot?.slots.includes(pendingAuthorityOwner.marker.vaultSlot))
      ? pendingAuthorityOwner.marker.vaultSlot
      : null;
    const pendingAuthorityVaultSlot = pendingAuthorityMarkerVaultSlot
      ?? vault?.vaultId
      ?? activeVaultSlot?.slot
      ?? activeVaultSlot?.slots[0]
      ?? null;
    const pendingAuthorityScope = pendingAuthorityVaultSlot
      ? await pendingAuthoritativeAuthorityScopeFrom({
        vaultSlot: pendingAuthorityVaultSlot,
        principal: me.principal,
        accountAccess: me.accountAccess,
        accountAccessRevision: me.accountAccessRevision,
        authorizationRevision: me.authorizationRevision,
        facilities: me.facilities,
        protocolSupport: me.protocolSupport,
        killSwitches: me.killSwitches,
        deliveryReadiness: me.deliveryReadiness,
        offlineLeasePolicy: me.offlineLeasePolicy,
      })
      : null;
    let pendingAuthorityMarker: PendingAuthoritativeAuthorityOwner | null = null;
    // `requiresFence` is deliberately broader than `requiresContraction`.
    // Account-access revision/mode changes and the offline-write kill switch
    // may leave the cached projection readable, but they must still revoke
    // every private write capability before bootstrap proves the replacement
    // graph.  Keeping this separate prevents a delayed bootstrap from
    // leaving a FULL signer/lease alive in those narrower authority changes.
    let meRequiresAuthorityFence = unprovenOpenVaultAuthority;
    let meRequiresProjectionContraction = unprovenOpenVaultAuthority;
    let meTransitionErrorCode: string | null = null;
    if (previousBootstrap) {
      const meScopeComparison = compareAuthoritativePrincipalScope({
        previous: previousPrincipal,
        next: me.principal,
        previousAuthorizationRevision: previousBootstrap.authorizationRevision,
        nextAuthorizationRevision: me.authorizationRevision,
        previousAccountAccess: previousBootstrap.accountAccess,
        nextAccountAccess: me.accountAccess,
        previousAccountAccessRevision: previousBootstrap.accountAccessRevision,
        nextAccountAccessRevision: me.accountAccessRevision,
        previousKillSwitches: previousBootstrap.killSwitches,
        nextKillSwitches: me.killSwitches,
        selectedFacilityId,
        nextFacilityIds: me.facilities.map(({ id }) => id),
      });
      // Account-access/read-only refreshes still fence private writes, but
      // retain the established local projection until their normal durable
      // refresh path completes.  The synchronous /me boundary clears that
      // projection only for an actual authority contraction; every broader
      // `requiresFence` result still closes the signer, lease, and mutation
      // runtime before bootstrap can be delayed or abandoned.
      meRequiresAuthorityFence ||= meScopeComparison.requiresFence;
      meRequiresProjectionContraction ||= meScopeComparison.requiresContraction;
      if (meScopeComparison.identityChanged) {
        meTransitionErrorCode = 'MOBILE_AUTHORIZATION_SCOPE_MISMATCH';
      }
      if (meScopeComparison.requiresFence) transitionContext?.onAuthoritativeContraction?.();
    }
    if (unprovenOpenVaultAuthority) transitionContext?.onAuthoritativeContraction?.();
    // A verified /me authority fence closes writes synchronously, before the
    // bootstrap request can be delayed or the lifecycle can change.  The
    // candidate body is not trusted yet, so only the old projection (when the
    // scope truly contracts) and private authority are handled here; the
    // candidate graph is installed below after full me/bootstrap coherence
    // and exact marker matching.
    let generationAfterMe = expectedGeneration;
    const preDispatchAuthorityFenceAlreadyApplied = meRequiresAuthorityFence
      && transitionContext?.preDispatchAuthorityFenceGeneration === expectedGeneration
      && this.runtimeGeneration === expectedGeneration;
    if (meRequiresAuthorityFence) {
      if (!preDispatchAuthorityFenceAlreadyApplied) {
        generationAfterMe = this.fenceWriteRuntime(false, true);
      }
      // Install the transition owner before publishing the first safe
      // identity snapshot.  A synchronous subscriber may lock, background,
      // or replace connectivity from that publish; the owner must retain the
      // exact old vault/cleaner so the later candidate or failure path cannot
      // silently return with the old durable graph still usable.
      if (vault && !this.authoritativeTransitionOwner) {
        this.authoritativeTransitionOwner = this.createAuthoritativeTransitionOwner({
          oldVault: vault,
          generation: generationAfterMe,
          session,
          queryScopeCleaner: transitionContext?.queryScopeCleaner,
          attempt: transitionContext?.attempt ?? null,
          authorityRefreshEpoch: transitionContext?.authorityRefreshEpoch ?? null,
        });
      }
      this.publish({
        ...(meRequiresProjectionContraction ? {
          principal: me.principal,
          accountAccess: me.accountAccess,
          accountAccessRevision: me.accountAccessRevision,
        } : {}),
        ...(meRequiresProjectionContraction ? {
          activeFacility: null,
          facilitySelection: {
            status: 'UNAVAILABLE' as const,
            selectedFacilityId: null,
            pendingFacilityId: null,
            revision: null,
          },
          workItems: [],
          selectedWorkLocalId: null,
          workSelectionRevision: null,
          cachedWork: null,
          draft: null,
          draftOrigin: 'NONE' as const,
          assignedProjectionState: 'UNAVAILABLE' as const,
          lastSuccessfulSync: null,
          phase: vault ? 'STALE_AUTHORIZATION' as const : this.snapshot.phase,
        } : {}),
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        leaseExpiresAt: null,
        errorCode: meTransitionErrorCode,
      });
    }
    if (!this.isAuthoritativeLoadOwnerCurrent(generationAfterMe, vault, session)) return null;
    // Persist an independent receipt immediately after the validated /me
    // response whenever an active encrypted slot exists.  This includes an
    // already-open vault: process death before bootstrap or its old-scope
    // quarantine must not leave that slot silently unlockable offline.
    if (pendingAuthorityScope
      && (meRequiresAuthorityFence || (!vault && activeVaultSlot?.slots.length)
        || transitionContext?.pendingAuthorityStartContext !== null
        && transitionContext?.pendingAuthorityStartContext !== undefined)) {
      try {
        const pendingAuthorityStartContext = transitionContext?.pendingAuthorityStartContext
          ?? (this.pendingAuthoritativeAuthorityOwner
            && isPendingAuthoritativeAuthorityUnscopedMarker(this.pendingAuthoritativeAuthorityOwner.marker)
            && this.pendingAuthoritativeAuthorityStartOwner
          ? Object.freeze({
              owner: this.pendingAuthoritativeAuthorityOwner,
              startOwner: this.pendingAuthoritativeAuthorityStartOwner,
            })
            : null);
        if (pendingAuthorityStartContext) {
          const localOwner = this.pendingAuthoritativeAuthorityOwner;
          if (localOwner !== pendingAuthorityStartContext.owner
            || localOwner?.encoded !== pendingAuthorityStartContext.owner.encoded
            || localOwner?.startOwner !== pendingAuthorityStartContext.startOwner) {
            throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
          }
          if (isPendingAuthoritativeAuthorityUnscopedMarker(pendingAuthorityStartContext.owner.marker)) {
            pendingAuthorityMarker = await this.upgradePendingAuthoritativeAuthorityMarker(
              pendingAuthorityScope,
              pendingAuthorityStartContext.owner,
              transitionContext?.onPendingAuthorityMutationCompleted,
            );
          } else {
            const encoded = await this.trackCredentialPublication(
              () => this.credentialSecretStore.get(
                PENDING_AUTHORITATIVE_AUTHORITY_KEY,
                'PROVISIONING_MARKER',
              ),
            );
            if (encoded === null || encoded !== pendingAuthorityStartContext.owner.encoded) {
              throw new Error('MOBILE_PENDING_AUTHORITY_OWNER_CONFLICT');
            }
            const confirmed = parsePendingAuthoritativeAuthorityMarker(encoded ?? '');
            if (!isPendingAuthoritativeAuthorityScopedMarker(confirmed)
              || !pendingAuthoritativeAuthorityMarkerEquals(
                confirmed,
                pendingAuthorityStartContext.owner.marker,
              )
              || !pendingAuthoritativeAuthorityMarkerMatchesScope(confirmed, pendingAuthorityScope)) {
              throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
            }
            pendingAuthorityMarker = Object.freeze({
              ...pendingAuthorityStartContext.owner,
              marker: confirmed,
              encoded,
            });
          }
        } else {
          pendingAuthorityMarker = await this.ensurePendingAuthoritativeAuthorityMarker(
            pendingAuthorityScope,
            transitionContext?.onPendingAuthorityMutationCompleted,
          );
        }
        const pendingOwner = this.authoritativeTransitionOwner;
        if (pendingOwner && pendingOwner.oldVault === vault) {
          pendingOwner.pendingAuthorityMarker = pendingAuthorityMarker;
        }
      } catch (cause) {
        // The existing receipt is already the durable restart fence. A losing
        // live runtime must not rewrite its locator or encrypted target while
        // the exact owner is still completing the transition.
        if (isPendingAuthorityOwnerConflict(cause)) throw cause;
        const durable = vault
          ? await this.persistAuthorizationFailureBarriers({
            vault,
            principal: vault.scope,
            denyReason: 'AUTHORITY_PERSISTENCE_FAILED',
            quarantineReason: 'AUTHORITY_PERSISTENCE_FAILED',
          }).then((result) => result.offlineDenyConfirmed || result.bootstrapQuarantineConfirmed)
            .catch(() => false)
          : activeVaultSlot
            ? await this.attemptOfflineDenyBarrier('IDENTITY_TRANSITION', activeVaultSlot).catch(() => false)
            : false;
        if (!durable) {
          this.beginLogoutFence();
          const recoveryIntent = await this.beginConfirmedAuthorizationRecoveryIntent();
          this.enterColdStartLogoutRecovery(
            recoveryIntent,
            null,
            false,
            false,
            'MOBILE_AUTHORITY_PERSISTENCE_FAILED',
          );
        }
        throw new Error('MOBILE_AUTHORITY_PERSISTENCE_FAILED', { cause });
      }
    }
    try {
    const bootstrap = await api.bootstrap();
    if (!this.isAuthoritativeLoadOwnerCurrent(generationAfterMe, vault, session)) {
      return null;
    }
    await assertAuthoritativeMeBootstrapCoherent(me, bootstrap);
    assertSessionAuthorityCoherent(session, me, bootstrap);
    if (!this.isAuthoritativeLoadOwnerCurrent(generationAfterMe, vault, session)) {
      return null;
    }
    // The encrypted vault is principal-scoped.  A response for another
    // company/principal is a terminal scope mismatch, never a candidate that
    // may be written into the currently open vault.
    if (vault
      && (bootstrap.principal.companyId !== vault.scope.companyId
        || bootstrap.principal.principalId !== vault.scope.principalId)) {
      throw new Error('MOBILE_AUTHORIZATION_SCOPE_MISMATCH');
    }
    // The receipt is bound to the `me` response, not merely to the bootstrap
    // body.  This closes the revision-only mismatch window even when the
    // shared principal fields happen to collide.
    if (pendingAuthorityMarker) {
      if (!isPendingAuthoritativeAuthorityScopedMarker(pendingAuthorityMarker.marker)) {
        throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
      }
      const bootstrapAuthorityScope = await pendingAuthoritativeAuthorityScopeFrom({
        vaultSlot: pendingAuthorityMarker.marker.vaultSlot,
        principal: bootstrap.principal,
        accountAccess: bootstrap.accountAccess,
        accountAccessRevision: bootstrap.accountAccessRevision,
        authorizationRevision: bootstrap.authorizationRevision,
        facilities: bootstrap.facilities,
        protocolSupport: bootstrap.protocolSupport,
        killSwitches: bootstrap.killSwitches,
        deliveryReadiness: bootstrap.deliveryReadiness,
        offlineLeasePolicy: bootstrap.offlineLeasePolicy,
      });
      const marker = await this.readPendingAuthoritativeAuthorityMarker();
      if (!marker
        || marker.nonce !== pendingAuthorityMarker.marker.nonce
        || !pendingAuthoritativeAuthorityMarkerMatchesScope(marker, pendingAuthorityMarker.marker)
        || !pendingAuthoritativeAuthorityMarkerMatchesScope(marker, bootstrapAuthorityScope)) {
        throw new Error('MOBILE_PENDING_AUTHORITY_MARKER_SCOPE_MISMATCH');
      }
    }
    const scopeComparison = compareAuthoritativePrincipalScope({
      previous: previousPrincipal,
      next: bootstrap.principal,
      previousAuthorizationRevision: previousBootstrap?.authorizationRevision ?? null,
      nextAuthorizationRevision: bootstrap.authorizationRevision,
      previousAccountAccess: previousBootstrap?.accountAccess ?? this.snapshot.accountAccess,
      nextAccountAccess: bootstrap.accountAccess,
      previousAccountAccessRevision: previousBootstrap?.accountAccessRevision ?? this.snapshot.accountAccessRevision,
      nextAccountAccessRevision: bootstrap.accountAccessRevision,
      previousKillSwitches: previousBootstrap?.killSwitches ?? null,
      nextKillSwitches: bootstrap.killSwitches,
      selectedFacilityId,
      nextFacilityIds: bootstrap.facilities.map(({ id }) => id),
    });
    const scopeContracted = unprovenOpenVaultAuthority || scopeComparison.requiresContraction;
    const authorityFenced = unprovenOpenVaultAuthority || scopeComparison.requiresFence;
    this.api = api;
    this.bootstrap = bootstrap;
    this.pendingAuthoritativeAuthorityOwner = pendingAuthorityMarker;
    this.loginDeviceId = bootstrap.leases[0]?.lease.deviceId ?? this.loginDeviceId;
    const generation = scopeContracted
      ? this.fenceAuthoritativeScopeContraction(bootstrap, true, true, {
        session,
        queryScopeCleaner: transitionContext?.queryScopeCleaner,
        attempt: transitionContext?.attempt,
        authorityRefreshEpoch: transitionContext?.authorityRefreshEpoch,
        alreadyFencedGeneration: generationAfterMe,
      })
      : authorityFenced
        ? this.fenceAuthoritativeScopeContraction(bootstrap, false, false, {
          alreadyFencedGeneration: generationAfterMe,
        })
      : generationAfterMe;
    if (!authorityFenced) this.publishIdentity(bootstrap);
    // Any authoritative fence deliberately changes the generation before
    // returning its transition metadata.  The caller must rebind its captured
    // generation and then re-run its lifecycle guard; applying the old guard
    // here would discard the verified transition as stale before that rebind.
    if (!this.isAuthoritativeLoadOwnerCurrent(generation, vault, session)
      || (!authorityFenced && lifecycleGuard && !lifecycleGuard())) return null;
    return Object.freeze({
      scopeContracted,
      authorityFenced,
      generation,
      securityFacilityId: this.snapshot.activeFacility?.id ?? null,
      pendingAuthorityMarker,
    });
    } catch (error) {
      const provisionalOwner = this.authoritativeTransitionOwner;
      if (provisionalOwner
        && provisionalOwner.candidateBootstrap === null
        && provisionalOwner.oldVault === vault) {
        await this.settleProvisionalAuthoritativeTransitionFailure(provisionalOwner, error);
      }
      throw error;
    }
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
      authorizationRevision: this.bootstrap?.authorizationRevision ?? null,
      writeAuthority,
      deviceId: this.loginDeviceId,
      principal: this.bootstrap?.principal ?? null,
      facility: activeFacility ? { id: activeFacility.id, name: activeFacility.name, manifest: activeFacility.manifest } : null,
      killSwitches: this.bootstrap?.killSwitches ?? null,
    };
  }

  private async resolveActiveFacility(
    expectedGeneration = this.runtimeGeneration,
    lifecycleGuard?: () => boolean,
  ): Promise<boolean> {
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const session = this.session;
    const isCurrent = () => this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)
      && (lifecycleGuard?.() ?? true);
    if (!vault || !bootstrap || !isCurrent()) return false;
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
    if (!isCurrent()) return false;
    if (resolution.status === 'UNAVAILABLE') {
      if (!isCurrent()) return false;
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
        assignedProjectionState: 'UNAVAILABLE',
        draft: null,
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        leaseExpiresAt: null,
        errorCode: 'MOBILE_NO_FACILITY_ACCESS',
      });
      return false;
    }
    if (resolution.status === 'REQUIRED') {
      if (!isCurrent()) return false;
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
        assignedProjectionState: 'UNAVAILABLE',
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
    if (!isCurrent()) return false;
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
    if (this.isFacilitySwitchBlocked()) {
      return Promise.reject(new Error('MOBILE_SECURITY_TRANSITION_IN_PROGRESS'));
    }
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
      || this.isFacilitySwitchBlocked()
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
    if (this.isFacilitySwitchBlocked()) {
      throw new Error('MOBILE_SECURITY_TRANSITION_IN_PROGRESS');
    }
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
    const targetCheckpointScope: RuntimeSyncCheckpointScope = {
      companyId: principal.companyId,
      principalId: principal.principalId,
      authzVersion: principal.authzVersion,
      facilityId: facility.id,
      authorizationRevision: bootstrap.authorizationRevision,
    };
    this.stopSyncProgress();
    this.clearEvidenceRetryTimers();
    this.deviceLeaseManager.disarm();
    const generation = ++this.runtimeGeneration;
    const isCurrent = (): boolean => !this.isFacilitySwitchBlocked()
      && this.isRuntimeGenerationCurrent(generation, vault, session)
      && this.bootstrap === bootstrap;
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
      assignedProjectionState: 'UNCONFIRMED',
      deviceListState: 'IDLE',
      deviceActionDeviceId: null,
      lastSuccessfulSync: null,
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
        if (!isCurrent()) {
          throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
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
        // The online fence clears biometric bindings together with the old
        // signer. Rebind the exact target slot/scope before loading a signer,
        // and keep the switch generation as the sole lifecycle guard.
        this.biometricVault?.clearBinding();
        await this.bindBiometricSlot({
          slot: vault.vaultId,
          scope: {
            companyId: principal.companyId,
            principalId: principal.principalId,
          },
          prompt: null,
          isCurrent,
        });
        if (!isCurrent()) {
          throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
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
        if (!isCurrent()) {
          throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
        }
      }
      if (!isCurrent()) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      const stagedView = await this.loadFacilityView(
        vault,
        bootstrap,
        facility.id,
        this.snapshot.online,
        false,
        isCurrent,
      );
      if (!isCurrent()) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      const targetLastSuccessfulSync = await loadLastSuccessfulSync({
        database: vault.database,
        scope: targetCheckpointScope,
        isCurrent,
        wallNow: this.wallNow,
      });
      if (!isCurrent()) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      const persisted = await readFacilitySelection({
        database: vault.database,
        companyId: principal.companyId,
        principalId: principal.principalId,
        authzVersion: principal.authzVersion,
      });
      if (!isCurrent()) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      this.publish({
        facilitySelection: {
          status: 'VERIFYING', selectedFacilityId: previousFacilityId, pendingFacilityId: facility.id,
          revision: persisted?.revision ?? null,
        },
      });
      await clearQueryScope();
      if (!isCurrent()) {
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
      if (!isCurrent()) {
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
      // An offline facility switch is backed only by the exact target
      // facility cache.  It cannot claim an unconfirmed online projection,
      // but retained target rows are still useful and must be labelled stale.
      // Online switches remain unconfirmed until the subsequent pull proves
      // the target projection current.
      const targetProjectionState: MobileAssignedProjectionState = this.snapshot.online
        ? 'UNCONFIRMED'
        : stagedView.workItems.length > 0 ? 'STALE' : 'UNAVAILABLE';
      if (!isCurrent()) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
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
        terminalWorkReceipt: stagedView.terminalWorkReceipt,
        phase: stagedView.phase,
        writeAuthority: fullAuthorityAllowed
          ? 'FULL'
          : bootstrap.accountAccess.mode === 'FULL' ? 'VERIFYING' : 'FROZEN',
        leaseState: fullAuthorityAllowed ? 'VALID' : 'VERIFYING',
        leaseExpiresAt: stagedAuthorization?.lease.expiresAt ?? null,
        assignedProjectionState: targetProjectionState,
        lastSuccessfulSync: targetLastSuccessfulSync,
        errorCode: this.authorityRefreshRequired
          ? 'MOBILE_AUTHORITY_REFRESH_REQUIRED'
          : stagedView.errorCode,
      }, { allowLoadedTerminalWorkReceipt: true });
      if (fullAuthorityAllowed) {
        this.activateDeviceLeaseLifecycle(generation);
        this.scheduleSyncProgress();
      }
      return Object.freeze({
        outcome: 'SWITCHED', previousFacilityId, facilityId: facility.id, revision: committed.revision,
      });
    } catch (error) {
      if (ownsStagedSigner) stagedSigner?.destroy();
      if (!this.isFacilitySwitchBlocked()
        && this.isRuntimeGenerationCurrent(generation, vault, session) && this.bootstrap === bootstrap) {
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
    lifecycleGuard?: () => boolean,
  ): MobileSyncEngine | null {
    const api = this.api;
    if (!api) return null;
    // Engines created by facility switching or rollback do not have a caller
    // supplied online-flight guard, but they still outlive arbitrary native
    // SQLite awaits. Capture their lifecycle epoch at creation so a late
    // drain cannot dispatch submit/poll after AppState backgrounding. The
    // normal online/unlock paths provide a stricter operation guard below.
    const engineLifecycleGeneration = this.startupLifecycleGeneration;
    const engineLifecycleGuard = lifecycleGuard ?? (() => this.foreground
      && this.startupLifecycleGeneration === engineLifecycleGeneration);
    const isCurrent = () => this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)
      && engineLifecycleGuard();
    // MobileSyncEngine can spend an arbitrary amount of time in SQLite before
    // it dispatches a queued or accepted batch. Keep the engine implementation
    // unchanged, but give it an API facade that re-checks the exact runtime
    // owner immediately before either network dispatch. A background event
    // must therefore turn a late drain into a stale local operation rather
    // than allowing submit/poll to escape the online lifecycle fence.
    const guardedApi = (() => {
      const facade = Object.create(api) as MobileApiClient;
      facade.submitBatchWire = (wireBatchJson, signal) => {
        if (!isCurrent()) return Promise.reject(new Error('MOBILE_RUNTIME_GENERATION_STALE'));
        return api.submitBatchWire(wireBatchJson, signal);
      };
      facade.pollBatch = (batchId, signal, expectedProtocolVersion) => {
        if (!isCurrent()) return Promise.reject(new Error('MOBILE_RUNTIME_GENERATION_STALE'));
        return api.pollBatch(batchId, signal, expectedProtocolVersion);
      };
      facade.changes = (facilityId, cursor, limit = 100, signal) => {
        if (!isCurrent()) return Promise.reject(new Error('MOBILE_RUNTIME_GENERATION_STALE'));
        return api.changes(facilityId, cursor, limit, signal).then((page) => {
          if (!isCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
          return page;
        });
      };
      return facade;
    })();
    return new MobileSyncEngine(
      vault.database,
      guardedApi,
      async (batch) => {
        const currentBootstrap = this.bootstrap;
        const currentVault = this.vault;
        if (!isCurrent()
          || !currentBootstrap || !currentVault
          || batch.companyId !== currentBootstrap.principal.companyId
          || batch.principalId !== currentBootstrap.principal.principalId
          || batch.authzVersion !== currentBootstrap.principal.authzVersion
          || !currentBootstrap.principal.assignedFacilityIds.includes(batch.facilityId)) {
          throw new Error('OFFLINE_AUTHORIZATION_SCOPE_MISMATCH');
        }
        const authorization = await loadOfflineAuthorizationContext({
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
        if (!isCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
        return authorization;
      },
      this.wallNow,
      undefined,
      this.dependencies.syncProgressDiagnostic
        ? (point) => this.recordSyncProgress(point, this.syncProgressGeneration, isCurrent())
        : undefined,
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
    if (this.isDeviceManagementSecurityBlocked()) {
      throw new Error(this.terminalSecurityTransitionInProgress
        ? 'MOBILE_SECURITY_TRANSITION_IN_PROGRESS'
        : 'MOBILE_DEVICE_MANAGEMENT_UNAVAILABLE');
    }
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
      && !this.isDeviceManagementSecurityBlocked()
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
        this.publish({
          deviceListState: 'LOADING',
          deviceActionDeviceId: null,
          errorCode: this.deviceRecoveryErrorCode(null),
        });
        try {
          const response = await context.api.listDevices();
          if (!context.isCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
          const devices = this.validateCurrentDeviceList(response.devices, context.scope.deviceId);
          this.publish({
            devices,
            deviceListState: 'READY',
            errorCode: this.deviceRecoveryErrorCode(null),
          });
          return devices;
        } catch (error) {
          await this.handleDeviceOperationFailure(error);
          if (context.isCurrent()) this.publish({
            deviceListState: 'ERROR',
            errorCode: this.deviceRecoveryErrorCode(deviceOperationErrorCode(error)),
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
    if (this.isDeviceManagementSecurityBlocked()) {
      return Promise.reject(new Error(this.terminalSecurityTransitionInProgress
        ? 'MOBILE_SECURITY_TRANSITION_IN_PROGRESS'
        : 'MOBILE_DEVICE_MANAGEMENT_UNAVAILABLE'));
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
        this.publish({
          deviceActionDeviceId: deviceId,
          errorCode: this.deviceRecoveryErrorCode(null),
        });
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
            errorCode: this.deviceRecoveryErrorCode(null),
          });
        } catch (error) {
          await this.handleDeviceOperationFailure(error);
          if (context.isCurrent()) {
            this.publish({
              deviceListState: 'ERROR',
              deviceActionDeviceId: null,
              errorCode: this.deviceRecoveryErrorCode(deviceOperationErrorCode(error)),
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
    if (this.terminalSecurityTransitionInProgress) {
      throw new Error('MOBILE_SECURITY_TRANSITION_IN_PROGRESS');
    }
    if (!this.evidencePlaintextCleanupConfirmed) throw new Error('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
    if (this.snapshot.phase !== 'READY' || !this.vault || !this.bootstrap) {
      throw new Error('MOBILE_DELIVERY_UNAVAILABLE');
    }
    if (this.refreshTerminalLatched) throw new Error('REAUTHENTICATION_REQUIRED');
    const session = this.session;
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const generation = this.runtimeGeneration;
    if (!session || session.currentState() !== 'AUTHENTICATED') {
      throw new Error('SIGN_IN_REQUIRED');
    }
    // A pending owner is a durable authority-refresh boundary.  Availability
    // and session checks intentionally precede this generic marker contract
    // so adoption/recovery phases keep their public DELIVERY_UNAVAILABLE
    // result.  A forced refresh is still allowed to reach AccessSession: a
    // typed 401 must notify the session subscriber and start the terminal
    // security flight instead of being hidden behind this marker.
    const pendingAuthorityOwner = this.pendingAuthoritativeAuthorityOwner;
    if (pendingAuthorityOwner !== null && !forceRefresh) {
      throw new Error('MOBILE_AUTHORITY_REFRESH_REQUIRED');
    }
    const phase = this.snapshot.phase;
    const assertCurrent = (): void => {
      if (this.terminalSecurityTransitionInProgress) {
        throw new Error('MOBILE_SECURITY_TRANSITION_IN_PROGRESS');
      }
      const pendingOwnerChanged = this.pendingAuthoritativeAuthorityOwner !== pendingAuthorityOwner;
      if (!this.isRuntimeGenerationCurrent(generation, vault, session)
        || this.bootstrap !== bootstrap
        || session.currentState() !== 'AUTHENTICATED'
        || this.snapshot.phase !== phase
        || (pendingAuthorityOwner === null && this.isDeviceManagementSecurityBlocked())
        || (pendingAuthorityOwner === null && pendingOwnerChanged)) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      // A forced refresh that started under a pending authority owner may
      // never return a token, even when that exact owner remains unchanged or
      // is cleared while AccessSession is settling.  The caller must retry
      // from a fresh READY/null-owner boundary.
      if (pendingAuthorityOwner !== null) {
        throw new Error('MOBILE_AUTHORITY_REFRESH_REQUIRED');
      }
    };
    const accessToken = session.currentAccessToken();
    if (forceRefresh || !accessToken) {
      const refreshedToken = await session.refresh();
      assertCurrent();
      return refreshedToken;
    }
    assertCurrent();
    return accessToken;
  }

  unlock(prompt: BiometricPromptCopy | null = null): Promise<PrincipalVaultSession> {
    if (!this.foreground) return Promise.reject(new Error('MOBILE_VAULT_UNLOCK_FORBIDDEN'));
    if (!this.evidencePlaintextCleanupConfirmed) return Promise.reject(new Error('EVIDENCE_PLAINTEXT_CLEANUP_FAILED'));
    if (this.terminalSecurityTransitionInProgress) {
      return Promise.reject(new Error('MOBILE_SECURITY_TRANSITION_IN_PROGRESS'));
    }
    if (this.refreshTerminalLatched && !this.passwordSessionMayClearOfflineDeny) {
      return Promise.reject(new Error('REAUTHENTICATION_REQUIRED'));
    }
    if (!this.vault && (this.snapshot.phase === 'ACCESS_DISABLED'
      || this.snapshot.phase === 'STALE_AUTHORIZATION'
      || this.snapshot.phase === 'LOGOUT_RECOVERY_REQUIRED')) {
      return Promise.reject(new Error(this.snapshot.errorCode
        ?? (this.snapshot.phase === 'ACCESS_DISABLED'
            ? 'MOBILE_ACCESS_DISABLED'
          : this.snapshot.phase === 'LOGOUT_RECOVERY_REQUIRED'
            ? 'MOBILE_LOGOUT_RECOVERY_REQUIRED'
            : 'MOBILE_AUTHORIZATION_SCOPE_MISMATCH')));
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
    const currentUnlockGeneration = (): number => this.unlockFlight?.promise === exclusion
      ? this.unlockFlight.generation
      : unlockGeneration;
    try {
      return await this.unlockActiveVault(prompt, unlockGeneration, unlockSession, exclusion);
    } catch (error) {
      if (this.foreground) {
        try {
          await this.refreshBiometricState(
            () => currentUnlockGeneration() === this.runtimeGeneration
              && !this.logoutFenced && this.foreground,
          );
        } catch { /* The bounded unlock code remains authoritative. */ }
      }
      const code = vaultUnlockErrorCode(error);
      const requiresPasswordReauthentication = code === 'REAUTHENTICATION_REQUIRED';
      const candidateAuthorizationTerminal = this.refreshTerminalLatched
        || this.isTerminalSecurityPhase();
      const candidateSinkIncomplete = code === 'MOBILE_AUTHORITY_SINKS_INCOMPLETE'
        || code === 'MOBILE_AUTHORITY_EVIDENCE_PENDING'
        || code === 'ASSIGNED_WORK_PROJECTION_UNAVAILABLE';
      if (!candidateAuthorizationTerminal
        && currentUnlockGeneration() === this.runtimeGeneration && !this.logoutFenced) {
        this.publish({
          phase: requiresPasswordReauthentication
            ? 'REAUTHENTICATION_REQUIRED'
            : code === 'MOBILE_AUTHORITY_EVIDENCE_PENDING'
              ? this.snapshot.online ? 'LOCKED' : 'LOCKED_OFFLINE'
              : !this.snapshot.online && lockedPhase === 'LOCKED' ? 'LOCKED_OFFLINE' : lockedPhase,
          ...(requiresPasswordReauthentication || candidateSinkIncomplete
            ? { writeAuthority: 'FROZEN' as const, leaseState: 'NO_LEASE' as const }
            : {}),
          errorCode: code,
        });
      } else if (!candidateAuthorizationTerminal
        && !this.logoutFenced && unlockSession && this.session === unlockSession
        && unlockSession.currentState() === 'AUTHENTICATED' && !this.vault && this.foreground) {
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
          assignedProjectionState: 'UNAVAILABLE',
          ...(accountAccess && accountAccessRevision ? { accountAccess, accountAccessRevision } : {}),
          writeAuthority: candidateSinkIncomplete
            ? 'FROZEN'
            : this.authorityRefreshRequired
            ? 'VERIFYING'
            : accountAccess?.mode === 'FULL' ? 'UNKNOWN' : 'FROZEN',
          errorCode: code,
        });
      }
      // This intentionally logs only a bounded classification. Native and
      // SQLCipher errors may contain key material or full PRAGMA statements.
      if (code === 'MOBILE_AUTHORITY_EVIDENCE_PENDING' && !candidateAuthorizationTerminal) {
        // This is the guarded retry UI's expected result, not a fatal vault
        // failure. An error-level log would cover that UI with native LogBox.
        console.warn('NERYTH_MOBILE_EVIDENCE_RECOVERY_PENDING');
      } else {
        // The third argument is the unsanitised code only when it is a bounded
        // identifier (VaultError enum or an UPPER_SNAKE runtime code); free-form
        // native messages stay out of the log.
        const rawCode = error instanceof VaultError
          ? error.code
          : error instanceof Error && /^[A-Z][A-Z0-9_]{2,127}$/.test(error.message) ? error.message : null;
        console.error('NERYTH_MOBILE_VAULT_UNLOCK_FAILED', code, ...(rawCode && rawCode !== code ? [rawCode] : []));
      }
      if (requiresPasswordReauthentication && errorCode(error) === 'MOBILE_PASSWORD_REAUTH_REQUIRED') {
        throw new Error('REAUTHENTICATION_REQUIRED', { cause: error });
      }
      throw error;
    }
  }

  private async unlockActiveVault(
    prompt: BiometricPromptCopy | null,
    initialGeneration: number,
    session: MemoryAccessSession | null,
    exclusion: Promise<unknown>,
  ): Promise<PrincipalVaultSession> {
    let generation = initialGeneration;
    let openedVault: PrincipalVaultSession | null = null;
    let openedVaultCommitted = false;
    let selectedSlot: string | null = null;
    let signingAdoptionProofAttempted = false;
    let unlockPendingAuthorityMutationSnapshot: Readonly<{
      epoch: number;
      inFlight: number;
    }> | null = null;
    const completedUnlockPendingAuthorityMutations: PendingAuthoritativeAuthorityMutationReceipt[] = [];
    const refreshUnlockPendingAuthorityMutationSnapshot = (): void => {
      unlockPendingAuthorityMutationSnapshot = pendingAuthoritativeAuthorityMutationSnapshot(
        this.credentialStoreProcessScope,
      );
    };
    const captureUnlockPendingAuthorityMutation = (
      receipt: PendingAuthoritativeAuthorityMutationReceipt,
    ): void => {
      completedUnlockPendingAuthorityMutations.push(receipt);
    };
    const rebindUnlockPendingAuthorityMutationSnapshotAfterOwnMutation = (
      baseline: Readonly<{ epoch: number; inFlight: number }>,
    ): void => {
      if (completedUnlockPendingAuthorityMutations.length === 0) return;
      let expectedStartEpoch = baseline.epoch + 1;
      let expectedEndEpoch = baseline.epoch;
      const seenTickets = new Set<object>();
      for (const receipt of completedUnlockPendingAuthorityMutations) {
        // A receipt is accepted only when it is the exact contiguous mutation
        // returned by this call chain.  A same-runtime unrelated mutation, a
        // nested invocation, or an external writer must not be absorbed by a
        // blind epoch rebase.
        if (seenTickets.has(receipt.ticket)
          || receipt.scope !== this.credentialStoreProcessScope
          || receipt.writer !== this.pendingAuthoritativeAuthorityProcessOwner
          || receipt.startEpoch !== expectedStartEpoch
          || receipt.endEpoch !== receipt.startEpoch + 1
          || receipt.startEpoch !== expectedEndEpoch + 1) {
          completedUnlockPendingAuthorityMutations.length = 0;
          return;
        }
        seenTickets.add(receipt.ticket);
        expectedEndEpoch = receipt.endEpoch;
        expectedStartEpoch = receipt.endEpoch + 1;
      }
      const current = pendingAuthoritativeAuthorityMutationState(this.credentialStoreProcessScope);
      if (current.epoch !== expectedEndEpoch || current.inFlight !== 0 || current.writer !== null) {
        completedUnlockPendingAuthorityMutations.length = 0;
        return;
      }
      unlockPendingAuthorityMutationSnapshot = Object.freeze({
        epoch: expectedEndEpoch,
        inFlight: 0,
      });
      completedUnlockPendingAuthorityMutations.length = 0;
    };
    const isUnlockPendingAuthorityMutationCurrent = (): boolean => {
      if (!unlockPendingAuthorityMutationSnapshot) return false;
      const current = pendingAuthoritativeAuthorityMutationState(this.credentialStoreProcessScope);
      const isCurrent = current.epoch === unlockPendingAuthorityMutationSnapshot.epoch
        && current.inFlight === 0;
      return isCurrent;
    };
    const isUnlockRuntimeCurrent = (): boolean => generation === this.runtimeGeneration
      && !this.logoutFenced
      && this.foreground
      && session === this.session
      && isUnlockPendingAuthorityMutationCurrent();
    const assertUnlockCurrent = async (): Promise<void> => {
      if (isUnlockRuntimeCurrent() && (this.vault === null || this.vault === openedVault)) return;
      if (openedVault) {
        const staleVault = openedVault;
        if (this.vault === staleVault) {
          this.vault = null;
          this.authorization = null;
          this.syncEngine = null;
          this.stopSyncProgress();
          this.signer?.destroy();
          this.signer = null;
        }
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
      // A marker-absent read is not a durable capability. Capture the process
      // mutation state immediately before that read and keep it unchanged
      // through the complete unlock. Any same-scope writer that starts after
      // the read invalidates this flight before it can publish authority.
      refreshUnlockPendingAuthorityMutationSnapshot();
      const pendingAuthorityMarker = await this.readPendingAuthoritativeAuthorityMarker();
      // A marker created and fully verified by this runtime's cold-start
      // authority attempt already carries the authoritative /me/bootstrap
      // result.  Unlock still has to open, configure, clear and claim that
      // exact candidate, but must not launch a second reconnect pipeline whose
      // assigned-work API can publish over (or invalidate) the candidate.
      // Only a SCOPED owner has been verified by /me. An unscoped marker is a flight's
      // pre-arm that background interrupted before /me; it must take the normal online path.
      let verifiedColdStartCandidate = pendingAuthorityMarker !== null
        && !this.authorityBootstrapRefreshRequired
        && this.pendingAuthoritativeAuthorityOwner?.origin === 'CREATED_THIS_RUNTIME'
        && isPendingAuthoritativeAuthorityScopedMarker(this.pendingAuthoritativeAuthorityOwner.marker)
        && this.pendingAuthoritativeAuthorityOwner.runtimeOwner === this.pendingAuthoritativeAuthorityProcessOwner;
      if (pendingAuthorityMarker && !this.snapshot.online) {
        throw new Error('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED');
      }
      if (this.authorityBootstrapRefreshRequired && !this.snapshot.online) {
        throw new Error('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED');
      }
      if (!await this.quiesceAuthorityFlights()) {
        throw new Error('MOBILE_UNLOCK_AUTHORITY_QUIESCENCE_TIMEOUT');
      }
      await assertUnlockCurrent();
      const mutationBaselineBeforeRefresh = unlockPendingAuthorityMutationSnapshot!;
      completedUnlockPendingAuthorityMutations.length = 0;
      generation = await this.refreshPendingAuthorityBeforeUnlock(
        generation,
        session,
        captureUnlockPendingAuthorityMutation,
        exclusion,
      );
      // The refresh path may legitimately create/upgrade/clear its own
      // pending-authority receipt. Rebind only when this exact call chain
      // reports a contiguous ticket receipt and the process state still
      // matches its completion epoch; an unrelated writer is never rebased
      // away.
      rebindUnlockPendingAuthorityMutationSnapshotAfterOwnMutation(
        mutationBaselineBeforeRefresh,
      );
      if (this.unlockFlight?.promise === exclusion) {
        // An authoritative refresh can advance the runtime while this unlock
        // remains the owner. Rebind the public flight token to that current
        // generation so a concurrent caller cannot misclassify it as stale.
        this.unlockFlight.generation = generation;
        this.unlockFlight.scopeKey = this.unlockScopeKey();
      }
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
        await assertUnlockCurrent();
        this.biometricVault.clearBinding();
        if (durableJournal !== null) {
          await this.failClosedForSigningReauthentication(slot);
          throw new Error('MOBILE_PASSWORD_REAUTH_REQUIRED');
        }
      }
      if (!expectedScope) {
        if (!slot.slot) throw new Error('ACTIVE_VAULT_SLOT_MISSING');
        selectedSlot = slot.slot;
        await this.bindBiometricSlot({ slot: slot.slot, prompt, isCurrent: isUnlockRuntimeCurrent });
        await assertUnlockCurrent();
        openedVault = await this.dependencies.openVault({
          slot: slot.slot,
          secretStore: this.secrets,
          vaultOpeningAuthority: this.vaultOpeningAuthority,
        });
        await assertUnlockCurrent();
      } else {
        const candidateSlots = journalBoundSlot === null ? slot.slots : [journalBoundSlot];
        let carriedSigningKey: string | null = null;
        for (const candidate of candidateSlots) {
          try {
            await this.bindBiometricSlot({
              slot: candidate,
              scope: expectedScope,
              prompt,
              isCurrent: isUnlockRuntimeCurrent,
            });
            await assertUnlockCurrent();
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
            if (error instanceof VaultError && error.code === 'DATABASE_MISSING' && journalBoundSlot === null) {
              // The keychain outlived the app sandbox (uninstall/reinstall): the key
              // exists but its database file does not, so no local data is left to
              // open. Fall through to the create-fresh-slot branch; the new slot
              // becomes active. The orphan key stays (a file-exists false negative
              // must never destroy a readable vault), and so does the dead slot's
              // directory entry, which a write-ahead authority marker may still name.
              // shortcut: every reinstall without a sign-out leaves one dead slot in
              // the 16-slot directory (sessionLocator.reserveVaultSlot); prune dead
              // slots once the marker rebind is observable, before ~15 reinstalls.
              // The device signing key is stored under a slot-scoped alias, so the
              // fresh slot cannot see it; carry it over (plain alias only, never
              // out of a biometric-protected bundle) or the unlock ends in
              // SIGNING_KEY_MISSING, which the device cannot recreate on its own.
              if (carriedSigningKey === null && await this.biometricVault.currentState() === 'OFF') {
                try {
                  carriedSigningKey = await this.secrets.get(
                    await scopedSecretName('SIGNING_KEY', expectedScope.companyId, expectedScope.principalId),
                    'SIGNING_KEY',
                  );
                } catch { carriedSigningKey = null; }
              }
              await assertUnlockCurrent();
              continue;
            }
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
          await this.bindBiometricSlot({
            slot: created,
            scope: expectedScope,
            prompt,
            isCurrent: isUnlockRuntimeCurrent,
          });
          await assertUnlockCurrent();
          if (carriedSigningKey !== null) {
            await this.secrets.set(
              await scopedSecretName('SIGNING_KEY', expectedScope.companyId, expectedScope.principalId),
              carriedSigningKey,
              'SIGNING_KEY',
            );
            await assertUnlockCurrent();
          }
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
        isCurrent: isUnlockRuntimeCurrent,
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
        await assertUnlockCurrent();
        await this.refreshBiometricState(isUnlockRuntimeCurrent);
        await assertUnlockCurrent();
      }
      await assertUnlockCurrent();
      // A startup marker proves the network candidate, but a vault with no
      // durable bootstrap baseline has no committed graph to continue from.
      // Keep that first unlock on the normal online reconciliation path so a
      // same-session 401 (or an authority change during final hydration) can
      // fence the opener before it publishes the candidate. Existing cached
      // graphs retain the verified-candidate sink continuation below.
      if (verifiedColdStartCandidate) {
        const cachedCandidate = await loadBootstrapCache({
          database: vault.database,
          companyId: vault.scope.companyId,
          principalId: vault.scope.principalId,
          wallNow: this.wallNow,
        });
        await assertUnlockCurrent();
        verifiedColdStartCandidate = cachedCandidate !== null;
      }
      let resolvedBootstrap = this.bootstrap;
      if (!this.bootstrap) {
        const cached = await loadBootstrapCache({
          database: vault.database,
          companyId: vault.scope.companyId,
          principalId: vault.scope.principalId,
          wallNow: this.wallNow,
        });
        if (!isUnlockRuntimeCurrent()) await assertUnlockCurrent();
        if (!cached) {
          slot = activateVaultSlot(slot, selectedSlot);
          await persistActiveVaultSlot(this.secrets, slot);
          if (slot.slot !== vault.vaultId) throw new Error('MOBILE_VAULT_SLOT_ACTIVATION_FAILED');
          if (!isUnlockRuntimeCurrent()) await assertUnlockCurrent();
          this.vault = vault;
          openedVault = null;
          this.publish({ phase: 'OFFLINE_NO_CACHE', errorCode: 'OFFLINE_NO_CACHE' });
          return vault;
        }
        resolvedBootstrap = cached.bootstrap;
      } else {
        // A terminal mobile-access revocation is not a candidate graph to
        // write back into the retired cache.  Its wire lease IDs can be the
        // same IDs that the quarantine transaction just retired; attempting
        // the insert first would throw OFFLINE_LEASE_MONOTONIC_QUARANTINE
        // and hide the established ACCESS_DISABLED contract below.
        if (!this.bootstrap.killSwitches.mobileAccessDisabled) {
          try {
            await persistBootstrapCache({
              database: vault.database,
              bootstrap: this.bootstrap,
              receivedMonotonicMs: this.monotonicNow(),
            });
            if (!await this.confirmBootstrapCandidatePersisted(vault, this.bootstrap)) {
              throw new Error('MOBILE_BOOTSTRAP_CACHE_READBACK_FAILED');
            }
            await assertUnlockCurrent();
          } catch (cause) {
            // An existing offline-deny/password-recovery transition keeps its
            // established public reason even when the candidate graph
            // readback fails.  The durable marker remains the authority; do
            // not relabel this bounded retry as a fresh persistence failure.
            const denyReason: OfflineDenyReason = slot.offlineDeny || this.offlineDenyLatched
              || this.pendingAuthoritativeAuthorityOwner !== null
              ? 'IDENTITY_TRANSITION'
              : 'AUTHORITY_PERSISTENCE_FAILED';
            try { await this.persistOfflineDeny(denyReason, slot); } catch { /* Bounded error below. */ }
            await assertUnlockCurrent();
            throw new Error('MOBILE_AUTHORITY_PERSISTENCE_FAILED', { cause });
          }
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
      let disabledAuthority = resolvedBootstrap?.killSwitches.mobileAccessDisabled === true;
      this.vault = vault;
      openedVaultCommitted = true;
      this.bootstrap = resolvedBootstrap;
      if (resolvedBootstrap) this.publishIdentity(resolvedBootstrap);
      if (!isUnlockRuntimeCurrent()) await assertUnlockCurrent();
      if (disabledAuthority) {
        await this.configureUnlockedRuntime(generation, isUnlockRuntimeCurrent);
        if (!isUnlockRuntimeCurrent()) {
          throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
        }
        if (this.snapshot.phase === 'ACCESS_DISABLED') {
          openedVault = null;
          return vault;
        }
      }
      const facilitySelected = await this.resolveActiveFacility(generation, isUnlockRuntimeCurrent);
      if (!isUnlockRuntimeCurrent()) await assertUnlockCurrent();
      if (!facilitySelected) {
        this.biometricVault?.clearPasswordFallback();
        openedVault = null;
        return vault;
      }
      // An online unlock carrying a pending authority marker is only the
      // opener for the shared authority attempt.  Do not expose authorization,
      // signer, sync, or a privileged peer before executeOnline has completed
      // the exact marker clear/claim boundary.  The online path will configure
      // this already-open vault once its authoritative response is durable.
      const deferOnlineAuthorityConfigure = this.snapshot.online
        && !disabledAuthority
        && this.pendingAuthoritativeAuthorityOwner !== null
        && !verifiedColdStartCandidate;
      let verifiedColdStartCandidateStaged = !verifiedColdStartCandidate;
      let verifiedColdStartCandidateSinks: AuthoritativeOnlineSinkResult | null = null;
      if (!deferOnlineAuthorityConfigure) {
        const configured = await this.configureUnlockedRuntime(
          generation,
          isUnlockRuntimeCurrent,
        );
        if (verifiedColdStartCandidate) {
          verifiedColdStartCandidateStaged = configured;
          if (!configured) {
            // A verified candidate may clear its marker only after its lease,
            // signer, and private sync graph have been staged successfully.
            // Keep the durable marker in place on any bounded staging miss.
            // Re-check the unlock fence before mapping a stale continuation
            // to a staging failure; lifecycle invalidation is the stronger
            // public outcome and must close the late continuation.
            await assertUnlockCurrent();
            throw new Error('MOBILE_AUTHORITY_STAGING_FAILED');
          }
          await assertUnlockCurrent();
        }
      }
      if (!isUnlockRuntimeCurrent()) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
      // A revoked mobile-access graph is terminal.  configureUnlockedRuntime
      // has already quarantined the old cache and published ACCESS_DISABLED;
      // starting a second online pass here can rotate the same lease IDs and
      // overwrite the established terminal contract with a generic stale
      // generation error.
      if (this.snapshot.phase === 'ACCESS_DISABLED') {
        openedVault = null;
        return vault;
      }
      if (verifiedColdStartCandidate) {
        let sinkFailureCode = 'MOBILE_AUTHORITY_SINKS_INCOMPLETE';
        const candidateCapability = this.captureAuthoritativeOnlineSinkCapability({
          kind: 'VERIFIED_CANDIDATE',
          attempt: null,
          vault,
          generation,
          session,
        });
        const candidateOptions: AuthoritativeOnlineSinkOptions = Object.freeze({
          ...(candidateCapability ? { capability: candidateCapability } : {}),
          suppressPublications: true,
        });
        try {
          verifiedColdStartCandidateSinks = await this.completeAuthoritativeOnlineSinks({
            vault,
            isCurrent: isUnlockRuntimeCurrent,
            options: candidateOptions,
          });
          if (!verifiedColdStartCandidateSinks?.completed
            || !verifiedColdStartCandidateSinks.hydrated
            || verifiedColdStartCandidateSinks.projectionState !== 'CURRENT') {
            sinkFailureCode = 'ASSIGNED_WORK_PROJECTION_UNAVAILABLE';
          }
        } catch (error) {
          const code = errorCode(error);
          if (candidateCapability && (isExplicitAuthorizationRejection(error)
            || code.includes('AUTHORIZATION') || code.includes('SCOPE'))) {
            if (!this.canRunPendingAuthorityInstallSink(candidateOptions) || this.vault !== vault) {
              throw new Error('MOBILE_PENDING_AUTHORITY_SINK_STALE');
            }
            if (isMobileAccessDisabledRejection(error)) {
              const accessBarrier = await this.applyMobileAccessDisabledBarrier({
                vault,
                scope: { ...vault.scope },
              });
              throw new Error(accessBarrier.durable
                ? 'MOBILE_ACCESS_DISABLED'
                : 'MOBILE_AUTHORITY_PERSISTENCE_FAILED');
            }
            if (error instanceof MobileApiError && error.status === 401) {
              const terminalRefresh = this.enterTerminalRefreshState(
                undefined,
                'EXPLICIT_AUTH_REJECTION',
                isExplicitDeviceRevocation(error) ? 'REVOKED' : 'NO_LEASE',
                exclusion,
              );
              this.publish({ writeAuthority: 'FROZEN', leaseState: 'NO_LEASE', leaseExpiresAt: null });
              await terminalRefresh;
              openedVault = null;
              throw new Error('REAUTHENTICATION_REQUIRED');
            }
            const terminalCode = await this.handleVerifiedCandidateAuthorizationScopeFailure(
              error,
              vault,
              candidateOptions,
              exclusion,
            );
            throw new Error(terminalCode);
          }
          sinkFailureCode = code.startsWith('MOBILE_')
            ? code
            : 'MOBILE_AUTHORITY_SINKS_INCOMPLETE';
        }
        // A missing assigned-work API or an incomplete private sink must never
        // be converted into a fabricated CURRENT projection. Preserve the
        // marker, fence every staged capability, and leave a safe non-write
        // snapshot so a later explicit recovery can retry the candidate.
        if (!verifiedColdStartCandidateSinks?.completed
          || !verifiedColdStartCandidateSinks.hydrated
          || verifiedColdStartCandidateSinks.projectionState !== 'CURRENT') {
          if (!isUnlockRuntimeCurrent()) await assertUnlockCurrent();
          if (this.vault === vault) {
            generation = this.fenceWriteRuntime(false);
            this.vault = null;
            this.pendingVaultLock = vault;
            try {
              await this.closeVaultSession(vault);
              if (this.pendingVaultLock === vault) this.pendingVaultLock = null;
            } catch {
              this.pendingVaultLock = vault;
            }
            this.publish({
              ...INITIAL_SNAPSHOT,
              phase: 'LOCKED',
              online: true,
              errorCode: sinkFailureCode,
              writeAuthority: 'FROZEN',
              leaseState: 'NO_LEASE',
            });
          }
          openedVault = null;
          // SecureUnlockGate treats a resolved vault as a successful unlock.
          // The private sinks are still incomplete and the vault has already
          // been closed, so surface only the bounded failure while retaining
          // the durable candidate marker for an explicit retry.
          throw new Error(sinkFailureCode);
        }
      }
      if (this.snapshot.online && !verifiedColdStartCandidate) {
        const authorityRefreshAtUnlock = this.authorityRefreshRequired;
        const pendingAuthorityAtUnlock = pendingAuthorityMarker !== null
          && (this.authorityBootstrapRefreshRequired || verifiedColdStartCandidate);
        const mutationBaselineBeforeOnlineResume = unlockPendingAuthorityMutationSnapshot!;
        // The online continuation is still owned by this unlock.  Capture its
        // exact boundary before starting the await; a later generation or
        // process-mutation snapshot is not evidence that this continuation may
        // safely rebind itself after a foreign flight has settled.
        const handoffToken = Object.freeze({});
        const handoffUnlockFlight = this.unlockFlight;
        const handoffFromGeneration = generation;
        const handoffStartupLifecycleGeneration = this.startupLifecycleGeneration;
        const handoffConnectivityEpoch = this.onlineConnectivityEpoch;
        let handoffAttempt: MobileOnlineAttempt | null = null;
        if (!handoffUnlockFlight
          || handoffUnlockFlight.promise !== exclusion
          || !mutationBaselineBeforeOnlineResume) {
          await assertUnlockCurrent();
          throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
        }
        completedUnlockPendingAuthorityMutations.length = 0;
        const handoffReceipt = await this.resumeOnlineForUnlock({
          token: handoffToken,
          exclusion,
          unlockFlight: handoffUnlockFlight,
          fromGeneration: handoffFromGeneration,
          vault,
          session: session!,
          mutationBaseline: mutationBaselineBeforeOnlineResume,
          startupLifecycleGeneration: handoffStartupLifecycleGeneration,
          connectivityEpoch: handoffConnectivityEpoch,
          onMutationCompleted: captureUnlockPendingAuthorityMutation,
          onAttemptCreated: (attempt) => { handoffAttempt = attempt; },
        });
        // A missing local signing key is a bounded unlock failure from this
        // exact attempt, not a permission to rebind the unlock to the newer
        // runtime generation. Preserve the established public error while
        // letting the normal unlock catch path close the opened vault.
        const attemptedHandoff = handoffAttempt as MobileOnlineAttempt | null;
        const ownSigningFailure = handoffReceipt === null
          && attemptedHandoff !== null
          && this.onlineFlight === null
          && this.onlineAttempt === null
          && this.snapshot.onlineAttemptId === attemptedHandoff.id
          && this.snapshot.onlineSyncState === 'FAILED'
          && this.snapshot.errorCode === 'SIGNING_KEY_MISSING'
          && this.vault === vault
          && this.session === session
          && this.unlockFlight === handoffUnlockFlight
          && this.unlockFlight.promise === exclusion
          && this.foreground
          && this.snapshot.online
          && !this.logoutFenced
          && this.startupLifecycleGeneration === handoffStartupLifecycleGeneration
          && this.onlineConnectivityEpoch === handoffConnectivityEpoch
          && this.onlineLifecycleGeneration === null
          && !this.onlineReplacementRequested;
        if (ownSigningFailure) throw new Error('SIGNING_KEY_MISSING');
        rebindUnlockPendingAuthorityMutationSnapshotAfterOwnMutation(
          mutationBaselineBeforeOnlineResume,
        );
        // Validate the complete process-scope receipt chain, including the
        // final peer claim left by a successful FULL publication.  A matching
        // epoch alone would allow an unrelated same-runtime writer to launder
        // a stale unlock continuation into the current generation.
        let mutationReceiptChainIsExact = handoffReceipt !== null;
        let expectedMutationEpoch = handoffReceipt?.mutationBaseline.epoch ?? -1;
        const seenMutationTickets = new Set<object>();
        for (const receipt of handoffReceipt?.mutationReceipts ?? []) {
          if (seenMutationTickets.has(receipt.ticket)
            || receipt.scope !== this.credentialStoreProcessScope
            || receipt.writer !== this.pendingAuthoritativeAuthorityProcessOwner
            || receipt.startEpoch !== expectedMutationEpoch + 1
            || receipt.endEpoch !== receipt.startEpoch + 1) {
            mutationReceiptChainIsExact = false;
            break;
          }
          seenMutationTickets.add(receipt.ticket);
          expectedMutationEpoch = receipt.endEpoch;
        }
        const mutationStateAfterOnlineResume = pendingAuthoritativeAuthorityMutationState(
          this.credentialStoreProcessScope,
        );
        const expectedPeerClaim = this.pendingAuthoritativeAuthorityMutationPeerRegistered
          ? mutationStateAfterOnlineResume.peer?.owner === this.pendingAuthoritativeAuthorityProcessOwner
            && mutationStateAfterOnlineResume.peer.token
              === this.pendingAuthoritativeAuthorityMutationPeerToken
            && mutationStateAfterOnlineResume.peer.fence
              === this.pendingAuthoritativeAuthorityMutationPeerFence
            && mutationStateAfterOnlineResume.peer.vaultSlot === vault.vaultId
            && mutationStateAfterOnlineResume.peer.vaultHandle === vault
          : mutationStateAfterOnlineResume.peer === null;
        mutationReceiptChainIsExact = mutationReceiptChainIsExact
          && mutationStateAfterOnlineResume.epoch === expectedMutationEpoch
          && mutationStateAfterOnlineResume.inFlight === 0
          && mutationStateAfterOnlineResume.writer === null
          && mutationStateAfterOnlineResume.logoutFence === null
          && expectedPeerClaim;
        const pendingEvidence = handoffReceipt?.pendingEvidenceCapability;
        const pendingEvidenceIsCurrent = pendingEvidence !== null && pendingEvidence !== undefined
          && pendingEvidence.kind === 'ONLINE_ATTEMPT'
          && pendingEvidence.attempt === handoffReceipt?.attempt
          && pendingEvidence.vault === vault
          && pendingEvidence.session === session
          && pendingEvidence.generation === this.runtimeGeneration
          && pendingEvidence.bootstrap === this.bootstrap
          && pendingEvidence.authorization === this.authorization
          && pendingEvidence.signer === this.signer
          && pendingEvidence.syncEngine === this.syncEngine
          && pendingEvidence.facilityId === this.snapshot.activeFacility?.id
          && pendingEvidence.pendingOwner === this.pendingAuthoritativeAuthorityOwner
          && pendingEvidence.startOwner === this.pendingAuthoritativeAuthorityStartOwner
          && pendingAuthoritativeAuthorityProcessOwnerClaimEquals(
            processPendingAuthoritativeAuthorityOwners().get(this.credentialStoreProcessScope),
            pendingEvidence.processOwnerClaim,
          )
          && this.snapshot.onlineSyncState === 'FAILED'
          && this.snapshot.writeAuthority === 'FROZEN'
          && this.snapshot.leaseState === 'NO_LEASE'
          && this.snapshot.errorCode === 'MOBILE_AUTHORITY_EVIDENCE_PENDING';
        const handoffIsCurrent = handoffReceipt !== null
          && mutationReceiptChainIsExact
          && handoffReceipt.token === handoffToken
          && handoffReceipt.exclusion === exclusion
          && handoffReceipt.unlockFlight === handoffUnlockFlight
          && handoffReceipt.attempt !== null
          && handoffReceipt.attempt.connectivityEpoch === handoffConnectivityEpoch
          && handoffReceipt.fromGeneration === handoffFromGeneration
          && handoffReceipt.fencedGeneration === handoffFromGeneration + 1
          && handoffReceipt.finalGeneration === this.runtimeGeneration
          && handoffReceipt.vault === vault
          && handoffReceipt.session === session
          && this.vault === vault
          && this.session === session
          && this.unlockFlight === handoffUnlockFlight
          && this.unlockFlight.promise === exclusion
          && this.foreground
          && this.snapshot.online
          && !this.logoutFenced
          && this.startupLifecycleGeneration === handoffStartupLifecycleGeneration
          && this.onlineConnectivityEpoch === handoffConnectivityEpoch
          && this.onlineFlight === null
          && this.onlineAttempt === null
          && this.onlineLifecycleGeneration === null
          && !this.onlineReplacementRequested
          && this.snapshot.onlineAttemptId === handoffReceipt.attempt.id
          && (handoffReceipt.outcome === 'COMPLETE'
            ? this.snapshot.onlineSyncState === 'COMPLETE'
            : handoffReceipt.outcome === 'EVIDENCE_PENDING'
              ? pendingEvidenceIsCurrent
              : this.snapshot.writeAuthority === 'FROZEN'
                && this.snapshot.errorCode === 'MOBILE_ACCESS_DISABLED');
        const currentUnlockFlight = this.unlockFlight;
        if (!handoffIsCurrent
          || currentUnlockFlight === null
          || currentUnlockFlight !== handoffUnlockFlight) {
          await assertUnlockCurrent();
          throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
        }
        generation = handoffReceipt.finalGeneration;
        currentUnlockFlight.generation = generation;
        currentUnlockFlight.scopeKey = this.unlockScopeKey();
        if (handoffReceipt.outcome === 'EVIDENCE_PENDING') {
          generation = this.fenceWriteRuntime(false);
          currentUnlockFlight.generation = generation;
          throw new Error('MOBILE_AUTHORITY_EVIDENCE_PENDING');
        }
        // The online resume may replace the bootstrap graph while the vault
        // opener is still holding its pre-resume reference.  Rebind the
        // candidate and terminal kill-switch decision before validating or
        // clearing the durable pending-authority marker; comparing the new
        // marker to the retired graph would reject a valid READ_ONLY result,
        // while retaining a disabled graph as a candidate could revive FULL.
        if (this.bootstrap) {
          resolvedBootstrap = this.bootstrap;
          disabledAuthority = resolvedBootstrap.killSwitches.mobileAccessDisabled === true;
        }
        if (this.unlockFlight?.promise === exclusion
          && (authorityRefreshAtUnlock !== null || pendingAuthorityAtUnlock)
          && this.vault === vault
          && this.session === session
          && this.foreground
          && this.snapshot.online
          && !this.logoutFenced
          // ACCESS_DISABLED is the authoritative terminal result of the
          // refresh. Rebind this unlock's generation to that result so the
          // stale-generation cleanup path cannot overwrite it.
          && !['STALE_AUTHORIZATION', 'ERROR', 'REAUTHENTICATION_REQUIRED']
            .includes(this.snapshot.phase)
          && isUnlockPendingAuthorityMutationCurrent()) {
          generation = this.runtimeGeneration;
          this.unlockFlight.generation = generation;
          this.unlockFlight.scopeKey = this.unlockScopeKey();
        }
      } else if (!this.snapshot.online) {
        await this.hydrateWork(false, false, isUnlockRuntimeCurrent);
      }
      if (!isUnlockRuntimeCurrent()) await assertUnlockCurrent();
      // The pending marker is a process-death fence for the entire online
      // authority chain.  Keep it durable through vault activation,
      // configure/lease work, and any reconnect pipeline; clearing it before
      // those sinks are complete would let a replacement process reopen a
      // rotated credential against a partially installed graph.
      if (resolvedBootstrap
        && !disabledAuthority
        && this.pendingAuthoritativeAuthorityOwner !== null) {
        const mutationBaselineBeforeClear = unlockPendingAuthorityMutationSnapshot!;
        completedUnlockPendingAuthorityMutations.length = 0;
        await this.clearPendingAuthoritativeAuthorityMarker(
          resolvedBootstrap,
          vault,
          this.pendingAuthoritativeAuthorityOwner,
          captureUnlockPendingAuthorityMutation,
        );
        rebindUnlockPendingAuthorityMutationSnapshotAfterOwnMutation(
          mutationBaselineBeforeClear,
        );
        if (!isUnlockRuntimeCurrent()) await assertUnlockCurrent();
        if (this.pendingAuthoritativeAuthorityOwner === null) {
          this.authorityBootstrapRefreshRequired = false;
        }
      }
      if (verifiedColdStartCandidate
        && this.snapshot.online
        && resolvedBootstrap?.accountAccess.mode === 'FULL'
        && verifiedColdStartCandidateStaged
        && verifiedColdStartCandidateSinks?.completed
        && verifiedColdStartCandidateSinks.projectionState === 'CURRENT'
        && verifiedColdStartCandidateSinks.hydrated) {
        if (!this.publishCommittedAuthorityIfCurrent(generation, isUnlockRuntimeCurrent, false)) {
          await assertUnlockCurrent();
        }
        const finalView = verifiedColdStartCandidateSinks.hydrated;
        this.publish({
          phase: 'READY',
          online: true,
          workItems: finalView.workItems,
          selectedWorkLocalId: finalView.selectedWorkLocalId,
          workSelectionRevision: finalView.workSelectionRevision,
          cachedWork: finalView.cachedWork,
          draft: finalView.draft,
          draftOrigin: finalView.draftOrigin,
          terminalWorkReceipt: finalView.terminalWorkReceipt,
          lastSuccessfulSync: verifiedColdStartCandidateSinks.completedAt,
          writeAuthority: 'FULL',
          leaseState: 'VALID',
          leaseExpiresAt: this.authorization?.lease.expiresAt ?? null,
          assignedProjectionState: 'CURRENT',
          errorCode: null,
        }, { allowLoadedTerminalWorkReceipt: true });
        if (!isUnlockRuntimeCurrent()) {
          openedVault = null;
          return vault;
        }
        this.scheduleSyncProgress();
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
    onMutationCompleted?: (receipt: PendingAuthoritativeAuthorityMutationReceipt) => void,
    exclusion?: Promise<unknown>,
  ): Promise<number> {
    let currentGeneration = generation;
    // A locked runtime with an outstanding bootstrap-refresh marker must load
    // the exact authoritative graph inside this unlock's receipt chain. A
    // plain authority-refresh event remains owned by the normal online resume
    // below; routing both signals through this helper would dispatch /me
    // twice and break the single-flight refresh contract.
    if (!this.authorityBootstrapRefreshRequired) return currentGeneration;
    // An ANONYMOUS session is a cold start whose refresh got no server decision
    // (the stored token and write-ahead marker were retained); restore it here
    // exactly like start() does, then bind the authority listener start() never
    // reached.
    const restoringAnonymousSession = Boolean(session && session === this.session
      && session.currentState() === 'ANONYMOUS');
    if (!session || session !== this.session
      || (!restoringAnonymousSession && session.currentState() !== 'AUTHENTICATED')) {
      throw new Error('SIGN_IN_REQUIRED');
    }
    if (!this.snapshot.online) throw new Error('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED');
    if (restoringAnonymousSession) {
      try {
        await session.refresh();
      } catch (error) {
        if (isTerminalRefreshFailure(error) || isExplicitAuthorizationRejection(error)) {
          await this.enterTerminalRefreshState(
            undefined,
            isExplicitAuthorizationRejection(error) ? 'EXPLICIT_AUTH_REJECTION' : 'TERMINAL_REFRESH',
            'NO_LEASE',
            exclusion,
          );
          throw new Error('REAUTHENTICATION_REQUIRED', { cause: error });
        }
        // A transient failure stays retryable: keep the runtime online so Retry refreshes again.
        if (isOrdinaryTransportOutage(error)) {
          throw new Error('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED', { cause: error });
        }
        throw error;
      }
      if (!this.foreground || !this.isRuntimeGenerationCurrent(currentGeneration, null, session)) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
    }
    try {
      const authoritativeSession = await this.loadAuthoritativeSession(
        currentGeneration,
        () => this.foreground && this.isRuntimeGenerationCurrent(currentGeneration, null, session),
        undefined,
        onMutationCompleted
          ? { onPendingAuthorityMutationCompleted: onMutationCompleted }
          : undefined,
      );
      if (authoritativeSession) {
        currentGeneration = authoritativeSession.generation;
        this.authorityBootstrapRefreshRequired = authoritativeSession.pendingAuthorityMarker !== null;
      }
    } catch (error) {
      if (error instanceof MobileTransportError || errorCode(error) === 'REFRESH_AMBIGUOUS') {
        this.publish({ online: false });
        throw new Error('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED', { cause: error });
      }
      throw error;
    }
    if (!this.foreground || !this.isRuntimeGenerationCurrent(currentGeneration, null, session)) {
      throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
    }
    if (!this.sessionAuthorityMatchesBootstrap(session)) {
      throw new Error('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED');
    }
    if (restoringAnonymousSession) this.bindAuthoritySession(session);
    this.authorityBootstrapRefreshRequired = this.pendingAuthoritativeAuthorityOwner !== null;
    return currentGeneration;
  }

  async suspendProviderAttachment(): Promise<void> {
    const alreadyDetached = !this.foreground;
    this.setForeground(false);
    // These transitions own their own ordered closure and recovery presentation.
    // Provider replacement must not turn them into an ordinary unlock screen.
    if (this.logoutFenced || this.terminalSecurityTransitionInProgress
      || this.snapshot.phase === 'PRIVACY_STATUS_ONLY'
      || this.snapshot.phase === 'ACCOUNT_ACTION_REQUIRED') {
      // A synchronous publication can detach the provider before its owning
      // transition assigns its flight. Inspect after that stack has unwound.
      const settled = await this.boundedLogoutOperation(Promise.resolve().then(async () => {
        const observed = new Set<Promise<void>>();
        while (true) {
          const closingVaults = [this.vault, this.pendingVaultLock, this.logoutFencedAuthority?.vault]
            .filter((vault): vault is PrincipalVaultSession => Boolean(vault));
          const flights = [this.logoutFlight, this.logoutRecoveryFlight, this.terminalRefreshFlight,
            this.pendingDeletionRecoveryFlight, ...closingVaults.map((vault) => this.vaultCloseFlights.get(vault) ?? null)]
            .filter((flight): flight is Promise<void> => flight !== null && !observed.has(flight));
          if (flights.length === 0) return;
          await Promise.allSettled(flights);
          flights.forEach((flight) => observed.add(flight));
        }
      }));
      // A retry while already detached cannot rely on another AppState edge
      // to restart a failed close. Reuse the exact pending-handle/query barrier
      // only after the ordered security owner has finished.
      if (alreadyDetached && settled.settled && !this.terminalSecurityTransitionInProgress) {
        if (this.logoutFenced && this.snapshot.logout?.state === 'LOCAL_RECOVERY_REQUIRED'
          && (this.snapshot.phase === 'LOGOUT_RECOVERY_REQUIRED' || this.snapshot.phase === 'SIGNING_OUT')) {
          await this.retryLogoutRecovery();
        } else if (!this.logoutFenced) {
          await this.retryPendingVaultClosure();
        }
      }
      if (!settled.settled || this.pendingVaultLock || this.pendingQueryScopeCleanup || this.vault
        || this.logoutFenced && this.snapshot.logout?.state === 'LOCAL_RECOVERY_REQUIRED') {
        throw new Error('MOBILE_PROVIDER_CLOSURE_INCOMPLETE');
      }
      return;
    }
    await this.closePresentationVault(undefined, true);
    await this.retryPendingVaultClosure();
  }

  async lockVault(expectedSession?: PrincipalVaultSession): Promise<void> {
    return this.closePresentationVault(expectedSession, false);
  }

  private async closePresentationVault(
    expectedSession: PrincipalVaultSession | undefined,
    preserveSpecialPresentation: boolean,
  ): Promise<void> {
    const keepPresentation = () => preserveSpecialPresentation
      && !['READY', 'OFFLINE_READY', 'LOCKED', 'LOCKED_OFFLINE',
        'OFFLINE_NO_CACHE', 'ASSIGNED_WORK_UNAVAILABLE'].includes(this.snapshot.phase);
    const lockedPhase = () => keepPresentation()
      ? this.snapshot.phase : this.snapshot.online ? 'LOCKED' as const : 'LOCKED_OFFLINE' as const;
    const active = this.vault;
    const authoritativeTransition = this.authoritativeTransitionOwner;
    if (authoritativeTransition
      && active === authoritativeTransition.oldVault
      && !authoritativeTransition.completed
      && authoritativeTransition.lockRequested
      && (!expectedSession || expectedSession === active)) {
      return authoritativeTransition.completion
        .then(() => this.closeAuthoritativeTransitionVault(authoritativeTransition));
    }
    if (authoritativeTransition
      && active === authoritativeTransition.oldVault
      && !authoritativeTransition.completed
      && !authoritativeTransition.lockRequested
      && (!expectedSession || expectedSession === active)) {
      authoritativeTransition.lockRequested = true;
      this.requestAuthoritativeTransitionClose(authoritativeTransition);
      this.biometricVault?.clearBinding();
      this.publish({
        phase: lockedPhase(),
        workItems: [], selectedWorkLocalId: null, workSelectionRevision: null,
        cachedWork: null,
        draft: null,
        assignedProjectionState: 'UNAVAILABLE',
        writeAuthority: this.snapshot.accountAccess?.mode === 'READ_ONLY' ? 'FROZEN' : 'UNKNOWN',
        leaseState: 'NO_LEASE',
        leaseExpiresAt: null,
        errorCode: keepPresentation() ? this.snapshot.errorCode : null,
      });
      return authoritativeTransition.completion
        .then(() => this.closeAuthoritativeTransitionVault(authoritativeTransition));
    }
    if (this.terminalSecurityTransitionInProgress) {
      throw new Error('MOBILE_SECURITY_TRANSITION_IN_PROGRESS');
    }
    // Publishing SIGNING_OUT synchronously unmounts SecureUnlockGate. Its
    // cleanup calls this method with the exact vault that logout captured,
    // before logoutFlight has been assigned and before sparse preservation
    // steps have been installed. Let that owned logout closure close the
    // handle only after PENDING_QUEUE/EVIDENCE barriers complete; a foreign
    // or otherwise unowned lifecycle lock must retain the eager fail-closed
    // behavior below.
    const logoutOwnedVault = this.logoutFencedAuthority?.vault;
    const logoutOwnsLifecycleClose = this.logoutFenced
      && logoutOwnedVault !== undefined
      && logoutOwnedVault !== null
      && ((expectedSession !== undefined && expectedSession === logoutOwnedVault)
        || (expectedSession === undefined && active === logoutOwnedVault));
    if (logoutOwnsLifecycleClose) return;
    if (!active) {
      // A delayed opener may not have published its session yet. Paramless
      // and expected-session locks both fence that opener so it cannot
      // resurrect a vault after the caller has moved to a locked state.
      const pendingUnlock = this.unlockFlight?.promise ?? null;
      if (pendingUnlock) this.fenceWriteRuntime();
      this.clearDraftOrigins();
      this.publish({
        phase: lockedPhase(),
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
      phase: lockedPhase(),
      workItems: [], selectedWorkLocalId: null, workSelectionRevision: null,
      cachedWork: null,
      draft: null,
      assignedProjectionState: 'UNAVAILABLE',
      writeAuthority: this.authorityRefreshRequired
        ? 'VERIFYING'
        : this.snapshot.accountAccess?.mode === 'READ_ONLY' ? 'FROZEN' : 'UNKNOWN',
      leaseState: 'NO_LEASE',
      leaseExpiresAt: null,
      errorCode: keepPresentation() ? this.snapshot.errorCode
        : this.authorityRefreshRequired ? 'MOBILE_AUTHORITY_REFRESH_REQUIRED' : null,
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

  private async configureUnlockedRuntime(
    expectedGeneration = this.runtimeGeneration,
    lifecycleGuard?: () => boolean,
    allowAuthoritativeTransition = false,
    syncEngineLifecycleGuard = lifecycleGuard,
  ): Promise<boolean> {
    if (!this.vault || !this.bootstrap || !this.api && this.snapshot.online) throw new Error('MOBILE_RUNTIME_NOT_BOOTSTRAPPED');
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const session = this.session;
    const pendingAuthorityInstall = this.pendingAuthoritativeAuthorityOwner !== null;
    // A vault-bearing continuation is valid only in the exact process
    // mutation epoch in which it captured its authority.  In particular, a
    // different runtime may commit a pending marker while an authorization
    // read is suspended; that writer must make this graph stale before it can
    // expose FULL/READY again.
    const mutationSnapshot = pendingAuthoritativeAuthorityMutationSnapshot(
      this.credentialStoreProcessScope,
    );
    const isMutationCurrent = (): boolean => {
      const state = pendingAuthoritativeAuthorityMutationState(this.credentialStoreProcessScope);
      return state.epoch === mutationSnapshot.epoch
        && state.inFlight === mutationSnapshot.inFlight
        && state.writer === null;
    };
    const fenceMutationRace = (): void => {
      if (isMutationCurrent()) return;
      this.fenceWriteRuntime(false);
      this.publishPendingAuthorityRecovery();
    };
    const isCurrent = () => this.foreground
      && (!this.isTerminalSecurityTransitionActive() || allowAuthoritativeTransition)
      && this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)
      && isMutationCurrent()
      && (lifecycleGuard ? lifecycleGuard() : true);
    if (!isCurrent()) {
      fenceMutationRace();
      return false;
    }
    const principal = bootstrap.principal;
    if (this.vault.scope.companyId !== principal.companyId || this.vault.scope.principalId !== principal.principalId) {
      throw new Error('VAULT_SCOPE_MISMATCH');
    }
    if (bootstrap.killSwitches.mobileAccessDisabled) {
      await quarantineBootstrapCache(vault.database, principal.companyId, principal.principalId, 'MOBILE_ACCESS_DISABLED');
      if (!isCurrent()) {
        fenceMutationRace();
        return false;
      }
      this.publish({
        phase: 'ACCESS_DISABLED', writeAuthority: 'FROZEN', leaseState: 'NO_LEASE', leaseExpiresAt: null,
        errorCode: 'MOBILE_ACCESS_DISABLED',
      });
      return false;
    }
    if (bootstrap.accountAccess.mode !== 'FULL') {
      if (!this.registerPendingAuthoritativeAuthorityMutationPeer(mutationSnapshot)) {
        this.fencePendingAuthoritativeAuthorityMutationPeer();
        return false;
      }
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
      if (!this.registerPendingAuthoritativeAuthorityMutationPeer(mutationSnapshot)) {
        this.fencePendingAuthoritativeAuthorityMutationPeer();
        return false;
      }
      this.clearDraftOrigins();
      this.authorization = null;
      this.syncEngine = null;
      this.signer?.destroy();
      this.signer = null;
      this.publish({ writeAuthority: 'FROZEN', leaseState: 'NO_LEASE', leaseExpiresAt: null });
      return false;
    }
    const deviceId = this.loginDeviceId ?? bootstrap.leases[0]?.lease.deviceId;
    let authorizationLoadAttempted = false;
    let stagedAuthorization: MobileOfflineAuthorizationContext | null = null;
    if (facility && deviceId) {
      authorizationLoadAttempted = true;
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
        stagedAuthorization = null;
      }
    }
    if (!isCurrent()) {
      fenceMutationRace();
      return false;
    }
    if (authorizationLoadAttempted) {
      // Keep the awaited lease local until the exact foreground/lifecycle
      // owner is still current. Generation alone does not fence an online
      // flight across a background transition.
      if (!isCurrent()) {
        fenceMutationRace();
        return false;
      }
      this.authorization = stagedAuthorization;
    }
    if (!this.authorization) {
      this.publish({
        writeAuthority: 'FROZEN', leaseState: 'NO_LEASE', leaseExpiresAt: null,
        errorCode: 'OFFLINE_AUTHORIZATION_CACHE_MISSING',
      });
      return false;
    }
    this.loginDeviceId ??= this.authorization.deviceId;
    if (!pendingAuthorityInstall
      && !this.activateDeviceLeaseLifecycle(expectedGeneration, allowAuthoritativeTransition)) {
      if (isCurrent()) {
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
    if (!isCurrent()) {
      loadedSigner.destroy();
      return false;
    }
    this.signer?.destroy();
    this.signer = loadedSigner;
    if (this.api && this.authorization) {
      this.syncEngine = this.createSyncEngine(
        expectedGeneration,
        vault,
        session,
        bootstrap.accountAccess.mode === 'FULL' ? syncEngineLifecycleGuard : lifecycleGuard,
      );
      if (!isCurrent()) {
        this.syncEngine = null;
        this.signer?.destroy();
        this.signer = null;
        return false;
      }
    }
    if (!isCurrent()) {
      fenceMutationRace();
      return false;
    }
    if (pendingAuthorityInstall) {
      // The marker is the process-death fence for this exact graph. Keep the
      // signer, lease and sync engine private for the remaining authoritative
      // pipeline, but never expose a privileged snapshot or peer claim until
      // the final exact-null marker receipt is consumed.
      this.authorityBootstrapRefreshRequired = true;
      this.publish({
        writeAuthority: 'VERIFYING',
        leaseState: 'NO_LEASE',
        leaseExpiresAt: null,
        errorCode: 'MOBILE_AUTHORITY_REFRESH_REQUIRED',
      });
      return true;
    }
    if (!this.registerPendingAuthoritativeAuthorityMutationPeer(mutationSnapshot)) {
      this.fencePendingAuthoritativeAuthorityMutationPeer();
      return false;
    }
    if (this.authorityRefreshRequired) {
      this.publish({ writeAuthority: 'VERIFYING', errorCode: 'MOBILE_AUTHORITY_REFRESH_REQUIRED' });
      return true;
    }
    if (!isCurrent()) return false;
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
    if (this.terminalSecurityTransitionInProgress) return;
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
    if (this.snapshot.online !== online) this.onlineConnectivityEpoch += 1;
    if (!online) {
      // A reconnect request is meaningful only while the user remains online
      // after the old attempt settles.  Going offline again cancels it.
      this.onlineReplacementRequested = false;
    } else if (this.onlineFlight
      && this.onlineAttempt !== null
      && this.snapshot.onlineSyncState === 'CANCELLED_STALE') {
      // Keep the old flight permanently stale and remember one replacement;
      // repeated online notifications coalesce into this boolean.
      this.onlineReplacementRequested = true;
    }
    const phase = this.snapshot.phase;
    const preservesTerminalPhase = phase === 'ACCESS_DISABLED'
      || phase === 'STALE_AUTHORIZATION'
      || phase === 'ERROR';
    const onlineReconciliationInFlight = this.snapshot.onlineSyncState === 'RUNNING'
      || this.snapshot.assignedProjectionState === 'LOADING'
      || this.snapshot.assignedProjectionState === 'UNCONFIRMED';
    const readyLikeOfflinePhase = phase === 'OFFLINE_READY' || phase === 'OFFLINE_NO_CACHE';
    const shouldClassifyOffline = !online && !preservesTerminalPhase
      && (phase === 'READY' || (readyLikeOfflinePhase && onlineReconciliationInFlight));
    const offlineProjectionState = shouldClassifyOffline
      ? this.activeFacilityRetainedProjectionState()
      : null;
    const retainedOfflineProjection = offlineProjectionState === 'STALE';
    const shouldCancelOnlineAttempt = !online
      && this.onlineAttempt !== null
      && this.snapshot.onlineSyncState === 'RUNNING';
    this.publish({
      online,
      deviceListState: 'IDLE',
      deviceActionDeviceId: null,
      ...(shouldCancelOnlineAttempt ? { onlineSyncState: 'CANCELLED_STALE' as const } : {}),
      ...(offlineProjectionState ? {
        phase: retainedOfflineProjection ? 'OFFLINE_READY' as const : 'OFFLINE_NO_CACHE' as const,
        assignedProjectionState: offlineProjectionState,
        errorCode: retainedOfflineProjection ? null : 'OFFLINE_NO_CACHE',
      } : {}),
    });
    if (!online) {
      const authoritativeTransition = this.authoritativeTransitionOwner;
      if (authoritativeTransition
        && !authoritativeTransition.completed
        && this.vault === authoritativeTransition.oldVault) {
        this.requestAuthoritativeTransitionClose(authoritativeTransition);
      }
    }
    if (online && !this.signInInProgress && this.vault && this.foreground
      && !this.logoutFenced && !this.isTerminalSecurityTransitionActive()) {
      this.activateDeviceLeaseLifecycle();
      void this.resumeOnline();
    }
    if (!online) {
      this.stopSyncProgress();
    }
  }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    if (!foreground) {
      this.startupLifecycleGeneration += 1;
      const authoritativeTransition = this.authoritativeTransitionOwner;
      if (authoritativeTransition
        && !authoritativeTransition.completed
        && this.vault === authoritativeTransition.oldVault) {
        this.requestAuthoritativeTransitionClose(authoritativeTransition);
      }
      this.invalidatePendingUnlockForBackground();
      const pendingDeletionVault = this.pendingVaultLock;
      const logoutOwnsPendingVault = this.logoutFenced
        && this.logoutFencedAuthority?.vault === pendingDeletionVault;
      // Logout-owned vaults remain open until their ordered local-preservation
      // barriers finish; AppState must not steal the final close from logout.
      if (pendingDeletionVault && !logoutOwnsPendingVault) {
        // A deletion-recovery vault can be staged locally while its durable
        // arm/open flight is still settling. Fence and begin closing that
        // exact handle immediately; the tracked recovery flight keeps its
        // ownership until the close succeeds or is retried.
        void this.closeVaultSessionRetaining(pendingDeletionVault);
      }
      this.stopSyncProgress();
      this.deviceLeaseManager.disarm();
      if (!this.biometricSettingsFlight) this.biometricVault?.clearBinding();
      return;
    }
    this.releaseForegroundWaiters();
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
    // A password login owns the runtime transition after its server response.
    // Do not let the AppState resume hook start a competing online flight while
    // that transition is waiting to re-enter its foreground epoch.
    if (this.signInInProgress) return;
    if (this.vault && !this.logoutFenced && !this.isTerminalSecurityTransitionActive()) {
      this.activateDeviceLeaseLifecycle();
    }
    if (this.snapshot.online && this.vault && !this.isTerminalSecurityTransitionActive()) {
      void this.resumeOnline();
      this.scheduleSyncProgress();
    }
  }

  private invalidatePendingUnlockForBackground(): void {
    if (!this.unlockFlight) return;
    // Logout already owns the generation and drains the unlock before its
    // ordered close. A background attachment must not replace that owner.
    if (this.logoutFenced || this.terminalSecurityTransitionInProgress) return;
    const openedVault = this.vault;
    this.fenceWriteRuntime(false);
    if (openedVault && this.vault === openedVault) {
      this.vault = null;
      this.pendingVaultLock = openedVault;
      void this.closeVaultSession(openedVault).then(
        () => {
          if (this.pendingVaultLock === openedVault) this.pendingVaultLock = null;
        },
        () => {
          this.pendingVaultLock = openedVault;
        },
      );
    }
    this.publish({
      phase: this.snapshot.online ? 'LOCKED' : 'LOCKED_OFFLINE',
      workItems: [],
      selectedWorkLocalId: null,
      workSelectionRevision: null,
      cachedWork: null,
      draft: null,
      assignedProjectionState: 'UNAVAILABLE',
      writeAuthority: this.authorityRefreshRequired
        ? 'VERIFYING'
        : this.snapshot.accountAccess?.mode === 'READ_ONLY' ? 'FROZEN' : 'UNKNOWN',
      leaseState: 'NO_LEASE',
      leaseExpiresAt: null,
      errorCode: this.authorityRefreshRequired ? 'MOBILE_AUTHORITY_REFRESH_REQUIRED' : null,
    });
  }

  private settlePublicOnlineFlight(
    active: Promise<void>,
    retryDeferredAuthorityRefresh: boolean,
  ): Promise<void> {
    const activeLifecycleGeneration = this.onlineLifecycleGeneration;
    return active.then(async () => {
      const terminal = this.terminalRefreshFlight;
      if (terminal && this.terminalRefreshConcurrentOnlineFlight === active) {
        // The registered online flight has settled, so a terminal flight that
        // was draining it can now finish without creating a circular wait.
        await terminal;
        return;
      }
      // Security terminal publication must win over lifecycle retry.  A
      // background/foreground joiner may otherwise observe the old flight's
      // settlement and immediately create a fresh FULL-authority attempt.
      if (this.isTerminalSecurityTransitionActive()) return;
      if (retryDeferredAuthorityRefresh
        && activeLifecycleGeneration !== null
        && activeLifecycleGeneration !== this.startupLifecycleGeneration
        && this.foreground) {
        await this.resumeOnline();
        return;
      }
      if (this.onlineReplacementRequested) {
        if (this.snapshot.online && this.foreground
          && !this.isTerminalSecurityTransitionActive()
          && !this.logoutFenced && !this.refreshTerminalLatched
          && this.vault && this.session && this.dependencies.authGateway) {
          await this.resumeOnline();
          return;
        }
        this.onlineReplacementRequested = false;
      }
      // A public authority fence invalidates the old attempt synchronously,
      // but it must not turn a caller that merely joined that old flight into
      // an implicit second network pass.  A replacement is queued explicitly
      // by resumeOnline() after the fence (or by a subsequent connectivity
      // notification), preserving reconnect coalescing while keeping late A
      // continuations permanently stale.
    });
  }

  /**
   * Starts an online flight only for the unlock that captured this exact
   * handoff boundary.  Joining an existing flight, a queued replacement, or
   * another owner is intentionally not a valid handoff: the unlock must fail
   * closed rather than rebind to a foreign generation after the await.
   */
  private resumeOnlineForUnlock(input: {
    token: object;
    exclusion: Promise<unknown>;
    unlockFlight: object;
    fromGeneration: number;
    vault: PrincipalVaultSession;
    session: MemoryAccessSession;
    mutationBaseline: Readonly<{ epoch: number; inFlight: number }>;
    startupLifecycleGeneration: number;
    connectivityEpoch: number;
    onMutationCompleted: (receipt: PendingAuthoritativeAuthorityMutationReceipt) => void;
    onAttemptCreated?: (attempt: MobileOnlineAttempt) => void;
  }): Promise<UnlockOnlineHandoffReceipt | null> {
    const mutationState = pendingAuthoritativeAuthorityMutationState(
      this.credentialStoreProcessScope,
    );
    if (this.onlineFlight !== null
      || this.onlineAttempt !== null
      || this.onlineReplacementRequested
      || (this.authoritativeTransitionOwner !== null
        && !this.authoritativeTransitionOwner.completed)
      || this.facilitySwitchFlight !== null
      || this.syncProgressFlight !== null
      || this.runtimeGeneration !== input.fromGeneration
      || this.vault !== input.vault
      || this.session !== input.session
      || this.unlockFlight !== input.unlockFlight
      || this.unlockFlight?.promise !== input.exclusion
      || !this.foreground
      || !this.snapshot.online
      || this.logoutFenced
      || this.startupLifecycleGeneration !== input.startupLifecycleGeneration
      || this.onlineConnectivityEpoch !== input.connectivityEpoch
      || mutationState.epoch !== input.mutationBaseline.epoch
      || mutationState.inFlight !== input.mutationBaseline.inFlight
      || mutationState.writer !== null
      || mutationState.logoutFence !== null) {
      return Promise.resolve(null);
    }
    const handoff: UnlockOnlineHandoffContext = {
      token: input.token,
      exclusion: input.exclusion,
      unlockFlight: input.unlockFlight,
      fromGeneration: input.fromGeneration,
      vault: input.vault,
      session: input.session,
      mutationBaseline: input.mutationBaseline,
      startupLifecycleGeneration: input.startupLifecycleGeneration,
      connectivityEpoch: input.connectivityEpoch,
      attempt: null,
      fencedGeneration: null,
      lastOwnedGeneration: null,
      finalGeneration: null,
      outcome: null,
      pendingEvidenceCapability: null,
      invalid: false,
      mutationReceipts: [],
    };
    const captureMutation = (receipt: PendingAuthoritativeAuthorityMutationReceipt): void => {
      handoff.mutationReceipts.push(receipt);
      input.onMutationCompleted(receipt);
    };
    const active = this.resumeOnline(captureMutation, handoff);
    if (handoff.attempt) input.onAttemptCreated?.(handoff.attempt);
    return active.then(
      () => {
        if (handoff.invalid
          || !handoff.attempt
          || handoff.fencedGeneration === null
          || handoff.finalGeneration === null
          || handoff.outcome === null) return null;
        return Object.freeze({
          token: handoff.token,
          exclusion: handoff.exclusion,
          unlockFlight: handoff.unlockFlight,
          attempt: handoff.attempt,
          fromGeneration: handoff.fromGeneration,
          fencedGeneration: handoff.fencedGeneration,
          finalGeneration: handoff.finalGeneration,
          vault: handoff.vault,
          session: handoff.session,
          mutationBaseline: handoff.mutationBaseline,
          mutationReceipts: Object.freeze([...handoff.mutationReceipts]),
          startupLifecycleGeneration: handoff.startupLifecycleGeneration,
          connectivityEpoch: handoff.connectivityEpoch,
          outcome: handoff.outcome,
          pendingEvidenceCapability: handoff.pendingEvidenceCapability,
        });
      },
      () => null,
    );
  }

  resumeOnline(
    onMutationCompleted?: (receipt: PendingAuthoritativeAuthorityMutationReceipt) => void,
    unlockHandoff?: UnlockOnlineHandoffContext,
  ): Promise<void> {
    if (this.isTerminalSecurityTransitionActive()) {
      return this.terminalRefreshFlight ?? Promise.resolve();
    }
    const authoritativeTransition = this.authoritativeTransitionOwner;
    if (authoritativeTransition && !authoritativeTransition.completed) {
      return this.settleAuthoritativeTransition(authoritativeTransition).then(() => undefined);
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
      if (this.authorityRefreshRequired
        && this.snapshot.onlineSyncState === 'CANCELLED_STALE') {
        // An explicit resume after a synchronous authority fence requests one
        // replacement attempt. Calls that only joined A remain observers of
        // A and cannot accidentally relaunch a late refresh.
        this.onlineReplacementRequested = true;
      }
      return this.settlePublicOnlineFlight(active, true);
    }
    if (this.syncProgressFlight) {
      const active = this.syncProgressFlight;
      // Periodic queue progress and the full reconnect pipeline share the
      // same durable work rows.  Let the already-started progress flight
      // settle before registering an online owner; otherwise ASSIGNED_PULL /
      // HYDRATE can race a receipt drain and hide the selected local draft.
      return active.then(
        () => this.resumeOnline(),
        () => this.resumeOnline(),
      );
    }
    const lifecycleGeneration = this.startupLifecycleGeneration;
    if (!this.vault || !this.session || !this.dependencies.authGateway
      || !this.foreground || !this.snapshot.online) {
      return Promise.resolve();
    }
    // A queued reconnect is a fresh attempt, never a revival of the stale
    // continuation that was cancelled by the previous connectivity epoch.
    this.onlineReplacementRequested = false;
    const attempt = this.beginOnlineAttempt();
    if (unlockHandoff) {
      if (unlockHandoff.attempt !== null) unlockHandoff.invalid = true;
      unlockHandoff.attempt = attempt;
    }
    // Publish the epoch before executeOnline can synchronously reach an
    // AccessSession refresh callback. This makes the callback's lifecycle
    // guard authoritative even during the first microtask of the flight.
    this.onlineLifecycleGeneration = lifecycleGeneration;
    const active = this.executeOnline(
      lifecycleGeneration,
      attempt,
      onMutationCompleted,
      unlockHandoff,
    ).finally(() => {
      let scheduleProgress = false;
      if (this.onlineFlight === active) {
        this.onlineFlight = null;
        this.onlineLifecycleGeneration = null;
        scheduleProgress = true;
      }
      if (this.onlineAttempt === attempt) this.onlineAttempt = null;
      // `executeOnline` schedules its next periodic pass before this finally
      // block, while `onlineFlight` is still registered.  Re-arm after the
      // owner is released so a timer that was suppressed during reconnect is
      // not lost.
      if (scheduleProgress && this.snapshot.onlineSyncState === 'COMPLETE') this.scheduleSyncProgress();
    });
    this.onlineFlight = active;
    this.onlineLifecycleGeneration = lifecycleGeneration;
    // `beginOnlineAttempt` updates the snapshot synchronously so stage
    // capture is available before the first await. Notify only after the
    // flight is registered, avoiding re-entrant duplicate attempts.
    this.publish({
      onlineSyncState: 'RUNNING',
      onlineStage: attempt.stage,
      onlineAttemptId: attempt.id,
    });
    return this.settlePublicOnlineFlight(active, false);
  }

  requireAuthorityRefresh(eventType: MobileAuthoritySecurityEvent): void {
    if (this.logoutFenced || this.isTerminalSecurityTransitionActive() || !this.session) return;
    const epoch = ++this.authorityRefreshEpoch;
    this.authorityRefreshRequired = Object.freeze({ epoch, eventType });
    const activeAttempt = this.onlineAttempt;
    const cancelActiveAttempt = activeAttempt !== null
      && this.snapshot.onlineSyncState === 'RUNNING';
    const retainedProjection = cancelActiveAttempt
      ? this.activeFacilityRetainedProjectionState()
      : undefined;
    // Invalidate the online identity and expose its CANCELLED_STALE state in
    // one synchronous publication. The old flight may still settle, but it
    // can no longer pass its RUNNING guard and publish COMPLETE before the
    // queued refresh replacement starts.
    this.fenceWriteRuntime(false);
    this.publish({
      writeAuthority: 'VERIFYING',
      leaseState: 'VERIFYING',
      leaseExpiresAt: null,
      devices: [],
      deviceListState: 'IDLE',
      deviceActionDeviceId: null,
      terminalWorkReceipt: null,
      ...(cancelActiveAttempt && activeAttempt ? {
        onlineSyncState: 'CANCELLED_STALE' as const,
        onlineStage: activeAttempt.stage,
        onlineAttemptId: activeAttempt.id,
        assignedProjectionState: retainedProjection ?? this.activeFacilityRetainedProjectionState(),
      } : {}),
      errorCode: 'MOBILE_AUTHORITY_REFRESH_REQUIRED',
    });
  }

  handleAuthorityEvent(eventType: MobileRuntimeAuthorityEvent): Promise<void> {
    if (this.logoutFenced) return this.logoutFlight ?? Promise.resolve();
    if (eventType === 'DEVICE_REVOKED' || eventType === 'SESSION_REVOKED') {
      return this.enterTerminalRefreshState(undefined, 'EXPLICIT_AUTH_REJECTION', 'REVOKED');
    }
    if (eventType === 'TOKEN_EXPIRED') {
      return this.enterTerminalRefreshState(undefined, 'TERMINAL_REFRESH', 'NO_LEASE');
    }
    if (this.isTerminalSecurityTransitionActive()) {
      return this.terminalRefreshFlight ?? Promise.resolve();
    }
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

  private async refreshActiveDeviceLease(
    expectedGeneration: number,
    lifecycleGuard?: () => boolean,
  ): Promise<boolean> {
    const api = this.api;
    const bootstrap = this.bootstrap;
    const vault = this.vault;
    const session = this.session;
    const facilityId = this.snapshot.activeFacility?.id;
    const deviceId = this.loginDeviceId;
    const isCurrent = () => this.isRuntimeGenerationCurrent(expectedGeneration, vault, session)
      && (lifecycleGuard?.() ?? true)
      && this.bootstrap === bootstrap
      && this.snapshot.activeFacility?.id === facilityId;
    if (!api || typeof api.refreshLease !== 'function' || !bootstrap || !vault || !facilityId || !deviceId
      || bootstrap.accountAccess.mode !== 'FULL') return false;
    if (!isCurrent()) return false;
    const response = await api.refreshLease(facilityId);
    if (!isCurrent()) return false;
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

  private async executeOnline(
    lifecycleGeneration = this.startupLifecycleGeneration,
    attempt?: MobileOnlineAttempt,
    onMutationCompleted?: (receipt: PendingAuthoritativeAuthorityMutationReceipt) => void,
    unlockHandoff?: UnlockOnlineHandoffContext,
  ): Promise<void> {
    if (this.logoutFenced || this.isTerminalSecurityTransitionActive()
      || !this.vault || !this.session || !this.dependencies.authGateway
      || !this.foreground || !this.snapshot.online) return;
    const vault = this.vault;
    const session = this.session;
    let generation = this.runtimeGeneration;
    const fromGeneration = generation;
    // Direct callers are not part of the public online-flight path, but keep
    // their execution observable and fenced just like `resumeOnline`.
    const onlineAttempt = attempt ?? this.beginOnlineAttempt();
    let securityFacilityId = this.snapshot.activeFacility?.id ?? null;
    const queryScopeCleanerAtAuthority = this.queryScopeCleaner;
    let onlinePendingAuthorityMutationSnapshot = pendingAuthoritativeAuthorityMutationSnapshot(
      this.credentialStoreProcessScope,
    );
    const completedOnlinePendingAuthorityMutations: PendingAuthoritativeAuthorityMutationReceipt[] = [];
    const captureOnlinePendingAuthorityMutation = (
      receipt: PendingAuthoritativeAuthorityMutationReceipt,
    ): void => {
      completedOnlinePendingAuthorityMutations.push(receipt);
      onMutationCompleted?.(receipt);
    };
    const rebindOnlinePendingAuthorityMutationSnapshot = (
      baseline: Readonly<{ epoch: number; inFlight: number }>,
    ): void => {
      if (completedOnlinePendingAuthorityMutations.length === 0) return;
      let expectedStartEpoch = baseline.epoch + 1;
      let expectedEndEpoch = baseline.epoch;
      const seenTickets = new Set<object>();
      for (const receipt of completedOnlinePendingAuthorityMutations) {
        if (seenTickets.has(receipt.ticket)
          || receipt.scope !== this.credentialStoreProcessScope
          || receipt.writer !== this.pendingAuthoritativeAuthorityProcessOwner
          || receipt.startEpoch !== expectedStartEpoch
          || receipt.endEpoch !== receipt.startEpoch + 1
          || receipt.startEpoch !== expectedEndEpoch + 1) {
          completedOnlinePendingAuthorityMutations.length = 0;
          return;
        }
        seenTickets.add(receipt.ticket);
        expectedEndEpoch = receipt.endEpoch;
        expectedStartEpoch = receipt.endEpoch + 1;
      }
      const current = pendingAuthoritativeAuthorityMutationState(this.credentialStoreProcessScope);
      if (current.epoch !== expectedEndEpoch || current.inFlight !== 0 || current.writer !== null) {
        completedOnlinePendingAuthorityMutations.length = 0;
        return;
      }
      onlinePendingAuthorityMutationSnapshot = Object.freeze({ epoch: expectedEndEpoch, inFlight: 0 });
      completedOnlinePendingAuthorityMutations.length = 0;
    };
    const isOnlinePendingAuthorityMutationCurrent = (): boolean => {
      const current = pendingAuthoritativeAuthorityMutationState(this.credentialStoreProcessScope);
      return current.epoch === onlinePendingAuthorityMutationSnapshot.epoch
        && current.inFlight === 0;
    };
    const isOnlineCurrent = () => this.foreground
      && this.snapshot.online
      && lifecycleGeneration === this.startupLifecycleGeneration
      && onlineAttempt.connectivityEpoch === this.onlineConnectivityEpoch
      && this.isRuntimeGenerationCurrent(generation, vault, session)
      && isOnlinePendingAuthorityMutationCurrent();
    let pendingEvidenceCapability: AuthoritativeOnlineSinkCapability | null = null;
    let periodicEngineOwner: Readonly<{
      facilityId: string;
      generation: number;
      engine: MobileSyncEngine;
      bootstrap: ReturnTypeOfBootstrap;
      authorization: MobileOfflineAuthorizationContext;
      signer: DeviceSigningKey;
      api: MobileApiClient;
      peerToken: object;
    }> | null = null;
    const isOnlineEngineCurrent = () => {
      if (!isOnlineCurrent()) return false;
      if (!periodicEngineOwner) return this.ownsOnlineAttempt(onlineAttempt);
      const mutationState = pendingAuthoritativeAuthorityMutationState(this.credentialStoreProcessScope);
      return periodicEngineOwner.generation === generation
        && this.syncEngine === periodicEngineOwner.engine
        && this.bootstrap === periodicEngineOwner.bootstrap
        && this.authorization === periodicEngineOwner.authorization
        && this.signer === periodicEngineOwner.signer
        && this.api === periodicEngineOwner.api
        && mutationState.peer?.owner === this.pendingAuthoritativeAuthorityProcessOwner
        && mutationState.peer.token === periodicEngineOwner.peerToken
        && this.snapshot.onlineAttemptId === onlineAttempt.id
        && this.snapshot.onlineSyncState === 'COMPLETE'
        && this.snapshot.activeFacility?.id === periodicEngineOwner.facilityId
        && (this.snapshot.phase === 'READY' || this.snapshot.phase === 'OFFLINE_READY')
        && this.snapshot.writeAuthority === 'FULL'
        && this.snapshot.accountAccess?.mode === 'FULL'
        && this.authorityRefreshRequired === null
        && this.pendingAuthoritativeAuthorityOwner === null
        && this.onlineFlight === null
        && this.onlineAttempt === null
        && !this.isTerminalSecurityTransitionActive();
    };
    const ownsSecurityResponse = () => this.ownsOnlineSecurityResponse({
      attempt: onlineAttempt,
      generation,
      vault,
      session,
      facilityId: securityFacilityId,
    });
    let authoritativeGraphTransitionPending = false;
    const authorityRefresh = this.authorityRefreshRequired;
    this.authorityRefreshAttempt = authorityRefresh
      ? Object.freeze({ epoch: authorityRefresh.epoch, runtimeGeneration: generation })
      : null;
    let pendingAuthorityStartContext: PendingAuthoritativeAuthorityStartContext | null = null;
    let preDispatchAuthorityAttemptStarted = false;
    let preDispatchAuthorityAttemptCommitted = false;
    const onlineStartOwner = Object.freeze({});
    try {
      // An already-mounted vault is still an authority-bearing graph. Fence
      // its private write surface synchronously, then reserve the same
      // write-ahead marker used by cold start before refresh or /me can
      // dispatch. Keep the captured vault/session/api handles for this exact
      // attempt; the normal configure step rebuilds private capabilities only
      // after the authoritative graph is durably reconciled.
      if (!isOnlineCurrent()) {
        this.cancelOnlineAttemptIfCurrent(onlineAttempt);
        return;
      }
      this.unregisterPendingAuthoritativeAuthorityMutationPeer();
      generation = this.fenceWriteRuntime(false, false, true);
      if (unlockHandoff) {
        const handoffOwnsFence = !unlockHandoff.invalid
          && unlockHandoff.attempt === onlineAttempt
          && unlockHandoff.fromGeneration === fromGeneration
          && unlockHandoff.vault === vault
          && unlockHandoff.session === session
          && this.runtimeGeneration === generation
          && generation > fromGeneration;
        if (handoffOwnsFence) {
          unlockHandoff.fencedGeneration = generation;
          unlockHandoff.lastOwnedGeneration = generation;
        } else {
          unlockHandoff.invalid = true;
        }
      }
      preDispatchAuthorityAttemptStarted = true;
      const markerMutationBaseline = onlinePendingAuthorityMutationSnapshot;
      pendingAuthorityStartContext = await this.ensurePendingAuthorityBeforeNetwork(
        vault,
        onlineStartOwner,
        captureOnlinePendingAuthorityMutation,
      );
      rebindOnlinePendingAuthorityMutationSnapshot(markerMutationBaseline);
      preDispatchAuthorityAttemptCommitted = pendingAuthorityStartContext !== null;
      if (!isOnlineCurrent()) {
        this.cancelOnlineAttemptIfCurrent(onlineAttempt);
        return;
      }
      if (!this.markOnlineStage(onlineAttempt, 'AUTHORITATIVE_SESSION')) return;
      if (!session.currentAccessToken()) {
        await session.refresh();
      }
      if (!isOnlineCurrent()) {
        this.cancelOnlineAttemptIfCurrent(onlineAttempt);
        return;
      }
      const authoritativeSession = await this.loadAuthoritativeSession(
        generation,
        isOnlineCurrent,
        undefined,
        {
          attempt: onlineAttempt,
          queryScopeCleaner: queryScopeCleanerAtAuthority,
          authorityRefreshEpoch: authorityRefresh?.epoch ?? null,
          pendingAuthorityStartContext,
          preDispatchAuthorityFenceGeneration: generation,
          onPendingAuthorityMutationCompleted: captureOnlinePendingAuthorityMutation,
          onAuthoritativeContraction: () => { authoritativeGraphTransitionPending = true; },
        },
      );
      const mutationBaselineAfterAuthorityLoad = onlinePendingAuthorityMutationSnapshot;
      rebindOnlinePendingAuthorityMutationSnapshot(mutationBaselineAfterAuthorityLoad);
      if (authoritativeSession) {
        const previousGeneration = generation;
        generation = authoritativeSession.generation;
        if (unlockHandoff && !unlockHandoff.invalid && generation !== previousGeneration) {
          if (unlockHandoff.lastOwnedGeneration !== previousGeneration
            || this.runtimeGeneration !== generation
            || generation <= previousGeneration) {
            unlockHandoff.invalid = true;
          } else {
            unlockHandoff.lastOwnedGeneration = generation;
          }
        }
        securityFacilityId = authoritativeSession.securityFacilityId;
        authoritativeGraphTransitionPending = authoritativeSession.authorityFenced;
        if (authorityRefresh && this.authorityRefreshAttempt?.epoch === authorityRefresh.epoch) {
          this.authorityRefreshAttempt = Object.freeze({
            epoch: authorityRefresh.epoch,
            runtimeGeneration: generation,
          });
        }
      }
      let authoritativeTransitionHandled = false;
      const transitionOwner = this.authoritativeTransitionOwner;
      if (authoritativeSession?.scopeContracted
        && transitionOwner?.candidateBootstrap === this.bootstrap) {
        const transitionMutationBaseline = onlinePendingAuthorityMutationSnapshot;
        const transition = await this.settleAuthoritativeTransition(transitionOwner);
        if (transition.committed && transition.pendingAuthorityMutationReceipt) {
          // The transition runs in its own asynchronous owner flight, so its
          // successful marker clear cannot arrive through the load callback.
          // Consume the exact receipt here, against the snapshot captured
          // before waiting; any unrelated writer invalidates the chain.
          completedOnlinePendingAuthorityMutations.push(
            transition.pendingAuthorityMutationReceipt,
          );
          onMutationCompleted?.(transition.pendingAuthorityMutationReceipt);
          rebindOnlinePendingAuthorityMutationSnapshot(transitionMutationBaseline);
        }
        authoritativeTransitionHandled = true;
        authoritativeGraphTransitionPending = false;
        if (!transition.committed || transitionOwner.closeRequested || this.vault !== vault) return;
      }
      // A mobile-access kill switch is already a terminal authority result.
      // Do not rotate leases or write the disabled candidate back into the
      // just-quarantined graph; configureUnlockedRuntime performs the exact
      // cache quarantine and publishes ACCESS_DISABLED at the authorization
      // stage.
      if (this.bootstrap?.killSwitches.mobileAccessDisabled) {
        if (!this.markOnlineStage(onlineAttempt, 'AUTHORIZATION_LOAD')) return;
        await this.configureUnlockedRuntime(
          generation,
          isOnlineCurrent,
          authoritativeSession?.scopeContracted ?? false,
          isOnlineEngineCurrent,
        );
        if (!isOnlineCurrent()) {
          this.cancelOnlineAttemptIfCurrent(onlineAttempt);
          return;
        }
        this.blockOnlineAttempt(onlineAttempt);
        if (unlockHandoff
          && !unlockHandoff.invalid
          && unlockHandoff.lastOwnedGeneration === generation
          && this.runtimeGeneration === generation
          && this.vault === vault
          && this.session === session
          && this.snapshot.phase === 'ACCESS_DISABLED') {
          unlockHandoff.finalGeneration = generation;
          unlockHandoff.outcome = 'ACCESS_DISABLED';
        }
        return;
      }
      if (!isOnlineCurrent()) {
        this.cancelOnlineAttemptIfCurrent(onlineAttempt);
        return;
      }
      if (!this.bootstrap) throw new Error('MOBILE_RUNTIME_NOT_BOOTSTRAPPED');
      if (!authoritativeTransitionHandled) {
        if (!this.markOnlineStage(onlineAttempt, 'CACHE_PRE_LEASE')) return;
        await persistBootstrapCache({
          database: vault.database,
          bootstrap: this.bootstrap,
          receivedMonotonicMs: this.monotonicNow(),
        });
        if (!await this.confirmBootstrapCandidatePersisted(vault, this.bootstrap)) {
          throw new Error('MOBILE_BOOTSTRAP_CACHE_READBACK_FAILED');
        }
      }
      if (authoritativeSession?.authorityFenced && !authoritativeSession.scopeContracted) {
        this.publishIdentity(this.bootstrap);
      }
      // Keep the write-ahead receipt authoritative through facility, lease,
      // projection and claim work. The committed publication helper clears
      // this fence only after the exact marker-null receipt.
      authoritativeGraphTransitionPending = false;
      if (!isOnlineCurrent()) {
        this.cancelOnlineAttemptIfCurrent(onlineAttempt);
        return;
      }
      if (!this.markOnlineStage(onlineAttempt, 'FACILITY_RESOLVE')) return;
      const facilitySelected = await this.resolveActiveFacility(generation, isOnlineCurrent);
      if (!isOnlineCurrent()) {
        this.cancelOnlineAttemptIfCurrent(onlineAttempt);
        return;
      }
      if (!facilitySelected) {
        this.blockOnlineAttempt(onlineAttempt);
        return;
      }
      // The authoritative selection may have started with no active facility
      // (for example after a cold unlock). Rebind the security response scope
      // only after this exact attempt has resolved its facility; a concurrent
      // switch still invalidates the captured generation/attempt predicate.
      securityFacilityId = this.snapshot.activeFacility?.id ?? null;
      if (!this.markOnlineStage(onlineAttempt, 'LEASE_REFRESH')) return;
      const leaseRefreshed = await this.refreshActiveDeviceLease(generation, isOnlineCurrent);
      if (!isOnlineCurrent()) {
        this.cancelOnlineAttemptIfCurrent(onlineAttempt);
        return;
      }
      if (!this.markOnlineStage(onlineAttempt, 'CACHE_POST_LEASE')) return;
      if (leaseRefreshed) {
        if (!this.bootstrap) throw new Error('MOBILE_RUNTIME_NOT_BOOTSTRAPPED');
        await persistBootstrapCache({
          database: vault.database,
          bootstrap: this.bootstrap,
          receivedMonotonicMs: this.monotonicNow(),
        });
        if (!await this.confirmBootstrapCandidatePersisted(vault, this.bootstrap)) {
          throw new Error('MOBILE_BOOTSTRAP_CACHE_READBACK_FAILED');
        }
        if (!isOnlineCurrent()) {
          this.cancelOnlineAttemptIfCurrent(onlineAttempt);
          return;
        }
      }
      if (!this.markOnlineStage(onlineAttempt, 'AUTHORIZATION_LOAD')) return;
      // The pre-arm fence deliberately clears the biometric binding together
      // with the in-memory signer. Re-bind the exact already-open principal
      // slot before configure stages the signer again; otherwise the
      // biometric facade correctly hides the legacy signing alias and a
      // legitimate same-runtime resume is misclassified as invalidated.
      await this.bindBiometricSlot({
        slot: vault.vaultId,
        scope: vault.scope,
        prompt: null,
        isCurrent: isOnlineCurrent,
      });
      if (!isOnlineCurrent()) {
        this.cancelOnlineAttemptIfCurrent(onlineAttempt);
        return;
      }
      const fullAuthorityInstalled = await this.configureUnlockedRuntime(
        generation,
        isOnlineCurrent,
        authoritativeSession?.scopeContracted ?? false,
        isOnlineEngineCurrent,
      );
      if (!isOnlineCurrent()) {
        this.cancelOnlineAttemptIfCurrent(onlineAttempt);
        return;
      }
      if (authorityRefresh) {
        const readOnlyAuthority = unlockHandoff !== undefined
          && this.bootstrap?.accountAccess.mode === 'READ_ONLY';
        if ((!fullAuthorityInstalled && !readOnlyAuthority)
          || this.authorityRefreshRequired !== authorityRefresh) {
          this.blockOnlineAttempt(onlineAttempt);
          return;
        }
        this.authorityRefreshRequired = null;
        this.authorityRefreshAttempt = null;
      }
      if (this.snapshot.phase === 'ACCESS_DISABLED') {
        this.blockOnlineAttempt(onlineAttempt);
        if (unlockHandoff
          && !unlockHandoff.invalid
          && unlockHandoff.lastOwnedGeneration === generation
          && this.runtimeGeneration === generation
          && this.vault === vault
          && this.session === session
          && this.snapshot.phase === 'ACCESS_DISABLED') {
          unlockHandoff.finalGeneration = generation;
          unlockHandoff.outcome = 'ACCESS_DISABLED';
        }
        return;
      }
      const sinkResult = await this.completeAuthoritativeOnlineSinks({
        vault,
        isCurrent: isOnlineCurrent,
        markStage: (stage) => this.markOnlineStage(onlineAttempt, stage),
        options: (() => {
          const capability = this.captureAuthoritativeOnlineSinkCapability({
            kind: 'ONLINE_ATTEMPT',
            attempt: onlineAttempt,
            vault,
            generation,
            session,
          });
          pendingEvidenceCapability = capability;
          return {
            ...(capability ? { capability } : {}),
            suppressPublications: true,
          };
        })(),
      });
      if (!sinkResult) {
        this.cancelOnlineAttemptIfCurrent(onlineAttempt);
        return;
      }
      const {
        activeFacilityPullCompleted,
        completedAt,
      } = sinkResult;
      if (!isOnlineCurrent()) {
        this.cancelOnlineAttemptIfCurrent(onlineAttempt);
        return;
      }
      // Keep the write-ahead marker until every authoritative sink has
      // completed: me/bootstrap, facility and lease validation, final cache
      // persistence/readback, assigned-work/evidence/receipt drains, and the
      // sync checkpoint above.  Only then may an exact scoped owner be
      // removed, so a process replacement cannot reopen a rotated credential
      // against a partially committed graph.
      if (this.pendingAuthoritativeAuthorityOwner !== null && this.bootstrap) {
        const mutationBaselineBeforeClear = onlinePendingAuthorityMutationSnapshot;
        completedOnlinePendingAuthorityMutations.length = 0;
        await this.clearPendingAuthoritativeAuthorityMarker(
          this.bootstrap,
          vault,
          this.pendingAuthoritativeAuthorityOwner,
          captureOnlinePendingAuthorityMutation,
        );
        rebindOnlinePendingAuthorityMutationSnapshot(mutationBaselineBeforeClear);
        if (!isOnlineCurrent()) {
          this.cancelOnlineAttemptIfCurrent(onlineAttempt);
          return;
        }
        if (this.pendingAuthoritativeAuthorityOwner === null) {
          this.authorityBootstrapRefreshRequired = false;
        }
      }
      if (this.bootstrap?.accountAccess.mode === 'FULL'
        && !this.publishCommittedAuthorityIfCurrent(generation, isOnlineCurrent, false)) {
        this.cancelOnlineAttemptIfCurrent(onlineAttempt);
        return;
      }
      if (!this.completeOnlineAttempt(onlineAttempt, completedAt, activeFacilityPullCompleted, sinkResult)) return;
      const completedFacilityId = this.snapshot.activeFacility?.id;
      const completedEngine = this.syncEngine;
      const completedBootstrap = this.bootstrap;
      const completedAuthorization = this.authorization;
      const completedSigner = this.signer;
      const completedApi = this.api;
      const completedPeerToken = this.pendingAuthoritativeAuthorityMutationPeerToken;
      if (completedFacilityId && completedEngine && completedBootstrap
        && completedAuthorization && completedSigner && completedApi && completedPeerToken
        && isOnlineCurrent()
        && this.snapshot.onlineAttemptId === onlineAttempt.id
        && this.snapshot.onlineSyncState === 'COMPLETE') {
        // The reconnect-created engine must outlive its RUNNING attempt so it
        // can poll ACCEPTED successor stages. Promote only this exact completed
        // owner; every lifecycle/generation/connectivity/scope fence remains in
        // the shared predicate above and a new attempt id invalidates it.
        periodicEngineOwner = Object.freeze({
          facilityId: completedFacilityId,
          generation,
          engine: completedEngine,
          bootstrap: completedBootstrap,
          authorization: completedAuthorization,
          signer: completedSigner,
          api: completedApi,
          peerToken: completedPeerToken,
        });
      }
      if (unlockHandoff
        && !unlockHandoff.invalid
        && unlockHandoff.lastOwnedGeneration === generation
        && this.runtimeGeneration === generation
        && this.vault === vault
        && this.session === session
        && this.snapshot.onlineSyncState === 'COMPLETE'
        && this.snapshot.onlineAttemptId === onlineAttempt.id) {
        unlockHandoff.finalGeneration = generation;
        unlockHandoff.outcome = 'COMPLETE';
      }
      this.scheduleSyncProgress();
    } catch (error) {
      // A subscriber may have started terminal refresh while this online
      // flight is unwinding; that terminal flight waits for this flight.
      if (this.refreshTerminalLatched) {
        const terminal = this.terminalRefreshFlight;
        if (terminal && this.terminalRefreshOriginFlight === this.onlineFlight) await terminal;
        return;
      }
      if (preDispatchAuthorityAttemptStarted && !preDispatchAuthorityAttemptCommitted) {
        // A failed/ambiguous pre-arm is itself a recovery boundary. No
        // refresh, /me, bootstrap, lease, or offline authority may proceed
        // without a durable marker proving ownership of this attempt.
        if (this.ownsOnlineAttemptIdentity(onlineAttempt)) this.publishPendingAuthorityRecovery();
        return;
      }
      if (isPendingAuthorityOwnerConflict(error)) {
        const provisionalTransition = this.authoritativeTransitionOwner;
        if (provisionalTransition?.candidateBootstrap === null
          && provisionalTransition.oldVault === vault) {
          this.completeAuthoritativeTransition(provisionalTransition, {
            committed: false,
            recoveryRequired: false,
          });
        }
        if (this.ownsOnlineAttemptIdentity(onlineAttempt)) {
          this.failOnlineAttempt(onlineAttempt, new Error('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED'), {
            phase: 'STALE_AUTHORIZATION',
            writeAuthority: 'FROZEN',
            leaseState: 'NO_LEASE',
          }, true);
        }
        return;
      }
      if (ownsSecurityResponse() && isMobileAccessDisabledRejection(error)) {
        // The standard mobile auth middleware reports the kill switch as a
        // typed 403 before /me or /bootstrap can provide a candidate graph.
        // Retire only the captured old principal scope; never re-persist its
        // lease/cache rows as a synthetic disabled candidate.
        securityFacilityId = null;
        const barrier = await this.applyMobileAccessDisabledBarrier({
          vault,
          scope: { ...vault.scope },
        });
        generation = barrier.generation;
        if (!barrier.durable) return;
        if (this.ownsOnlineAttemptIdentity(onlineAttempt)) {
          this.publish({
            onlineSyncState: 'BLOCKED',
            onlineStage: onlineAttempt.stage,
            onlineAttemptId: onlineAttempt.id,
            assignedProjectionState: 'UNAVAILABLE',
            phase: 'ACCESS_DISABLED',
            writeAuthority: 'FROZEN',
            leaseState: 'NO_LEASE',
            errorCode: 'MOBILE_ACCESS_DISABLED',
          });
        }
        return;
      }
      if (ownsSecurityResponse() && isTerminalRefreshFailure(error)) {
        await this.enterTerminalRefreshState(undefined, 'TERMINAL_REFRESH', 'NO_LEASE', this.onlineFlight ?? undefined);
        return;
      }
      if (ownsSecurityResponse()
        && error instanceof MobileApiError && error.status === 401) {
        await this.enterTerminalRefreshState(
          undefined,
          'EXPLICIT_AUTH_REJECTION',
          isExplicitDeviceRevocation(error) ? 'REVOKED' : 'NO_LEASE',
          this.onlineFlight ?? undefined,
        );
        return;
      }
      if (ownsSecurityResponse() && isExplicitAuthorizationRejection(error)) {
        const authorityScope = { ...vault.scope };
        // Revoke local mutation authority before any durable deny/quarantine
        // await.  The runtime generation is the owner token captured by
        // every local mutation flight; clearing the active signer,
        // authorization, and sync engine here makes both new and already
        // running flights stale.  Keep this online attempt alive on the new
        // generation so it can publish exactly one terminal outcome after
        // the durable barrier settles.
        this.terminalSecurityTransitionInProgress = true;
        generation = this.fenceWriteRuntime(false, true);
        this.publish({
          writeAuthority: 'FROZEN',
          leaseState: 'NO_LEASE',
          leaseExpiresAt: null,
          devices: [],
          deviceListState: 'IDLE',
          deviceActionDeviceId: null,
          draftOrigin: 'NONE',
        });
        const authorizationFailureCode = safeAuthorizationErrorCode(
          error,
          'MOBILE_AUTHORIZATION_REJECTED',
        );
        const durable = await this.persistAuthorizationFailureBarriers({
          vault,
          principal: authorityScope,
          denyReason: 'EXPLICIT_AUTH_REJECTION',
          quarantineReason: authorizationFailureCode,
        });
        if (!durable.offlineDenyConfirmed && !durable.bootstrapQuarantineConfirmed) {
          // Neither principal-scoped barrier was confirmed.  A native intent
          // is the independent restart-safe recovery fence; if that cannot be
          // confirmed either, expose only a bounded persistence ERROR.
          // Claim logout ownership before the native await so a concurrent
          // sign-in cannot enter between the primary failures and recovery.
          this.beginLogoutFence();
          const recoveryIntent = await this.beginConfirmedAuthorizationRecoveryIntent();
          this.enterColdStartLogoutRecovery(
            recoveryIntent,
            null,
            false,
            false,
            'MOBILE_AUTHORITY_PERSISTENCE_FAILED',
          );
          return;
        }
        if (!ownsSecurityResponse()) return;
        const terminalPublished = this.failOnlineAttempt(onlineAttempt, new Error(authorizationFailureCode), {
          phase: 'STALE_AUTHORIZATION',
          writeAuthority: 'FROZEN',
          leaseState: 'NO_LEASE',
        }, true);
        if (!terminalPublished) return;
        this.terminalSecurityTransitionInProgress = false;
        return;
      }
      if (ownsSecurityResponse()
        && (authoritativeGraphTransitionPending
          || errorCode(error).includes('AUTHORIZATION')
          || errorCode(error).includes('SCOPE'))) {
        const authorityScope = { ...vault.scope };
        const identityScopeMismatch = errorCode(error) === 'MOBILE_AUTHORIZATION_SCOPE_MISMATCH';
        const partialAuthorityTransition = authoritativeGraphTransitionPending;
        if (identityScopeMismatch || partialAuthorityTransition) securityFacilityId = null;
        // Do the in-memory fence synchronously, before quarantining durable
        // authority.  A late local mutation must fail its captured generation
        // even while this terminal authorization result is waiting on SQLite.
        this.terminalSecurityTransitionInProgress = true;
        generation = this.fenceWriteRuntime(false, true);
        this.publish({
          writeAuthority: 'FROZEN',
          leaseState: 'NO_LEASE',
          leaseExpiresAt: null,
          devices: [],
          deviceListState: 'IDLE',
          deviceActionDeviceId: null,
          draftOrigin: 'NONE',
        });
        if (identityScopeMismatch || partialAuthorityTransition) {
          this.publish({
            activeFacility: null,
            facilitySelection: {
              status: 'UNAVAILABLE',
              selectedFacilityId: null,
              pendingFacilityId: null,
              revision: null,
            },
            workItems: [],
            selectedWorkLocalId: null,
            workSelectionRevision: null,
            cachedWork: null,
            draft: null,
            assignedProjectionState: 'UNAVAILABLE',
            lastSuccessfulSync: null,
          });
        }
        const authorizationFailureCode = safeAuthorizationErrorCode(
          error,
          'MOBILE_AUTHORIZATION_SCOPE_MISMATCH',
        );
        const durable = await this.persistAuthorizationFailureBarriers({
          vault,
          principal: authorityScope,
          denyReason: 'AUTHORITY_PERSISTENCE_FAILED',
          quarantineReason: authorizationFailureCode,
        });
        if (!durable.offlineDenyConfirmed && !durable.bootstrapQuarantineConfirmed) {
          this.beginLogoutFence();
          const recoveryIntent = await this.beginConfirmedAuthorizationRecoveryIntent();
          this.enterColdStartLogoutRecovery(
            recoveryIntent,
            null,
            false,
            false,
            'MOBILE_AUTHORITY_PERSISTENCE_FAILED',
          );
          return;
        }
        if (!ownsSecurityResponse()) return;
        const terminalPublished = this.failOnlineAttempt(onlineAttempt, new Error(authorizationFailureCode), {
          phase: 'STALE_AUTHORIZATION',
          writeAuthority: 'FROZEN',
          leaseState: 'NO_LEASE',
        }, true);
        if (!terminalPublished) return;
        this.terminalSecurityTransitionInProgress = false;
        return;
      }
      if (!isOnlineCurrent()) {
        this.cancelOnlineAttemptIfCurrent(onlineAttempt);
        return;
      }
      if (errorCode(error) === 'MOBILE_AUTHORITY_EVIDENCE_PENDING' && pendingEvidenceCapability
        && this.canRunPendingAuthorityInstallSink({ capability: pendingEvidenceCapability })) {
        const capability = pendingEvidenceCapability;
        if (!this.failOnlineAttempt(onlineAttempt, error, {
          writeAuthority: 'FROZEN', leaseState: 'NO_LEASE',
          ...(unlockHandoff ? {} : { phase: 'ERROR' as const }),
        })) return;
        // A failure receipt carries no authority grant. The owning unlock
        // must still verify the full mutation chain and exact staged graph
        // before it can classify this failure as retryable instead of stale.
        if (unlockHandoff && !unlockHandoff.invalid
          && unlockHandoff.lastOwnedGeneration === generation
          && isOnlineCurrent() && this.ownsOnlineAttemptIdentity(onlineAttempt)
          && this.bootstrap === capability.bootstrap
          && this.pendingAuthoritativeAuthorityOwner === capability.pendingOwner) {
          unlockHandoff.finalGeneration = generation;
          unlockHandoff.outcome = 'EVIDENCE_PENDING';
          unlockHandoff.pendingEvidenceCapability = capability;
        }
        return;
      }
      if (isOrdinaryTransportOutage(error)) {
        let offlineFailure: unknown = error;
        let hydrationFailed = false;
        try {
          // Let the offline projection settle before publishing the terminal
          // failure, so observers never see a generic FAILED state while the
          // retained view is still being classified.
          await this.hydrateWork(false, false, isOnlineCurrent);
        } catch (cause) {
          hydrationFailed = true;
          offlineFailure = cause;
        }
        if (!isOnlineCurrent()) {
          this.cancelOnlineAttemptIfCurrent(onlineAttempt);
          return;
        }
        if (!this.failOnlineAttempt(onlineAttempt, offlineFailure, {
          online: false,
          ...(hydrationFailed ? {
            phase: 'ERROR' as const,
            writeAuthority: 'FROZEN' as const,
            leaseState: 'NO_LEASE' as const,
          } : {}),
        })) return;
        return;
      }
      if ((error instanceof MobileApiError && error.status === 404)
        || errorCode(error).startsWith('ASSIGNED_WORK_')) {
        if (!this.failOnlineAttempt(onlineAttempt, new Error('ASSIGNED_WORK_PROJECTION_UNAVAILABLE'), {
          phase: 'ASSIGNED_WORK_UNAVAILABLE',
          assignedProjectionState: this.activeFacilityRetainedProjectionState(),
        })) return;
        return;
      }
      this.failOnlineAttempt(onlineAttempt, error, { phase: 'ERROR' });
    }
  }

  /**
   * Complete the authoritative local sinks shared by normal reconciliation
   * and a verified cold-start candidate. A pending continuation must carry
   * the frozen capability minted for this exact owner; publication suppression
   * never grants mutation authority.
   */
  private async completeAuthoritativeOnlineSinks(input: {
    vault: PrincipalVaultSession;
    isCurrent: () => boolean;
    markStage?: (stage: MobileOnlineSyncStage) => boolean;
    options?: AuthoritativeOnlineSinkOptions;
  }): Promise<AuthoritativeOnlineSinkResult | null> {
    const bootstrap = this.bootstrap;
    const api = this.api;
    const authorization = this.authorization;
    const signer = this.signer;
    const syncEngine = this.syncEngine;
    const activeFacilityId = this.snapshot.activeFacility?.id ?? null;
    const pendingAuthorityOwner = this.pendingAuthoritativeAuthorityOwner;
    const options = input.options;
    const capability = options?.capability;
    if (options?.suppressPublications && !capability) {
      // Every private authoritative caller is a pending-marker continuation.
      // A failed capability mint must not silently degrade into a
      // suppress-only pull/hydrate path. READ_ONLY projection pulls still
      // write durable cache/checkpoint state, so they require the same exact
      // owner-bound capability even though their mutation sinks are null.
      return null;
    }
    if (capability && !this.canRunPendingAuthorityInstallSink(options)) {
      throw new Error('MOBILE_PENDING_AUTHORITY_SINK_STALE');
    }
    if (!bootstrap || !api || typeof api.myWork !== 'function') {
      if (capability || options?.suppressPublications) {
        return Object.freeze({
          completed: false,
          activeFacilityPullCompleted: false,
          projectionState: 'UNAVAILABLE' as const,
          completedAt: new Date(this.wallNow()).toISOString(),
          hydrated: null,
        });
      }
      throw new Error('MOBILE_ASSIGNED_WORK_API_UNAVAILABLE');
    }
    if (!authorization || !signer || !syncEngine) {
      // READ_ONLY authority intentionally has no local signer, lease, or
      // sync engine. It can still complete the authoritative read projection
      // while the marker is retained, then let the caller publish READY with
      // write authority frozen. Treating the missing write sinks as a generic
      // failure would make a successful same-session 401 recovery impossible.
      if (bootstrap.accountAccess.mode !== 'FULL') {
        const vault = input.vault;
        const isCurrentReadOnly = () => input.isCurrent()
          && this.vault === vault
          && this.bootstrap === bootstrap
          && this.snapshot.activeFacility?.id === activeFacilityId
          && this.pendingAuthoritativeAuthorityOwner === pendingAuthorityOwner
          && this.canRunPendingAuthorityInstallSink(options);
        const markStage = (stage: MobileOnlineSyncStage): boolean => input.markStage?.(stage) ?? true;
        let activeFacilityProjected = 0;
        let activeFacilityUnavailable = 0;
        let activeFacilityPullCompleted = false;
        if (!markStage('ASSIGNED_PULL')) return null;
        const puller = new AssignedWorkPuller(vault.database, api);
        const principal = bootstrap.principal;
        for (const facility of bootstrap.facilities) {
          if (!isCurrentReadOnly()) return null;
          const result = await puller.pull({
            companyId: principal.companyId,
            principalId: principal.principalId,
            facilityId: facility.id,
            authzVersion: principal.authzVersion,
            authorizationRevision: bootstrap.authorizationRevision,
            isRuntimeCurrent: isCurrentReadOnly,
          });
          if (facility.id === activeFacilityId) {
            activeFacilityPullCompleted = true;
            activeFacilityProjected += result.cached;
            activeFacilityUnavailable += result.unavailable;
          }
        }
        if (!isCurrentReadOnly()) return null;
        if (!markStage('HYDRATE')) return null;
        await this.hydrateWork(
          true,
          activeFacilityUnavailable > 0 && activeFacilityProjected === 0,
          isCurrentReadOnly,
          false,
        );
        if (!isCurrentReadOnly()) return null;
        const finalHydrated = await this.hydrateWork(
          true,
          activeFacilityUnavailable > 0 && activeFacilityProjected === 0,
          isCurrentReadOnly,
          false,
        );
        if (!isCurrentReadOnly()) return null;
        const completedAt = new Date(this.wallNow()).toISOString();
        const hydratedProjectionUnavailable = finalHydrated?.phase === 'ASSIGNED_WORK_UNAVAILABLE'
          || finalHydrated?.errorCode === 'ASSIGNED_WORK_PROJECTION_UNAVAILABLE';
        const projectionState = activeFacilityPullCompleted
          && !hydratedProjectionUnavailable
          ? 'CURRENT' as const
          : this.activeFacilityRetainedProjectionState(
            finalHydrated?.workItems ?? this.snapshot.workItems,
            finalHydrated?.cachedWork ?? this.snapshot.cachedWork,
          );
        if (projectionState === 'CURRENT' && this.snapshot.activeFacility !== null) {
          await persistLastSuccessfulSync({
            database: vault.database,
            scope: {
              companyId: principal.companyId,
              principalId: principal.principalId,
              authzVersion: principal.authzVersion,
              facilityId: this.snapshot.activeFacility.id,
              authorizationRevision: bootstrap.authorizationRevision,
            },
            completedAt,
            isCurrent: isCurrentReadOnly,
          });
          if (!isCurrentReadOnly()) return null;
        }
        return Object.freeze({
          completed: finalHydrated !== null,
          activeFacilityPullCompleted,
          projectionState,
          completedAt,
          hydrated: finalHydrated,
        });
      }
      if (capability) {
        return Object.freeze({
          completed: false,
          activeFacilityPullCompleted: false,
          projectionState: 'UNAVAILABLE' as const,
          completedAt: new Date(this.wallNow()).toISOString(),
          hydrated: null,
        });
      }
      throw new Error('MOBILE_AUTHORITY_SINKS_UNAVAILABLE');
    }
    const vault = input.vault;
    const isCurrent = () => input.isCurrent()
      && this.vault === vault
      && this.bootstrap === bootstrap
      && this.authorization === authorization
      && this.signer === signer
      && this.syncEngine === syncEngine
      && this.snapshot.activeFacility?.id === activeFacilityId
      && this.pendingAuthoritativeAuthorityOwner === pendingAuthorityOwner
      && (!capability || this.canRunPendingAuthorityInstallSink(options));
    const markStage = (stage: MobileOnlineSyncStage): boolean => input.markStage?.(stage) ?? true;
    let activeFacilityProjected = 0;
    let activeFacilityUnavailable = 0;
    let activeFacilityPullCompleted = false;
    if (!markStage('ASSIGNED_PULL')) return null;
    const puller = new AssignedWorkPuller(vault.database, api);
    const principal = bootstrap.principal;
    for (const facility of bootstrap.facilities) {
      if (!isCurrent()) return null;
      const result = await puller.pull({
        companyId: principal.companyId,
        principalId: principal.principalId,
        facilityId: facility.id,
        authzVersion: principal.authzVersion,
        authorizationRevision: bootstrap.authorizationRevision,
        isRuntimeCurrent: isCurrent,
      });
      if (facility.id === activeFacilityId) {
        activeFacilityPullCompleted = true;
        activeFacilityProjected += result.cached;
        activeFacilityUnavailable += result.unavailable;
      }
    }
    if (!isCurrent()) return null;
    if (!markStage('HYDRATE')) return null;
    await this.hydrateWork(
      true,
      activeFacilityUnavailable > 0 && activeFacilityProjected === 0,
      isCurrent,
      !options?.suppressPublications,
    );
    if (!isCurrent()) return null;
    if (!markStage('EVIDENCE')) return null;
    let evidenceOutcome = await this.resumePendingEvidenceWithOutcome(isCurrent, options);
    if (evidenceOutcome.status === 'PENDING' && capability) {
      // Both private authority owners get one bounded retry. A detached
      // FULL-only timer cannot advance an authority-fenced online attempt.
      try {
        const retryCurrent = await this.waitForPendingEvidenceRetry(
          bootstrap,
          activeFacilityId!,
          isCurrent,
          capability,
        );
        if (!isCurrent()) return null;
        if (retryCurrent) evidenceOutcome = await this.resumePendingEvidenceWithOutcome(isCurrent, options);
        if (!isCurrent()) return null;
        if (evidenceOutcome.status === 'PENDING') throw new Error('MOBILE_AUTHORITY_EVIDENCE_PENDING');
      } finally {
        for (const [key, retry] of this.pendingEvidenceAuthorityRetryAt) {
          if (retry.capability === capability) this.pendingEvidenceAuthorityRetryAt.delete(key);
        }
      }
    }
    if (evidenceOutcome.status === 'STALE') return null;
    if (evidenceOutcome.status === 'BLOCKED') {
      throw new Error('WORK_EVIDENCE_RECOVERY_BLOCKED');
    }
    if (evidenceOutcome.status === 'PENDING' || evidenceOutcome.status === 'TERMINAL') return null;
    if (!isCurrent()) return null;
    if (!markStage('SYNC_DRAIN')) return null;
    const drained = await syncEngine.drainReady();
    assertTerminalReceiptDrain(drained);
    if (!isCurrent()) return null;
    if (!markStage('RECEIPT')) return null;
    await this.refreshDraftReceipt(isCurrent, options);
    if (!isCurrent()) return null;
    // Evidence and receipt flights can update the selected draft and terminal
    // receipt after the first hydration. Re-read the exact active partition
    // privately so the caller's one terminal publication carries the final
    // durable view, rather than the pre-drain snapshot.
    const finalHydrated = await this.hydrateWork(
      true,
      activeFacilityUnavailable > 0 && activeFacilityProjected === 0,
      isCurrent,
      !options?.suppressPublications,
    );
    if (!isCurrent()) return null;
    const completedAt = new Date(this.wallNow()).toISOString();
    const hydratedProjectionUnavailable = finalHydrated?.phase === 'ASSIGNED_WORK_UNAVAILABLE'
      || finalHydrated?.errorCode === 'ASSIGNED_WORK_PROJECTION_UNAVAILABLE';
    const projectionState = activeFacilityPullCompleted
      && !hydratedProjectionUnavailable
      ? 'CURRENT' as const
      : this.activeFacilityRetainedProjectionState(
        finalHydrated?.workItems ?? this.snapshot.workItems,
        finalHydrated?.cachedWork ?? this.snapshot.cachedWork,
      );
    const activeFacility = this.snapshot.activeFacility;
    if (projectionState === 'CURRENT' && activeFacility !== null) {
      await persistLastSuccessfulSync({
        database: vault.database,
        scope: {
          companyId: principal.companyId,
          principalId: principal.principalId,
          authzVersion: principal.authzVersion,
          facilityId: activeFacility.id,
          authorizationRevision: bootstrap.authorizationRevision,
        },
        completedAt,
        isCurrent,
      });
      if (!isCurrent()) return null;
    }
    return Object.freeze({
      completed: finalHydrated !== null,
      activeFacilityPullCompleted,
      projectionState,
      completedAt,
      hydrated: finalHydrated,
    });
  }

  private async hydrateWork(
    online: boolean,
    projectionUnavailable = false,
    lifecycleGuard?: () => boolean,
    publishResult = true,
  ): Promise<HydratedWorkView | null> {
    if (!this.vault || !this.bootstrap) return null;
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const session = this.session;
    const generation = this.runtimeGeneration;
    const isCurrent = () => this.isRuntimeGenerationCurrent(generation, vault, session)
      && (lifecycleGuard?.() ?? true)
      && this.bootstrap === bootstrap
      && this.vault === vault;
    if (!isCurrent()) return null;
    const facility = bootstrap.facilities.find((entry) => entry.id === this.snapshot.activeFacility?.id
      && bootstrap.principal.assignedFacilityIds.includes(entry.id));
    if (!facility) {
      if (!isCurrent()) return null;
      const selectionRequired = bootstrap.facilities.length > 0;
      const patch: Partial<MobileRuntimeSnapshot> = {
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
        assignedProjectionState: 'UNAVAILABLE',
        draft: null,
        writeAuthority: 'FROZEN',
        errorCode: selectionRequired ? null : 'MOBILE_NO_FACILITY_ACCESS',
      };
      if (publishResult) this.publish(patch);
      return null;
    }
    const checkpointScope: RuntimeSyncCheckpointScope = {
      companyId: bootstrap.principal.companyId,
      principalId: bootstrap.principal.principalId,
      authzVersion: bootstrap.principal.authzVersion,
      facilityId: facility.id,
      authorizationRevision: bootstrap.authorizationRevision,
    };
    const lastSuccessfulSync = await loadLastSuccessfulSync({
      database: vault.database,
      scope: checkpointScope,
      isCurrent,
      wallNow: this.wallNow,
    });
    if (!isCurrent()) return null;
    const view = await this.loadFacilityView(
      vault,
      bootstrap,
      facility.id,
      online,
      projectionUnavailable,
      isCurrent,
    );
    if (!isCurrent()) return null;
    const assignedProjectionState = !online || projectionUnavailable
      ? this.activeFacilityRetainedProjectionState(view.workItems, view.cachedWork)
      : null;
    const hydrated: HydratedWorkView = {
      ...view,
      lastSuccessfulSync,
      assignedProjectionState: assignedProjectionState
        ?? this.snapshot.assignedProjectionState
        ?? 'UNAVAILABLE',
    };
    if (publishResult) {
      this.publish(hydrated, { allowLoadedTerminalWorkReceipt: true });
    }
    return hydrated;
  }

  private async loadFacilityView(
    vault: PrincipalVaultSession,
    bootstrap: ReturnTypeOfBootstrap,
    facilityId: string,
    online: boolean,
    projectionUnavailable = false,
    lifecycleGuard?: () => boolean,
  ): Promise<Pick<MobileRuntimeSnapshot,
    'workItems' | 'selectedWorkLocalId' | 'workSelectionRevision' | 'cachedWork' | 'draft' | 'draftOrigin'
    | 'phase' | 'errorCode'> & {
      terminalWorkReceipt: TerminalWorkReceipt | null;
    }> {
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
    if (lifecycleGuard && !lifecycleGuard()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
    const terminalReceipt = await loadTerminalWorkReceipt({
      database: vault.database,
      scope: {
        companyId: bootstrap.principal.companyId,
        principalId: bootstrap.principal.principalId,
        authzVersion: bootstrap.principal.authzVersion,
        authorizationRevision: bootstrap.authorizationRevision,
        facilityId,
      },
      ...(lifecycleGuard ? { isCurrent: lifecycleGuard } : {}),
      wallNow: this.wallNow,
    });
    if (terminalReceipt.bindingRequired) {
      throw new Error('MOBILE_TERMINAL_WORK_RECEIPT_BINDING_MISSING');
    }
    const hasWork = workItems.length > 0;
    const hasTerminalReceipt = terminalReceipt.receipt !== null;
    const projectionUnavailableOnline = online && projectionUnavailable;
    return {
      workItems,
      selectedWorkLocalId: cachedWork?.localId ?? null,
      workSelectionRevision: selection.revision,
      cachedWork,
      draft: draft && 'status' in draft ? draft : null,
      draftOrigin: this.draftOriginFor(draft && 'status' in draft ? draft : null),
      terminalWorkReceipt: terminalReceipt.receipt,
      phase: !online
        ? hasWork || hasTerminalReceipt ? 'OFFLINE_READY' : 'OFFLINE_NO_CACHE'
        : projectionUnavailableOnline ? 'ASSIGNED_WORK_UNAVAILABLE' : 'READY',
      errorCode: projectionUnavailableOnline
        ? 'ASSIGNED_WORK_PROJECTION_UNAVAILABLE'
        : !online && !hasWork && !hasTerminalReceipt ? 'OFFLINE_NO_CACHE' : null,
    };
  }

  private captureAuthoritativeOnlineSinkCapability(input: Readonly<{
    kind: AuthoritativeOnlineSinkCapability['kind'];
    attempt: MobileOnlineAttempt | null;
    vault: PrincipalVaultSession;
    generation: number;
    session: MemoryAccessSession | null;
  }>): AuthoritativeOnlineSinkCapability | null {
    const pendingOwner = this.pendingAuthoritativeAuthorityOwner;
    const bootstrap = this.bootstrap;
    const authorization = this.authorization;
    const signer = this.signer;
    const syncEngine = this.syncEngine;
    const startOwner = this.pendingAuthoritativeAuthorityStartOwner;
    const processOwnerClaim = processPendingAuthoritativeAuthorityOwners()
      .get(this.credentialStoreProcessScope);
    const mutationState = pendingAuthoritativeAuthorityMutationState(this.credentialStoreProcessScope);
    const accessMode = bootstrap?.accountAccess.mode ?? null;
    const fullMutationSinks = authorization !== null && signer !== null && syncEngine !== null;
    const readOnlyMutationSinksAbsent = authorization === null && signer === null && syncEngine === null;
    if (!pendingOwner || !bootstrap || !accessMode
      || (accessMode === 'FULL' ? !fullMutationSinks : !readOnlyMutationSinksAbsent)
      || !startOwner || !processOwnerClaim
      || pendingOwner.runtimeOwner !== this.pendingAuthoritativeAuthorityProcessOwner
      || pendingOwner.startOwner !== startOwner
      || processOwnerClaim.owner !== this.pendingAuthoritativeAuthorityProcessOwner
      || processOwnerClaim.runtimeOwner !== this.pendingAuthoritativeAuthorityProcessOwner
      || processOwnerClaim.startOwner !== startOwner
      || processOwnerClaim.encoded !== pendingOwner.encoded
      || mutationState.writer !== null
      || mutationState.inFlight !== 0
      || (input.kind === 'ONLINE_ATTEMPT' && input.attempt === null)
      || (input.kind === 'VERIFIED_CANDIDATE' && input.attempt !== null)) {
      return null;
    }
    return Object.freeze({
      kind: input.kind,
      accessMode,
      attempt: input.attempt,
      pendingOwner,
      startOwner,
      processOwnerClaim,
      vault: input.vault,
      bootstrap,
      authorization,
      signer,
      syncEngine,
      generation: input.generation,
      session: input.session,
      facilityId: this.snapshot.activeFacility?.id ?? null,
      connectivityEpoch: this.onlineConnectivityEpoch,
      lifecycleGeneration: this.startupLifecycleGeneration,
      mutationSnapshot: Object.freeze({
        epoch: mutationState.epoch,
        inFlight: mutationState.inFlight,
      }),
    });
  }

  private canRunPendingAuthorityInstallSink(options?: AuthoritativeOnlineSinkOptions): boolean {
    const capability = options?.capability;
    if (!capability || !Object.isFrozen(capability)) return false;
    if (capability.kind !== 'ONLINE_ATTEMPT' && capability.kind !== 'VERIFIED_CANDIDATE') return false;
    const expectedAccessMode = this.bootstrap?.accountAccess.mode ?? null;
    if (!expectedAccessMode || capability.accessMode !== expectedAccessMode) return false;
    const fullMutationSinks = capability.authorization !== null
      && capability.signer !== null
      && capability.syncEngine !== null;
    const readOnlyMutationSinksAbsent = capability.authorization === null
      && capability.signer === null
      && capability.syncEngine === null;
    if (expectedAccessMode === 'FULL' ? !fullMutationSinks : !readOnlyMutationSinksAbsent) return false;
    const phaseAllowsPrivateSink = ['UNLOCKING', 'READY', 'OFFLINE_READY', 'OFFLINE_NO_CACHE'].includes(this.snapshot.phase)
      || (this.snapshot.phase === 'ERROR' && !this.isTerminalSecurityTransitionActive());
    if (capability.kind === 'ONLINE_ATTEMPT') {
      if (!capability.attempt
        || this.onlineAttempt !== capability.attempt
        || this.snapshot.onlineAttemptId !== capability.attempt.id
        || this.snapshot.onlineSyncState !== 'RUNNING'
        || capability.attempt.connectivityEpoch !== capability.connectivityEpoch
        || capability.attempt.connectivityEpoch !== this.onlineConnectivityEpoch) return false;
    } else if (capability.attempt !== null) {
      return false;
    }
    if (!this.foreground
      || !this.snapshot.online
      || this.startupLifecycleGeneration !== capability.lifecycleGeneration
      || this.runtimeGeneration !== capability.generation
      || this.vault !== capability.vault
      || this.bootstrap !== capability.bootstrap
      || this.session !== capability.session
      || this.authorization !== capability.authorization
      || this.signer !== capability.signer
      || this.syncEngine !== capability.syncEngine
      || this.snapshot.activeFacility?.id !== capability.facilityId
      || (capability.accessMode === 'FULL'
        ? this.snapshot.writeAuthority !== 'VERIFYING'
        : this.snapshot.writeAuthority !== 'FROZEN')
      || !phaseAllowsPrivateSink) return false;
    const owner = this.pendingAuthoritativeAuthorityOwner;
    if (!owner
      || owner !== capability.pendingOwner
      || owner.runtimeOwner !== this.pendingAuthoritativeAuthorityProcessOwner
      || owner.startOwner !== capability.startOwner
      || this.pendingAuthoritativeAuthorityStartOwner !== capability.startOwner) return false;
    const processOwnerClaim = processPendingAuthoritativeAuthorityOwners()
      .get(this.credentialStoreProcessScope);
    if (!pendingAuthoritativeAuthorityProcessOwnerClaimEquals(
      processOwnerClaim,
      capability.processOwnerClaim,
    )
      || processOwnerClaim?.runtimeOwner !== this.pendingAuthoritativeAuthorityProcessOwner
      || processOwnerClaim?.startOwner !== capability.startOwner
      || processOwnerClaim?.encoded !== capability.pendingOwner.encoded) return false;
    const mutationState = pendingAuthoritativeAuthorityMutationState(this.credentialStoreProcessScope);
    return mutationState.epoch === capability.mutationSnapshot.epoch
      && mutationState.inFlight === capability.mutationSnapshot.inFlight
      && mutationState.writer === null
      && mutationState.inFlight === 0;
  }

  private captureAuthoritativeSinkFlightOwner(
    options?: AuthoritativeOnlineSinkOptions,
  ): AuthoritativeSinkFlightOwner | null {
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const facilityId = this.snapshot.activeFacility?.id ?? null;
    if (!vault || !bootstrap || !facilityId) return null;
    const capability = options?.capability ?? null;
    const mutationState = pendingAuthoritativeAuthorityMutationState(this.credentialStoreProcessScope);
    return Object.freeze({
      capability,
      generation: capability?.generation ?? this.runtimeGeneration,
      vault: capability?.vault ?? vault,
      bootstrap: capability?.bootstrap ?? bootstrap,
      session: capability ? capability.session : this.session,
      facilityId,
      pendingOwner: capability?.pendingOwner ?? this.pendingAuthoritativeAuthorityOwner,
      processOwnerClaim: capability?.processOwnerClaim
        ?? processPendingAuthoritativeAuthorityOwners().get(this.credentialStoreProcessScope)
        ?? null,
      attempt: capability?.attempt ?? this.onlineAttempt,
      mutationEpoch: capability?.mutationSnapshot.epoch ?? mutationState.epoch,
    });
  }

  private authoritativeSinkFlightOwnerEquals(
    left: AuthoritativeSinkFlightOwner,
    right: AuthoritativeSinkFlightOwner,
  ): boolean {
    if (left.capability !== null || right.capability !== null) {
      return left.capability !== null
        && right.capability !== null
        && left.capability === right.capability;
    }
    return left.generation === right.generation
      && left.vault === right.vault
      && left.bootstrap === right.bootstrap
      && left.session === right.session
      && left.facilityId === right.facilityId
      && left.pendingOwner === right.pendingOwner
      && left.processOwnerClaim === right.processOwnerClaim
      && left.attempt === right.attempt
      && left.mutationEpoch === right.mutationEpoch;
  }

  private assertEvidenceSubmissionOperationsAuthorized(
    draft: WorkExecutionDraft,
    authorization: MobileOfflineAuthorizationContext,
  ): void {
    const leaseScope = this.currentDeviceLeaseScope(authorization);
    if (!leaseScope) throw new Error('WORK_EXECUTION_AUTHORIZATION_STALE');
    for (const operationType of pendingEvidenceOperationTypes(draft)) {
      // The manager gate proves the exact device/facility lease is VALID and
      // the operation is on its allowlist. It is intentionally retained for
      // pending-authority sinks; only the public armed-lifecycle publication
      // is deferred until the marker-null commit.
      this.deviceLeaseManager.assertOperationAllowed(leaseScope, authorization, operationType);
      assertOfflineAuthorized({
        principal: authorization.principal,
        lease: authorization.lease,
        clock: authorization.clock,
        facilityId: draft.facilityId,
        operationType,
      });
    }
  }

  private assertWorkMutationAuthorized(scope: {
    companyId: string;
    principalId: string;
    facilityId: string;
  }, options?: AuthoritativeOnlineSinkOptions): {
    vault: PrincipalVaultSession;
    bootstrap: ReturnTypeOfBootstrap;
    authorization: MobileOfflineAuthorizationContext;
    generation: number;
    session: MemoryAccessSession | null;
  } {
    if (this.logoutFenced || !this.vault || !this.bootstrap) throw new Error('MOBILE_VAULT_LOCKED');
    const capability = options?.capability;
    const allowPendingAuthorityInstall = this.canRunPendingAuthorityInstallSink(options);
    if (capability && !allowPendingAuthorityInstall) {
      throw new Error('MOBILE_PENDING_AUTHORITY_SINK_STALE');
    }
    if (this.pendingAuthoritativeAuthorityOwner !== null && !allowPendingAuthorityInstall) {
      throw new Error('WORK_EXECUTION_AUTHORIZATION_STALE');
    }
    if (!allowPendingAuthorityInstall
      && this.snapshot.phase !== 'READY' && this.snapshot.phase !== 'OFFLINE_READY') {
      throw new Error('WORK_EXECUTION_AUTHORIZATION_STALE');
    }
    const principal = this.bootstrap.principal;
    if (!canExecuteAssignedWork(principal.role)) throw new Error('WORK_EXECUTION_ROLE_FORBIDDEN');
    const sessionAccess = this.session?.currentAccountAccess() ?? null;
    const sessionRevision = this.session?.currentAccountAccessRevision() ?? null;
    if (!allowPendingAuthorityInstall && this.snapshot.writeAuthority !== 'FULL'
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
    // The manager validates the exact lease/device and operation allowlist.
    // Pending authority defers only its armed-lifecycle publication, never
    // this independent authorization proof.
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

  /**
   * Read-only list of this user's work the server has not confirmed, by job name. Without an open
   * vault it cannot know, so it fails (callers such as sign-out then warn) instead of claiming none.
   */
  listUnsentWork(): Promise<readonly UnsentWork[]> {
    const bootstrap = this.bootstrap;
    const vault = this.vault;
    if (this.logoutFenced || !bootstrap || !vault) return Promise.reject(new Error('MOBILE_UNSENT_WORK_UNAVAILABLE'));
    return this.trackVaultOperation(() => loadUnsentWork({
      database: vault.database,
      companyId: bootstrap.principal.companyId,
      principalId: bootstrap.principal.principalId,
      authzVersion: bootstrap.principal.authzVersion,
    }));
  }

  selectWork(localId: string): Promise<void> {
    const bootstrap = this.bootstrap;
    const vault = this.vault;
    const session = this.session;
    const facilityId = this.snapshot.activeFacility?.id;
    if (this.logoutFenced || this.pendingAuthoritativeAuthorityOwner !== null
      || !bootstrap || !vault || !facilityId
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
    if (this.logoutFenced || this.pendingAuthoritativeAuthorityOwner !== null
      || !vault || !bootstrap || !facilityId || !this.snapshot.online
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
        authorizationRevision: bootstrap.authorizationRevision,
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
    if (this.logoutFenced || this.pendingAuthoritativeAuthorityOwner !== null
      || !vault || !bootstrap || !authorization || !facilityId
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
    if (this.logoutFenced || this.pendingAuthoritativeAuthorityOwner !== null
      || !vault || !bootstrap || !facilityId || !deviceId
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
      const diagnostic = createEvidenceDiagnostics(this.dependencies.evidenceDiagnostic);
      diagnostic.start('AUTHORITY');
      try {
        if (!this.bootstrap) throw new Error('MOBILE_VAULT_LOCKED');
        const { vault, bootstrap, generation, session } = this.assertWorkMutationAuthorized({
          companyId: this.bootstrap.principal.companyId,
          principalId: this.bootstrap.principal.principalId,
          facilityId,
        });
        diagnostic.finish();
        const record = await protectCapturedEvidence({
          ...(this.dependencies.evidenceDiagnostic ? { diagnostic: this.dependencies.evidenceDiagnostic } : {}),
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
      } catch (error) {
        diagnostic.fail(error);
        throw error;
      }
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
      const sourceUri = await captureOwnedSignaturePng(target, this.dependencies.evidenceDiagnostic);
      const record = await protectOwnedEvidence({
        ...(this.dependencies.evidenceDiagnostic ? { diagnostic: this.dependencies.evidenceDiagnostic } : {}),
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

  private createSessionApi(session: MemoryAccessSession): MobileApiClient {
    if (!this.dependencies.syncProgressDiagnostic) return this.dependencies.createApi(session);
    return this.dependencies.createApi(session, (point) => this.recordSyncProgress(point));
  }

  private recordSyncProgress(point: SyncProgressPoint, generation = this.syncProgressGeneration, engineCurrent?: boolean): void {
    if (!this.dependencies.syncProgressDiagnostic) return;
    try {
      const result = this.dependencies.syncProgressDiagnostic({ ...point,
        foreground: this.foreground, online: this.snapshot.online,
        fullAuthority: this.snapshot.writeAuthority === 'FULL' && this.snapshot.accountAccess?.mode === 'FULL',
        generationCurrent: generation === this.syncProgressGeneration,
        engineCurrent: engineCurrent ?? false, engineGuardChecked: engineCurrent !== undefined,
        onlineFlight: this.onlineFlight !== null, progressFlight: this.syncProgressFlight !== null,
        timerScheduled: this.syncProgressTimer !== null,
      });
      void Promise.resolve(result).catch(() => undefined);
    } catch { /* Optional diagnostics never change sync behavior. */ }
  }

  private stopSyncProgress(): void {
    this.syncProgressGeneration += 1;
    if (this.syncProgressTimer) clearTimeout(this.syncProgressTimer);
    this.syncProgressTimer = null;
    this.syncProgressFailures = 0;
    this.syncProgressRearmOwner = null;
    this.recordSyncProgress({ stage: 'SCHEDULE', status: 'STOP', state: 'UNKNOWN' });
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
      && this.onlineFlight === null
      && (this.snapshot.phase === 'READY' || this.snapshot.phase === 'OFFLINE_READY');
  }

  private scheduleSyncProgress(delayMs = MIN_SYNC_PROGRESS_DELAY_MS): void {
    const vault = this.vault;
    if (!this.canProgressSync(vault)) {
      this.recordSyncProgress({ stage: 'SCHEDULE', status: 'SKIP', state: 'UNKNOWN' });
      return;
    }
    if (this.syncProgressFlight) {
      this.recordSyncProgress({ stage: 'SCHEDULE', status: 'WAIT', state: 'UNKNOWN' });
      this.syncProgressRearmOwner = Object.freeze({
        generation: this.syncProgressGeneration,
        vault,
        engine: this.syncEngine!,
      });
      return;
    }
    if (this.syncProgressTimer) return;
    this.recordSyncProgress({ stage: 'SCHEDULE', status: 'REARM', state: 'UNKNOWN' });
    const generation = this.syncProgressGeneration;
    const boundedDelay = Math.max(
      MIN_SYNC_PROGRESS_DELAY_MS,
      Math.min(MAX_SYNC_PROGRESS_FAILURE_DELAY_MS, Math.floor(delayMs)),
    );
    this.syncProgressTimer = setTimeout(() => {
      this.syncProgressTimer = null;
      this.recordSyncProgress({ stage: 'TIMER', status: 'START', state: 'UNKNOWN' }, generation);
      if (generation !== this.syncProgressGeneration || !this.canProgressSync(vault)) return;
      const flight = this.progressSync(vault, generation);
      this.syncProgressFlight = flight;
      void flight.then((nextDelay) => {
        if (this.syncProgressFlight === flight) this.syncProgressFlight = null;
        const rearm = this.syncProgressRearmOwner;
        this.syncProgressRearmOwner = null;
        const rearmCurrent = rearm?.generation === generation
          && rearm.vault === vault
          && rearm.engine === this.syncEngine;
        if (generation === this.syncProgressGeneration && this.canProgressSync(vault)
          && (nextDelay !== null || rearmCurrent)) {
          this.scheduleSyncProgress(rearmCurrent
            ? Math.min(nextDelay ?? MIN_SYNC_PROGRESS_DELAY_MS, MIN_SYNC_PROGRESS_DELAY_MS)
            : nextDelay ?? MIN_SYNC_PROGRESS_DELAY_MS);
        }
      });
    }, boundedDelay);
  }

  private async progressSync(vault: PrincipalVaultSession, generation: number): Promise<number | null> {
    let diagnosticStage: SyncProgressPoint['stage'] = 'DRAIN';
    try {
      if (!this.canProgressSync(vault) || generation !== this.syncProgressGeneration) return null;
      this.recordSyncProgress({ stage: 'DRAIN', status: 'START', state: 'UNKNOWN' }, generation);
      const drained = await this.syncEngine!.drainReady();
      this.recordSyncProgress({ stage: 'DRAIN', status: 'PASS', state: 'UNKNOWN' }, generation);
      assertTerminalReceiptDrain(drained);
      if (!this.canProgressSync(vault) || generation !== this.syncProgressGeneration) return null;
      diagnosticStage = 'RECEIPT';
      this.recordSyncProgress({ stage: 'RECEIPT', status: 'START', state: 'UNKNOWN' }, generation);
      await this.refreshDraftReceipt();
      this.recordSyncProgress({ stage: 'RECEIPT', status: 'PASS', state: 'UNKNOWN' }, generation);
      if (!this.canProgressSync(vault) || generation !== this.syncProgressGeneration) return null;
      this.syncProgressFailures = 0;
      diagnosticStage = 'NEXT_DUE';
      this.recordSyncProgress({ stage: 'NEXT_DUE', status: 'START', state: 'UNKNOWN' }, generation);
      const nextAt = await this.syncEngine!.nextProgressAt();
      this.recordSyncProgress({ stage: 'NEXT_DUE', status: 'PASS', state: 'UNKNOWN' }, generation);
      if (nextAt === null) this.recordSyncProgress({ stage: 'NEXT_DUE', status: 'IDLE', state: 'UNKNOWN' }, generation);
      // A drain can atomically retire the final work row before the receipt
      // binding/projection read in this same turn becomes observable to the
      // presentation pass (the native reconnect path exercises this boundary).
      // Keep one bounded verification turn whenever durable work was drained;
      // the next drain is empty once the terminal/converged row is committed,
      // so this cannot become an idle polling loop.
      if (nextAt === null && drained.length > 0) return MIN_SYNC_PROGRESS_DELAY_MS;
      return nextAt === null
        ? null
        : Math.min(MAX_SYNC_PROGRESS_DELAY_MS, Math.max(0, nextAt - this.wallNow()));
    } catch (error) {
      this.recordSyncProgress({ stage: diagnosticStage, status: 'FAIL', state: 'UNKNOWN' }, generation);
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
    this.pendingEvidenceAuthorityRetryAt.clear();
    for (const cancel of [...this.pendingEvidenceInlineWaitCancellers]) cancel();
    this.pendingEvidenceInlineWaitCancellers.clear();
  }

  private async waitForPendingEvidenceRetry(
    bootstrap: ReturnTypeOfBootstrap,
    facilityId: string,
    isCurrent: () => boolean,
    capability: AuthoritativeOnlineSinkCapability,
  ): Promise<boolean> {
    if (!isCurrent()) return false;
    const prefix = `${bootstrap.principal.companyId}:${bootstrap.principal.principalId}:${bootstrap.principal.authzVersion}:${facilityId}:`;
    const retryAts = [...this.pendingEvidenceAuthorityRetryAt.entries()]
      .filter(([key, retry]) => key.startsWith(prefix) && retry.capability === capability)
      .map(([, retry]) => retry.retryAt);
    if (retryAts.length === 0) return false;
    for (const [key, retry] of this.pendingEvidenceAuthorityRetryAt) {
      if (key.startsWith(prefix) && retry.capability === capability) this.pendingEvidenceAuthorityRetryAt.delete(key);
    }
    const delay = Math.max(0, Math.min(30_000, Math.max(...retryAts) - this.wallNow()));
    if (delay === 0) return isCurrent();
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const settle = (current: boolean) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        this.pendingEvidenceInlineWaitCancellers.delete(cancel);
        resolve(current && isCurrent());
      };
      const cancel = () => settle(false);
      this.pendingEvidenceInlineWaitCancellers.add(cancel);
      timer = setTimeout(() => settle(true), delay);
      if (!isCurrent()) cancel();
    });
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
          if (isExplicitAuthorizationRejection(error)) throw error;
          await this.quarantineFailedEvidenceDraft(draft, error);
        }
      }).catch(async (error) => {
        if (!isExplicitAuthorizationRejection(error)
          || !this.isRuntimeGenerationCurrent(generation, vault, session)
          || !this.snapshot.online) return;
        // The retry timer is detached from executeOnline. Route an authority
        // response only after this tracked vault operation has settled; a 401
        // terminal fence must not wait on the very operation invoking it.
        // Both branches revoke FULL synchronously before their first await.
        await this.handleAuthorityEvent(
          error.status === 401 ? 'TOKEN_EXPIRED' : 'AUTHORIZATION_CHANGED',
        );
      }).catch(() => undefined);
    }, delay);
    this.evidenceRetryTimers.set(key, timer);
  }

  private async quarantineFailedEvidenceDraft(
    draft: WorkExecutionDraft,
    _error: unknown,
    options?: AuthoritativeOnlineSinkOptions,
  ): Promise<PendingEvidenceRecoveryOutcome> {
    let mutation: ReturnType<ProductionMobileRuntime['assertWorkMutationAuthorized']>;
    try {
      mutation = this.assertWorkMutationAuthorized(draft, options);
    } catch {
      return Object.freeze({ status: 'STALE' as const });
    }
    const { vault, generation, session } = mutation;
    const allowPendingAuthorityInstall = this.canRunPendingAuthorityInstallSink(options);
    const canWrite = () => this.isRuntimeGenerationCurrent(generation, vault, session)
      && (allowPendingAuthorityInstall
        ? this.canRunPendingAuthorityInstallSink(options)
        : this.snapshot.writeAuthority === 'FULL');
    const terminal: WorkExecutionDraft = {
      ...draft,
      status: 'QUARANTINED',
      updatedAt: new Date(this.wallNow()).toISOString(),
    };
    try {
      // Keep the quarantine write and its exact scoped readback in one
      // exclusive transaction. A readback failure must roll the draft back
      // to PENDING_EVIDENCE; a committed-but-unverified quarantine would let
      // a later process mistake a partially recovered row for a terminal
      // result.
      await vault.database.withExclusiveTransactionAsync(async (transaction) => {
        if (!canWrite()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
        const current = await restoreWorkDraft({
          database: transaction,
          companyId: draft.companyId,
          principalId: draft.principalId,
          authzVersion: draft.authzVersion,
          facilityId: draft.facilityId,
          localId: draft.localId,
        });
        if (!canWrite()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
        if (!current || current.status !== 'PENDING_EVIDENCE' || !sameWorkDraftRevision(current, draft)) {
          throw new Error('WORK_EVIDENCE_RECOVERY_BLOCKED');
        }
        await persistWorkDraft(transaction, terminal, undefined, {
          syncState: 'PENDING_EVIDENCE',
          baseVersion: draft.baseVersion,
          updatedAt: draft.updatedAt,
        });
        if (!canWrite()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
        const readback = await restoreWorkDraft({
          database: transaction,
          companyId: terminal.companyId,
          principalId: terminal.principalId,
          authzVersion: terminal.authzVersion,
          facilityId: terminal.facilityId,
          localId: terminal.localId,
        });
        if (!canWrite()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
        if (!readback
          || !sameWorkDraftRevision(readback, terminal)) {
          throw new Error('WORK_EVIDENCE_RECOVERY_BLOCKED');
        }
      });
    } catch {
      if (!canWrite()) return Object.freeze({ status: 'STALE' as const });
      if (!options?.suppressPublications && this.isSelectedWorkScopeCurrent(draft)) {
        this.publish({ errorCode: 'WORK_EVIDENCE_RECOVERY_BLOCKED' });
      }
      throw new Error('WORK_EVIDENCE_RECOVERY_BLOCKED');
    }
    if (canWrite()) {
      this.markDraftCurrent(terminal);
      if (this.isSelectedWorkScopeCurrent(draft) && !options?.suppressPublications) {
        this.publish({ draft: terminal, errorCode: 'WORK_EVIDENCE_INVALID' });
      }
    }
    return Object.freeze({ status: 'TERMINAL' as const });
  }

  private async resumePendingEvidence(
    lifecycleGuard?: () => boolean,
    options?: AuthoritativeOnlineSinkOptions,
  ): Promise<void> {
    await this.resumePendingEvidenceWithOutcome(lifecycleGuard, options);
  }

  private async resumePendingEvidenceWithOutcome(
    lifecycleGuard?: () => boolean,
    options?: AuthoritativeOnlineSinkOptions,
  ): Promise<PendingEvidenceRecoveryOutcome> {
    if (this.logoutFenced || !this.vault || !this.api || !this.bootstrap || !this.authorization || !this.signer
      || !this.snapshot.activeFacility) return Object.freeze({ status: 'NOOP' as const });
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const generation = this.runtimeGeneration;
    const session = this.session;
    const lifecycleGeneration = this.startupLifecycleGeneration;
    const isCurrent = () => this.isRuntimeGenerationCurrent(generation, vault, session)
      && this.foreground
      && this.startupLifecycleGeneration === lifecycleGeneration
      && (lifecycleGuard?.() ?? true)
      && (!options?.capability || this.canRunPendingAuthorityInstallSink(options));
    const drafts = await loadDurableWorkDrafts({
      database: vault.database,
      companyId: bootstrap.principal.companyId,
      principalId: bootstrap.principal.principalId,
      authzVersion: bootstrap.principal.authzVersion,
      facilityId: this.snapshot.activeFacility.id,
    });
    if (!isCurrent()) return Object.freeze({ status: 'STALE' as const });
    const outcomes = await Promise.all(drafts
      .filter((draft) => draft.status === 'PENDING_EVIDENCE' && workDraftEvidenceItems(draft).length > 0)
      .map(async (draft) => {
        try {
          return await this.resumePendingEvidenceDraft(draft, isCurrent, options);
        } catch (error) {
          if (!isCurrent() || isPendingEvidenceStaleError(error)) {
            return 'STALE' as const;
          }
          // Authentication and authorization rejections belong to the
          // executeOnline authority barrier. Quarantining them as malformed
          // evidence would swallow the security response and leave the
          // current runtime graph unfenced.
          if (isExplicitAuthorizationRejection(error)) throw error;
          try {
            const quarantined = await this.quarantineFailedEvidenceDraft(draft, error, options);
            if (quarantined.status === 'BLOCKED') return 'BLOCKED' as const;
            if (quarantined.status === 'STALE') return 'STALE' as const;
            return 'TERMINAL' as const;
          } catch (recoveryError) {
            if (errorCode(recoveryError) === 'WORK_EVIDENCE_RECOVERY_BLOCKED') {
              return 'BLOCKED' as const;
            }
            throw recoveryError;
          }
        }
      }));
    if (!isCurrent()) return Object.freeze({ status: 'STALE' as const });
    if (outcomes.includes('BLOCKED')) return Object.freeze({ status: 'BLOCKED' as const });
    if (outcomes.includes('STALE')) return Object.freeze({ status: 'STALE' as const });
    if (outcomes.includes('TERMINAL')) return Object.freeze({ status: 'TERMINAL' as const });
    if (outcomes.includes('PENDING')) return Object.freeze({ status: 'PENDING' as const });
    return Object.freeze({ status: outcomes.length === 0 ? 'NOOP' as const : 'COMPLETE' as const });
  }

  private async resumePendingEvidenceDraft(
    draft: WorkExecutionDraft,
    lifecycleGuard?: () => boolean,
    options?: AuthoritativeOnlineSinkOptions,
  ): Promise<PendingEvidenceDraftOutcome> {
    const evidenceItems = workDraftEvidenceItems(draft);
    if (this.logoutFenced || draft.status !== 'PENDING_EVIDENCE' || evidenceItems.length < 1 || !this.vault || !this.api
      || !this.bootstrap || !this.authorization || !this.signer) return 'STALE';
    const mutation = this.assertWorkMutationAuthorized(draft, options);
    const { vault, generation, session } = mutation;
    this.assertEvidenceSubmissionOperationsAuthorized(draft, mutation.authorization);
    const allowPendingAuthorityInstall = this.canRunPendingAuthorityInstallSink(options);
    const api = this.api;
    const bootstrap = this.bootstrap;
    const authorization = this.authorization;
    const signer = this.signer;
    const syncEngine = this.syncEngine;
    const lifecycleGeneration = this.startupLifecycleGeneration;
    const isCurrent = () => this.isRuntimeGenerationCurrent(generation, vault, session)
      && this.foreground
      && this.startupLifecycleGeneration === lifecycleGeneration
      && (lifecycleGuard?.() ?? true)
      && (!options?.capability || this.canRunPendingAuthorityInstallSink(options));
    const canWrite = () => isCurrent()
      && (allowPendingAuthorityInstall
        ? this.canRunPendingAuthorityInstallSink(options)
        : this.snapshot.writeAuthority === 'FULL');
    const key = `${draft.companyId}:${draft.principalId}:${draft.authzVersion}:${draft.facilityId}:${draft.localId}`;
    const flightOwner = this.captureAuthoritativeSinkFlightOwner(options);
    if (!flightOwner) return 'STALE';
    for (const evidence of evidenceItems) {
      const durableRetryAt = await readEvidenceUploadRetryAt(vault.database, evidence);
      if (!isCurrent()) return 'STALE';
      if (durableRetryAt !== null && durableRetryAt > this.wallNow()) {
        if (!options?.capability) {
          this.scheduleEvidenceRetry(key, vault, durableRetryAt, draft);
        } else {
          this.pendingEvidenceAuthorityRetryAt.set(key, { retryAt: durableRetryAt, capability: options.capability });
        }
        return 'PENDING';
      }
    }
    const existing = this.uploadFlights.get(key);
    if (existing && this.authoritativeSinkFlightOwnerEquals(existing, flightOwner)) {
      return (await existing.flight) as PendingEvidenceDraftOutcome;
    }
    if (existing) {
      // A foreign/stale flight is a single-writer barrier, not a joinable
      // capability. Let it settle first, then re-read the exact durable draft
      // scope before this owner creates a replacement flight. This prevents
      // two attachment uploads from racing on one evidence row or a late
      // foreign settlement from being mistaken for this owner's completion.
      await Promise.allSettled([existing.flight]);
      if (this.uploadFlights.get(key)?.flight === existing.flight) {
        this.uploadFlights.delete(key);
      }
      if (!isCurrent()) return 'STALE';
      const latest = await restoreWorkDraft({
        database: vault.database,
        companyId: draft.companyId,
        principalId: draft.principalId,
        authzVersion: draft.authzVersion,
        facilityId: draft.facilityId,
        localId: draft.localId,
      });
      if (!isCurrent()) return 'STALE';
      if (!latest
        || latest.localId !== draft.localId
        || latest.status !== 'PENDING_EVIDENCE'
        || workDraftEvidenceItems(latest).length < 1) return 'STALE';
      return this.resumePendingEvidenceDraft(latest, lifecycleGuard, options);
    }
    let activeEvidence = evidenceItems[0]!;
    const flight: Promise<PendingEvidenceDraftOutcome> = (async () => {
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
        if (!isCurrent()) return 'STALE' as const;
        const receipt = await uploadSanitizedEvidence({
          transport: (this.dependencies.createAttachmentTransport ?? ((client) => new HttpAttachmentTransport(client)))(api),
          request: buildEvidenceInitRequest({ protocolVersion: 2, schemaVersion: 1, evidence }),
          plaintext,
          database: vault.database,
          evidence,
          maxStatusPolls: 5,
          waitForPoll: () => new Promise((resolve) => setTimeout(resolve, 2_000)),
          isRuntimeCurrent: canWrite,
        });
        if (!isCurrent()) return 'STALE' as const;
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
              canWrite,
            );
            if (canWrite()) {
              this.markDraftCurrent(terminal);
              if (this.isSelectedWorkScopeCurrent(draft) && !options?.suppressPublications) {
                this.publish({ draft: terminal, errorCode: `ATTACHMENT_${receipt.state}` });
              }
            }
            return 'TERMINAL' as const;
          }
          const retryAt = await readEvidenceUploadRetryAt(vault.database, evidence);
          if (!isCurrent()) return 'STALE' as const;
          if (retryAt === null) throw new Error('ATTACHMENT_UPLOAD_RETRY_MISSING');
          if (!options?.capability) {
            this.scheduleEvidenceRetry(key, vault, retryAt, draft);
          } else {
            this.pendingEvidenceAuthorityRetryAt.set(key, { retryAt, capability: options.capability });
          }
          return 'PENDING' as const;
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
        authorizationRevision: bootstrap.authorizationRevision,
        offlineLeaseToken: authorization.leaseToken,
        role: bootstrap.principal.role as WorkExecutionRole,
        isRuntimeCurrent: canWrite,
      }, draft, receipts);
      if (!isCurrent()) return 'STALE' as const;
      this.markDraftCurrent(sealed);
      if (isCurrent() && this.isSelectedWorkScopeCurrent(draft) && !options?.suppressPublications) {
        this.publish({ draft: sealed });
      }
      if (!isCurrent()) return 'STALE' as const;
      await syncEngine?.kick(sealed.batchId!);
      if (!isCurrent()) return 'STALE' as const;
      await this.refreshDraftReceipt(isCurrent, options);
      if (!isCurrent()) return 'STALE' as const;
      this.scheduleSyncProgress();
      return 'COMPLETE' as const;
    })().catch(async (error) => {
      if (!isCurrent()) return 'STALE' as const;
      if (errorCode(error) === 'MOBILE_PENDING_AUTHORITY_SINK_STALE') throw error;
      if (!isRetryableEvidenceUploadError(error)) throw error;
      let retryAt = this.wallNow() + 30_000;
      let retryPersisted = false;
      try {
        retryAt = await scheduleEvidenceUploadRetry({
          database: vault.database,
          evidence: activeEvidence,
          errorCode: errorCode(error),
          now: () => new Date(this.wallNow()),
          isRuntimeCurrent: canWrite,
        });
        retryPersisted = true;
      } catch (retryError) {
        if (errorCode(retryError) !== 'ATTACHMENT_UPLOAD_RETRY_PERSISTENCE_FAILED') throw retryError;
      }
      if (isCurrent()) {
        if (!options?.capability) {
          this.scheduleEvidenceRetry(key, vault, retryAt, draft);
        } else if (retryPersisted) {
          this.pendingEvidenceAuthorityRetryAt.set(key, { retryAt, capability: options.capability });
        }
        if (this.isSelectedWorkScopeCurrent(draft) && !options?.suppressPublications) {
          this.publish({ errorCode: errorCode(error) });
        }
      }
      return 'PENDING' as const;
    }).finally(() => {
      if (this.uploadFlights.get(key)?.flight === flight) this.uploadFlights.delete(key);
    });
    this.uploadFlights.set(key, Object.freeze({ ...flightOwner, flight }));
    return flight;
  }

  private async loadCurrentTerminalWorkReceipt(
    vault: PrincipalVaultSession,
    bootstrap: ReturnTypeOfBootstrap,
    facilityId: string,
    isCurrent: () => boolean,
  ): Promise<TerminalWorkReceipt | null> {
    const terminalReceipt = await loadTerminalWorkReceipt({
      database: vault.database,
      scope: {
        companyId: bootstrap.principal.companyId,
        principalId: bootstrap.principal.principalId,
        authzVersion: bootstrap.principal.authzVersion,
        authorizationRevision: bootstrap.authorizationRevision,
        facilityId,
      },
      isCurrent,
      wallNow: this.wallNow,
    });
    if (!isCurrent()) return null;
    if (terminalReceipt.bindingRequired) {
      throw new Error('MOBILE_TERMINAL_WORK_RECEIPT_BINDING_MISSING');
    }
    return terminalReceipt.receipt;
  }

  private async refreshDraftReceipt(
    lifecycleGuard?: () => boolean,
    options?: AuthoritativeOnlineSinkOptions,
  ): Promise<void> {
    if (this.logoutFenced || !this.vault || !this.bootstrap || !this.snapshot.activeFacility) return;
    const vault = this.vault;
    const bootstrap = this.bootstrap;
    const facilityId = this.snapshot.activeFacility.id;
    const generation = this.runtimeGeneration;
    const session = this.session;
    const lifecycleGeneration = this.startupLifecycleGeneration;
    const isCurrent = () => this.isRuntimeGenerationCurrent(generation, vault, session)
      && this.foreground
      && this.startupLifecycleGeneration === lifecycleGeneration
      && this.bootstrap === bootstrap
      && this.snapshot.activeFacility?.id === facilityId
      && (lifecycleGuard?.() ?? true)
      && (!options?.capability || this.canRunPendingAuthorityInstallSink(options));
    const drafts = await loadDurableWorkDrafts({
      database: vault.database,
      companyId: bootstrap.principal.companyId,
      principalId: bootstrap.principal.principalId,
      authzVersion: bootstrap.principal.authzVersion,
      facilityId,
    });
    if (!isCurrent()) return;
    const flightOwner = this.captureAuthoritativeSinkFlightOwner(options);
    if (!flightOwner) return;
    await Promise.all(drafts.filter((draft) => draft.batchId).map(async (draft) => {
      const key = `${draft.companyId}:${draft.principalId}:${draft.authzVersion}:${draft.facilityId}:${draft.localId}`;
      let currentDraft = draft;
      while (true) {
        const existing = this.receiptFlights.get(key);
        if (existing && this.authoritativeSinkFlightOwnerEquals(existing, flightOwner)) {
          await existing.flight;
          return;
        }
        if (existing) {
          // Receipt advancement is also single-writer. Wait for an unrelated
          // owner to settle, then loop through an exact map re-check before
          // reading the draft or claiming a replacement flight. This closes
          // the two-waiter window where both callers could otherwise restore
          // and overwrite each other's receipt writer.
          let pending: AuthoritativeSinkFlight | undefined = existing;
          while (pending) {
            const settledFlight = pending.flight;
            await Promise.allSettled([settledFlight]);
            if (!isCurrent()) return;
            const replacement = this.receiptFlights.get(key);
            if (replacement && replacement.flight !== settledFlight) {
              if (this.authoritativeSinkFlightOwnerEquals(replacement, flightOwner)) {
                await replacement.flight;
                return;
              }
              pending = replacement;
              continue;
            }
            if (replacement?.flight === settledFlight) this.receiptFlights.delete(key);
            pending = undefined;
          }
          if (!isCurrent()) return;
          const latest = await restoreWorkDraft({
            database: vault.database,
            companyId: currentDraft.companyId,
            principalId: currentDraft.principalId,
            authzVersion: currentDraft.authzVersion,
            facilityId: currentDraft.facilityId,
            localId: currentDraft.localId,
          });
          if (!isCurrent()) return;
          if (!latest
            || latest.localId !== currentDraft.localId
            || !latest.batchId) return;
          currentDraft = latest;
          continue;
        }
        const flight: Promise<void> = this.refreshOneDraftReceipt(currentDraft, isCurrent, options).finally(() => {
          if (this.receiptFlights.get(key)?.flight === flight) this.receiptFlights.delete(key);
        });
        this.receiptFlights.set(key, Object.freeze({ ...flightOwner, flight }));
        await flight;
        return;
      }
    }));
    if (!isCurrent()) return;
    // A draft receipt flight may advance its final sealed stage and create
    // the immutable terminal binding. Read the exact owner scope only after
    // that advancement; a terminal journal without its binding is an
    // intermediate state owned by the current flight, never a publishable
    // receipt or evidence-quarantine reason.
    // This lets the same reconciliation turn expose the newly durable receipt
    // without weakening lifecycle fencing.
    await this.loadCurrentTerminalWorkReceipt(
      vault,
      bootstrap,
      facilityId,
      isCurrent,
    );
    if (!isCurrent()) return;
    if (options?.suppressPublications) return;
    // Receipt advancement can retire the selected assigned-work row inside
    // its own SQLite transaction. Rehydrate the exact active partition before
    // the public publication so workItems/selection/cachedWork/draft and the
    // immutable receipt describe one coherent durable state. The final
    // hydrate owns that publication, avoiding a stale receipt write if another
    // same-scope completion is committed between the validation read above
    // and this projection read.
    await this.hydrateWork(
      true,
      false,
      isCurrent,
      true,
    );
  }

  private async refreshOneDraftReceipt(
    draft: WorkExecutionDraft,
    lifecycleGuard?: () => boolean,
    options?: AuthoritativeOnlineSinkOptions,
  ): Promise<void> {
    if (!draft.batchId || this.logoutFenced) return;
    const { vault, generation, session } = this.assertWorkMutationAuthorized(draft, options);
    const allowPendingAuthorityInstall = this.canRunPendingAuthorityInstallSink(options);
    const lifecycleGeneration = this.startupLifecycleGeneration;
    const isCurrent = () => this.isRuntimeGenerationCurrent(generation, vault, session)
      && this.foreground
      && this.startupLifecycleGeneration === lifecycleGeneration
      && (lifecycleGuard?.() ?? true)
      && (!options?.capability || this.canRunPendingAuthorityInstallSink(options));
    if (!isCurrent()) return;
    const status = await readWorkReceiptState({ database: vault.database, batchId: draft.batchId });
    if (!isCurrent()) return;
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
        authorizationRevision: this.bootstrap.authorizationRevision,
        offlineLeaseToken: this.authorization.leaseToken,
        role: this.bootstrap.principal.role as WorkExecutionRole,
        isRuntimeCurrent: () => isCurrent()
          && (allowPendingAuthorityInstall
            ? this.canRunPendingAuthorityInstallSink(options)
            : this.snapshot.writeAuthority === 'FULL'),
      }, updated);
      if (!isCurrent()) return;
      this.markDraftCurrent(updated);
      if (isCurrent() && this.isSelectedWorkScopeCurrent(draft) && !options?.suppressPublications) {
        this.publish({ draft: updated });
      }
      if (isCurrent()
        && updated.status === 'QUEUED' && updated.batchId) {
        await this.syncEngine?.kick(updated.batchId);
        if (!isCurrent()) return;
        this.scheduleSyncProgress();
        await this.refreshOneDraftReceipt(updated, isCurrent, options);
      }
      return;
    }
    await persistWorkDraft(
      vault.database,
      updated,
      () => isCurrent()
        && (allowPendingAuthorityInstall
          ? this.canRunPendingAuthorityInstallSink(options)
          : this.snapshot.writeAuthority === 'FULL'),
    );
    if (!isCurrent()) return;
    this.markDraftCurrent(updated);
    if (isCurrent() && this.isSelectedWorkScopeCurrent(draft) && !options?.suppressPublications) {
      this.publish({ draft: updated });
    }
  }

  private isLogoutPendingAuthorityMutationCurrent(): boolean {
    const ticket = this.logoutPendingAuthorityMutation;
    if (!ticket) return false;
    const state = pendingAuthoritativeAuthorityMutationState(this.credentialStoreProcessScope);
    const operation = this.logoutOperation;
    const delegate = operation?.delegate;
    return operation !== null
      && pendingAuthoritativeAuthorityLogoutOperation(this.credentialStoreProcessScope) === operation
      && operation.ticket === ticket
      && operation.startEpoch === ticket.startEpoch
      && delegate?.runtimeOwner === this.pendingAuthoritativeAuthorityProcessOwner
      && state.writer === operation.mutationWriter
      && state.inFlight === 1
      && state.epoch === ticket.startEpoch
      && state.logoutFence?.owner === operation.mutationWriter
      && state.logoutFence.token === operation.fenceToken
      && operation.fenceToken === this.logoutPendingAuthorityFenceToken
      && ticket.isCurrent();
  }

  private createLogoutOperationDelegate(): PendingAuthoritativeAuthorityLogoutDelegate {
    const claimToken = Object.freeze({});
    return Object.freeze({
      runtimeOwner: this.pendingAuthoritativeAuthorityProcessOwner,
      claimToken,
      fence: () => this.fenceLogoutOperationDelegate(claimToken),
    });
  }

  private fenceLogoutOperationDelegate(claimToken: object): boolean {
    const operation = pendingAuthoritativeAuthorityLogoutOperation(this.credentialStoreProcessScope);
    if (!operation || operation.delegate?.runtimeOwner !== this.pendingAuthoritativeAuthorityProcessOwner
      || operation.delegate.claimToken !== claimToken
      || operation.cleanupClaim !== null) return false;
    try { this.fenceWriteRuntime(false, true); } catch { /* The core fence below remains authoritative. */ }
    this.fenceRuntimeCoreForLogoutMutationConflict();
    return this.vault === null
      && this.bootstrap === null
      && this.api === null
      && this.session === null
      && this.authorization === null
      && this.syncEngine === null
      && this.signer === null
      && this.snapshot.writeAuthority === 'FROZEN'
      && this.snapshot.leaseState === 'NO_LEASE';
  }

  private currentLogoutOperation(): PendingAuthoritativeAuthorityLogoutOperation | null {
    const operation = this.logoutOperation;
    return operation
      && pendingAuthoritativeAuthorityLogoutOperation(this.credentialStoreProcessScope) === operation
      ? operation
      : null;
  }

  private beginLogoutCleanupClaim(): PendingAuthoritativeAuthorityLogoutCleanupClaim | null {
    const operation = this.currentLogoutOperation();
    if (!operation || !this.isLogoutPendingAuthorityMutationCurrent()) return null;
    const existing = operation.cleanupClaim;
    if (existing) {
      if (existing.runtimeOwner !== this.pendingAuthoritativeAuthorityProcessOwner) return null;
      existing.depth += 1;
      return existing;
    }
    const claim = {
      runtimeOwner: this.pendingAuthoritativeAuthorityProcessOwner,
      claimToken: Object.freeze({}),
      depth: 1,
    };
    operation.cleanupClaim = claim;
    return claim;
  }

  private endLogoutCleanupClaim(claim: PendingAuthoritativeAuthorityLogoutCleanupClaim | null): void {
    if (!claim) return;
    const operation = this.currentLogoutOperation();
    if (!operation || operation.cleanupClaim !== claim
      || claim.runtimeOwner !== this.pendingAuthoritativeAuthorityProcessOwner) return;
    claim.depth = Math.max(0, claim.depth - 1);
    if (claim.depth === 0) operation.cleanupClaim = null;
  }

  /**
   * Capture and synchronously fence a foreign process-owner claim after this
   * logout has acquired the shared mutation ticket. The claim remains in the
   * process registry as the exact CAS witness until marker cleanup proves a
   * matching null readback; it is never replaced by a read-only adoption.
   */
  private captureAndFenceForeignPendingAuthorityProcessOwner(
    ticket: PendingAuthoritativeAuthorityMutationTicket,
  ): boolean {
    const owners = processPendingAuthoritativeAuthorityOwners();
    const activeOwner = owners.get(this.credentialStoreProcessScope);
    const captured = this.logoutCapturedPendingAuthorityProcessOwner;
    if (activeOwner && activeOwner.owner !== this.pendingAuthoritativeAuthorityProcessOwner) {
      if (captured && !pendingAuthoritativeAuthorityProcessOwnerClaimEquals(activeOwner, captured)) {
        return false;
      }
      if (!captured) {
        this.logoutCapturedPendingAuthorityProcessOwner = activeOwner;
        this.logoutCapturedPendingAuthorityProcessOwnerFenced = false;
      }
      const exact = this.logoutCapturedPendingAuthorityProcessOwner;
      if (!exact) return false;
      if (!this.logoutCapturedPendingAuthorityProcessOwnerFenced) {
        let fenced = false;
        try { fenced = exact.fence(); } catch { fenced = false; }
        if (!fenced) return false;
        this.logoutCapturedPendingAuthorityProcessOwnerFenced = true;
      }
      return ticket.isCurrent()
        && pendingAuthoritativeAuthorityProcessOwnerClaimEquals(
          owners.get(this.credentialStoreProcessScope),
          exact,
        );
    }
    // A previously captured foreign claim may not silently disappear or be
    // replaced by the local owner before its durable bytes are cleaned.
    if (captured && !pendingAuthoritativeAuthorityProcessOwnerClaimEquals(activeOwner, captured)) {
      return false;
    }
    return ticket.isCurrent();
  }

  /**
   * Reserve the process-scope mutation used by logout.  This is intentionally
   * synchronous at the public-fence boundary: a registered peer is fenced by
   * the mutation primitive before any logout SecureStore await.  A foreign
   * writer is never unregistered or bypassed; callers remain in bounded
   * recovery until the exact writer can be acquired.
   */
  private tryBeginLogoutPendingAuthorityMutation(): boolean {
    if (this.logoutPendingAuthorityMutation) {
      const current = this.isLogoutPendingAuthorityMutationCurrent();
      if (!current) return false;
      if (!this.captureAndFenceForeignPendingAuthorityProcessOwner(
        this.logoutPendingAuthorityMutation,
      )) {
        this.abortLogoutPendingAuthorityMutationForFenceConflict();
        return false;
      }
      return true;
    }
    const logoutFenceToken = this.logoutPendingAuthorityFenceToken;
    if (!logoutFenceToken) {
      this.logoutPendingAuthorityMutationConflict = true;
      return false;
    }
    let ticket: PendingAuthoritativeAuthorityMutationTicket;
    try {
      ticket = beginPendingAuthoritativeAuthorityMutation(
        this.credentialStoreProcessScope,
        this.pendingAuthoritativeAuthorityProcessOwner,
        { logoutFenceToken },
      );
    } catch {
      this.logoutPendingAuthorityMutationConflict = true;
      return false;
    }
    this.logoutPendingAuthorityMutation = ticket;
    this.logoutPendingAuthorityMutationConflict = false;
    const operation = pendingAuthoritativeAuthorityLogoutOperation(this.credentialStoreProcessScope);
    if (!operation || operation.ticket !== ticket
      || operation.mutationWriter !== this.pendingAuthoritativeAuthorityProcessOwner
      || operation.fenceToken !== logoutFenceToken) {
      this.abortLogoutPendingAuthorityMutationForFenceConflict();
      return false;
    }
    operation.delegate = this.createLogoutOperationDelegate();
    this.logoutOperation = operation;
    if (!this.captureAndFenceForeignPendingAuthorityProcessOwner(ticket)) {
      this.abortLogoutPendingAuthorityMutationForFenceConflict();
      return false;
    }
    return this.isLogoutPendingAuthorityMutationCurrent();
  }

  private abortLogoutPendingAuthorityMutationForFenceConflict(): void {
    const ticket = this.logoutPendingAuthorityMutation;
    if (ticket) {
      try { ticket.end(); } catch { /* Keep the process poison latched. */ }
    }
    this.logoutPendingAuthorityMutation = null;
    this.logoutPendingAuthorityMutationConflict = true;
  }

  private async ensureLogoutPendingAuthorityMutation(): Promise<boolean> {
    if (this.isLogoutPendingAuthorityMutationCurrent()) return true;
    if (!this.logoutFenced) return false;
    // A cold-start runtime may have read the exact native receipt while the
    // original process operation is still alive. Take over only on this
    // explicit recovery attempt, synchronously fencing the old delegate before
    // any credential-coordinator await; startup itself remains read-only.
    if (this.logoutIntentReceipt && this.adoptLogoutOperationFromReceipt(this.logoutIntentReceipt)) return true;
    // A same-runtime credential transition can still be settling when logout
    // is requested.  Let that exact queue drain before trying the process
    // mutation again; an unrelated process writer remains fail-closed.
    if (!await this.settleCredentialPublicationFlights()) return false;
    // A foreign logout fence may have owned the process slot when the poison
    // was first established.  Once that exact owner releases, retry the
    // idempotent reservation; never synthesize or steal a foreign token.
    if (!this.logoutPendingAuthorityFenceToken) {
      try {
        this.logoutPendingAuthorityFenceToken = reservePendingAuthoritativeAuthorityLogoutFence(
          this.credentialStoreProcessScope,
          this.pendingAuthoritativeAuthorityProcessOwner,
        );
      } catch {
        this.logoutPendingAuthorityMutationConflict = true;
        return false;
      }
    }
    return this.tryBeginLogoutPendingAuthorityMutation();
  }

  private endLogoutPendingAuthorityMutation(): PendingAuthoritativeAuthorityMutationReceipt {
    const ticket = this.logoutPendingAuthorityMutation;
    if (!ticket || !this.isLogoutPendingAuthorityMutationCurrent()) {
      throw new Error('MOBILE_LOGOUT_MUTATION_OWNER_CONFLICT');
    }
    const receipt = ticket.end();
    this.logoutPendingAuthorityMutation = null;
    this.logoutPendingAuthorityMutationConflict = false;
    return receipt;
  }

  /**
   * A foreign process writer may make the synchronous reservation impossible.
   * Detach this runtime's local authority without touching the shared peer
   * registry; the writer that currently owns that registry must retain its
   * exact claim until it settles, and the next logout-recovery attempt can
   * then acquire the ticket normally.
   */
  private fenceRuntimeCoreForLogoutMutationConflict(): void {
    const activeVault = this.vault;
    const previousSession = this.session;
    const previousSigner = this.signer;
    this.vault = null;
    this.bootstrap = null;
    this.api = null;
    this.authorization = null;
    this.syncEngine = null;
    this.signer = null;
    this.session = null;
    this.unbindAuthoritySession();
    this.authorityBootstrapRefreshRequired = true;
    this.authorityRefreshRequired = null;
    this.authorityRefreshAttempt = null;
    this.loginInstallationId = null;
    this.loginDeviceId = null;
    if (activeVault) this.pendingVaultLock = activeVault;
    try { previousSession?.requireSignIn(); } catch { /* The detached core is authoritative. */ }
    try { previousSigner?.destroy(); } catch { /* The logout retry owns durable cleanup. */ }
    this.stopSyncProgress();
    this.clearDraftOrigins();
  }

  private adoptLogoutOperationFromReceipt(receipt: LogoutIntentReceipt): boolean {
    const operation = pendingAuthoritativeAuthorityLogoutOperation(this.credentialStoreProcessScope);
    if (!operation || operation.receipt === null) return false;
    const delegate = this.createLogoutOperationDelegate();
    const adopted = transferPendingAuthoritativeAuthorityLogoutDelegate(
      this.credentialStoreProcessScope,
      receipt,
      delegate,
    );
    if (!adopted || !adopted.ticket || adopted.startEpoch === null) return false;
    this.logoutOperation = adopted;
    this.logoutPendingAuthorityMutation = adopted.ticket;
    this.logoutPendingAuthorityFenceToken = adopted.fenceToken;
    return true;
  }

  /**
   * Build the scope-bound native descriptor before the synchronous logout
   * fence.  The native no-backup receipt persists this descriptor atomically
   * with its nonce, so a process death before SecureStore marker commit can
   * reconstruct the exact closure instead of treating a receipt as opaque.
   */
  private prepareLogoutClosureDescriptor(): void {
    if (this.logoutClosureDescriptor) return;
    const fencedAuthority = this.logoutFencedAuthority;
    const vault = this.vault ?? fencedAuthority?.vault ?? null;
    if (!vault) return;
    const closureId = this.randomId();
    if (typeof closureId !== 'string' || closureId.length < 1 || closureId.length > 256) {
      throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_INVALID');
    }
    this.logoutClosureDescriptor = Object.freeze({
      purpose: 'LOGOUT_CLOSURE' as const,
      closureId,
      vaultSlot: vault.vaultId,
      companyId: vault.scope.companyId,
      principalId: vault.scope.principalId,
    });
  }

  /**
   * Establish the process-scope logout poison and its exact writer ticket as
   * one idempotent synchronous boundary.  The first caller owns the runtime
   * generation associated with the poison; recovery callers may only retry
   * the ticket acquisition and must not create another generation.  The native
   * begin is invoked from this boundary before ticket acquisition can fence a
   * peer or any caller can publish an observable logout state.
   */
  private reserveLogoutProcessFence(
    recoveryReceipt: LogoutIntentReceipt | null = null,
    allowDelegateTransfer = false,
    startNativeIntent = true,
  ): boolean {
    const firstFence = !this.logoutFenced;
    if (!this.logoutFenced) this.logoutFenced = true;
    if (recoveryReceipt) {
      if (this.logoutIntentReceipt
        && !logoutIntentReceiptEquals(this.logoutIntentReceipt, recoveryReceipt)) return false;
      this.logoutIntentReceipt = recoveryReceipt;
    }
    if (!this.logoutFencedAuthority) {
      const sessionAtFence = this.session;
      this.logoutFencedAuthority = Object.freeze({
        api: this.api,
        session: sessionAtFence,
        // A peer callback may synchronously call requireSignIn(), so retain
        // this exact token only in the private bounded closure. It is never
        // published, persisted, or included in diagnostics.
        accessToken: sessionAtFence
          && typeof sessionAtFence.currentAccessToken === 'function'
          ? sessionAtFence.currentAccessToken()
          : null,
        vault: this.vault,
        bootstrap: this.bootstrap,
        signer: this.signer,
        queryScopeCleaner: this.queryScopeCleaner,
      });
    }
    this.terminalSecurityTransitionInProgress = false;

    const generationBefore = this.runtimeGeneration;
    // A same-process relaunch may observe the native receipt while the
    // original runtime still owns the ticket. Transfer only that exact live
    // operation; its writer, ticket, epochs, and fence token never change.
    let mutationReady = recoveryReceipt && allowDelegateTransfer
      ? this.adoptLogoutOperationFromReceipt(recoveryReceipt)
      : false;
    // Invoke the native begin flight immediately after poisoning the runtime.
    // Its completion is bound to the exact generation selected below; calling
    // the method directly (inside try/catch) prevents a Promise microtask from
    // opening a publish/callback window before native intent reservation.
    if (!mutationReady) {
      let tokenReady = true;
      if (!this.logoutPendingAuthorityFenceToken) {
        try {
          this.logoutPendingAuthorityFenceToken = reservePendingAuthoritativeAuthorityLogoutFence(
            this.credentialStoreProcessScope,
            this.pendingAuthoritativeAuthorityProcessOwner,
          );
        } catch {
          this.logoutPendingAuthorityFenceToken = pendingAuthoritativeAuthorityLogoutFenceToken(
            this.credentialStoreProcessScope,
            this.pendingAuthoritativeAuthorityProcessOwner,
          );
          tokenReady = false;
        }
      }
      // The native begin remains synchronous at the public fence boundary, but
      // the shared operation now exists so its receipt can be bound exactly.
      if (startNativeIntent && !this.logoutIntentReceipt && !this.logoutIntentAttempt) {
        void this.ensureLogoutIntentFence(this.logoutClosureDescriptor);
      }
      mutationReady = tokenReady && this.tryBeginLogoutPendingAuthorityMutation();
      if (mutationReady && recoveryReceipt) {
        const operation = this.currentLogoutOperation();
        if (operation?.receipt && !logoutIntentReceiptEquals(operation.receipt, recoveryReceipt)) {
          mutationReady = false;
        } else if (operation) {
          operation.receipt = recoveryReceipt;
        }
      }
    } else if (this.logoutIntentReceipt && !logoutIntentReceiptEquals(this.logoutIntentReceipt, recoveryReceipt)) {
      mutationReady = false;
    }
    const generationDelta = this.runtimeGeneration - generationBefore;
    if (generationDelta === 0) {
      // No peer callback advanced the generation.  The first poison owns the
      // single required transition itself; idempotent recovery reservations
      // retain that exact generation and never advance it again.
      if (firstFence) this.runtimeGeneration += 1;
    } else if (generationDelta !== 1) {
      // A peer fence may advance the generation once, but any additional
      // transition means this reservation no longer has an unambiguous native
      // receipt binding. Retire the ticket and keep poison/recovery latched.
      this.abortLogoutPendingAuthorityMutationForFenceConflict();
    }
    if (this.logoutProcessFenceGeneration === null) {
      this.logoutProcessFenceGeneration = this.runtimeGeneration;
    } else if (this.logoutProcessFenceGeneration !== this.runtimeGeneration) {
      // The first poison generation is immutable. A later callback that moves
      // it underneath an existing native receipt is fail-closed rather than
      // rebinding that receipt to a new runtime generation.
      this.abortLogoutPendingAuthorityMutationForFenceConflict();
    }
    const ready = mutationReady
      && generationDelta >= 0
      && generationDelta <= 1
      && this.logoutProcessFenceGeneration === this.runtimeGeneration
      && this.isLogoutPendingAuthorityMutationCurrent();
    if (!ready) this.fenceRuntimeCoreForLogoutMutationConflict();
    if (!this.logoutCredentialFence) {
      this.logoutCredentialFence = this.credentialPublicationCoordinator.fence();
    }
    return ready;
  }

  private beginLogoutFence(deletionClosureMarker: DurableDeletionClosureMarker | null = null): void {
    // Poison the process-scope epoch before any asynchronous logout work. The
    // poison remains latched until the exact local closure releases it.
    const firstFence = !this.logoutFenced;
    if (firstFence) {
      // Clear only the completed logout's receipt before the new reservation
      // synchronously invokes native begin. Retries retain the one in-flight
      // intent operation and its exact generation binding.
      this.logoutIntentReceipt = null;
      this.logoutIntentGeneration = null;
      this.logoutIntentFailureGeneration = null;
      this.logoutIntentAttempt = null;
      this.logoutIntentReadAttempt = null;
      this.logoutIntentClearAttempt = null;
      this.logoutIntentClearedState = null;
      this.logoutClosureMarker = null;
      this.logoutClosureMarkerRequired = false;
      this.logoutCapturedPendingAuthorityProcessOwner = null;
      this.logoutCapturedPendingAuthorityProcessOwnerFenced = false;
      this.logoutOperation = null;
    }
    const mutationReady = this.reserveLogoutProcessFence();
    this.releaseForegroundWaiters();
    this.clearDraftOrigins();
    this.signInAttempt += 1;
    this.pendingSigningEnrollmentIdentity = null;
    this.clearPrivacyStatusCredentials();
    this.passwordAuthentication = null;
    this.biometricVault?.clearBinding();
    this.logoutOfflineDenyCommitted = false;
    this.logoutRefreshSecretRemoved = false;
    this.logoutPendingAuthorityMarker = undefined;
    this.logoutPendingAuthorityMarkerRemovalAttempted = false;
    this.deletionClosureMarker = deletionClosureMarker;
    this.deletionClosureRecoveryBlocked = false;
    this.coldStartLogoutNeedsDeletionResolution = false;
    this.unbindAuthoritySession();
    this.stopSyncProgress();
    this.clearEvidenceRetryTimers();
    this.loginInstallationId = null;
    this.loginDeviceId = null;
    if (mutationReady && !this.logoutPendingAuthorityMutationConflict) {
      this.publish({
        ...INITIAL_SNAPSHOT,
        phase: 'SIGNING_OUT',
        online: this.snapshot.online,
        writeAuthority: 'FROZEN',
        logout: logoutPresentation('IN_PROGRESS', [], null),
      });
    } else {
      this.publish({
        ...INITIAL_SNAPSHOT,
        phase: 'LOGOUT_RECOVERY_REQUIRED',
        online: this.snapshot.online,
        writeAuthority: 'FROZEN',
        logout: logoutPresentation('LOCAL_RECOVERY_REQUIRED', ['SESSION_SECRET'], null),
        errorCode: 'MOBILE_LOGOUT_MUTATION_OWNER_CONFLICT',
      });
    }
  }

  private async settleLogoutFlights(
    exclusion?: Promise<unknown> | readonly Promise<unknown>[],
  ): Promise<void> {
    while (true) {
      const flights: Promise<unknown>[] = [
        ...[...this.uploadFlights.values()].map(({ flight }) => flight),
        ...[...this.receiptFlights.values()].map(({ flight }) => flight),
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
      if (this.pendingDeletionRecoveryFlight) flights.push(this.pendingDeletionRecoveryFlight);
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

  private hasPendingLogoutFlights(): boolean {
    return this.uploadFlights.size > 0
      || this.receiptFlights.size > 0
      || this.workSelectionFlights.size > 0
      || this.workQueueFlights.size > 0
      || this.workCorrectionFlights.size > 0
      || this.syncRecoveryFlights.size > 0
      || this.evidenceCaptureFlights.size > 0
      || this.vaultOperationFlights.size > 0
      || this.authorityFlights.size > 0
      || this.credentialPublicationCoordinator.pendingFlights().length > 0
      || this.syncProgressFlight !== null
      || this.onlineFlight !== null
      || this.biometricSettingsFlight !== null
      || this.unlockFlight?.promise !== undefined
      || this.pendingDeletionRecoveryFlight !== null
      || this.facilitySwitchFlight?.flight !== undefined;
  }

  private async publishLateSessionRevocationRecovery(
    signInAttempt: number,
    serverRevoke: () => Promise<void>,
  ): Promise<void> {
    // A late response belongs to the sign-in that requested logout. Do not let
    // it fence a newer authenticated attempt if the caller has already moved
    // on to another identity. beginLogoutFence increments signInAttempt once,
    // so the fenced predecessor is still allowed to finish its compensation.
    if (this.signInAttempt !== signInAttempt
      && this.signInAttempt !== signInAttempt + 1) return;
    const activeLogout = this.logoutFlight;
    if (activeLogout) await activeLogout.catch(() => undefined);
    const activeRecovery = this.logoutRecoveryFlight;
    if (activeRecovery) await activeRecovery.catch(() => undefined);
    if (this.signInAttempt !== signInAttempt
      && this.signInAttempt !== signInAttempt + 1) return;
    if (!this.logoutFenced && this.snapshot.phase !== 'SIGNED_OUT') return;
    // A newer logout recovery already owns the server step. A late response
    // from an older sign-in must never replace that exact retry ownership.
    if (this.sparseLogoutSteps.has('SERVER')) return;

    const serverStatus = this.sparseServerStatus ?? 'REJECTED';
    if (!this.logoutFenced) this.beginLogoutFence();
    const retryWithDurableIntent = async (): Promise<void> => {
      if (!await this.ensureLogoutIntentFenceReadback()) {
        this.pendingDurableLogoutContinuation = retryWithDurableIntent;
        this.publishLogoutDurableFenceRecovery();
        return;
      }
      if (this.sparseLogoutSteps.has('SERVER')) return;
      this.sparseServerStatus = serverStatus;
      this.sparseLogoutSteps.set('SERVER', serverRevoke);
      this.pendingDurableLogoutContinuation = null;
      await this.publishLogoutRecovery({
        ...INITIAL_SNAPSHOT,
        phase: 'SERVER_REVOKE_UNCONFIRMED',
        online: this.snapshot.online,
        writeAuthority: 'FROZEN',
        logout: logoutPresentation(
          'SERVER_UNCONFIRMED',
          ['SERVER'],
          null,
          this.sparseServerStatus,
        ),
        errorCode: 'MOBILE_SERVER_REVOKE_UNCONFIRMED',
      });
    };
    this.pendingDurableLogoutContinuation = retryWithDurableIntent;
    await retryWithDurableIntent();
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

  exitPrivacyStatus(): Promise<void> {
    // A stale privacy-screen callback must not log out a replacement account.
    if (this.snapshot.phase !== 'PRIVACY_STATUS_ONLY') {
      return this.logoutFlight ?? this.logoutRecoveryFlight ?? Promise.resolve();
    }
    const status = this.snapshot.privacyStatus;
    const ephemeralOnly = status?.receiptSource === 'EPHEMERAL'
      && ['READY', 'LOADING', 'RETRYABLE_ERROR'].includes(status.requestState)
      && this.snapshot.writeAuthority === 'FROZEN'
      && !this.session && !this.api && !this.vault && !this.bootstrap && !this.signer
      && !this.authorization && !this.syncEngine && !this.pendingSessionLogin
      && !this.privacyStatusDurableBinding && !this.pendingVaultLock && !this.pendingQueryScopeCleanup
      && !this.logoutFenced && !this.logoutFlight && !this.logoutRecoveryFlight && !this.logoutRecoveryHandle
      && !this.logoutFencedAuthority && !this.pendingDurableLogoutContinuation && !this.pendingLogoutClosure
      && !this.logoutClosureMarker && !this.logoutClosureMarkerRequired && !this.logoutIntentAttempt
      && !this.logoutIntentReadAttempt && !this.logoutIntentClearAttempt && !this.logoutPendingAuthorityMutation
      && !this.logoutPendingAuthorityMutationConflict && !this.logoutOperation && !this.logoutPendingAuthorityFenceToken
      && this.sparseLogoutSteps.size === 0 && !this.pendingDeletionRecoveryFlight
      && !this.deletionClosureMarker && !this.deletionClosureRecoveryBlocked
      && !this.terminalSecurityTransitionInProgress && !this.authoritativeTransitionOwner;
    if (!ephemeralOnly) return this.logout();
    // Like expiry, exiting an ephemeral status cancels only this runtime's
    // volatile privacy capability. It neither owns nor mutates normal refresh
    // credentials, native logout intents, vault files or durable deletion state.
    const online = this.snapshot.online;
    this.fenceWriteRuntime(false);
    this.publish({ ...INITIAL_SNAPSHOT, phase: 'SIGNED_OUT', online, writeAuthority: 'FROZEN' });
    return Promise.resolve();
  }

  logout(): Promise<void> {
    if (this.logoutFlight) return this.logoutFlight;
    if (this.logoutRecoveryFlight) return this.logoutRecoveryFlight;
    if (this.logoutFenced) {
      if (this.snapshot.phase === 'LOGOUT_RECOVERY_REQUIRED'
        || this.snapshot.phase === 'SERVER_REVOKE_UNCONFIRMED') {
        return this.retryLogoutRecovery();
      }
      // A reentrant listener may observe any intermediate projection while
      // the poison/closure is active. Coalesce all such public calls instead
      // of allowing a second begin/closure to overwrite the exact ticket.
      return Promise.resolve();
    }
    // Capture before the synchronous process/peer fence. A peer callback can
    // call MemoryAccessSession.requireSignIn(), so MobileApiClient.logout()
    // would otherwise observe SIGN_IN_REQUIRED before dispatching /logout.
    const sessionAtLogout = this.session;
    const accessTokenAtIntent = sessionAtLogout
      && typeof sessionAtLogout.currentAccessToken === 'function'
      ? sessionAtLogout.currentAccessToken()
      : null;
    this.logoutClosureDescriptor = null;
    this.prepareLogoutClosureDescriptor();
    this.beginLogoutFence();
    const flight = this.executeLogout(undefined, accessTokenAtIntent).finally(() => {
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
    if (this.logoutFenced) {
      if (this.snapshot.phase === 'LOGOUT_RECOVERY_REQUIRED'
        || this.snapshot.phase === 'SERVER_REVOKE_UNCONFIRMED') {
        return this.retryLogoutRecovery();
      }
      return Promise.resolve();
    }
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
    this.logoutClosureDescriptor = null;
    this.prepareLogoutClosureDescriptor();
    this.beginLogoutFence();
    const flight = this.executeLogout(revokeCurrent).finally(() => {
      if (this.logoutFlight === flight) this.logoutFlight = null;
    });
    this.logoutFlight = flight;
    return flight;
  }

  private async executeLogout(
    serverRevocation?: MobileServerRevocationTask,
    accessTokenAtIntent?: string | null,
  ): Promise<void> {
    let cleanupClaim = this.beginLogoutCleanupClaim();
    try {
      await this.executeLogoutOwned(serverRevocation, () => {
        cleanupClaim ??= this.beginLogoutCleanupClaim();
        return cleanupClaim !== null;
      }, accessTokenAtIntent);
    } finally {
      this.endLogoutCleanupClaim(cleanupClaim);
    }
  }

  private async executeLogoutOwned(
    serverRevocation?: MobileServerRevocationTask,
    ensureCleanupClaim?: () => boolean,
    capturedAccessTokenAtIntent?: string | null,
  ): Promise<void> {
    // Reserve the native durable intent in this entrypoint's synchronous
    // call stack, before waiting for a foreign process writer or any other
    // logout barrier. When this is a vault-backed logout, the native receipt
    // also carries the scope-bound descriptor created by beginLogoutFence;
    // that receipt is the recovery witness if SecureStore marker commit is
    // interrupted by process death.
    const intentAttempt = this.ensureLogoutIntentFence(this.logoutClosureDescriptor);
    const fencedAuthority = this.logoutFencedAuthority;
    const apiAtIntent = this.api ?? fencedAuthority?.api ?? null;
    const sessionAtIntent = this.session ?? fencedAuthority?.session ?? null;
    // Public logout captures this synchronously before beginLogoutFence can
    // fence the runtime's own registered peer and clear its session token.
    // Internal callers without a pre-captured token retain the old exact
    // session-bound read at this boundary; never read a replacement token
    // after the mutation fence has run.
    const accessTokenAtIntent = capturedAccessTokenAtIntent !== undefined
      ? capturedAccessTokenAtIntent
      : fencedAuthority
        ? fencedAuthority.accessToken
        : sessionAtIntent?.currentAccessToken() ?? null;
    const pendingSessionLoginAtIntent = this.pendingSessionLogin;
    const vaultAtIntent = this.vault ?? fencedAuthority?.vault ?? null;
    const bootstrapAtIntent = this.bootstrap ?? fencedAuthority?.bootstrap ?? null;
    const signerAtIntent = this.signer ?? fencedAuthority?.signer ?? null;
    const queryScopeCleanerAtIntent = fencedAuthority?.queryScopeCleaner ?? this.queryScopeCleaner;
    if (!await this.ensureLogoutPendingAuthorityMutation()) {
      this.pendingDurableLogoutContinuation = () => this.executeLogout(serverRevocation);
      this.publish({
        ...INITIAL_SNAPSHOT,
        phase: 'LOGOUT_RECOVERY_REQUIRED',
        online: this.snapshot.online,
        writeAuthority: 'FROZEN',
        logout: logoutPresentation('LOCAL_RECOVERY_REQUIRED', ['SESSION_SECRET'], null),
        errorCode: 'MOBILE_LOGOUT_MUTATION_OWNER_CONFLICT',
      });
      return;
    }
    if (ensureCleanupClaim && !ensureCleanupClaim()) {
      this.publishLogoutDurableFenceRecovery();
      return;
    }
    pendingSessionLoginAtIntent?.requestRevoke();
    const authGatewayAtIntent = this.dependencies.authGateway;
    const authGatewayLogoutAtIntent = typeof authGatewayAtIntent?.logout === 'function'
      ? authGatewayAtIntent.logout.bind(authGatewayAtIntent)
      : null;
    const serverLogoutTaskAtIntent = serverRevocation
      ?? (pendingSessionLoginAtIntent?.isSettled() ? pendingSessionLoginAtIntent.revoke : null)
      // An unsettled login owns a separate late-SESSION compensation path.
      // Keep the initial logout server task empty so it cannot be mistaken for
      // a confirmed revoke before that login outcome is known.
      ?? (!pendingSessionLoginAtIntent
        ? authGatewayLogoutAtIntent
          ? async (signal?: AbortSignal) => {
            if (!accessTokenAtIntent) {
              throw new MobileApiError(401, 'SIGN_IN_REQUIRED', 'Sign in is required', null);
            }
            try {
              return await authGatewayLogoutAtIntent(accessTokenAtIntent, signal);
            } catch (error) {
              // The exact-session endpoint is idempotent. A lost response can
              // race a retry that observes the device already revoked; only
              // those bounded terminal proofs are treated as success.
              if (error instanceof MobileApiError
                && ((error.status === 404 && error.code === 'MOBILE_DEVICE_NOT_FOUND')
                  || (error.status === 401 && error.code === 'MOBILE_DEVICE_REVOKED'))) {
                return Object.freeze({ revoked: true as const });
              }
              throw error;
            }
          }
          : apiAtIntent ? (signal?: AbortSignal) => apiAtIntent.logout(signal) : null
        : null);
    if (!await intentAttempt) {
      this.pendingDurableLogoutContinuation = () => this.executeLogout(
        serverLogoutTaskAtIntent ?? undefined,
        accessTokenAtIntent,
      );
      this.publishLogoutDurableFenceRecovery();
      return;
    }
    if (vaultAtIntent) {
      try {
        if (!await this.shouldArmLogoutClosureMarker(vaultAtIntent)) {
          this.logoutClosureMarker = null;
          this.logoutClosureMarkerRequired = false;
        } else {
          await this.armLogoutClosureMarker(
            vaultAtIntent,
            this.logoutIntentReceipt?.nonce ?? null,
            this.logoutClosureDescriptor?.closureId,
          );
        }
      } catch {
        this.pendingDurableLogoutContinuation = () => this.executeLogout(
          serverRevocation,
          accessTokenAtIntent,
        );
        this.publishLogoutDurableFenceRecovery();
        return;
      }
    } else {
      this.logoutClosureMarker = null;
      this.logoutClosureMarkerRequired = false;
    }
    // Start the caller-owned server operation as soon as the native intent is
    // confirmed and the SecureStore descriptor has an exact readback. The
    // server response is safe to retry and does not reopen local authority.
    const serverLogoutTask = serverLogoutTaskAtIntent;
    let serverLogoutFlight: Promise<unknown> | null = null;
    if (serverLogoutTask) {
      try { serverLogoutFlight = Promise.resolve(serverLogoutTask()); } catch (error) {
        serverLogoutFlight = Promise.reject(error);
      }
    }
    // A rejected immediate revocation remains observable by the coordinator,
    // while this handler prevents an unhandled rejection during quiescence.
    void serverLogoutFlight?.catch(() => undefined);

    if (this.logoutClosureMarkerRequired) {
      try {
        if (!this.logoutIntentReceipt) throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_RECEIPT_MISSING');
        await this.bindLogoutClosureMarker(this.logoutIntentReceipt);
      } catch {
        this.pendingDurableLogoutContinuation = () => this.executeLogout(
          serverRevocation,
          accessTokenAtIntent,
        );
        this.publishLogoutDurableFenceRecovery();
        return;
      }
    } else {
      this.logoutClosureMarker = null;
      this.logoutClosureMarkerRequired = false;
    }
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
          ...(serverLogoutTaskAtIntent ? ['SERVER' as const] : []),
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
      freezePendingOperations: async (isGenerationCurrent) => {
        await freezePendingOperationsForLogout({
          database: input.vault.database,
          companyId: scope.companyId,
          principalId: scope.principalId,
          isGenerationCurrent,
        });
        await this.confirmLogoutDatabasePreservation(input.vault, 'PENDING_QUEUE');
      },
      lockVault: async (fence) => {
        await this.closeVaultSession(input.vault);
        if (this.pendingVaultLock === input.vault) this.pendingVaultLock = null;
        await this.markLogoutClosureStageCompleted(LOGOUT_CLOSURE_STAGE_VAULT);
        fence.commitIfCurrent(() => undefined);
      },
      clearQueryScope: async (fence) => {
        await input.queryScopeCleaner();
        fence.commitIfCurrent(() => undefined);
      },
      evidenceLifecycle: {
        prepareForCredentialPurge: async (_reason, isGenerationCurrent) => {
          const evidence = await prepareEvidenceCredentialPurge({
            database: input.vault.database,
            keys: this.evidenceKeys,
            scope,
            reason: 'LOGOUT',
            isGenerationCurrent,
          });
          await this.confirmLogoutDatabasePreservation(input.vault, 'EVIDENCE');
          return evidence;
        },
      },
    });
    const result = await coordinator.logout();
    if (result.steps.pendingQueue.status === 'COMPLETED') {
      await this.markLogoutClosureStageCompleted(LOGOUT_CLOSURE_STAGE_PENDING_QUEUE);
    }
    if (result.steps.evidence.status === 'COMPLETED') {
      await this.markLogoutClosureStageCompleted(LOGOUT_CLOSURE_STAGE_EVIDENCE);
    }
    await this.applyLogoutResult(result);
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
    forceVaultClose?: boolean;
  }): Promise<void> {
    const closureStagePending = (stage: number): boolean => {
      const marker = this.logoutClosureMarker;
      return marker === null || (marker.completedStages & stage) !== stage;
    };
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
        if (closureStagePending(LOGOUT_CLOSURE_STAGE_PENDING_QUEUE)) {
          this.sparseLogoutSteps.set('PENDING_QUEUE', async () => {
            assertScopeCoherent();
            await freezePendingOperationsForLogout({
              database: input.vault!.database,
              companyId: scope.companyId,
              principalId: scope.principalId,
              isGenerationCurrent: () => this.logoutFenced,
            });
            await this.confirmLogoutDatabasePreservation(input.vault!, 'PENDING_QUEUE');
            await this.markLogoutClosureStageCompleted(LOGOUT_CLOSURE_STAGE_PENDING_QUEUE);
          });
        }
        if (closureStagePending(LOGOUT_CLOSURE_STAGE_EVIDENCE)) {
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
            await this.confirmLogoutDatabasePreservation(input.vault!, 'EVIDENCE');
            await this.markLogoutClosureStageCompleted(LOGOUT_CLOSURE_STAGE_EVIDENCE);
          });
        }
      }
      this.sparseLogoutSteps.set('SESSION_SECRET', () => {
        if (input.session && typeof input.session.logout === 'function') {
          return input.session.logout();
        }
        return this.removeRefreshCredentialThroughFence(
          this.logoutCredentialFence ?? this.credentialPublicationCoordinator.fence(),
        ).then(() => undefined);
      });
      if (input.signer) this.sparseLogoutSteps.set('SIGNING_KEY', async () => input.signer!.destroy());
      this.sparseLogoutSteps.set('QUERY_SCOPE', () => Promise.resolve(input.queryScopeCleaner()));
      if (input.vault && (input.forceVaultClose || closureStagePending(LOGOUT_CLOSURE_STAGE_VAULT))) {
        this.sparseLogoutSteps.set('VAULT', async () => {
          await this.closeVaultSession(input.vault!);
          if (this.pendingVaultLock === input.vault) this.pendingVaultLock = null;
          await this.markLogoutClosureStageCompleted(LOGOUT_CLOSURE_STAGE_VAULT);
        });
      }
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
    // A coordinator retry can return a completed receipt without re-entering
    // completeScopedLogout (for example, after a process-local recovery
    // handle was retained).  Its step receipts are already backed by the
    // coordinator's guarded tasks; advance the restart marker before any
    // terminal decision so the same proof is retained across this hand-off.
    try {
      if (result.steps.pendingQueue.status === 'COMPLETED') {
        await this.markLogoutClosureStageCompleted(LOGOUT_CLOSURE_STAGE_PENDING_QUEUE);
      }
      if (result.steps.evidence.status === 'COMPLETED') {
        await this.markLogoutClosureStageCompleted(LOGOUT_CLOSURE_STAGE_EVIDENCE);
      }
      if (result.steps.vault.status === 'COMPLETED') {
        await this.markLogoutClosureStageCompleted(LOGOUT_CLOSURE_STAGE_VAULT);
      }
    } catch {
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
    if (!this.isLogoutPendingAuthorityMutationCurrent()
      && !await this.ensureLogoutPendingAuthorityMutation()) {
      this.pendingDurableLogoutContinuation = () => this.finishLocalLogout();
      this.publish({
        ...INITIAL_SNAPSHOT,
        phase: 'LOGOUT_RECOVERY_REQUIRED',
        online: this.snapshot.online,
        writeAuthority: 'FROZEN',
        logout: logoutPresentation('LOCAL_RECOVERY_REQUIRED', ['SESSION_SECRET'], null),
        errorCode: 'MOBILE_LOGOUT_MUTATION_OWNER_CONFLICT',
      });
      return;
    }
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
    let deletionClosureClearPending = false;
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
    if (this.logoutClosureMarkerRequired) {
      try {
        const marker = this.logoutClosureMarker;
        if (!marker || marker.completedStages !== LOGOUT_CLOSURE_REQUIRED_STAGES) {
          throw new Error('MOBILE_LOGOUT_CLOSURE_MARKER_INCOMPLETE');
        }
        // Each preservation bit is written only after the corresponding
        // transaction has an exact principal-scoped readback.  The vault is
        // already closed by this point, so reopening its native handle here
        // would create a new lifecycle race rather than strengthen the proof.
        await this.confirmLogoutClosureMarker();
      } catch {
        this.pendingDurableLogoutContinuation = () => this.finishLocalLogout();
        this.publishLogoutDurableFenceRecovery();
        return;
      }
    }
    try {
      await this.clearPendingAuthoritativeAuthorityMarkerForLogout();
    } catch {
      this.pendingDurableLogoutContinuation = () => this.finishLocalLogout();
      this.publishLogoutDurableFenceRecovery();
      return;
    }
    if (deletionClosureMarker) {
      try {
        await this.deletionReceiptStore.clearLocalClosure(deletionClosureMarker);
      } catch {
        // Keep the closure pointer as the retry-owned deletion barrier, but
        // still finish the exact native intent clear for this logout pass.
        // The process fence remains held until the pointer is confirmed on a
        // later retry, so no new authority can enter the half-closed graph.
        deletionClosureClearPending = true;
      }
    }
    if (this.logoutClosureMarkerRequired) {
      try {
        await this.clearLogoutClosureMarker();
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
    if (deletionClosureClearPending) {
      this.pendingDurableLogoutContinuation = () => this.finishLocalLogout();
      this.publishLogoutDurableFenceRecovery();
      return;
    }
    try {
      const operation = this.currentLogoutOperation();
      const logoutFenceToken = this.logoutPendingAuthorityFenceToken;
      const mutationWriter = operation?.mutationWriter;
      const operationToken = operation?.operationToken;
      // Native clear is the final awaited durable barrier. Release the
      // cleanup claim before the synchronous ticket/fence retirement below;
      // no listener or await can interleave that exact hand-off.
      if (operation?.cleanupClaim?.runtimeOwner === this.pendingAuthoritativeAuthorityProcessOwner) {
        operation.cleanupClaim = null;
      }
      this.endLogoutPendingAuthorityMutation();
      if (!logoutFenceToken || !mutationWriter || !operationToken
        || !releasePendingAuthoritativeAuthorityLogoutFence(
        this.credentialStoreProcessScope,
        mutationWriter,
        logoutFenceToken,
        operationToken,
      )) {
        throw new Error('MOBILE_LOGOUT_MUTATION_OWNER_CONFLICT');
      }
      this.logoutPendingAuthorityFenceToken = null;
      this.logoutProcessFenceGeneration = null;
      this.logoutOperation = null;
    } catch {
      this.pendingDurableLogoutContinuation = () => this.finishLocalLogout();
      this.publish({
        ...INITIAL_SNAPSHOT,
        phase: 'LOGOUT_RECOVERY_REQUIRED',
        online: this.snapshot.online,
        writeAuthority: 'FROZEN',
        logout: logoutPresentation('LOCAL_RECOVERY_REQUIRED', ['SESSION_SECRET'], null),
        errorCode: 'MOBILE_LOGOUT_MUTATION_OWNER_CONFLICT',
      });
      return;
    }
    this.logoutRecoveryHandle = null;
    this.pendingDurableLogoutContinuation = null;
    this.pendingLogoutClosure = null;
    this.sparseLogoutSteps.clear();
    this.sparsePreservationRequired = false;
    this.sparsePendingPreserved = null;
    this.sparseServerStatus = null;
    this.logoutIntentAttempt = null;
    this.logoutIntentFailureGeneration = null;
    this.logoutPendingAuthorityMarker = undefined;
    this.logoutPendingAuthorityMarkerRemovalAttempted = false;
    this.logoutCapturedPendingAuthorityProcessOwner = null;
    this.logoutCapturedPendingAuthorityProcessOwnerFenced = false;
    this.logoutFenced = false;
    this.terminalSecurityTransitionInProgress = false;
    this.logoutIntentClearedState = null;
    this.logoutClosureDescriptor = null;
    this.logoutFencedAuthority = null;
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
    // An explicit retry after a public logout is a new native reservation
    // attempt.  Keep failed begin latched through cold-start/recovery
    // re-entry, but let the user-visible retry deliberately start one new
    // flight while retaining the same process poison and writer ticket.
    if (this.snapshot.phase === 'SIGNING_OUT'
      && this.snapshot.logout?.state === 'LOCAL_RECOVERY_REQUIRED'
      && this.logoutIntentFailureGeneration === this.logoutProcessFenceGeneration) {
      this.logoutIntentFailureGeneration = null;
    }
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
    if (!await this.settlePendingDeletionRecoveryFlight() || !isCurrent()) {
      this.publishLogoutDurableFenceRecovery();
      return false;
    }
    try {
      await this.retryPendingVaultClosure();
    } catch {
      this.publishLogoutDurableFenceRecovery();
      return false;
    }
    if (!isCurrent()) {
      this.publishLogoutDurableFenceRecovery();
      return false;
    }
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
    const openFlight = Promise.resolve().then(() => this.dependencies.openVault({
      slot: armed.marker.vaultSlot,
      expectedScope: {
        companyId: armed.marker.companyId,
        principalId: armed.marker.principalId,
      },
      secretStore: this.secrets,
      vaultOpeningAuthority: this.vaultOpeningAuthority,
    }));
    const vaultOutcome = await this.boundedLogoutOperation(openFlight);
    if (!vaultOutcome.settled) {
      this.trackPendingDeletionRecoveryFlight(openFlight);
      this.publishLogoutDurableFenceRecovery();
      return false;
    }
    if (!isCurrent()) {
      await this.retainDeletionRecoveryVault(vaultOutcome.value);
      return false;
    }
    if (vaultOutcome.value.scope.companyId !== armed.marker.companyId
      || vaultOutcome.value.scope.principalId !== armed.marker.principalId) {
      await this.retainDeletionRecoveryVault(vaultOutcome.value);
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
    let cleanupClaim = this.beginLogoutCleanupClaim();
    try {
      await this.executeLogoutRecoveryOwned(() => {
        cleanupClaim ??= this.beginLogoutCleanupClaim();
        return cleanupClaim !== null;
      });
    } finally {
      this.endLogoutCleanupClaim(cleanupClaim);
    }
  }

  private async executeLogoutRecoveryOwned(ensureCleanupClaim?: () => boolean): Promise<void> {
    const durableFenceRetry = this.snapshot.phase === 'SIGNING_OUT'
      && this.snapshot.logout?.state === 'LOCAL_RECOVERY_REQUIRED';
    if (!durableFenceRetry && this.snapshot.phase !== 'LOGOUT_RECOVERY_REQUIRED'
      && this.snapshot.phase !== 'SERVER_REVOKE_UNCONFIRMED') return;
    // Recovery is itself a public logout attempt.  Most paths start (or
    // reuse) the process-native durable intent before any recovery await so a
    // foreign writer cannot settle into a late publication window.  A
    // marker-only cold-start recovery is the one legacy exception: startup
    // deliberately deferred native begin, and the continuation must first
    // re-read native null and reset the marker under the already-held process
    // ticket before creating a descriptor-bound receipt.
    const markerOnlyClosureRecovery = this.logoutClosureMarkerRequired
      && this.logoutClosureMarker !== null
      && this.logoutIntentReceipt === null;
    const intentAttempt = markerOnlyClosureRecovery
      ? Promise.resolve(true)
      : this.ensureLogoutIntentFence();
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
    if (!await intentAttempt) {
      this.publishLogoutDurableFenceRecovery();
      return;
    }
    // A cold-start recovery may have been entered while a foreign pending
    // authority writer still held the process slot. Retry the exact local
    // poison token now that the native intent is committed; no recovery step
    // may clear markers without this special writer.
    if (!await this.ensureLogoutPendingAuthorityMutation()) {
      this.publish({
        ...INITIAL_SNAPSHOT,
        phase: 'LOGOUT_RECOVERY_REQUIRED',
        online: this.snapshot.online,
        writeAuthority: 'FROZEN',
        logout: logoutPresentation('LOCAL_RECOVERY_REQUIRED', ['SESSION_SECRET'], null),
        errorCode: 'MOBILE_LOGOUT_MUTATION_OWNER_CONFLICT',
      });
      return;
    }
    if (ensureCleanupClaim && !ensureCleanupClaim()) {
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
    const lifecycleGeneration = this.startupLifecycleGeneration;
    const loginDeviceId = this.loginDeviceId;
    const isCurrent = () => this.runtimeGeneration === generation
      && this.startupLifecycleGeneration === lifecycleGeneration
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
    let acceptedReceipt: DurableDeletionReceipt | null = null;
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
      acceptedReceipt = receipt;
      if (!isCurrent()) {
        // A response may arrive after backgrounding or an independent
        // authority fence. The server-side receipt is already durable, so
        // every stale outcome must fail closed and retain this exact vault;
        // never leave a READY runtime with an accepted deletion pending.
        await this.fenceAcceptedDeletionReceipt(receipt, vault);
        throw new Error('MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE');
      }
      this.stageDeletionRecoveryVault(vault);
      const closureGeneration = this.fenceWriteRuntime(false);
      const closureIsCurrent = () => closureGeneration === this.runtimeGeneration
        && this.startupLifecycleGeneration === lifecycleGeneration
        && this.foreground
        && this.api === api
        && this.session === session
        && this.bootstrap === bootstrap
        && this.vault === null
        && this.pendingVaultLock === vault;
      const trackedArm = this.trackDeletionClosureArm(receipt, vault);
      const armOutcome = await this.boundedLogoutOperation(trackedArm.observed);
      if (!armOutcome.settled) {
        // Treat a settled rejection like a timeout: retain the exact accepted
        // receipt/vault close ownership before exposing local recovery.
        trackedArm.markStale();
        this.publishDeletionReceiptRecovery(receipt);
        throw new Error('MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE');
      }
      if (!closureIsCurrent()) {
        trackedArm.markStale();
        await this.retainDeletionRecoveryVault(vault);
        if (!this.logoutFenced) this.publishDeletionReceiptRecovery(receipt);
        throw new Error('MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE');
      }
      if (this.pendingDeletionRecoveryFlight === trackedArm.flight) {
        this.pendingDeletionRecoveryFlight = null;
      }
      if (this.pendingVaultLock === vault) this.pendingVaultLock = null;
      const marker = armOutcome.value;
      this.vault = vault;
      this.logoutClosureDescriptor = null;
      this.prepareLogoutClosureDescriptor();
      this.beginLogoutFence(marker);
      await this.executeLogout(async () => Object.freeze({ deletionAccepted: true }));
      return result;
    } catch (error) {
      currentPassword = '';
      reason = '';
      if (error instanceof MobileApiError
        && error.status === 401 && error.code === 'MOBILE_CURRENT_PASSWORD_INVALID') {
        await this.deletionReceiptStore.clearIntent(intent).catch(() => undefined);
      } else if (!this.logoutFenced && this.vault === null && this.pendingVaultLock === vault) {
        // Once the receipt is accepted, all subsequent failures are local
        // closure recovery. Keep the exact vault owned and expose a retryable
        // privacy state; never let the generic intent-recovery path erase the
        // durable receipt.
        await this.retainDeletionRecoveryVault(vault);
        const durable = await this.deletionReceiptStore.loadForScope(scope).catch(() => null);
        if (durable?.state === 'READY' && durable.authority.kind === 'RECEIPT') {
          this.publishDeletionReceiptRecovery(durable.authority, 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE');
        } else if (acceptedReceipt) {
          this.publishDeletionReceiptRecovery(acceptedReceipt, 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE');
        }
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
  evidenceDiagnostic?: EvidenceDiagnosticSink;
  syncProgressDiagnostic?: SyncProgressSink;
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
  const credentialStoreProcessScope = input.secretStore ?? expoSecureSecretStore;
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
    credentialStoreProcessScope,
    logoutIntentFence: nativeLogoutIntentFence,
    ...(privacyStatusApi ? { privacyStatusGateway: privacyStatusApi } : {}),
    openVault: (vaultInput) => input.openVault({
      ...vaultInput,
      secretStore: biometricVault,
      vaultOpeningAuthority,
    }),
    biometricVault,
    vaultOpeningAuthority,
    createApi: (session, diagnostic) => new MobileApiClient(input.apiOrigin!, session, input.fetcher, undefined, undefined, diagnostic),
    createAttachmentTransport: (api) => new HttpAttachmentTransport(api, input.fetcher),
    sweepEvidencePlaintext: sweepOwnedEvidenceTransients,
    secretStore: biometricVault,
    ...(input.evidenceKeys ? { evidenceKeys: input.evidenceKeys } : {}),
    ...(input.captureCameraFixture ? { captureCameraFixture: input.captureCameraFixture } : {}),
    ...(input.evidenceDiagnostic ? { evidenceDiagnostic: input.evidenceDiagnostic } : {}),
    ...(input.syncProgressDiagnostic ? { syncProgressDiagnostic: input.syncProgressDiagnostic } : {}),
    ...(input.pickOwnedPdfDocument ? { pickOwnedPdfDocument: input.pickOwnedPdfDocument } : {}),
    platform: input.platform,
    deviceName: input.deviceName,
    ...(input.osVersion ? { osVersion: input.osVersion } : {}),
    ...(input.appVersion ? { appVersion: input.appVersion } : {}),
  });
}
