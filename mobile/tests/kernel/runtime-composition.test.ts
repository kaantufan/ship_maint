import { MobileApiClient, MobileApiError, MobileTransportError } from '@/api/client';
import { DatabaseSync } from 'node:sqlite';
import type { CameraCapturedPicture } from 'expo-camera';
import type {
  MobileBootstrapV2Response,
  MobileInboxItem,
  MobileMeV2Response,
  MobileSyncRecoveryCommand,
} from '@neryth/shared/mobile';
import { MOBILE_CURRENT_PROTOCOL_VERSION } from '@neryth/shared/mobile';
import { VaultError } from '@/db/errors';
import type { SqlDatabase } from '@/db/types';
import { migrateVault } from '@/db/migrations';
import { createVaultOpeningAuthority, openOpaquePrincipalVault, type PrincipalVaultSession } from '@/db/vault';
import * as evidenceRuntime from '@/evidence';
import * as recoveryJournal from '@/sync/recoveryJournal';
import {
  loadCachedAssignedWork,
  persistWorkDraft,
  restoreWorkDraft,
  startDraft,
  type CachedAssignedWork,
  type WorkExecutionDraft,
} from '@/features/work-execution';
import {
  createProductionMobileRuntime,
  ProductionMobileRuntime,
  type MobileRuntimeDependencies,
} from '@/runtime/composition';
import { persistBootstrapCache } from '@/runtime/bootstrapCache';
import { ACTIVE_REFRESH_TOKEN_KEY, loadActiveVaultSlot } from '@/runtime/sessionLocator';
import { ActiveRefreshCredentialCoordinator, MemoryAccessSession } from '@/auth/session';
import {
  MobileLogoutCoordinator,
  type MobileLogoutErrorCode,
  type MobileLogoutRecoveryHandle,
  type MobileLogoutResult,
  type MobileLogoutRetryStep,
} from '@/auth/logoutCoordinator';
import { MobilePublicAuthGateway } from '@/runtime/authGateway';
import { BiometricVaultController } from '@/security/biometricVault';
import {
  DeviceSigningKey,
  computeUtf8Sha256,
  signingAdoptionJournalSecretName,
  signingEnrollmentSecretName,
} from '@/security/deviceSigning';
import { scopedSecretName, type SecureSecretStore } from '@/security/secureStore';
import { DeletionReceiptStore, deletionReceiptStoreKeys } from '@/privacy/deletionReceiptStore';
import { TrustedClock } from '@/sync/trustedClock';
import type { TerminalWorkReceipt } from '@/sync/terminalWorkReceipt';

jest.mock('@/evidence', () => {
  const actual = jest.requireActual('@/evidence');
  return {
    ...actual,
    captureOwnedSignaturePng: jest.fn(actual.captureOwnedSignaturePng),
    pickOwnedPdfDocument: jest.fn(actual.pickOwnedPdfDocument),
    protectCapturedEvidence: jest.fn(actual.protectCapturedEvidence),
    protectOwnedEvidence: jest.fn(actual.protectOwnedEvidence),
    discardOwnedReadyEvidence: jest.fn(actual.discardOwnedReadyEvidence),
    readProtectedEvidence: jest.fn(),
    uploadSanitizedEvidence: jest.fn(),
  };
});

describe('production biometric settings authority', () => {
  const prompt = {
    promptMessage: 'Localized unlock',
    promptDescription: 'Localized description',
    promptSubtitle: 'Neryth CMMS',
    cancelLabel: 'Localized cancel',
  };

  function biometricRuntime(passwordAgeMs = 0) {
    const biometricVault = {
      bindPrincipal: jest.fn(async () => undefined),
      migrateLegacyAliases: jest.fn(async () => undefined),
      enable: jest.fn(async () => undefined),
      disable: jest.fn(async () => undefined),
      clearPasswordFallback: jest.fn(),
      clearBinding: jest.fn(),
      currentState: jest.fn(async () => 'OFF' as const),
      get: jest.fn(), set: jest.fn(), remove: jest.fn(),
    };
    let wallNow = Date.parse('2026-08-26T12:00:00.000Z');
    let monotonicNow = 1_000_000;
    const runtime = new ProductionMobileRuntime({
      ...dependencies({}).dependencies,
      biometricVault: biometricVault as never,
      secretStore: biometricVault as never,
      wallNow: () => wallNow,
      monotonicNow: () => monotonicNow,
    });
    const vault = {
      database: new RuntimeEvidenceDatabase(),
      databaseName: 'neryth-test.db',
      vaultId: '10000000-0000-4000-8000-000000000001',
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: jest.fn(async () => undefined),
    };
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime, { biometricState: 'OFF' }),
      vault,
      bootstrap,
      session: { currentState: () => 'AUTHENTICATED' },
      passwordAuthentication: {
        companyId: ids.companyId,
        principalId: ids.principalId,
        authenticatedAt: wallNow - passwordAgeMs,
        authenticatedAtMonotonic: monotonicNow - passwordAgeMs,
      },
    });
    return {
      biometricVault,
      runtime,
      setMonotonicNow: (value: number) => { monotonicNow = value; },
      setWallNow: (value: number) => { wallNow = value; },
    };
  }

  it('enables biometrics only from READY online with a fresh password-backed scope', async () => {
    const { biometricVault, runtime } = biometricRuntime();

    expect(runtime.canConfigureBiometrics()).toBe(true);
    await runtime.enableBiometrics(prompt);

    expect(biometricVault.bindPrincipal).toHaveBeenCalledWith(expect.objectContaining({
      slot: '10000000-0000-4000-8000-000000000001',
      companyId: ids.companyId,
      principalId: ids.principalId,
      passwordFallbackAllowed: true,
      prompt,
    }));
    expect(biometricVault.migrateLegacyAliases).toHaveBeenCalledTimes(1);
    expect(biometricVault.enable).toHaveBeenCalledWith(prompt, expect.any(Function));
    expect(runtime.getSnapshot().biometricState).toBe('ENABLED');
  });

  it('rejects a stale password-backed scope before invoking biometric setup', async () => {
    const { biometricVault, runtime } = biometricRuntime(5 * 60_000 + 1);

    expect(runtime.canConfigureBiometrics()).toBe(false);
    await expect(runtime.enableBiometrics(prompt)).rejects.toThrow('BIOMETRIC_PASSWORD_REAUTH_REQUIRED');
    expect(biometricVault.enable).not.toHaveBeenCalled();
  });

  it.each([
    ['rollback', 999_999],
    ['forward jump', 1_000_000 + 5 * 60_000 + 1],
  ] as const)('expires password fallback authority after a monotonic %s', async (_boundary, clock) => {
    const { biometricVault, runtime, setMonotonicNow } = biometricRuntime();
    setMonotonicNow(clock);

    expect(runtime.canConfigureBiometrics()).toBe(false);
    await expect(runtime.enableBiometrics(prompt)).rejects.toThrow('BIOMETRIC_PASSWORD_REAUTH_REQUIRED');
    expect(biometricVault.enable).not.toHaveBeenCalled();
  });

  it('expires password fallback authority after a wall-clock rollback even when monotonic time is fresh', () => {
    const { runtime, setWallNow } = biometricRuntime();
    setWallNow(Date.parse('2026-08-26T11:59:59.999Z'));

    expect(runtime.canConfigureBiometrics()).toBe(false);
  });

  it('serializes settings mutations and compensates an ENABLED commit after lifecycle context becomes stale', async () => {
    const { biometricVault, runtime } = biometricRuntime();
    let release!: () => void;
    biometricVault.enable.mockImplementation(async () => new Promise<undefined>((resolve) => {
      release = () => resolve(undefined);
    }));
    biometricVault.currentState.mockResolvedValue('OFF');

    const enabling = runtime.enableBiometrics(prompt);
    await Promise.resolve();
    await expect(runtime.disableBiometrics()).rejects.toThrow('BIOMETRIC_SETTINGS_BUSY');
    runtime.setForeground(false);
    release();

    await expect(enabling).rejects.toThrow('BIOMETRIC_ENABLE_CONTEXT_STALE');
    expect(biometricVault.disable).toHaveBeenCalledWith(expect.any(Function));
    expect(runtime.getSnapshot().biometricState).toBe('OFF');
  });

  it('keeps biometric settings in logout quiescence until the mutation settles', async () => {
    const { biometricVault, runtime } = biometricRuntime();
    let release!: () => void;
    biometricVault.enable.mockImplementation(async () => new Promise<undefined>((resolve) => {
      release = () => resolve(undefined);
    }));
    const enabling = runtime.enableBiometrics(prompt);
    for (let attempt = 0; attempt < 20 && !release; attempt += 1) await Promise.resolve();
    expect(release).toBeDefined();

    let quiesced = false;
    const settling = (runtime as unknown as { settleLogoutFlights(): Promise<void> })
      .settleLogoutFlights().then(() => { quiesced = true; });
    await Promise.resolve();
    expect(quiesced).toBe(false);
    release();
    await enabling;
    await settling;
    expect(quiesced).toBe(true);
  });

  it('publishes only a bounded biometric settings error code for unknown native failures', async () => {
    const { biometricVault, runtime } = biometricRuntime();
    biometricVault.enable.mockRejectedValue(new Error('vendor secret diagnostic'));

    await expect(runtime.enableBiometrics(prompt)).rejects.toThrow('vendor secret diagnostic');
    expect(runtime.getSnapshot().errorCode).toBe('BIOMETRIC_SETTINGS_FAILED');
  });

  it('moves invalidated unlock to explicit password reauthentication without deleting the vault', () => {
    const { biometricVault, runtime } = biometricRuntime();
    const generationBefore = (runtime as unknown as { runtimeGeneration: number }).runtimeGeneration;
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime, { biometricState: 'INVALIDATED' }),
    });

    runtime.requestBiometricPasswordFallback();

    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      biometricState: 'INVALIDATED',
      errorCode: 'BIOMETRIC_PASSWORD_REAUTH_REQUIRED',
    });
    expect(biometricVault.remove).not.toHaveBeenCalled();
    expect((runtime as unknown as { runtimeGeneration: number }).runtimeGeneration).toBe(generationBefore + 1);
  });

  it('offers explicit online password reauthentication after a transient ENABLED unlock failure', () => {
    const { biometricVault, runtime } = biometricRuntime();
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime, { biometricState: 'ENABLED' }),
    });

    runtime.requestBiometricPasswordFallback();

    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      biometricState: 'ENABLED',
      errorCode: 'BIOMETRIC_PASSWORD_REAUTH_REQUIRED',
    });
    expect(biometricVault.remove).not.toHaveBeenCalled();
  });
});

const ids = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  authzVersion: 7,
  facilityId: '00000000-0000-4000-8000-000000000003',
  leaseId: '00000000-0000-4000-8000-000000000004',
  deviceId: '00000000-0000-4000-8000-000000000005',
};
const RUNTIME_ATTACHMENT_ID = '00000000-0000-4000-8000-000000000024';

const ACCOUNT_REVISION_R1 = 'a'.repeat(64);
const ACCOUNT_REVISION_R2 = 'b'.repeat(64);
const fullAccess = {
  state: 'ACTIVE' as const,
  mode: 'FULL' as const,
  dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
  support: { email: 'support@neryth.com', url: 'https://neryth.com/support' },
  checkoutEnabled: false as const,
};
const readOnlyAccess = {
  state: 'READ_ONLY_GRACE' as const,
  mode: 'READ_ONLY' as const,
  dates: {
    trialStartedAt: null,
    trialEndsAt: null,
    readOnlyEndsAt: '2026-09-05T00:00:00.000Z',
  },
  support: { email: 'support@neryth.com', url: 'https://neryth.com/support' },
  checkoutEnabled: false as const,
};
const blockedAccess = {
  ...fullAccess,
  state: 'SUSPENDED' as const,
  mode: 'BLOCKED' as const,
};

const me = {
  accountAccess: fullAccess,
  accountAccessRevision: ACCOUNT_REVISION_R1,
  principal: {
    protocolVersion: 2, schemaVersion: 1, companyId: ids.companyId, principalId: ids.principalId,
    email: 'tech@example.com', displayName: 'Tech', role: 'TECHNICIAN' as const,
    assignedFacilityIds: [ids.facilityId], authzVersion: 7, issuedAt: '2026-08-05T00:00:00.000Z',
  },
  facilities: [{
    id: ids.facilityId, name: 'Vessel A', manifest: {
      protocolVersion: 2, schemaVersion: 1, companyId: ids.companyId, facilityId: ids.facilityId,
      sector: 'MARITIME', capabilities: { WORK_ORDERS_READ: true }, terminology: { asset: 'Equipment' },
      authzVersion: 7, issuedAt: '2026-08-05T00:00:00.000Z',
    },
  }],
  authorizationRevision: 'fingerprint',
  protocolSupport: { current: 2, minimum: 1, supported: [1, 2] },
  killSwitches: {
    mobileAccessDisabled: false, offlineWritesDisabled: false, pushRegistrationDisabled: false,
    pushDeliveryDisabled: false, fieldOperationsDisabled: false, realtimeDisabled: false,
  },
  deliveryReadiness: { pushProviderVerified: false, integrityProviderVerified: false },
  offlineLeasePolicy: { defaultDays: 7, maximumDays: 30, requiresCurrentAuthorization: true },
};

const bootstrap = {
  ...me,
  leases: [{
    lease: {
      protocolVersion: 2, schemaVersion: 1, leaseId: ids.leaseId,
      companyId: ids.companyId, principalId: ids.principalId, facilityId: ids.facilityId, deviceId: ids.deviceId,
      authzVersion: 7, issuedAt: '2026-08-05T00:00:00.000Z', expiresAt: '2026-08-12T00:00:00.000Z',
      allowedOperationTypes: ['WORK_ORDER_START'],
    },
    leaseToken: 'signed-lease', authorizationRevision: 'fingerprint',
    accountAccess: fullAccess,
    accountAccessRevision: ACCOUNT_REVISION_R1,
  }],
};

type RuntimeTestSecretStore = {
  get(key: string, ...metadata: unknown[]): Promise<string | null>;
  set(key: string, value: string, ...metadata: unknown[]): Promise<void>;
  remove(key: string): Promise<void>;
};

type RuntimeTestLogoutIntentFence = {
  begin(): Promise<{ version: 1; nonce: string }>;
  read(): Promise<{ version: 1; nonce: string } | null>;
  clear(receipt: { version: 1; nonce: string }): Promise<void>;
};

function logoutIntentFenceFixture(): RuntimeTestLogoutIntentFence & {
  begin: jest.Mock;
  read: jest.Mock;
  clear: jest.Mock;
} {
  let pending: { version: 1; nonce: string } | null = null;
  const begin = jest.fn(async () => {
    pending ??= { version: 1 as const, nonce: '20000000-0000-4000-8000-000000000002' };
    return pending;
  });
  const read = jest.fn(async () => pending);
  const clear = jest.fn(async (receipt: { version: 1; nonce: string }) => {
    if (!pending || pending.nonce !== receipt.nonce) throw new Error('LOGOUT_INTENT_NONCE_MISMATCH');
    pending = null;
  });
  return { begin, read, clear };
}

function dependencies(input: {
  secrets?: Map<string, string>;
  refresh?: () => Promise<unknown>;
  secretStore?: RuntimeTestSecretStore;
  logoutIntentFence?: RuntimeTestLogoutIntentFence;
  privacyStatusGateway?: Pick<MobileApiClient, 'currentDeletionRequest'>;
}) {
  const secrets = input.secrets ?? new Map([[ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old']]);
  const writes: { key: string; value: string }[] = [];
  const secretStore = input.secretStore ?? {
    get: async (key: string) => secrets.get(key) ?? null,
    set: async (key: string, value: string) => { writes.push({ key, value }); secrets.set(key, value); },
    remove: async (key: string) => { secrets.delete(key); },
  };
  const refresh = input.refresh ?? (async () => ({
    accessToken: 'access-rotated', refreshToken: 'refresh-rotated', tokenType: 'Bearer', expiresInSeconds: 900,
    accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
  }));
  return {
    writes,
    dependencies: {
      authGateway: { refresh } as never,
      secretStore,
      logoutIntentFence: input.logoutIntentFence ?? logoutIntentFenceFixture(),
      privacyStatusGateway: input.privacyStatusGateway ?? {
        currentDeletionRequest: jest.fn(async () => ({ deletionRequest: null })),
      },
      openVault: jest.fn(),
      createApi: () => ({
        me: async () => me,
        bootstrap: async () => bootstrap,
        logout: async () => undefined,
      }) as never,
      platform: 'IOS' as const,
      deviceName: 'Test iPhone',
      wallNow: () => Date.parse('2026-08-05T00:00:00.000Z'),
      monotonicNow: () => 1_000,
    },
  };
}

function mobileResponse(body: unknown, status = 200): Response {
  const headers = new Headers({ 'x-neryth-mobile-contract-version': '2' });
  return {
    ok: status >= 200 && status < 300,
    status,
    headers,
    json: async () => body,
  } as unknown as Response;
}

function realSessionAuthGateway(input: {
  login?: Record<string, unknown>;
  refresh?: Record<string, unknown>;
  me?: MobileMeV2Response;
  bootstrap?: MobileBootstrapV2Response;
} = {}): MobilePublicAuthGateway {
  const login = input.login ?? {
    outcome: 'SESSION',
    accessToken: 'password-access',
    refreshToken: 'password-refresh',
    tokenType: 'Bearer',
    expiresInSeconds: 900,
    deviceId: ids.deviceId,
    deviceSessionId: '00000000-0000-4000-8000-000000000006',
    integrityVerification: 'METADATA_ONLY',
    accountAccess: fullAccess,
    accountAccessRevision: ACCOUNT_REVISION_R1,
  };
  const refresh = input.refresh ?? {
    accessToken: 'access-rotated',
    refreshToken: 'refresh-rotated',
    tokenType: 'Bearer',
    expiresInSeconds: 900,
    accountAccess: fullAccess,
    accountAccessRevision: ACCOUNT_REVISION_R1,
  };
  const gatewayMe = input.me ?? me;
  const gatewayBootstrap = input.bootstrap ?? bootstrap;
  const fetcher = jest.fn(async (inputUrl: string | URL | Request) => {
    switch (new URL(inputUrl.toString()).pathname) {
      case '/api/v1/mobile/auth/workspace':
        return mobileResponse({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' });
      case '/api/v1/mobile/auth/challenge':
        return mobileResponse({
          challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60,
          integrityVerification: 'METADATA_ONLY',
        });
      case '/api/v1/mobile/auth/login':
        return mobileResponse(login);
      case '/api/v1/mobile/auth/refresh':
        return mobileResponse(refresh);
      case '/api/v1/mobile/me':
        return mobileResponse(gatewayMe);
      case '/api/v1/mobile/bootstrap':
        return mobileResponse(gatewayBootstrap);
      case '/api/v1/mobile/auth/logout':
        return mobileResponse({ revoked: true });
      default:
        throw new Error(`unexpected auth path: ${inputUrl}`);
    }
  });
  return new MobilePublicAuthGateway('https://api.neryth.test', fetcher as unknown as typeof fetch);
}

async function settleAuthorityFlights(runtime: ProductionMobileRuntime): Promise<void> {
  const tracked = runtime as unknown as { authorityFlights: Set<Promise<void>> };
  while (tracked.authorityFlights.size > 0) {
    await Promise.allSettled([...tracked.authorityFlights]);
  }
}

async function waitForRuntimeCondition(
  condition: () => boolean,
  label: string,
  attempts = 100,
): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (condition()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`TEST_CONDITION_TIMEOUT:${label}`);
}

class RuntimeEvidenceDatabase implements SqlDatabase {
  authorizationFixture = false;
  authorizationPrincipal = me.principal;
  authorizationTrustedIssuedAt = me.principal.issuedAt;
  authorizationRevision = ACCOUNT_REVISION_R1;
  authorizationMode = 'FULL';
  authorizationReceivedMonotonicMs = 0;
  authorizationPersistenceVisible = true;
  leaseFixture = bootstrap.leases[0]!.lease;
  leaseFixtures = new Map<string, typeof bootstrap.leases[0]['lease']>();
  leaseAccountAccessRevisions = new Map<string, string>([
    [bootstrap.leases[0]!.lease.leaseId, ACCOUNT_REVISION_R1],
  ]);
  leaseQuarantineAt = new Map<string, string>();
  unavailableLeaseFacilities = new Set<string>();
  facilitySelection: {
    company_id: string;
    principal_id: string;
    authz_version: number;
    facility_id: string;
    revision: number;
    updated_at: string;
  } | null = null;
  facilitySelectionFail = false;
  workSelection: {
    company_id: string;
    principal_id: string;
    authz_version: number;
    facility_id: string;
    selected_work_local_id: string | null;
    revision: number;
    updated_at: string;
  } | null = null;
  workPayload: string | null = null;
  workSyncState: string | null = null;
  workQuarantineReason: string | null = null;
  workTombstone = false;
  additionalWorkRows = new Map<string, {
    payload: string;
    syncState: string;
    quarantineReason: string | null;
    tombstone: boolean;
  }>();
  workCursor: {
    company_id: string;
    principal_id: string;
    authz_version: number;
    cursor: string | null;
    updated_at: string;
  } | null = null;
  fieldProjectionInvalidatedAt: string | null = null;
  fieldProjectionInvalidationReason: string | null = null;
  fieldProjectionCacheRows = 0;
  evidenceRetryAt: string | null = null;
  evidenceRetryState: string | null = null;
  syncReceipt: { state: string; change_state: string | null } | null = null;
  syncReceipts = new Map<string, { state: string; change_state: string | null }>();
  syncReceiptReads: string[] = [];
  terminalReceiptFixture: Record<string, unknown> | null = null;
  terminalBatchFixture: Record<string, unknown> | null = null;
  terminalJournalFixtures: Record<string, unknown>[] = [];
  submissionStages = new Map<number, {
    state: string;
    operation_ids_json: string;
    batch_id: string | null;
  }>();
  batchRows = new Map<string, {
    company_id: string;
    principal_id: string;
    authz_version: number;
    facility_id: string;
    authorization_revision: string | null;
    operation_count: number;
    runtime_state: string | null;
    convergence_state: string | null;
  }>();
  journalRows = new Map<string, Record<string, unknown>[]>();
  workStageState: 'SEALED' | 'APPLIED' = 'SEALED';
  correctionSource: {
    op_id: string;
    batch_id: string;
    operation_type: string;
    entity_type: string;
    entity_id: string;
    base_version: string | null;
    payload_json: string;
    state: string;
  } | null = null;
  bootstrapCacheFixture: {
    bootstrap_json: string;
    received_monotonic_ms: number;
    cached_at: string;
    quarantined_at: string | null;
    quarantine_reason?: string | null;
    account_access_mode: string;
    account_access_revision: string;
  } | null = null;
  offlineLeaseQuarantined = false;
  bootstrapCachePersistenceVisible = true;
  syncCheckpointPersistenceVisible = true;
  syncCheckpoint: {
    company_id: string;
    principal_id: string;
    authz_version: number;
    facility_id: string;
    authorization_revision: string;
    last_successful_sync: string;
  } | null = null;
  restoreTransactionSnapshotOnFailure = true;
  runs: { sql: string; params: unknown[]; transactionId: number | null }[] = [];
  transactionCount = 0;
  private activeTransactionId: number | null = null;
  private deferredRun: {
    pattern: RegExp;
    started: (sql: string) => void;
    release: Promise<void>;
  } | null = null;
  private deferredGetFirst: {
    pattern: RegExp;
    started: () => void;
    release: Promise<void>;
  } | null = null;
  private deferredGetAll: {
    pattern: RegExp;
    started: () => void;
    release: Promise<void>;
  } | null = null;
  private deferredReceiptRead: { started: () => void; release: Promise<void> } | null = null;
  private terminalReceiptReadCount = 0;
  private deferredTerminalReceiptRead: {
    readNumber: number;
    started: () => void;
    release: Promise<void>;
  } | null = null;
  private terminalReceiptReadFailure: { readNumber: number; error: Error } | null = null;
  private terminalReceiptReadCorruptAt: number | null = null;
  private deferredTransaction: { started: () => void; release: Promise<void> } | null = null;
  private nextRunFailure: { pattern: RegExp; error: Error } | null = null;
  private nextGetFirstFailure: { pattern: RegExp; error: Error } | null = null;

  deferNextTransaction(): { started: Promise<void>; release: () => void } {
    let started!: () => void;
    let release!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const releasePromise = new Promise<void>((resolve) => { release = resolve; });
    this.deferredTransaction = { started, release: releasePromise };
    return { started: startedPromise, release };
  }

  deferNextRun(pattern: RegExp): {
    started: Promise<void>;
    release: () => void;
    readonly sql: string | null;
  } {
    let resolveStarted!: () => void;
    let release!: () => void;
    let startedSql: string | null = null;
    const startedPromise = new Promise<void>((resolve) => { resolveStarted = resolve; });
    const releasePromise = new Promise<void>((resolve) => { release = resolve; });
    this.deferredRun = {
      pattern,
      started: (sql) => {
        startedSql = sql;
        resolveStarted();
      },
      release: releasePromise,
    };
    return {
      started: startedPromise,
      release,
      get sql() { return startedSql; },
    };
  }

  deferNextGetFirst(pattern: RegExp): { started: Promise<void>; release: () => void } {
    let started!: () => void;
    let release!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const releasePromise = new Promise<void>((resolve) => { release = resolve; });
    this.deferredGetFirst = { pattern, started, release: releasePromise };
    return { started: startedPromise, release };
  }

  deferNextGetAll(pattern: RegExp): { started: Promise<void>; release: () => void } {
    let started!: () => void;
    let release!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const releasePromise = new Promise<void>((resolve) => { release = resolve; });
    this.deferredGetAll = { pattern, started, release: releasePromise };
    return { started: startedPromise, release };
  }

  deferReceiptReads(): { started: Promise<void>; release: () => void } {
    let started!: () => void;
    let release!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const releasePromise = new Promise<void>((resolve) => { release = resolve; });
    this.deferredReceiptRead = { started, release: releasePromise };
    return { started: startedPromise, release };
  }

  deferTerminalReceiptRead(readNumber: number): { started: Promise<void>; release: () => void } {
    let started!: () => void;
    let release!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const releasePromise = new Promise<void>((resolve) => { release = resolve; });
    this.deferredTerminalReceiptRead = { readNumber, started, release: releasePromise };
    return { started: startedPromise, release };
  }

  failTerminalReceiptRead(readNumber: number, error: Error): void {
    this.terminalReceiptReadFailure = { readNumber, error };
  }

  get terminalReceiptReadsCount(): number {
    return this.terminalReceiptReadCount;
  }

  corruptTerminalReceiptRead(readNumber: number): void {
    this.terminalReceiptReadCorruptAt = readNumber;
  }

  failNextRun(pattern: RegExp, error: Error): void {
    this.nextRunFailure = { pattern, error };
  }

  failNextGetFirst(pattern: RegExp, error: Error): void {
    this.nextGetFirstFailure = { pattern, error };
  }

  private leaseRows(): [string, typeof bootstrap.leases[0]['lease']][] {
    return [...this.leaseFixtures.entries()];
  }

  private leaseIsQuarantined(key: string): boolean {
    return this.leaseQuarantineAt.has(key);
  }

  private leaseRowForId(leaseId: string): [string, typeof bootstrap.leases[0]['lease']] | null {
    return this.leaseRows().find(([, lease]) => lease.leaseId === leaseId) ?? null;
  }

  private activeLeaseRowForFacility(
    companyId: string,
    principalId: string,
    facilityId: string,
    deviceId: string,
  ): [string, typeof bootstrap.leases[0]['lease']] | null {
    const rows = this.leaseRows()
      .filter(([, lease]) => lease.companyId === companyId
        && lease.principalId === principalId
        && lease.facilityId === facilityId
        && lease.deviceId === deviceId)
      .sort(([leftKey, left], [rightKey, right]) => {
        const leftActive = this.leaseIsQuarantined(leftKey) ? 0 : 1;
        const rightActive = this.leaseIsQuarantined(rightKey) ? 0 : 1;
        if (leftActive !== rightActive) return rightActive - leftActive;
        return right.expiresAt.localeCompare(left.expiresAt);
      });
    return rows[0] ?? null;
  }

  private markLeaseRowsQuarantined(
    now: string,
    companyId: string,
    principalId: string,
    shouldQuarantine: (lease: typeof bootstrap.leases[0]['lease']) => boolean,
  ): void {
    for (const [key, lease] of this.leaseRows()) {
      if (lease.companyId !== companyId || lease.principalId !== principalId
        || this.leaseIsQuarantined(key) || !shouldQuarantine(lease)) continue;
      this.leaseQuarantineAt.set(key, now);
      this.offlineLeaseQuarantined = true;
    }
  }

  async execAsync() {}
  async runAsync(sql: string, ...params: any[]) {
    if (this.nextRunFailure?.pattern.test(sql)) {
      const failure = this.nextRunFailure;
      this.nextRunFailure = null;
      throw failure.error;
    }
    if (this.deferredRun?.pattern.test(sql)) {
      const deferred = this.deferredRun;
      this.deferredRun = null;
      deferred.started(sql);
      await deferred.release;
    }
    this.runs.push({ sql, params, transactionId: this.activeTransactionId });
    if (sql.includes('INSERT INTO authorization_snapshot') && this.authorizationPersistenceVisible) {
      this.authorizationFixture = true;
      this.authorizationPrincipal = JSON.parse(params[4]);
      this.authorizationTrustedIssuedAt = params[5] as string;
      this.authorizationRevision = params[8];
      this.authorizationMode = params[7];
      this.authorizationReceivedMonotonicMs = params[6] as number;
    }
    if (sql.includes('INSERT INTO offline_lease')) {
      const persistedLease = {
        protocolVersion: this.authorizationPrincipal.protocolVersion,
        schemaVersion: this.authorizationPrincipal.schemaVersion,
        leaseId: params[0],
        companyId: params[1],
        principalId: params[2],
        facilityId: params[3],
        deviceId: params[4],
        authzVersion: params[5],
        issuedAt: params[6],
        expiresAt: params[7],
        allowedOperationTypes: JSON.parse(params[9]),
      } as typeof bootstrap.leases[0]['lease'];
      const existingLeaseRow = this.leaseRowForId(persistedLease.leaseId);
      const existingLease = existingLeaseRow?.[1] ?? null;
      const existingLeaseKey = existingLeaseRow?.[0] ?? null;
      const existingRevision = existingLease
        ? this.leaseAccountAccessRevisions.get(existingLease.leaseId) ?? ACCOUNT_REVISION_R1
        : null;
      // Match the production ON CONFLICT ... WHERE clause. A quarantined row
      // or a scope/revision mismatch must not be overwritten by a candidate
      // lease; a different lease ID is a new row and remains insertable even
      // when an older row for the same facility is quarantined.
      if ((existingLease && existingLeaseKey !== null && this.leaseIsQuarantined(existingLeaseKey))
        || (existingLease && (existingLease.companyId !== persistedLease.companyId
          || existingLease.principalId !== persistedLease.principalId
          || existingLease.facilityId !== persistedLease.facilityId
          || existingLease.deviceId !== persistedLease.deviceId
          || existingLease.authzVersion !== persistedLease.authzVersion
          || existingRevision !== params[10]))) {
        return { changes: 0, lastInsertRowId: 0 };
      }
      this.leaseFixture = persistedLease;
      this.leaseFixtures.set(existingLeaseKey ?? persistedLease.leaseId, persistedLease);
      this.leaseAccountAccessRevisions.set(persistedLease.leaseId, params[10] as string);
    }
    if (sql.includes('UPDATE offline_lease SET quarantined_at=?')
      && sql.includes('WHERE company_id=? AND principal_id=? AND quarantined_at IS NULL')
      && !sql.includes('account_access_revision IS NULL')) {
      const [now, companyId, principalId] = params as [string, string, string];
      // The real statement proves that no active rows remain even when this
      // fixture has not materialized individual lease rows. Keep the fallback
      // COUNT readback aligned with that durable SQLite result.
      this.offlineLeaseQuarantined = true;
      this.markLeaseRowsQuarantined(now, companyId, principalId, () => true);
    }
    if (sql.includes('UPDATE offline_lease SET quarantined_at=?')
      && sql.includes('account_access_revision IS NULL OR account_access_revision<>?')) {
      const [now, companyId, principalId, accountAccessRevision, authzVersion,
        facilitiesJson, issuedAt, candidateLeaseIdsJson] = params as [
        string, string, string, string, number, string, string, string | undefined,
      ];
      let facilities: string[] = [];
      try { facilities = JSON.parse(facilitiesJson) as string[]; } catch { /* Invalid SQL fixture input. */ }
      let candidateLeaseIds: string[] | null = null;
      if (candidateLeaseIdsJson !== undefined) {
        try { candidateLeaseIds = JSON.parse(candidateLeaseIdsJson) as string[]; } catch { candidateLeaseIds = []; }
      }
      this.markLeaseRowsQuarantined(now, companyId, principalId, (lease) =>
        (this.leaseAccountAccessRevisions.get(lease.leaseId) ?? ACCOUNT_REVISION_R1) !== accountAccessRevision
        || lease.authzVersion !== authzVersion
        || !facilities.includes(lease.facilityId)
        || lease.expiresAt <= issuedAt
        || (candidateLeaseIds !== null && !candidateLeaseIds.includes(lease.leaseId)));
    }
    if (sql.includes('UPDATE runtime_bootstrap_cache SET quarantined_at=')
      && this.bootstrapCacheFixture) {
      this.bootstrapCacheFixture = {
        ...this.bootstrapCacheFixture,
        quarantined_at: params[0] as string,
        ...(sql.includes("quarantine_reason='OFFLINE_LEASE_MONOTONIC_QUARANTINE'")
          ? { quarantine_reason: 'OFFLINE_LEASE_MONOTONIC_QUARANTINE' }
          : { quarantine_reason: params[1] as string }),
      };
    }
    if (sql.includes('UPDATE work_item SET tombstone=1')) {
      const [, companyId, principalId, authzVersion] = params as [
        string, string, string, number,
      ];
      const shouldRetire = (row: {
        payload: string;
        syncState: string;
        quarantineReason: string | null;
        tombstone: boolean;
      }): boolean => {
        if (row.tombstone || row.syncState === 'FROZEN') return false;
        let payload: { companyId?: string; principalId?: string; authzVersion?: number; status?: string } = {};
        try { payload = JSON.parse(row.payload) as typeof payload; } catch { return false; }
        if (payload.companyId !== companyId || payload.principalId !== principalId
          || payload.authzVersion !== authzVersion) return false;
        return row.syncState !== 'QUARANTINED'
          || (row.quarantineReason === 'WORK_TERMINAL'
            && ['CONFLICT', 'REJECTED', 'QUARANTINED'].includes(payload.status ?? ''));
      };
      const primary = this.workPayload === null ? null : {
        payload: this.workPayload,
        syncState: this.workSyncState ?? 'CACHED',
        quarantineReason: this.workQuarantineReason,
        tombstone: this.workTombstone,
      };
      if (primary && shouldRetire(primary)) {
        this.workTombstone = true;
        this.workQuarantineReason = 'SERVER_TOMBSTONE';
      }
      for (const [localId, row] of this.additionalWorkRows) {
        if (!shouldRetire(row)) continue;
        this.additionalWorkRows.set(localId, {
          ...row,
          tombstone: true,
          quarantineReason: 'SERVER_TOMBSTONE',
        });
      }
      return { changes: 1, lastInsertRowId: 0 };
    }
    if (sql.includes('UPDATE my_work_cursor SET cursor=NULL')) {
      const [, companyId, principalId, authzVersion] = params as [string, string, string, number];
      if (this.workCursor
        && this.workCursor.company_id === companyId
        && this.workCursor.principal_id === principalId
        && this.workCursor.authz_version === authzVersion) {
        this.workCursor = { ...this.workCursor, cursor: null };
      }
      return { changes: 1, lastInsertRowId: 0 };
    }
    if (sql.includes('DELETE FROM work_selection')) {
      const [companyId, principalId, authzVersion] = params as [string, string, number];
      if (this.workSelection
        && this.workSelection.company_id === companyId
        && this.workSelection.principal_id === principalId
        && this.workSelection.authz_version === authzVersion) {
        this.workSelection = null;
      }
      return { changes: 1, lastInsertRowId: 0 };
    }
    if (sql.includes('UPDATE field_projection_cache SET invalidated_at=')) {
      const [invalidatedAt, reason, companyId, principalId, authzVersion] = params as [
        string, string, string, string, number,
      ];
      if (companyId === ids.companyId && principalId === ids.principalId
        && authzVersion === this.authorizationPrincipal.authzVersion) {
        this.fieldProjectionInvalidatedAt = invalidatedAt;
        this.fieldProjectionInvalidationReason = reason;
      }
      return { changes: 1, lastInsertRowId: 0 };
    }
    if (sql.includes('INSERT INTO field_projection_cache')) {
      this.fieldProjectionCacheRows += 1;
    }
    if (this.facilitySelectionFail && sql.includes('facility_selection')) {
      throw new Error('SIMULATED_FACILITY_SELECTION_CAS_FAILURE');
    }
    if (sql.includes('INSERT INTO facility_selection')) {
      if (this.facilitySelection) return { changes: 0, lastInsertRowId: 0 };
      this.facilitySelection = {
        company_id: params[0], principal_id: params[1], authz_version: params[2],
        facility_id: params[3], revision: params[4], updated_at: params[5],
      };
      return { changes: 1, lastInsertRowId: 0 };
    }
    if (sql.includes('UPDATE facility_selection')) {
      const [authzVersion, selectedFacilityId, revision, updatedAt, companyId, principalId, expectedRevision] = params;
      if (!this.facilitySelection || this.facilitySelection.company_id !== companyId
        || this.facilitySelection.principal_id !== principalId
        || this.facilitySelection.revision !== expectedRevision) {
        return { changes: 0, lastInsertRowId: 0 };
      }
      this.facilitySelection = {
        ...this.facilitySelection,
        authz_version: authzVersion,
        facility_id: selectedFacilityId,
        revision,
        updated_at: updatedAt,
      };
      return { changes: 1, lastInsertRowId: 0 };
    }
    if (sql.includes('INSERT INTO work_selection')) {
      if (this.workSelection) return { changes: 0, lastInsertRowId: 0 };
      this.workSelection = {
        company_id: params[0], principal_id: params[1], authz_version: params[2],
        facility_id: params[3], selected_work_local_id: params[4], revision: params[5],
        updated_at: params[6],
      };
      return { changes: 1, lastInsertRowId: 0 };
    }
    if (sql.includes('UPDATE work_selection')) {
      const [selectedWorkLocalId, revision, updatedAt, companyId, principalId, authzVersion,
        facilityId, expectedRevision] = params;
      if (!this.workSelection || this.workSelection.company_id !== companyId
        || this.workSelection.principal_id !== principalId
        || this.workSelection.authz_version !== authzVersion
        || this.workSelection.facility_id !== facilityId
        || this.workSelection.revision !== expectedRevision) return { changes: 0, lastInsertRowId: 0 };
      this.workSelection = {
        ...this.workSelection,
        selected_work_local_id: selectedWorkLocalId,
        revision,
        updated_at: updatedAt,
      };
      return { changes: 1, lastInsertRowId: 0 };
    }
    if (sql.includes('UPDATE work_item SET base_version=?') && sql.includes('sync_state=?')) {
      const localId = params[9] as string;
      const expectedSyncState = params[11] as string;
      const expectedBaseVersion = params[12] as string;
      const expectedUpdatedAt = params[13] as string;
      let primaryLocalId: string | null = null;
      let primaryPayload: { localId?: string; baseVersion?: string; updatedAt?: string } | null = null;
      try {
        primaryPayload = this.workPayload ? JSON.parse(this.workPayload) : null;
        primaryLocalId = primaryPayload?.localId ?? null;
      } catch { /* corrupt fixture */ }
      const existing = primaryLocalId === localId
        ? {
          payload: this.workPayload!,
          syncState: this.workSyncState,
          quarantineReason: this.workQuarantineReason,
          tombstone: this.workTombstone,
        }
        : this.additionalWorkRows.get(localId);
      if (existing) {
        let parsed: { baseVersion?: string; updatedAt?: string } | null = null;
        try { parsed = JSON.parse(existing.payload); } catch { /* corrupt fixture */ }
        if (existing.syncState !== expectedSyncState
          || parsed?.baseVersion !== expectedBaseVersion
          || parsed.updatedAt !== expectedUpdatedAt) return { changes: 0, lastInsertRowId: 0 };
      }
      const next = {
        payload: params[3],
        syncState: params[1],
        quarantineReason: params[2],
        tombstone: existing?.tombstone ?? false,
      };
      if (!existing || primaryLocalId === localId) {
        this.workPayload = next.payload;
        this.workSyncState = next.syncState;
        this.workQuarantineReason = next.quarantineReason;
        this.workTombstone = next.tombstone;
      } else {
        this.additionalWorkRows.set(localId, next);
      }
      return { changes: 1, lastInsertRowId: 0 };
    }
    if (sql.includes('INSERT INTO work_item')) {
      const localId = params[4] as string;
      const assignedWorkProjectionInsert = sql.includes("0,'CACHED'");
      const next = assignedWorkProjectionInsert
        ? { payload: params[8], syncState: 'CACHED', quarantineReason: null, tombstone: false }
        : { payload: params[9], syncState: params[7], quarantineReason: params[8], tombstone: false };
      let primaryLocalId: string | null = null;
      try { primaryLocalId = this.workPayload ? JSON.parse(this.workPayload).localId ?? null : null; } catch { /* corrupt fixture */ }
      const primaryRow = this.workPayload && primaryLocalId === localId
        ? {
          payload: this.workPayload,
          syncState: this.workSyncState ?? 'CACHED',
          quarantineReason: this.workQuarantineReason,
          tombstone: this.workTombstone,
        }
        : null;
      const existing = primaryRow ?? this.additionalWorkRows.get(localId) ?? null;
      const isPrimary = primaryRow !== null;
      const persisted = assignedWorkProjectionInsert && existing
        ? existing.syncState === 'CACHED'
          ? next
          : { ...existing, tombstone: true }
        : next;
      if (isPrimary || (!existing && this.workPayload === null)) {
        this.workSyncState = persisted.syncState;
        this.workQuarantineReason = persisted.quarantineReason;
        this.workPayload = persisted.payload;
        this.workTombstone = persisted.tombstone;
      } else {
        this.additionalWorkRows.set(localId, persisted);
      }
    }
    if (sql.includes('INSERT INTO operation_envelope(')) {
      const batchId = params[1] as string;
      const rows = this.journalRows.get(batchId) ?? [];
      rows.push({
        op_id: params[0],
        batch_id: batchId,
        company_id: params[4],
        principal_id: params[3],
        authz_version: params[6],
        facility_id: params[5],
        schema_version: params[8],
        operation_type: params[9],
        entity_type: params[10],
        entity_id: params[11],
        correction_for_operation_id: params[19] ?? null,
        status: 'QUEUED',
      });
      this.journalRows.set(batchId, rows);
    }
    if (sql.includes("INSERT INTO operation_status(op_id,state,updated_at)")) {
      const operationId = params[0] as string;
      for (const rows of this.journalRows.values()) {
        const row = rows.find((candidate) => candidate.op_id === operationId);
        if (row) row.status = 'QUEUED';
      }
    }
    if (sql.includes('INSERT INTO sync_batch(')) {
      this.batchRows.set(params[0] as string, {
        company_id: params[1],
        principal_id: params[2],
        facility_id: params[3],
        authz_version: params[4],
        authorization_revision: params[5],
        operation_count: params[8],
        runtime_state: null,
        convergence_state: null,
      });
    }
    if (sql.includes('INSERT INTO terminal_work_receipt(')) {
      const batchId = params[8] as string;
      this.terminalReceiptFixture = {
        company_id: params[0],
        principal_id: params[1],
        authz_version: params[2],
        authorization_revision: params[3],
        facility_id: params[4],
        local_id: params[5],
        work_order_id: params[6],
        correction_for_operation_id: params[7],
        batch_id: batchId,
        schema_version: params[9],
        created_at: params[10],
      };
    }
    if (sql.includes('INSERT INTO work_submission_stage')) {
      this.submissionStages.set(params[5] as number, {
        state: 'QUEUED',
        operation_ids_json: params[6],
        batch_id: null,
      });
    }
    if (sql.includes("UPDATE work_submission_stage SET state='SEALED'")) {
      const stageIndex = params[7] as number;
      const stage = this.submissionStages.get(stageIndex);
      if (stage) {
        this.submissionStages.set(stageIndex, {
          ...stage,
          state: 'SEALED',
          batch_id: params[0] as string,
        });
      }
      this.workStageState = 'SEALED';
    }
    if (sql.includes("UPDATE work_submission_stage SET state='APPLIED'")) {
      const stageIndex = params[6] as number;
      const stage = this.submissionStages.get(stageIndex);
      if (stage) this.submissionStages.set(stageIndex, { ...stage, state: 'APPLIED' });
      this.workStageState = 'APPLIED';
    }
    if (sql.includes('INSERT INTO sync_batch_runtime(')) {
      const batchId = params[0] as string;
      const batch = this.batchRows.get(batchId);
      if (batch) {
        this.batchRows.set(batchId, {
          ...batch,
          runtime_state: 'QUEUED',
          convergence_state: null,
        });
      }
    }
    if (sql.includes("evidence_upload_attempt_v12 SET state='RETRYABLE'")
      || sql.includes("evidence_upload_attempt SET state='RETRYABLE'")) {
      this.evidenceRetryState = 'RETRYABLE';
      this.evidenceRetryAt = params[0];
    }
    if (sql.includes('INSERT INTO runtime_bootstrap_cache')) {
      if (this.bootstrapCachePersistenceVisible) {
        this.bootstrapCacheFixture = {
          bootstrap_json: params[3],
          received_monotonic_ms: params[4],
          cached_at: params[5],
          quarantined_at: null,
          quarantine_reason: null,
          account_access_mode: params[6],
          account_access_revision: params[7],
        };
      }
    }
    if (sql.includes('INSERT INTO runtime_sync_checkpoint')) {
      if (this.syncCheckpointPersistenceVisible) {
        this.syncCheckpoint = {
          company_id: params[0] as string,
          principal_id: params[1] as string,
          authz_version: params[2] as number,
          facility_id: params[3] as string,
          authorization_revision: params[4] as string,
          last_successful_sync: params[5] as string,
        };
      }
    }
    return { changes: 1, lastInsertRowId: 0 };
  }
  async getFirstAsync<T>(sql: string, ...params: any[]) {
    if (this.nextGetFirstFailure?.pattern.test(sql)) {
      const failure = this.nextGetFirstFailure;
      this.nextGetFirstFailure = null;
      throw failure.error;
    }
    if (this.deferredGetFirst?.pattern.test(sql)) {
      const deferred = this.deferredGetFirst;
      this.deferredGetFirst = null;
      deferred.started();
      await deferred.release;
    }
    if (sql.includes('PRAGMA cipher_version')) return { cipher_version: '4.5.0' } as T;
    if (sql.includes('FROM facility_selection')) return this.facilitySelection as T | null;
    if (sql.includes('FROM operation_envelope e') && sql.includes('JOIN operation_status')) {
      const source = this.correctionSource;
      return (source && source.op_id === params[0] ? source : null) as T | null;
    }
    if (sql.includes('SELECT count(*) AS count FROM work_selection')) {
      return { count: this.workSelection ? 1 : 0 } as T;
    }
    if (sql.includes('FROM work_selection')) return this.workSelection as T | null;
    if (sql.includes('FROM my_work_cursor')) {
      const [companyId, principalId, authzVersion] = params as [string, string, number];
      const count = this.workCursor
        && this.workCursor.company_id === companyId
        && this.workCursor.principal_id === principalId
        && this.workCursor.authz_version === authzVersion
        && this.workCursor.cursor !== null
        ? 1
        : 0;
      return { count } as T;
    }
    if (sql.includes('FROM field_projection_cache')) {
      const count = this.fieldProjectionCacheRows > 0 && this.fieldProjectionInvalidatedAt === null
        ? this.fieldProjectionCacheRows
        : 0;
      return { count } as T;
    }
    if (sql.includes('FROM runtime_bootstrap_cache')) {
      if (!this.bootstrapCacheFixture && this.bootstrapCachePersistenceVisible
        && this.authorizationFixture && this.leaseFixtures.size > 0) {
        // Fixtures that explicitly arm authorization and lease rows represent
        // an existing durable graph; synthesize its cache row when the test
        // omitted that companion field.  A real cache-write failure is kept
        // distinct by bootstrapCachePersistenceVisible below.
        const cachedBootstrap = this.leaseFixtures.has(facilityBId)
          ? multiFacilityBootstrap
          : bootstrap;
        this.bootstrapCacheFixture = {
          bootstrap_json: JSON.stringify(cachedBootstrap),
          received_monotonic_ms: 900,
          cached_at: '2026-08-27T09:00:00.000Z',
          quarantined_at: null,
          quarantine_reason: null,
          account_access_mode: cachedBootstrap.accountAccess.mode,
          account_access_revision: cachedBootstrap.accountAccessRevision,
        };
      }
      const fixture = this.bootstrapCacheFixture;
      if (!fixture) return null;
      let principal: { companyId?: string; principalId?: string; authzVersion?: number } = {};
      try {
        principal = (JSON.parse(fixture.bootstrap_json) as { principal?: typeof principal }).principal ?? {};
      } catch { /* Invalid body is returned for the loader's quarantine path. */ }
      return {
        company_id: principal.companyId ?? '',
        principal_id: principal.principalId ?? '',
        authz_version: principal.authzVersion ?? 0,
        ...fixture,
      } as T;
    }
    if (sql.includes('FROM runtime_sync_checkpoint')) {
      const [companyId, principalId, authzVersion, facilityId] = params as [
        string, string, number, string,
      ];
      const checkpoint = this.syncCheckpoint;
      if (!checkpoint
        || checkpoint.company_id !== companyId
        || checkpoint.principal_id !== principalId
        || checkpoint.authz_version !== authzVersion
        || checkpoint.facility_id !== facilityId) return null;
      return checkpoint as T;
    }
    if (sql.includes('SELECT COUNT(*) AS active_leases FROM offline_lease')) {
      const [companyId, principalId] = params as [string, string];
      const activeRows = this.leaseRows().filter(([key, lease]) =>
        lease.companyId === companyId && lease.principalId === principalId
        && !this.leaseIsQuarantined(key)).length;
      return {
        active_leases: this.authorizationFixture
          ? activeRows || (this.leaseFixtures.size === 0 && !this.offlineLeaseQuarantined ? 1 : 0)
          : 0,
      } as T;
    }
    if (this.authorizationFixture && sql.includes('FROM authorization_snapshot')) {
      return {
        company_id: this.authorizationPrincipal.companyId,
        principal_id: this.authorizationPrincipal.principalId,
        authz_version: this.authorizationPrincipal.authzVersion,
        role: this.authorizationPrincipal.role,
        snapshot_json: JSON.stringify(this.authorizationPrincipal),
        trusted_issued_at: this.authorizationTrustedIssuedAt,
        received_monotonic_ms: this.authorizationReceivedMonotonicMs,
        account_access_mode: this.authorizationMode,
        account_access_revision: this.authorizationRevision,
      } as T;
    }
    if (this.authorizationFixture && sql.includes('FROM offline_lease')) {
      const requestedFacilityId = params[2] as string;
      const requestedDeviceId = params[3] as string;
      if (this.unavailableLeaseFacilities.has(requestedFacilityId)) return null;
      const selectedRow = this.activeLeaseRowForFacility(
        params[0] as string,
        params[1] as string,
        requestedFacilityId,
        requestedDeviceId,
      );
      const fallbackMatches = this.leaseFixture.companyId === params[0]
        && this.leaseFixture.principalId === params[1]
        && this.leaseFixture.facilityId === requestedFacilityId
        && this.leaseFixture.deviceId === requestedDeviceId;
      if (!selectedRow && !fallbackMatches) return null;
      const [selectedKey, lease] = selectedRow ?? ['', this.leaseFixture];
      return {
        lease_id: lease.leaseId,
        company_id: lease.companyId,
        principal_id: lease.principalId,
        facility_id: lease.facilityId,
        device_id: lease.deviceId,
        authz_version: lease.authzVersion,
        issued_at: lease.issuedAt,
        expires_at: lease.expiresAt,
        lease_token: 'signed-lease',
        account_access_revision: this.leaseAccountAccessRevisions.get(lease.leaseId)
          ?? this.authorizationRevision,
        quarantined_at: selectedKey && this.leaseIsQuarantined(selectedKey)
          ? this.leaseQuarantineAt.get(selectedKey) ?? '2026-08-05T00:00:00.000Z'
          : null,
        allowed_operations_json: JSON.stringify(lease.allowedOperationTypes),
      } as T;
    }
    if (sql.includes('FROM work_submission_stage')) {
      return (this.submissionStages.get(params[5] as number) ?? null) as T | null;
    }
    if (sql.includes('FROM terminal_work_receipt')) {
      if (sql.includes('WHERE batch_id=?')) {
        const batchId = params[0] as string;
        return (this.terminalReceiptFixture?.batch_id === batchId
          ? this.terminalReceiptFixture
          : null) as T | null;
      }
      this.terminalReceiptReadCount += 1;
      const readNumber = this.terminalReceiptReadCount;
      if (this.terminalReceiptReadFailure?.readNumber === readNumber) {
        const failure = this.terminalReceiptReadFailure;
        this.terminalReceiptReadFailure = null;
        throw failure.error;
      }
      if (this.deferredTerminalReceiptRead?.readNumber === readNumber) {
        const deferred = this.deferredTerminalReceiptRead;
        this.deferredTerminalReceiptRead = null;
        deferred.started();
        await deferred.release;
      }
      const [companyId, principalId, authzVersion, authorizationRevision, facilityId] = params as [
        string, string, number, string, string,
      ];
      const receipt = this.terminalReceiptFixture;
      if (!receipt
        || receipt.company_id !== companyId
        || receipt.principal_id !== principalId
        || receipt.authz_version !== authzVersion
        || receipt.authorization_revision !== authorizationRevision
        || receipt.facility_id !== facilityId) return null;
      if (this.terminalReceiptReadCorruptAt === readNumber) {
        this.terminalReceiptReadCorruptAt = null;
        return { ...receipt, facility_id: '00000000-0000-4000-8000-000000000099' } as T;
      }
      return receipt as T;
    }
    if (sql.includes('FROM sync_batch b')) {
      return (this.batchRows.get(params[0] as string) ?? this.terminalBatchFixture ?? null) as T | null;
    }
    if (sql.includes('FROM sync_batch_runtime')) {
      const batchId = params[0] as string;
      this.syncReceiptReads.push(batchId);
      if (this.deferredReceiptRead) {
        const deferred = this.deferredReceiptRead;
        deferred.started();
        await deferred.release;
      }
      return (this.syncReceipts.get(batchId) ?? this.syncReceipt) as T | null;
    }
    if (sql.includes('FROM evidence_metadata')) {
      const [companyId, principalId, facilityId, authzVersion, localId] = params as [
        string, string, string, number, string,
      ];
      const workOrderId = this.workPayload
        ? (JSON.parse(this.workPayload) as { workOrderId?: string }).workOrderId
        : null;
      if (companyId !== ids.companyId || principalId !== ids.principalId
        || facilityId !== ids.facilityId || authzVersion !== ids.authzVersion
        || localId !== '00000000-0000-4000-8000-000000000023') return null;
      return {
        server_id: RUNTIME_ATTACHMENT_ID,
        sync_state: 'REMOTE_AVAILABLE',
        payload_json: JSON.stringify({
          companyId, principalId, authzVersion, facilityId, workOrderId, localId,
          attachmentReceipt: { attachmentId: RUNTIME_ATTACHMENT_ID, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true },
        }),
      } as T;
    }
    if (sql.includes('FROM evidence_upload_attempt')) {
      return (this.evidenceRetryState
        ? { state: this.evidenceRetryState, retry_at: this.evidenceRetryAt }
        : null) as T | null;
    }
    if (sql.includes('SELECT count(*) AS count FROM work_item')) {
      const [companyId, principalId, authzVersion] = params as [string, string, number];
      const rows = [
        ...(this.workPayload ? [{
          payload: this.workPayload,
          syncState: this.workSyncState ?? 'CACHED',
          quarantineReason: this.workQuarantineReason,
          tombstone: this.workTombstone,
        }] : []),
        ...this.additionalWorkRows.values(),
      ];
      const count = rows.filter((row) => {
        if (row.tombstone || row.syncState === 'FROZEN') return false;
        let payload: { companyId?: string; principalId?: string; authzVersion?: number; status?: string } = {};
        try { payload = JSON.parse(row.payload) as typeof payload; } catch { return false; }
        if (payload.companyId !== companyId || payload.principalId !== principalId
          || payload.authzVersion !== authzVersion) return false;
        return row.syncState !== 'QUARANTINED'
          || (row.quarantineReason === 'WORK_TERMINAL'
            && ['CONFLICT', 'REJECTED', 'QUARANTINED'].includes(payload.status ?? ''));
      }).length;
      return { count } as T;
    }
    if (sql.includes('FROM work_item')) {
      const requestedLocalId = params[4] as string | undefined;
      const additional = requestedLocalId ? this.additionalWorkRows.get(requestedLocalId) : null;
      if (additional && !additional.tombstone) {
        return (sql.includes('SELECT local_id')
          ? { local_id: requestedLocalId }
          : { payload_json: additional.payload }) as T;
      }
      if (this.workPayload && !this.workTombstone) {
        let primaryLocalId: string | null = null;
        try { primaryLocalId = JSON.parse(this.workPayload).localId ?? null; } catch { /* corrupt fixture */ }
        if (!requestedLocalId || requestedLocalId === primaryLocalId) {
          return (sql.includes('SELECT local_id')
            ? { local_id: primaryLocalId }
            : { payload_json: this.workPayload }) as T;
        }
      }
    }
    return null;
  }
  async getAllAsync<T>(sql: string, ..._params: any[]) {
    if (this.deferredGetAll?.pattern.test(sql)) {
      const deferred = this.deferredGetAll;
      this.deferredGetAll = null;
      deferred.started();
      await deferred.release;
    }
    if (sql.includes('PRAGMA cipher_version')) return [{ cipher_version: '4.5.0' }] as T[];
    if (sql.includes('PRAGMA cipher_integrity_check')) return [{ integrity: 'ok' }] as T[];
    if (sql.includes('FROM offline_lease')) {
      const [companyId, principalId] = _params as [string, string];
      return this.leaseRows()
        .filter(([key, lease]) => lease.companyId === companyId
          && lease.principalId === principalId
          && !this.leaseIsQuarantined(key))
        .sort(([, left], [, right]) => left.leaseId.localeCompare(right.leaseId))
        .map(([key, lease]) => ({
          lease_id: lease.leaseId,
          company_id: lease.companyId,
          principal_id: lease.principalId,
          facility_id: lease.facilityId,
          device_id: lease.deviceId,
          authz_version: lease.authzVersion,
          issued_at: lease.issuedAt,
          expires_at: lease.expiresAt,
          lease_token: 'signed-lease',
          allowed_operations_json: JSON.stringify(lease.allowedOperationTypes),
          quarantined_at: null,
          account_access_revision: this.leaseAccountAccessRevisions.get(lease.leaseId)
            ?? this.authorizationRevision,
        })) as T[];
    }
    if (sql.includes('FROM operation_envelope e') && sql.includes('WHERE e.batch_id=?')) {
      return (this.journalRows.get(_params[0] as string) ?? this.terminalJournalFixtures) as T[];
    }
    if (!sql.includes('FROM work_item')) return [] as T[];
    const rows = [
      ...(this.workPayload ? [{
        payload: this.workPayload,
        syncState: this.workSyncState,
        quarantineReason: this.workQuarantineReason,
        tombstone: this.workTombstone,
      }] : []),
      ...this.additionalWorkRows.values(),
    ];
    return rows.flatMap((row) => {
      const terminalEvidence = row.syncState === 'QUARANTINED'
        && row.quarantineReason === 'WORK_TERMINAL';
      if (row.tombstone || row.syncState === 'FROZEN'
        || row.syncState === 'QUARANTINED' && !terminalEvidence) return [];
      try {
        const localId = (JSON.parse(row.payload) as { localId: string }).localId;
        return [{ local_id: localId, payload_json: row.payload }];
      } catch {
        return [];
      }
    }) as T[];
  }
  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>) {
    const transactionId = ++this.transactionCount;
    if (this.deferredTransaction) {
      const deferred = this.deferredTransaction;
      this.deferredTransaction = null;
      deferred.started();
      await deferred.release;
    }
    const previousTransactionId = this.activeTransactionId;
    this.activeTransactionId = transactionId;
    const snapshot = {
      authorizationFixture: this.authorizationFixture,
      authorizationPrincipal: { ...this.authorizationPrincipal },
      authorizationRevision: this.authorizationRevision,
      authorizationMode: this.authorizationMode,
      authorizationReceivedMonotonicMs: this.authorizationReceivedMonotonicMs,
      leaseFixture: { ...this.leaseFixture },
      leaseFixtures: new Map([...this.leaseFixtures].map(([key, lease]) => [key, { ...lease }])),
      leaseAccountAccessRevisions: new Map(this.leaseAccountAccessRevisions),
      leaseQuarantineAt: new Map(this.leaseQuarantineAt),
      workPayload: this.workPayload,
      workSyncState: this.workSyncState,
      workQuarantineReason: this.workQuarantineReason,
      workTombstone: this.workTombstone,
      additionalWorkRows: new Map([...this.additionalWorkRows].map(([key, row]) => [key, { ...row }])),
      workCursor: this.workCursor && { ...this.workCursor },
      fieldProjectionInvalidatedAt: this.fieldProjectionInvalidatedAt,
      fieldProjectionInvalidationReason: this.fieldProjectionInvalidationReason,
      fieldProjectionCacheRows: this.fieldProjectionCacheRows,
      evidenceRetryAt: this.evidenceRetryAt,
      evidenceRetryState: this.evidenceRetryState,
      workStageState: this.workStageState,
      bootstrapCacheFixture: this.bootstrapCacheFixture && { ...this.bootstrapCacheFixture },
      syncCheckpointPersistenceVisible: this.syncCheckpointPersistenceVisible,
      syncCheckpoint: this.syncCheckpoint && { ...this.syncCheckpoint },
      terminalReceiptFixture: this.terminalReceiptFixture ? cloneJson(this.terminalReceiptFixture) : null,
      terminalBatchFixture: this.terminalBatchFixture ? cloneJson(this.terminalBatchFixture) : null,
      terminalJournalFixtures: cloneJson(this.terminalJournalFixtures),
      submissionStages: new Map([...this.submissionStages].map(([key, row]) => [key, { ...row }])),
      batchRows: new Map([...this.batchRows].map(([key, row]) => [key, { ...row }])),
      journalRows: new Map([...this.journalRows].map(([key, rows]) => [key, cloneJson(rows)])),
      offlineLeaseQuarantined: this.offlineLeaseQuarantined,
      facilitySelection: this.facilitySelection && { ...this.facilitySelection },
      workSelection: this.workSelection && { ...this.workSelection },
    };
    try {
      await task(this);
    } catch (error) {
      if (this.restoreTransactionSnapshotOnFailure) Object.assign(this, snapshot);
      throw error;
    } finally {
      this.activeTransactionId = previousTransactionId;
    }
  }
  async closeAsync() {}
}

/**
 * Exercises the production bootstrap/lease SQL against SQLite itself.  The
 * larger runtime matrix intentionally uses the deterministic evidence fake,
 * but monotonic lease conflicts must also be covered by the real schema and
 * trigger path so a fake cannot accidentally bless an impossible graph.
 */
class RealSqliteRuntimeDatabase implements SqlDatabase {
  private readonly connection = new DatabaseSync(':memory:');

  async execAsync(sql: string): Promise<void> {
    this.connection.exec(sql);
  }

  async runAsync(sql: string, ...params: any[]): Promise<{ changes: number; lastInsertRowId: number }> {
    const result = this.connection.prepare(sql).run(...params);
    return {
      changes: Number(result.changes),
      lastInsertRowId: Number(result.lastInsertRowid),
    };
  }

  async getFirstAsync<T>(sql: string, ...params: any[]): Promise<T | null> {
    return (this.connection.prepare(sql).get(...params) ?? null) as T | null;
  }

  async getAllAsync<T>(sql: string, ...params: any[]): Promise<T[]> {
    return this.connection.prepare(sql).all(...params) as T[];
  }

  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>): Promise<void> {
    this.connection.exec('BEGIN IMMEDIATE');
    try {
      await task(this);
      this.connection.exec('COMMIT');
    } catch (error) {
      this.connection.exec('ROLLBACK');
      throw error;
    }
  }

  async closeAsync(): Promise<void> {
    this.connection.close();
  }
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Copies only durable fixture state into a new database object. Runtime logs,
 * deferred gates, and failure controls intentionally belong to one process.
 */
function cloneRuntimeEvidenceDatabase(source: RuntimeEvidenceDatabase): RuntimeEvidenceDatabase {
  const copy = new RuntimeEvidenceDatabase();
  copy.authorizationFixture = source.authorizationFixture;
  copy.authorizationPrincipal = cloneJson(source.authorizationPrincipal);
  copy.authorizationTrustedIssuedAt = source.authorizationTrustedIssuedAt;
  copy.authorizationRevision = source.authorizationRevision;
  copy.authorizationMode = source.authorizationMode;
  copy.authorizationReceivedMonotonicMs = source.authorizationReceivedMonotonicMs;
  copy.authorizationPersistenceVisible = source.authorizationPersistenceVisible;
  copy.leaseFixture = cloneJson(source.leaseFixture);
  copy.leaseFixtures = new Map(
    [...source.leaseFixtures].map(([key, value]) => [key, cloneJson(value)]),
  );
  copy.leaseAccountAccessRevisions = new Map(source.leaseAccountAccessRevisions);
  copy.leaseQuarantineAt = new Map(source.leaseQuarantineAt);
  copy.facilitySelection = source.facilitySelection ? cloneJson(source.facilitySelection) : null;
  copy.workSelection = source.workSelection ? cloneJson(source.workSelection) : null;
  copy.workPayload = source.workPayload;
  copy.workSyncState = source.workSyncState;
  copy.workQuarantineReason = source.workQuarantineReason;
  copy.workTombstone = source.workTombstone;
  copy.additionalWorkRows = new Map(
    [...source.additionalWorkRows].map(([key, value]) => [key, cloneJson(value)]),
  );
  copy.workCursor = source.workCursor ? cloneJson(source.workCursor) : null;
  copy.fieldProjectionInvalidatedAt = source.fieldProjectionInvalidatedAt;
  copy.fieldProjectionInvalidationReason = source.fieldProjectionInvalidationReason;
  copy.fieldProjectionCacheRows = source.fieldProjectionCacheRows;
  copy.evidenceRetryAt = source.evidenceRetryAt;
  copy.evidenceRetryState = source.evidenceRetryState;
  copy.syncReceipt = source.syncReceipt ? cloneJson(source.syncReceipt) : null;
  copy.syncReceipts = new Map(
    [...source.syncReceipts].map(([key, value]) => [key, cloneJson(value)]),
  );
  copy.terminalReceiptFixture = source.terminalReceiptFixture
    ? cloneJson(source.terminalReceiptFixture)
    : null;
  copy.terminalBatchFixture = source.terminalBatchFixture
    ? cloneJson(source.terminalBatchFixture)
    : null;
  copy.terminalJournalFixtures = cloneJson(source.terminalJournalFixtures);
  copy.submissionStages = new Map(
    [...source.submissionStages].map(([key, row]) => [key, { ...row }]),
  );
  copy.batchRows = new Map(
    [...source.batchRows].map(([key, row]) => [key, { ...row }]),
  );
  copy.journalRows = new Map(
    [...source.journalRows].map(([key, rows]) => [key, cloneJson(rows)]),
  );
  copy.workStageState = source.workStageState;
  copy.correctionSource = source.correctionSource ? cloneJson(source.correctionSource) : null;
  copy.bootstrapCacheFixture = source.bootstrapCacheFixture
    ? cloneJson(source.bootstrapCacheFixture)
    : null;
  copy.bootstrapCachePersistenceVisible = source.bootstrapCachePersistenceVisible;
  copy.syncCheckpointPersistenceVisible = source.syncCheckpointPersistenceVisible;
  copy.syncCheckpoint = source.syncCheckpoint ? cloneJson(source.syncCheckpoint) : null;
  copy.offlineLeaseQuarantined = source.offlineLeaseQuarantined;
  copy.restoreTransactionSnapshotOnFailure = source.restoreTransactionSnapshotOnFailure;
  return copy;
}

/** A process-local SecureStore adapter over a copied durable byte snapshot. */
function freshProcessSecretStore(snapshot: ReadonlyMap<string, string>) {
  const state = new Map<string, string>([...snapshot].map(([key, value]) => [key, `${value}`]));
  const get = jest.fn(async (key: string, ..._metadata: unknown[]) => state.get(key) ?? null);
  const set = jest.fn(async (key: string, value: string, ..._metadata: unknown[]) => {
    state.set(key, value);
  });
  const remove = jest.fn(async (key: string) => {
    state.delete(key);
  });
  return {
    state,
    store: { get, set, remove } satisfies RuntimeTestSecretStore,
  };
}

function pendingEvidenceDraft(): WorkExecutionDraft {
  const now = '2026-08-05T00:00:00.000Z';
  const localId = '00000000-0000-4000-8000-000000000020';
  return {
    ...startDraft({
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
      localId,
      workOrderId: localId,
      baseVersion: '7',
      title: 'Restart-safe evidence work',
      assetName: 'Bilge pump',
      checklistItems: [{
        id: '00000000-0000-4000-8000-000000000021',
        description: 'Verify isolation',
        expectedCompleted: false,
      }],
      meteredPartId: '00000000-0000-4000-8000-000000000022',
      meterExpectedVersion: 3,
      updatedAt: now,
    }, now),
    status: 'PENDING_EVIDENCE',
    evidence: {
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
      workOrderId: localId,
      localId: '00000000-0000-4000-8000-000000000023',
      clientEvidenceId: '00000000-0000-4000-8000-000000000023',
      idempotencyKey: '00000000-0000-4000-8000-000000000023',
      opaqueFileName: '00000000-0000-4000-8000-000000000023.bin',
      mimeType: 'image/jpeg',
      plaintextSha256: 'a'.repeat(64),
      plaintextByteSize: 4,
      ciphertextByteSize: 32,
      state: 'READY',
      createdAt: now,
    },
  };
}

function readySnapshot(runtime: ProductionMobileRuntime, patch: Record<string, unknown> = {}) {
  const selectedDraft = patch.draft && typeof patch.draft === 'object' && 'localId' in patch.draft
    ? patch.draft as WorkExecutionDraft
    : null;
  return {
    ...runtime.getSnapshot(),
    phase: 'READY' as const,
    online: true,
    accountAccess: fullAccess,
    accountAccessRevision: ACCOUNT_REVISION_R1,
    writeAuthority: 'FULL' as const,
    ...(selectedDraft ? {
      activeFacility: { id: selectedDraft.facilityId, name: 'Vessel A' },
      selectedWorkLocalId: selectedDraft.localId,
      cachedWork: selectedDraft,
      workItems: [selectedDraft],
    } : {}),
    ...patch,
  };
}

function terminalReceiptFor(overrides: Partial<TerminalWorkReceipt> = {}): TerminalWorkReceipt {
  return {
    companyId: ids.companyId,
    principalId: ids.principalId,
    authzVersion: ids.authzVersion,
    authorizationRevision: bootstrap.authorizationRevision,
    facilityId: ids.facilityId,
    localId: '00000000-0000-4000-8000-000000000020',
    workOrderId: '00000000-0000-4000-8000-000000000020',
    correctionForOperationId: null,
    batchId: '00000000-0000-4000-8000-000000000021',
    schemaVersion: 1,
    createdAt: '2026-08-05T00:00:00.000Z',
    ...overrides,
  };
}

function armTerminalReceiptFixture(
  database: RuntimeEvidenceDatabase,
  receipt: TerminalWorkReceipt,
  input: { runtimeState?: string; convergenceState?: string } = {},
): void {
  database.terminalReceiptFixture = {
    company_id: receipt.companyId,
    principal_id: receipt.principalId,
    authz_version: receipt.authzVersion,
    authorization_revision: receipt.authorizationRevision,
    facility_id: receipt.facilityId,
    local_id: receipt.localId,
    work_order_id: receipt.workOrderId,
    correction_for_operation_id: receipt.correctionForOperationId,
    batch_id: receipt.batchId,
    schema_version: receipt.schemaVersion,
    created_at: receipt.createdAt,
  };
  database.terminalBatchFixture = {
    company_id: receipt.companyId,
    principal_id: receipt.principalId,
    authz_version: receipt.authzVersion,
    authorization_revision: receipt.authorizationRevision,
    facility_id: receipt.facilityId,
    operation_count: 1,
    runtime_state: input.runtimeState ?? 'TERMINAL',
    convergence_state: input.convergenceState ?? 'CONVERGED',
  };
  database.terminalJournalFixtures = [{
    op_id: `${receipt.batchId}-operation`,
    company_id: receipt.companyId,
    principal_id: receipt.principalId,
    authz_version: receipt.authzVersion,
    facility_id: receipt.facilityId,
    schema_version: receipt.schemaVersion,
    operation_type: 'WORK_ORDER_COMPLETION_SUBMIT',
    entity_type: 'WorkOrder',
    entity_id: receipt.workOrderId,
    correction_for_operation_id: null,
    status: 'APPLIED',
  }];
}

const LOGOUT_STEP_ERRORS: Readonly<Record<Exclude<MobileLogoutRetryStep, 'SERVER'>, MobileLogoutErrorCode>> = {
  PENDING_QUEUE: 'PENDING_QUEUE_FREEZE_FAILED',
  EVIDENCE: 'EVIDENCE_LIFECYCLE_FREEZE_FAILED',
  SESSION_SECRET: 'REFRESH_TOKEN_REMOVE_FAILED',
  SIGNING_KEY: 'SIGNING_KEY_LOCK_FAILED',
  QUERY_SCOPE: 'QUERY_SCOPE_CLEAR_FAILED',
  VAULT: 'VAULT_LOCK_FAILED',
};

function logoutResult(input: {
  errorCode?: MobileLogoutErrorCode | null;
  pending?: readonly MobileLogoutRetryStep[];
  pendingPreserved?: boolean;
  recovery?: MobileLogoutRecoveryHandle | null;
  serverStatus?: MobileLogoutResult['steps']['server']['status'];
} = {}): MobileLogoutResult {
  const pending = new Set(input.pending ?? []);
  const local = (step: Exclude<MobileLogoutRetryStep, 'SERVER'>) => pending.has(step)
    ? { status: 'FAILED' as const, errorCode: LOGOUT_STEP_ERRORS[step] }
    : { status: 'COMPLETED' as const, errorCode: null };
  const serverStatus = input.serverStatus ?? 'CONFIRMED';
  const enumerable = {
    localClosed: [...pending].every((step) => step === 'SERVER'),
    pendingPreserved: input.pendingPreserved ?? true,
    serverConfirmed: serverStatus === 'CONFIRMED',
    serverUnconfirmed: serverStatus !== 'CONFIRMED',
    errorCode: input.errorCode ?? null,
    steps: {
      pendingQueue: local('PENDING_QUEUE'),
      evidence: local('EVIDENCE'),
      sessionSecret: local('SESSION_SECRET'),
      signingKey: local('SIGNING_KEY'),
      queryScope: local('QUERY_SCOPE'),
      vault: local('VAULT'),
      server: {
        status: serverStatus,
        errorCode: serverStatus === 'CONFIRMED'
          ? null
          : serverStatus === 'TIMED_OUT' ? 'SERVER_LOGOUT_TIMEOUT' as const : 'SERVER_LOGOUT_UNCONFIRMED' as const,
      },
    },
  } as MobileLogoutResult;
  Object.defineProperty(enumerable, 'recovery', {
    enumerable: false,
    value: input.recovery ?? null,
  });
  return enumerable;
}

function armScopedLogoutRuntime(runtime: ProductionMobileRuntime) {
  const database = new RuntimeEvidenceDatabase();
  const serverLogout = jest.fn(async () => undefined);
  const clearQueryScope = jest.fn(async () => undefined);
  const lock = jest.fn(async () => undefined);
  Object.assign(runtime as unknown as Record<string, unknown>, {
    snapshot: readySnapshot(runtime, {
      principal: me.principal,
      activeFacility: { id: ids.facilityId, name: 'Vessel A' },
      leaseState: 'VALID',
      leaseExpiresAt: bootstrap.leases[0]!.lease.expiresAt,
    }),
    vault: {
      database,
      databaseName: 'neryth-logout.db',
      vaultId: '10000000-0000-4000-8000-000000000001',
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock,
    },
    bootstrap,
    loginDeviceId: ids.deviceId,
    authorization: {
      principal: bootstrap.principal,
      lease: bootstrap.leases[0]!.lease,
      leaseToken: 'signed-lease',
      deviceId: ids.deviceId,
      clock: { permits: () => true, trustedNowMs: () => Date.parse('2026-08-06T00:00:00.000Z') },
      killSwitches: bootstrap.killSwitches,
    },
    session: {
      currentState: () => 'AUTHENTICATED',
      currentAccessToken: () => 'mobile-access-token',
      currentAccountAccess: () => fullAccess,
      currentAccountAccessRevision: () => ACCOUNT_REVISION_R1,
      captureGeneration: () => 1,
      isGenerationCurrent: () => true,
      logoutIfGeneration: jest.fn(async () => true),
    },
    api: { logout: serverLogout },
    signer: { destroy: jest.fn() },
  });
  runtime.registerQueryScopeCleaner(clearQueryScope);
  return { clearQueryScope, database, lock, serverLogout };
}

function pendingAuthorityMarkerBytes(
  vaultSlot = '10000000-0000-4000-8000-000000000001',
): string {
  return JSON.stringify({
    version: 1,
    nonce: '20000000-0000-4000-8000-000000000001',
    vaultSlot,
    companyId: ids.companyId,
    principalId: ids.principalId,
    authzVersion: bootstrap.principal.authzVersion,
    authorizationRevision: bootstrap.authorizationRevision,
    accountAccessRevision: bootstrap.accountAccessRevision,
    role: bootstrap.principal.role,
    assignedFacilityIds: [...bootstrap.principal.assignedFacilityIds].sort(),
    authorityFingerprint: '1'.repeat(64),
  });
}

function armEvidenceRuntime(
  runtime: ProductionMobileRuntime,
  database: RuntimeEvidenceDatabase,
  draft: WorkExecutionDraft,
) {
  const vault = {
    database,
    databaseName: 'neryth-test.db',
    vaultId: '10000000-0000-4000-8000-000000000001',
    scope: { companyId: ids.companyId, principalId: ids.principalId },
    lock: jest.fn(async () => undefined),
  };
  Object.assign(runtime as unknown as Record<string, unknown>, {
    snapshot: {
      ...runtime.getSnapshot(),
      phase: 'READY',
      online: true,
      principal: me.principal,
      activeFacility: { id: ids.facilityId, name: 'Vessel A' },
      selectedWorkLocalId: draft.localId,
      cachedWork: draft,
      workItems: [draft],
      draft,
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
      writeAuthority: 'FULL',
    },
    vault,
    api: {},
    bootstrap,
    loginDeviceId: ids.deviceId,
    session: {
      currentAccountAccess: () => fullAccess,
      currentAccountAccessRevision: () => ACCOUNT_REVISION_R1,
    },
    authorization: {
      principal: bootstrap.principal,
      lease: bootstrap.leases[0]!.lease,
      deviceId: ids.deviceId,
      leaseToken: 'signed-lease',
      clock: { permits: () => true, trustedNowMs: () => Date.parse('2026-08-06T00:00:00.000Z') },
      killSwitches: bootstrap.killSwitches,
    },
    signer: { signOperation: () => 'A'.repeat(86), destroy: jest.fn() },
  });
  // A durable work draft without its matching bootstrap graph is an
  // intentionally incoherent fixture. Seed the prior graph before an
  // authority refresh so revision retirement can distinguish an equivalent
  // refresh from a new wire partition.
  if (database.workPayload !== null && database.bootstrapCacheFixture === null) {
    database.bootstrapCacheFixture = {
      bootstrap_json: JSON.stringify(bootstrap),
      received_monotonic_ms: 0,
      cached_at: '2026-08-05T00:00:00.000Z',
      quarantined_at: null,
      account_access_mode: fullAccess.mode,
      account_access_revision: ACCOUNT_REVISION_R1,
    };
  }
  database.workSelection = {
    company_id: draft.companyId,
    principal_id: draft.principalId,
    authz_version: draft.authzVersion,
    facility_id: draft.facilityId,
    selected_work_local_id: draft.localId,
    revision: 1,
    updated_at: draft.updatedAt,
  };
  return vault;
}

async function armFinalSealReceiptRuntime(): Promise<{
  database: RuntimeEvidenceDatabase;
  runtime: ProductionMobileRuntime;
  draft: WorkExecutionDraft;
  penultimateBatchId: string;
  operationIds: readonly string[];
  kick: jest.Mock;
}> {
  const database = new RuntimeEvidenceDatabase();
  const penultimateBatchId = '00000000-0000-4000-8000-000000000060';
  const operationIds = [
    '00000000-0000-4000-8000-000000000061',
    '00000000-0000-4000-8000-000000000062',
    '00000000-0000-4000-8000-000000000063',
    '00000000-0000-4000-8000-000000000064',
    '00000000-0000-4000-8000-000000000065',
  ] as const;
  const base = pendingEvidenceDraft();
  const evidenceItem = base.evidence!;
  const draft: WorkExecutionDraft = {
    ...base,
    status: 'ACCEPTED',
    batchId: penultimateBatchId,
    checklist: base.checklist.map((item) => ({ ...item, answer: 'YES' as const })),
    meter: base.meter ? { ...base.meter, value: '12' } : null,
    remoteAttachmentId: RUNTIME_ATTACHMENT_ID,
    remoteAttachmentIds: [{ evidenceLocalId: evidenceItem.localId, attachmentId: RUNTIME_ATTACHMENT_ID }],
    submissionOperationIds: [...operationIds],
    submissionBatchIds: [penultimateBatchId],
    submissionStage: 1,
  };
  await persistWorkDraft(database, draft);
  database.syncReceipts.set(penultimateBatchId, { state: 'TERMINAL', change_state: 'CONVERGED' });
  database.batchRows.set(penultimateBatchId, {
    company_id: draft.companyId,
    principal_id: draft.principalId,
    authz_version: draft.authzVersion,
    facility_id: draft.facilityId,
    authorization_revision: bootstrap.authorizationRevision,
    operation_count: 1,
    runtime_state: 'TERMINAL',
    convergence_state: 'CONVERGED',
  });
  database.journalRows.set(penultimateBatchId, [{
    op_id: operationIds[1],
    batch_id: penultimateBatchId,
    company_id: draft.companyId,
    principal_id: draft.principalId,
    authz_version: draft.authzVersion,
    facility_id: draft.facilityId,
    schema_version: 1,
    operation_type: 'CHECKLIST_ITEM_CAS',
    entity_type: 'WorkOrderChecklist',
    entity_id: draft.checklist[0]!.id,
    correction_for_operation_id: null,
    status: 'APPLIED',
  }]);
  database.submissionStages.set(1, {
    state: 'SEALED',
    operation_ids_json: JSON.stringify([operationIds[1]]),
    batch_id: penultimateBatchId,
  });
  database.submissionStages.set(2, {
    state: 'QUEUED',
    operation_ids_json: JSON.stringify(operationIds.slice(2)),
    batch_id: null,
  });
  const runtime = new ProductionMobileRuntime({ ...dependencies({}).dependencies, wallNow: Date.now });
  armEvidenceRuntime(runtime, database, draft);
  const kick = jest.fn(async (batchId: string) => {
    const batch = database.batchRows.get(batchId);
    if (!batch || database.terminalReceiptFixture?.batch_id !== batchId) {
      throw new Error('TEST_FINAL_BATCH_NOT_SEALED');
    }
    database.batchRows.set(batchId, {
      ...batch,
      runtime_state: 'TERMINAL',
      convergence_state: 'CONVERGED',
    });
    database.syncReceipts.set(batchId, { state: 'TERMINAL', change_state: 'CONVERGED' });
    for (const row of database.journalRows.get(batchId) ?? []) row.status = 'APPLIED';
  });
  Object.assign(runtime as unknown as Record<string, unknown>, {
    syncEngine: { kick },
  });
  return { database, runtime, draft, penultimateBatchId, operationIds, kick };
}

async function armWorkSelectionRuntime(
  runtime: ProductionMobileRuntime,
  database: RuntimeEvidenceDatabase,
  drafts: readonly WorkExecutionDraft[],
) {
  for (const draft of drafts) await persistWorkDraft(database, draft);
  database.authorizationFixture = true;
  const workItems: CachedAssignedWork[] = drafts.map((draft) => ({
    companyId: draft.companyId,
    principalId: draft.principalId,
    authzVersion: draft.authzVersion,
    facilityId: draft.facilityId,
    localId: draft.localId,
    workOrderId: draft.workOrderId,
    baseVersion: draft.baseVersion,
    title: draft.title,
    assetName: draft.assetName,
    checklistItems: draft.checklist.map(({ id, description, expectedCompleted }) => ({
      id, description, expectedCompleted,
    })),
    meteredPartId: draft.meter?.partId ?? null,
    meterExpectedVersion: draft.meter?.expectedVersion ?? null,
    updatedAt: draft.updatedAt,
  }));
  const vault = {
    database,
    databaseName: 'neryth-work-selection.db',
    vaultId: '10000000-0000-4000-8000-000000000001',
    scope: { companyId: ids.companyId, principalId: ids.principalId },
    lock: jest.fn(async () => undefined),
  };
  const session = {
    currentAccountAccess: () => fullAccess,
    currentAccountAccessRevision: () => ACCOUNT_REVISION_R1,
  };
  Object.assign(runtime as unknown as Record<string, unknown>, {
    snapshot: readySnapshot(runtime, {
      principal: me.principal,
      activeFacility: { id: ids.facilityId, name: 'Vessel A' },
      selectedWorkLocalId: null,
      workSelectionRevision: null,
      cachedWork: null,
      workItems,
      draft: null,
    }),
    vault,
    bootstrap,
    loginDeviceId: ids.deviceId,
    session,
    authorization: {
      principal: bootstrap.principal,
      lease: bootstrap.leases[0]!.lease,
      deviceId: ids.deviceId,
      leaseToken: 'signed-lease',
      clock: { permits: () => true, trustedNowMs: () => Date.parse('2026-08-06T00:00:00.000Z') },
    },
  });
  return { session, vault, workItems };
}

function retryableSyncAttention(): Extract<MobileInboxItem, { kind: 'SYNC_ATTENTION' }> {
  return {
    kind: 'SYNC_ATTENTION',
    recordId: '00000000-0000-4000-8000-000000000151',
    entityType: 'WorkOrder',
    entityId: '00000000-0000-4000-8000-000000000152',
    state: 'RETRYABLE',
    baseVersion: '7',
    errorCode: 'SYNC_RETRYABLE',
    retryAt: '2026-08-27T12:00:00.000Z',
    updatedAt: '2026-08-27T11:00:00.000Z',
    allowedActions: ['RETRY', 'DEFER'],
  };
}

function durableRecoveryReceipt(command: MobileSyncRecoveryCommand) {
  const processedAt = '2026-08-27T12:01:00.000Z';
  return Object.freeze({
    receiptHash: 'a'.repeat(64),
    requestHash: 'b'.repeat(64),
    responseHash: 'c'.repeat(64),
    receivedAt: processedAt,
    response: Object.freeze({
      operationId: command.operationId,
      action: command.action,
      outcome: command.action === 'RETRY' ? 'REQUEUED' as const : 'DEFERRED' as const,
      state: command.expectedState,
      baseVersion: command.expectedBaseVersion,
      availableAt: processedAt,
      processedAt,
      terminal: false,
      replayed: false,
    }),
  });
}

const facilityBId = '00000000-0000-4000-8000-000000000006';
const facilityBLeaseId = '00000000-0000-4000-8000-000000000007';
const facilityB = {
  id: facilityBId,
  name: 'Hangar B',
  manifest: {
    ...me.facilities[0]!.manifest,
    facilityId: facilityBId,
    sector: 'AVIATION' as const,
    terminology: { asset: 'Aircraft component' },
  },
};
const facilityBLease = {
  ...bootstrap.leases[0]!.lease,
  leaseId: facilityBLeaseId,
  facilityId: facilityBId,
};
const multiFacilityBootstrap = {
  ...bootstrap,
  principal: {
    ...bootstrap.principal,
    assignedFacilityIds: [ids.facilityId, facilityBId],
  },
  facilities: [bootstrap.facilities[0]!, facilityB],
  leases: [
    bootstrap.leases[0]!,
    {
      ...bootstrap.leases[0]!,
      lease: facilityBLease,
    },
  ],
};

function armFacilitySwitchRuntime(input: {
  database?: RuntimeEvidenceDatabase;
  queryCleaner?: () => Promise<void>;
  refreshLease?: jest.Mock;
  secrets?: Map<string, string>;
  secretStore?: RuntimeTestSecretStore;
  credentialStoreProcessScope?: object;
  vaultId?: string;
} = {}) {
  const database = input.database ?? new RuntimeEvidenceDatabase();
  database.authorizationFixture = true;
  database.authorizationPrincipal = multiFacilityBootstrap.principal;
  database.leaseFixtures.set(ids.facilityId, bootstrap.leases[0]!.lease);
  database.leaseFixtures.set(facilityBId, facilityBLease);
  if (!database.bootstrapCacheFixture) {
    database.bootstrapCacheFixture = {
      bootstrap_json: JSON.stringify(multiFacilityBootstrap),
      received_monotonic_ms: 900,
      cached_at: '2026-08-27T09:00:00.000Z',
      quarantined_at: null,
      account_access_mode: multiFacilityBootstrap.accountAccess.mode,
      account_access_revision: multiFacilityBootstrap.accountAccessRevision,
    };
  }
  database.facilitySelection = {
    company_id: ids.companyId,
    principal_id: ids.principalId,
    authz_version: 7,
    facility_id: ids.facilityId,
    revision: 1,
    updated_at: '2026-08-27T09:00:00.000Z',
  };
  const vaultId = input.vaultId ?? '10000000-0000-4000-8000-000000000001';
  const runtimeDependencies = (input.secretStore
    ? dependencies({ secretStore: input.secretStore })
    : dependencies({
      secrets: new Map([
        [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
        ['neryth.active-vault-slot.v1', JSON.stringify({
          version: 2, slot: vaultId, slots: [vaultId], offlineDeny: null,
        })],
        ...(input.secrets ? [...input.secrets.entries()] : []),
      ]),
    })).dependencies;
  const authoritativeMe = jest.fn<Promise<MobileMeV2Response>, []>(async () => multiFacilityBootstrap);
  const authoritativeBootstrap = jest.fn<Promise<MobileBootstrapV2Response>, []>(async () => multiFacilityBootstrap);
  const runtime = new ProductionMobileRuntime({
    ...runtimeDependencies,
    ...(input.credentialStoreProcessScope
      ? { credentialStoreProcessScope: input.credentialStoreProcessScope }
      : {}),
    wallNow: () => Date.parse('2026-08-05T00:00:00.000Z'),
    monotonicNow: () => 1_000,
    createApi: () => ({
      me: authoritativeMe,
      bootstrap: authoritativeBootstrap,
      ...(input.refreshLease ? { refreshLease: input.refreshLease } : {}),
      myWork: async (_facilityId: string, cursor: string | null) => ({
        protocolVersion: 2, schemaVersion: 1, cursor, nextCursor: null, changes: [],
      }),
      logout: async () => undefined,
    }) as never,
  } as never);
  const vault = {
    database,
    databaseName: 'neryth-facility-switch.db',
    vaultId,
    scope: { companyId: ids.companyId, principalId: ids.principalId },
    lock: jest.fn(async () => undefined),
  };
  runtimeDependencies.openVault.mockResolvedValue(vault);
  let sessionAccess: typeof fullAccess | typeof readOnlyAccess = fullAccess;
  let sessionAccessRevision = ACCOUNT_REVISION_R1;
  const session = {
    currentState: () => 'AUTHENTICATED',
    currentAccessToken: () => 'access-token',
    currentAccountAccess: () => sessionAccess,
    currentAccountAccessRevision: () => sessionAccessRevision,
  };
  const signer = { destroy: jest.fn() };
  Object.assign(runtime as unknown as Record<string, unknown>, {
    snapshot: readySnapshot(runtime, {
      principal: multiFacilityBootstrap.principal,
      activeFacility: bootstrap.facilities[0],
      facilitySelection: {
        status: 'SELECTED', selectedFacilityId: ids.facilityId, pendingFacilityId: null, revision: 1,
      },
    }),
    vault,
    bootstrap: multiFacilityBootstrap,
    session,
    api: {},
    loginDeviceId: ids.deviceId,
    authorization: {
      principal: multiFacilityBootstrap.principal,
      lease: bootstrap.leases[0]!.lease,
      leaseToken: 'signed-lease',
      deviceId: ids.deviceId,
      clock: { permits: () => true, trustedNowMs: () => Date.parse('2026-08-06T00:00:00.000Z') },
      killSwitches: bootstrap.killSwitches,
    },
    signer,
    syncEngine: { drainReady: jest.fn() },
  });
  const queryCleaner = jest.fn(input.queryCleaner ?? (async () => undefined));
  runtime.registerQueryScopeCleaner(queryCleaner);
  return {
    authoritativeBootstrap, authoritativeMe, database, queryCleaner, runtime, session, signer, vault,
    setSessionAuthority: (accountAccess: typeof fullAccess | typeof readOnlyAccess, revision: string) => {
      sessionAccess = accountAccess;
      sessionAccessRevision = revision;
    },
  };
}

async function armOnlinePipelineRuntime(input: {
  database?: RuntimeEvidenceDatabase;
  refreshLease?: jest.Mock;
  myWork?: jest.Mock;
} = {}) {
  const signingKeyName = await scopedSecretName('SIGNING_KEY', ids.companyId, ids.principalId);
  const signingMarkerName = await scopedSecretName('PROVISIONING_MARKER', ids.companyId, ids.principalId);
  const refreshLease = input.refreshLease ?? jest.fn(async (requestedFacilityId: string) => ({
    ...multiFacilityBootstrap.leases.find(({ lease }) => lease.facilityId === requestedFacilityId)!,
    accountAccess: multiFacilityBootstrap.accountAccess,
    accountAccessRevision: multiFacilityBootstrap.accountAccessRevision,
    authorizationRevision: multiFacilityBootstrap.authorizationRevision,
  }));
  const armed = armFacilitySwitchRuntime({
    ...(input.database === undefined ? {} : { database: input.database }),
    refreshLease,
    queryCleaner: async () => undefined,
    secrets: new Map([
      [signingKeyName, '01'.repeat(32)],
      [signingMarkerName, 'neryth-signing-v1'],
    ]),
  });
  await (armed.runtime as unknown as {
    bindBiometricSlot(input: {
      slot: string;
      scope: { companyId: string; principalId: string };
      prompt: null;
    }): Promise<void>;
  }).bindBiometricSlot({
    slot: armed.vault.vaultId,
    scope: { companyId: ids.companyId, principalId: ids.principalId },
    prompt: null,
  });
  const myWork = input.myWork ?? jest.fn(async (_facilityId: string, cursor: string | null) => ({
    protocolVersion: 2,
    schemaVersion: 1,
    cursor,
    nextCursor: null,
    changes: [],
  }));
  armed.authoritativeMe.mockResolvedValue(multiFacilityBootstrap as unknown as MobileMeV2Response);
  armed.authoritativeBootstrap.mockResolvedValue(multiFacilityBootstrap as unknown as MobileBootstrapV2Response);
  const api = {
    me: armed.authoritativeMe,
    bootstrap: armed.authoritativeBootstrap,
    refreshLease,
    myWork,
    logout: jest.fn(async () => undefined),
  };
  (armed.runtime as unknown as {
    dependencies: { createApi: (session: unknown) => unknown };
  }).dependencies.createApi = () => api;
  Object.assign(armed.runtime as unknown as Record<string, unknown>, {
    api,
    signer: null,
    evidencePlaintextCleanupConfirmed: true,
  });
  return { ...armed, api, myWork, refreshLease };
}

async function stopOnlineTestRuntime(
  runtime: ProductionMobileRuntime,
  flight?: Promise<unknown>,
): Promise<void> {
  runtime.setForeground(false);
  runtime.setOnline(false);
  await flight?.catch(() => undefined);
}

async function armRealSqliteDisabledUnlockRuntime() {
  const database = new RealSqliteRuntimeDatabase();
  await migrateVault(database);
  await persistBootstrapCache({
    database,
    bootstrap: multiFacilityBootstrap,
    receivedMonotonicMs: 900,
  });
  const slot = '10000000-0000-4000-8000-000000000001';
  const secrets = new Map([
    [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
    [`neryth.vault-slot.${slot}`, '11'.repeat(32)],
    ['neryth.active-vault-slot.v1', JSON.stringify({
      version: 2, slot, slots: [slot], offlineDeny: null,
    })],
  ]);
  const fixture = dependencies({ secrets });
  const disabledMe = {
    ...multiFacilityBootstrap,
    killSwitches: { ...multiFacilityBootstrap.killSwitches, mobileAccessDisabled: true },
  } as unknown as MobileMeV2Response;
  const disabledBootstrap = {
    ...multiFacilityBootstrap,
    killSwitches: { ...multiFacilityBootstrap.killSwitches, mobileAccessDisabled: true },
  } as unknown as MobileBootstrapV2Response;
  const authoritativeMe = jest.fn(async () => disabledMe);
  const authoritativeBootstrap = jest.fn(async () => disabledBootstrap);
  const api = {
    me: authoritativeMe,
    bootstrap: authoritativeBootstrap,
    logout: jest.fn(async () => undefined),
  };
  const runtime = new ProductionMobileRuntime({
    ...fixture.dependencies,
    createApi: () => api as never,
  });
  const vault = {
    database,
    databaseName: 'neryth-real-sqlite-disabled.db',
    vaultId: slot,
    scope: { companyId: ids.companyId, principalId: ids.principalId },
    lock: jest.fn(async () => undefined),
  };
  fixture.dependencies.openVault.mockResolvedValue(vault);
  const session = {
    currentState: () => 'AUTHENTICATED' as const,
    currentAccessToken: () => 'access-token',
    currentAccountAccess: () => fullAccess,
    currentAccountAccessRevision: () => ACCOUNT_REVISION_R1,
  };
  Object.assign(runtime as unknown as Record<string, unknown>, {
    snapshot: readySnapshot(runtime, {
      phase: 'LOCKED',
      online: true,
      principal: multiFacilityBootstrap.principal,
      activeFacility: { id: ids.facilityId, name: 'Vessel A' },
      facilitySelection: {
        status: 'SELECTED', selectedFacilityId: ids.facilityId, pendingFacilityId: null, revision: 1,
      },
      writeAuthority: 'UNKNOWN',
      leaseState: 'NO_LEASE',
    }),
    vault: null,
    bootstrap: multiFacilityBootstrap,
    session,
    api,
    loginDeviceId: ids.deviceId,
    authorityBootstrapRefreshRequired: true,
  });
  return {
    database,
    fixture,
    runtime,
    vault,
    secrets,
    authoritativeMe,
    authoritativeBootstrap,
  };
}

describe('production mobile runtime cold start', () => {
  it('quarantines the old real-SQL graph and publishes ACCESS_DISABLED without reinserting a disabled lease', async () => {
    const armed = await armRealSqliteDisabledUnlockRuntime();
    const configure = jest.spyOn(
      armed.runtime as unknown as { configureUnlockedRuntime: (...args: any[]) => Promise<boolean> },
      'configureUnlockedRuntime',
    );

    try {
      let unlockError: unknown = null;
      try { await armed.runtime.unlock(); } catch (error) { unlockError = error; }
      if (unlockError) throw unlockError;

      expect(configure).toHaveBeenCalled();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'ACCESS_DISABLED',
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        errorCode: 'MOBILE_ACCESS_DISABLED',
      });
      const cache = await armed.database.getFirstAsync<{
        quarantined_at: string | null;
        quarantine_reason: string | null;
      }>(
        `SELECT quarantined_at,quarantine_reason FROM runtime_bootstrap_cache
         WHERE company_id=? AND principal_id=?`,
        ids.companyId,
        ids.principalId,
      );
      expect(cache).toMatchObject({
        quarantined_at: expect.any(String),
        quarantine_reason: 'MOBILE_ACCESS_DISABLED',
      });
      const lease = await armed.database.getFirstAsync<{ quarantined_at: string | null }>(
        `SELECT quarantined_at FROM offline_lease
         WHERE lease_id=?`,
        ids.leaseId,
      );
      expect(lease?.quarantined_at).toEqual(expect.any(String));
      expect(armed.authoritativeMe).toHaveBeenCalledTimes(1);
      expect(armed.authoritativeBootstrap).toHaveBeenCalledTimes(1);
    } finally {
      configure.mockRestore();
      await armed.database.closeAsync();
    }
  });

  it('leaves a central no-vault pending-authority marker before bootstrap failure blocks relaunch', async () => {
    const armed = await armRealSqliteDisabledUnlockRuntime();
    const pendingAuthorityKey = 'neryth.pending-authority.v1';
    let markBootstrapStarted!: () => void;
    let releaseBootstrap!: () => void;
    const bootstrapStarted = new Promise<void>((resolve) => { markBootstrapStarted = resolve; });
    const bootstrapGate = new Promise<void>((resolve) => { releaseBootstrap = resolve; });
    armed.authoritativeBootstrap.mockImplementationOnce(async () => {
      markBootstrapStarted();
      await bootstrapGate;
      throw new MobileTransportError();
    });

    try {
      const unlock = armed.runtime.unlock().then(
        () => ({ error: null as unknown }),
        (error: unknown) => ({ error }),
      );
      await bootstrapStarted;
      expect(armed.secrets.get(pendingAuthorityKey)).toEqual(expect.any(String));
      releaseBootstrap();
      const unlockOutcome = await unlock;
      expect(unlockOutcome.error).toEqual(expect.objectContaining({
        message: 'MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED',
      }));

      const replacementSecrets = freshProcessSecretStore(armed.secrets).store;
      const replacement = new ProductionMobileRuntime({
        ...armed.fixture.dependencies,
        secretStore: replacementSecrets,
        createApi: () => ({
          me: armed.authoritativeMe,
          bootstrap: armed.authoritativeBootstrap,
          logout: jest.fn(async () => undefined),
        }) as never,
      });
      replacement.setOnline(false);
      await replacement.start();
      expect(replacement.getSnapshot()).toMatchObject({
        phase: 'LOCKED_OFFLINE',
        principal: null,
        activeFacility: null,
        workItems: [],
        cachedWork: null,
        draft: null,
        assignedProjectionState: 'UNAVAILABLE',
        errorCode: 'MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED',
      });
      await expect(replacement.unlock()).rejects.toThrow('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED');
      expect(armed.fixture.dependencies.openVault).not.toHaveBeenCalled();
      const cache = await armed.database.getFirstAsync<{ quarantined_at: string | null }>(
        `SELECT quarantined_at FROM runtime_bootstrap_cache WHERE company_id=? AND principal_id=?`,
        ids.companyId,
        ids.principalId,
      );
      expect(cache?.quarantined_at).toBeNull();
    } finally {
      releaseBootstrap();
      await armed.database.closeAsync();
    }
  });

  it('maps an exact /me MOBILE_ACCESS_DISABLED 403 to terminal access denial over real SQLite', async () => {
    const armed = await armRealSqliteDisabledUnlockRuntime();
    armed.authoritativeMe.mockRejectedValueOnce(
      new MobileApiError(403, 'MOBILE_ACCESS_DISABLED', 'private disabled detail', null),
    );
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      vault: armed.vault,
      authorityBootstrapRefreshRequired: false,
      evidencePlaintextCleanupConfirmed: true,
      snapshot: readySnapshot(armed.runtime, {
        principal: multiFacilityBootstrap.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A' },
        facilitySelection: {
          status: 'SELECTED', selectedFacilityId: ids.facilityId, pendingFacilityId: null, revision: 1,
        },
      }),
    });

    try {
      await expect(armed.runtime.resumeOnline()).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'ACCESS_DISABLED',
        onlineSyncState: 'BLOCKED',
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        activeFacility: null,
        workItems: [],
        cachedWork: null,
        draft: null,
        errorCode: 'MOBILE_ACCESS_DISABLED',
      });
      expect(armed.authoritativeBootstrap).not.toHaveBeenCalled();
      const cache = await armed.database.getFirstAsync<{ quarantined_at: string | null; quarantine_reason: string | null }>(
        `SELECT quarantined_at,quarantine_reason FROM runtime_bootstrap_cache
         WHERE company_id=? AND principal_id=?`,
        ids.companyId,
        ids.principalId,
      );
      expect(cache).toMatchObject({
        quarantined_at: expect.any(String),
        quarantine_reason: 'MOBILE_ACCESS_DISABLED',
      });
      const lease = await armed.database.getFirstAsync<{ quarantined_at: string | null }>(
        `SELECT quarantined_at FROM offline_lease WHERE lease_id=?`,
        ids.leaseId,
      );
      expect(lease?.quarantined_at).toEqual(expect.any(String));
    } finally {
      await armed.database.closeAsync();
    }
  });

  it('maps an exact /bootstrap MOBILE_ACCESS_DISABLED 403 without writing a disabled candidate lease', async () => {
    const armed = await armRealSqliteDisabledUnlockRuntime();
    armed.authoritativeMe.mockResolvedValueOnce(multiFacilityBootstrap as unknown as MobileMeV2Response);
    armed.authoritativeBootstrap.mockRejectedValueOnce(
      new MobileApiError(403, 'MOBILE_ACCESS_DISABLED', 'private disabled detail', null),
    );
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      vault: armed.vault,
      authorityBootstrapRefreshRequired: false,
      evidencePlaintextCleanupConfirmed: true,
      snapshot: readySnapshot(armed.runtime, {
        principal: multiFacilityBootstrap.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A' },
        facilitySelection: {
          status: 'SELECTED', selectedFacilityId: ids.facilityId, pendingFacilityId: null, revision: 1,
        },
      }),
    });

    try {
      await expect(armed.runtime.resumeOnline()).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'ACCESS_DISABLED',
        onlineSyncState: 'BLOCKED',
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        activeFacility: null,
        workItems: [],
        cachedWork: null,
        draft: null,
        errorCode: 'MOBILE_ACCESS_DISABLED',
      });
      const cache = await armed.database.getFirstAsync<{ quarantined_at: string | null; quarantine_reason: string | null }>(
        `SELECT quarantined_at,quarantine_reason FROM runtime_bootstrap_cache
         WHERE company_id=? AND principal_id=?`,
        ids.companyId,
        ids.principalId,
      );
      expect(cache).toMatchObject({
        quarantined_at: expect.any(String),
        quarantine_reason: 'MOBILE_ACCESS_DISABLED',
      });
    } finally {
      await armed.database.closeAsync();
    }
  });

  it('forwards the disposable camera fixture through the production factory', () => {
    const captureCameraFixture = jest.fn<CameraCapturedPicture, []>(() => ({
      uri: 'file:///fixture.jpg',
      width: 16,
      height: 16,
      format: 'jpg',
    }));
    const runtime = createProductionMobileRuntime({
      apiOrigin: undefined,
      openVault: async () => { throw new Error('unused'); },
      platform: 'ANDROID',
      deviceName: 'Android E2E',
      captureCameraFixture,
    });

    expect(runtime.cameraCaptureOverride()).toBe(captureCameraFixture);
  });

  it.each([
    {
      outcome: 'RESTRICTED' as const,
      response: {
        outcome: 'RESTRICTED' as const,
        accountAccess: blockedAccess,
        accountAccessRevision: ACCOUNT_REVISION_R2,
      },
      phase: 'ACCOUNT_ACTION_REQUIRED',
    },
    {
      outcome: 'PRIVACY_ONLY' as const,
      response: {
        outcome: 'PRIVACY_ONLY' as const,
        privacyStatusToken: 'privacy-secret-token',
        tokenType: 'Bearer' as const,
        expiresInSeconds: 300,
        access: 'PRIVACY_STATUS_ONLY' as const,
      },
      phase: 'PRIVACY_STATUS_ONLY',
    },
  ])('keeps $outcome outside the normal session and encrypted vault', async ({ response, phase }) => {
    const fixture = dependencies({ secrets: new Map() });
    const meCall = jest.fn(async () => me);
    const bootstrapCall = jest.fn(async () => bootstrap);
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: {
        discoverWorkspace: async () => ({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' }),
        challenge: async () => ({ challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
        login: async () => response,
        me: meCall,
        bootstrap: bootstrapCall,
      } as never,
      randomId: () => '10000000-0000-4000-8000-000000000011',
    });
    const adopt = jest.spyOn(
      (runtime as unknown as {
        biometricVault: { adoptSigningEnrollment: (...args: never[]) => Promise<unknown> };
      }).biometricVault,
      'adoptSigningEnrollment',
    );

    await runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'secret' });

    expect(runtime.getSnapshot()).toMatchObject({ phase, principal: null, writeAuthority: 'FROZEN' });
    expect(meCall).not.toHaveBeenCalled();
    expect(bootstrapCall).not.toHaveBeenCalled();
    expect(adopt).not.toHaveBeenCalled();
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
    expect(fixture.writes.some(({ key }) => key === ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('privacy-secret-token');
    expect((runtime as unknown as { privacyStatusToken: string | null }).privacyStatusToken)
      .toBe(response.outcome === 'PRIVACY_ONLY' ? 'privacy-secret-token' : null);
    expect('getPrivacyStatusAccessToken' in runtime).toBe(false);
    adopt.mockRestore();
  });

  it.each(['discover', 'challenge'] as const)(
    'settles a pre-login %s sign-in on background and allows a fresh active attempt',
    async (blockedStep) => {
      let release!: () => void;
      let markBlockedStarted!: () => void;
      const blocked = new Promise<void>((resolve) => { markBlockedStarted = resolve; });
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let discoverCalls = 0;
      let challengeCalls = 0;
      const discoverWorkspace = jest.fn(async () => {
        discoverCalls += 1;
        if (blockedStep === 'discover' && discoverCalls === 1) {
          markBlockedStarted();
          await gate;
        }
        return { workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' as const };
      });
      const challenge = jest.fn(async () => {
        challengeCalls += 1;
        if (blockedStep === 'challenge' && challengeCalls === 1) {
          markBlockedStarted();
          await gate;
        }
        return {
          challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60,
          integrityVerification: 'METADATA_ONLY' as const,
        };
      });
      const login = jest.fn(async () => ({
        outcome: 'RESTRICTED' as const,
        accountAccess: blockedAccess,
        accountAccessRevision: ACCOUNT_REVISION_R2,
      }));
      const fixture = dependencies({ secrets: new Map() });
      const runtime = new ProductionMobileRuntime({
        ...fixture.dependencies,
        authGateway: { discoverWorkspace, challenge, login } as never,
      });

      const staleAttempt = runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'secret' });
      await blocked;
      runtime.setForeground(false);
      release();
      await staleAttempt;

      expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', principal: null });
      expect(runtime.getSnapshot().phase).not.toBe('AUTHENTICATING');
      expect(login).not.toHaveBeenCalled();
      if (blockedStep === 'discover') expect(challenge).not.toHaveBeenCalled();

      runtime.setForeground(true);
      await runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'secret' });

      expect(discoverCalls).toBe(2);
      expect(challengeCalls).toBe(blockedStep === 'challenge' ? 2 : 1);
      expect(login).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot()).toMatchObject({ phase: 'ACCOUNT_ACTION_REQUIRED' });
    },
  );

  it('settles a pre-login SecureStore read on background instead of leaving AUTHENTICATING published', async () => {
    const locatorKey = 'neryth.active-vault-slot.v1';
    const secrets = new Map<string, string>();
    let release!: () => void;
    let markReadStarted!: () => void;
    const readGate = new Promise<void>((resolve) => { release = resolve; });
    const readStarted = new Promise<void>((resolve) => { markReadStarted = resolve; });
    let locatorReads = 0;
    const secretStore: RuntimeTestSecretStore = {
      get: jest.fn(async (key) => {
        if (key === locatorKey && locatorReads++ === 0) {
          markReadStarted();
          await readGate;
        }
        return secrets.get(key) ?? null;
      }),
      set: jest.fn(async (key, value) => { secrets.set(key, value); }),
      remove: jest.fn(async (key) => { secrets.delete(key); }),
    };
    const login = jest.fn(async () => ({
      outcome: 'RESTRICTED' as const,
      accountAccess: blockedAccess,
      accountAccessRevision: ACCOUNT_REVISION_R2,
    }));
    const fixture = dependencies({ secretStore, secrets });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: {
        discoverWorkspace: async () => ({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' as const }),
        challenge: async () => ({
          challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60,
          integrityVerification: 'METADATA_ONLY' as const,
        }),
        login,
      } as never,
    });

    const staleAttempt = runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'secret' });
    await readStarted;
    runtime.setForeground(false);
    release();
    await staleAttempt;

    expect(login).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', principal: null });
    expect(runtime.getSnapshot().phase).not.toBe('AUTHENTICATING');

    runtime.setForeground(true);
    await runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'secret' });
    expect(login).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot().phase).toBe('ACCOUNT_ACTION_REQUIRED');
  });

  it('durably commits a SESSION login while backgrounded before resuming API and signing work', async () => {
    let releaseLogin!: () => void;
    let markLoginStarted!: () => void;
    const loginGate = new Promise<void>((resolve) => { releaseLogin = resolve; });
    const loginStarted = new Promise<void>((resolve) => { markLoginStarted = resolve; });
    const loginResponse = {
      outcome: 'SESSION' as const,
      accessToken: 'access-login',
      refreshToken: 'refresh-login',
      tokenType: 'Bearer' as const,
      expiresInSeconds: 900,
      deviceId: ids.deviceId,
      deviceSessionId: '00000000-0000-0000-0000-000000000207',
      integrityVerification: 'METADATA_ONLY' as const,
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    };
    const secrets = new Map<string, string>();
    const fixture = dependencies({ secrets });
    const login = jest.fn(async () => {
      markLoginStarted();
      await loginGate;
      return loginResponse;
    });
    const meCall = jest.fn(async () => me);
    const bootstrapCall = jest.fn(async () => bootstrap);
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: {
        discoverWorkspace: async () => ({
          workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' as const,
        }),
        challenge: async () => ({
          challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60,
          integrityVerification: 'METADATA_ONLY' as const,
        }),
        login,
        me: meCall,
        bootstrap: bootstrapCall,
      } as never,
    });
    const biometricVault = (runtime as unknown as {
      biometricVault: { readSigningAdoptionJournal: jest.Mock };
    }).biometricVault;
    const readJournal = jest.spyOn(biometricVault, 'readSigningAdoptionJournal');

    const signIn = runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'secret' });
    await loginStarted;
    runtime.setForeground(false);
    releaseLogin();

    await waitForRuntimeCondition(
      () => secrets.get(ACTIVE_REFRESH_TOKEN_KEY) === 'refresh-login'
        && (runtime as unknown as { session: MemoryAccessSession | null }).session?.currentState()
          === 'AUTHENTICATED',
      'background login durable credential commit',
    );
    expect(meCall).not.toHaveBeenCalled();
    expect(bootstrapCall).not.toHaveBeenCalled();
    expect(readJournal).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe('AUTHENTICATING');

    runtime.setForeground(true);
    await signIn;

    expect(meCall).toHaveBeenCalledTimes(1);
    expect(bootstrapCall).toHaveBeenCalledTimes(1);
    expect(readJournal).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'LOCKED',
      principal: { companyId: ids.companyId, principalId: ids.principalId },
    });
  });

  it('does not restore a prior authority snapshot when post-login signing cleanup fails in background', async () => {
    let releaseJournal!: () => void;
    let markJournalStarted!: () => void;
    const journalGate = new Promise<void>((resolve) => { releaseJournal = resolve; });
    const journalStarted = new Promise<void>((resolve) => { markJournalStarted = resolve; });
    const fixture = dependencies({ secrets: new Map() });
    const discoverWorkspace = jest.fn(async () => ({
      workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' as const,
    }));
    const challenge = jest.fn(async () => ({
      challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60,
      integrityVerification: 'METADATA_ONLY' as const,
    }));
    const login = jest.fn(async () => ({
      outcome: 'SESSION' as const,
      accessToken: 'access-token', refreshToken: 'refresh-token', tokenType: 'Bearer' as const,
      expiresInSeconds: 900, deviceId: ids.deviceId,
      deviceSessionId: '00000000-0000-4000-8000-000000000006',
      integrityVerification: 'METADATA_ONLY' as const,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    }));
    const meCall = jest.fn(async () => me);
    const bootstrapCall = jest.fn(async () => bootstrap);
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: {
        discoverWorkspace,
        challenge,
        login,
        me: meCall,
        bootstrap: bootstrapCall,
      } as never,
    });
    const biometricVault = (runtime as unknown as {
      biometricVault: { readSigningAdoptionJournal: jest.Mock };
    }).biometricVault;
    jest.spyOn(biometricVault, 'readSigningAdoptionJournal').mockImplementation(async () => {
      markJournalStarted();
      await journalGate;
      throw new Error('SIGNING_JOURNAL_READ_FAILED');
    });

    const signingIn = runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'secret' });
    await journalStarted;
    await expect(runtime.signIn({ workspace: 'other', identifier: 'other@example.com', password: 'other-secret' }))
      .rejects.toThrow('MOBILE_AUTHENTICATION_IN_PROGRESS');
    expect(discoverWorkspace).toHaveBeenCalledTimes(1);
    expect(challenge).toHaveBeenCalledTimes(1);
    expect(login).toHaveBeenCalledTimes(1);
    expect(meCall).toHaveBeenCalledTimes(1);
    expect(bootstrapCall).toHaveBeenCalledTimes(1);
    runtime.setForeground(false);
    releaseJournal();
    await signingIn;

    expect(runtime.getSnapshot().phase).not.toBe('READY');
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', principal: null });
    expect((runtime as unknown as { session: unknown; vault: unknown }).session).toBeNull();
    expect((runtime as unknown as { session: unknown; vault: unknown }).vault).toBeNull();
  });

  it('loads the typed deletion status immediately with a memory-only privacy credential', async () => {
    const token = 'privacy-secret-never-persisted';
    const currentDeletionRequest = jest.fn(async () => ({
      deletionRequest: {
        deletionRequestId: '00000000-0000-4000-8000-000000000088',
        status: 'PROCESSING' as const,
        requestedAt: '2026-08-26T09:00:00.000Z',
        pseudonymizationComplete: false,
        legalAuditReferencesPreserved: true as const,
      },
    }));
    const fixture = dependencies({
      secrets: new Map(),
      privacyStatusGateway: { currentDeletionRequest },
    });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: {
        discoverWorkspace: async () => ({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' }),
        challenge: async () => ({ challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
        login: async () => ({
          outcome: 'PRIVACY_ONLY', privacyStatusToken: token, tokenType: 'Bearer' as const,
          expiresInSeconds: 300, access: 'PRIVACY_STATUS_ONLY' as const,
        }),
        me: jest.fn(),
        bootstrap: jest.fn(),
      } as never,
      wallNow: () => Date.parse('2026-08-26T12:00:00.000Z'),
    });

    await runtime.signIn({ workspace: 'acme', identifier: 'privacy@example.com', password: 'secret' });

    expect(currentDeletionRequest).toHaveBeenCalledWith(token, expect.any(AbortSignal));
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: {
        access: 'PRIVACY_STATUS_ONLY',
        receiptSource: 'EPHEMERAL',
        expiresAt: '2026-08-26T12:05:00.000Z',
        requestState: 'READY',
        deletionRequestStatus: 'PROCESSING',
      },
      errorCode: null,
    });
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain(token);
    expect(fixture.writes.some(({ value }) => value.includes(token))).toBe(false);
  });

  it('expires unbound privacy metadata as ephemeral after a retryable transport failure', async () => {
    let wallNow = Date.parse('2026-08-26T12:00:00.000Z');
    let monotonicNow = 1_000;
    const token = 'privacy-ephemeral-secret';
    const currentDeletionRequest = jest.fn()
      .mockResolvedValueOnce({
        deletionRequest: {
          deletionRequestId: '00000000-0000-4000-8000-000000000118',
          status: 'PROCESSING' as const,
          requestedAt: '2026-08-26T09:00:00.000Z',
          pseudonymizationComplete: false,
          legalAuditReferencesPreserved: true as const,
        },
      })
      .mockRejectedValueOnce(new MobileTransportError());
    const fixture = dependencies({
      secrets: new Map(),
      privacyStatusGateway: { currentDeletionRequest },
    });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: {
        discoverWorkspace: async () => ({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' }),
        challenge: async () => ({ challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
        login: async () => ({
          outcome: 'PRIVACY_ONLY', privacyStatusToken: token, tokenType: 'Bearer' as const,
          expiresInSeconds: 300, access: 'PRIVACY_STATUS_ONLY' as const,
        }),
      } as never,
      wallNow: () => wallNow,
      monotonicNow: () => monotonicNow,
    });

    await runtime.signIn({ workspace: 'acme', identifier: 'privacy@example.com', password: 'secret' });
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: {
        receiptSource: 'EPHEMERAL',
        requestState: 'READY',
        deletionRequestId: '00000000-0000-4000-8000-000000000118',
      },
    });

    await runtime.refreshPrivacyStatus();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: {
        receiptSource: 'EPHEMERAL',
        requestState: 'RETRYABLE_ERROR',
        deletionRequestId: '00000000-0000-4000-8000-000000000118',
      },
      errorCode: 'MOBILE_PRIVACY_STATUS_RETRY_REQUIRED',
    });

    wallNow += 300_001;
    monotonicNow += 300_001;
    await runtime.refreshPrivacyStatus();

    expect(currentDeletionRequest).toHaveBeenCalledTimes(2);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNED_OUT',
      privacyStatus: null,
      errorCode: 'MOBILE_PRIVACY_STATUS_REAUTHENTICATION_REQUIRED',
    });
  });

  it('keeps principal A durable intent untouched during an unscoped principal B privacy login', async () => {
    const secrets = new Map<string, string>();
    const get = jest.fn(async (key: string) => secrets.get(key) ?? null);
    const set = jest.fn(async (key: string, value: string) => { secrets.set(key, value); });
    const remove = jest.fn(async (key: string) => { secrets.delete(key); });
    const currentDeletionRequest = jest.fn(async () => ({
      deletionRequest: {
        deletionRequestId: '00000000-0000-4000-8000-000000000112',
        status: 'PROCESSING' as const,
        requestedAt: '2026-08-26T09:00:00.000Z',
        pseudonymizationComplete: false,
        legalAuditReferencesPreserved: true as const,
      },
    }));
    const fixture = dependencies({
      secrets,
      secretStore: { get, set, remove },
      privacyStatusGateway: { currentDeletionRequest },
    });
    const deletionStore = new DeletionReceiptStore(
      fixture.dependencies.secretStore,
      fixture.dependencies.wallNow,
    );
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-4000-8000-000000000111',
      '10000000-0000-4000-8000-000000000001',
    );
    const authorityName = await scopedSecretName('DELETION_RECEIPT', ids.companyId, ids.principalId);
    const credentialName = await scopedSecretName('PRIVACY_STATUS_TOKEN', ids.companyId, ids.principalId);
    const authorityBefore = secrets.get(authorityName);
    get.mockClear();
    set.mockClear();
    remove.mockClear();
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      deletionReceiptStore: deletionStore,
      authGateway: {
        discoverWorkspace: async () => ({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' }),
        challenge: async () => ({ challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
        login: async () => ({
          outcome: 'PRIVACY_ONLY', privacyStatusToken: 'principal-b-privacy-token', tokenType: 'Bearer' as const,
          expiresInSeconds: 300, access: 'PRIVACY_STATUS_ONLY' as const,
        }),
      } as never,
    });

    await runtime.signIn({ workspace: 'acme', identifier: 'principal-b@example.com', password: 'secret' });

    const durableKeys = [
      deletionReceiptStoreKeys.active,
      deletionReceiptStoreKeys.activeClosure,
      deletionReceiptStoreKeys.quarantine,
      authorityName,
      credentialName,
    ];
    expect(get.mock.calls.map(([key]) => key).filter((key) => durableKeys.includes(key))).toEqual([]);
    expect(set.mock.calls.map(([key]) => key).filter((key) => durableKeys.includes(key))).toEqual([]);
    expect(remove.mock.calls.map(([key]) => key).filter((key) => durableKeys.includes(key))).toEqual([]);
    expect(secrets.get(authorityName)).toBe(authorityBefore);
    expect(secrets.has(deletionReceiptStoreKeys.quarantine)).toBe(false);
    await expect(deletionStore.loadForScope({
      companyId: ids.companyId,
      principalId: ids.principalId,
    })).resolves.toMatchObject({
      state: 'READY',
      authority: { kind: 'INTENT', operationId: intent.operationId },
    });
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: {
        receiptSource: 'EPHEMERAL',
        requestState: 'READY',
        deletionRequestId: '00000000-0000-4000-8000-000000000112',
        deletionRequestStatus: 'PROCESSING',
      },
    });
  });

  it('does not quarantine principal A receipt during an unscoped principal B privacy login', async () => {
    const secrets = new Map<string, string>();
    const get = jest.fn(async (key: string) => secrets.get(key) ?? null);
    const set = jest.fn(async (key: string, value: string) => { secrets.set(key, value); });
    const remove = jest.fn(async (key: string) => { secrets.delete(key); });
    const currentDeletionRequest = jest.fn(async () => ({
      deletionRequest: {
        deletionRequestId: '00000000-0000-4000-8000-000000000116',
        status: 'PROCESSING' as const,
        requestedAt: '2026-08-26T10:00:00.000Z',
        pseudonymizationComplete: false,
        legalAuditReferencesPreserved: true as const,
      },
    }));
    const fixture = dependencies({
      secrets,
      secretStore: { get, set, remove },
      privacyStatusGateway: { currentDeletionRequest },
    });
    const deletionStore = new DeletionReceiptStore(
      fixture.dependencies.secretStore,
      fixture.dependencies.wallNow,
    );
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-4000-8000-000000000113',
      '10000000-0000-4000-8000-000000000001',
    );
    await deletionStore.accept(intent, {
      deletionRequestId: '00000000-0000-4000-8000-000000000114',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-26T09:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'principal-a-privacy-token',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });
    const authorityName = await scopedSecretName('DELETION_RECEIPT', ids.companyId, ids.principalId);
    const credentialName = await scopedSecretName('PRIVACY_STATUS_TOKEN', ids.companyId, ids.principalId);
    const authorityBefore = secrets.get(authorityName);
    const credentialBefore = secrets.get(credentialName);
    get.mockClear();
    set.mockClear();
    remove.mockClear();
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      deletionReceiptStore: deletionStore,
      authGateway: {
        discoverWorkspace: async () => ({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' }),
        challenge: async () => ({ challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
        login: async () => ({
          outcome: 'PRIVACY_ONLY', privacyStatusToken: 'principal-b-privacy-token', tokenType: 'Bearer' as const,
          expiresInSeconds: 300, access: 'PRIVACY_STATUS_ONLY' as const,
        }),
      } as never,
    });

    await runtime.signIn({ workspace: 'acme', identifier: 'principal-b@example.com', password: 'secret' });

    const durableKeys = [
      deletionReceiptStoreKeys.active,
      deletionReceiptStoreKeys.activeClosure,
      deletionReceiptStoreKeys.quarantine,
      authorityName,
      credentialName,
    ];
    expect(get.mock.calls.map(([key]) => key).filter((key) => durableKeys.includes(key))).toEqual([]);
    expect(set.mock.calls.map(([key]) => key).filter((key) => durableKeys.includes(key))).toEqual([]);
    expect(remove.mock.calls.map(([key]) => key).filter((key) => durableKeys.includes(key))).toEqual([]);
    expect(secrets.get(authorityName)).toBe(authorityBefore);
    expect(secrets.get(credentialName)).toBe(credentialBefore);
    expect(secrets.has(deletionReceiptStoreKeys.quarantine)).toBe(false);
    await expect(deletionStore.loadForScope({
      companyId: ids.companyId,
      principalId: ids.principalId,
    })).resolves.toMatchObject({
      state: 'READY',
      authority: {
        kind: 'RECEIPT',
        deletionRequest: { deletionRequestId: '00000000-0000-4000-8000-000000000114' },
      },
    });
  });

  it('keeps transport failure retryable and coalesces concurrent privacy status retries', async () => {
    const token = 'privacy-retry-secret';
    let release!: (value: { deletionRequest: null }) => void;
    const currentDeletionRequest = jest.fn()
      .mockRejectedValueOnce(new MobileTransportError())
      .mockImplementationOnce(() => new Promise<{ deletionRequest: null }>((resolve) => { release = resolve; }));
    const fixture = dependencies({
      secrets: new Map(),
      privacyStatusGateway: { currentDeletionRequest },
    });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: {
        discoverWorkspace: async () => ({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' }),
        challenge: async () => ({ challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
        login: async () => ({
          outcome: 'PRIVACY_ONLY', privacyStatusToken: token, tokenType: 'Bearer' as const,
          expiresInSeconds: 300, access: 'PRIVACY_STATUS_ONLY' as const,
        }),
      } as never,
    });
    await runtime.signIn({ workspace: 'acme', identifier: 'privacy@example.com', password: 'secret' });
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: { requestState: 'RETRYABLE_ERROR', deletionRequestStatus: null },
      errorCode: 'MOBILE_PRIVACY_STATUS_RETRY_REQUIRED',
    });

    const first = runtime.refreshPrivacyStatus();
    const second = runtime.refreshPrivacyStatus();
    expect(second).toBe(first);
    expect(currentDeletionRequest).toHaveBeenCalledTimes(2);
    release({ deletionRequest: null });
    await first;

    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: { requestState: 'READY', deletionRequestStatus: null },
      errorCode: null,
    });
  });

  it('expires privacy access into the routable signed-out phase without normal authentication cascade', async () => {
    let wallNow = Date.parse('2026-08-26T12:00:00.000Z');
    const currentDeletionRequest = jest.fn(async () => ({ deletionRequest: null }));
    const meCall = jest.fn();
    const bootstrapCall = jest.fn();
    const fixture = dependencies({
      secrets: new Map(),
      privacyStatusGateway: { currentDeletionRequest },
    });
    const deletionStore = new DeletionReceiptStore(
      fixture.dependencies.secretStore,
      () => wallNow,
    );
    const clearCredential = jest.spyOn(deletionStore, 'clearCredential');
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      deletionReceiptStore: deletionStore,
      authGateway: {
        discoverWorkspace: async () => ({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' }),
        challenge: async () => ({ challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
        login: async () => ({
          outcome: 'PRIVACY_ONLY', privacyStatusToken: 'privacy-expiring-secret', tokenType: 'Bearer' as const,
          expiresInSeconds: 1, access: 'PRIVACY_STATUS_ONLY' as const,
        }),
        me: meCall,
        bootstrap: bootstrapCall,
      } as never,
      wallNow: () => wallNow,
    });
    await runtime.signIn({ workspace: 'acme', identifier: 'privacy@example.com', password: 'secret' });
    clearCredential.mockClear();
    wallNow += 1_001;

    await runtime.refreshPrivacyStatus();

    expect(currentDeletionRequest).toHaveBeenCalledTimes(1);
    expect((runtime as unknown as { privacyStatusToken: string | null }).privacyStatusToken).toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNED_OUT', privacyStatus: null,
      errorCode: 'MOBILE_PRIVACY_STATUS_REAUTHENTICATION_REQUIRED',
    });
    expect(meCall).not.toHaveBeenCalled();
    expect(bootstrapCall).not.toHaveBeenCalled();
    expect(clearCredential).not.toHaveBeenCalled();
  });

  it.each([
    ['wall rollback', 999, 1_000],
    ['monotonic rollback', 1_000, 999],
    ['monotonic expiry', 1_000, 301_000],
  ] as const)('expires privacy access after a %s without status dispatch', async (_case, wallNow, monotonicNow) => {
    const currentDeletionRequest = jest.fn(async () => ({ deletionRequest: null }));
    const fixture = dependencies({ privacyStatusGateway: { currentDeletionRequest } });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      wallNow: () => wallNow,
      monotonicNow: () => monotonicNow,
    });
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: {
        ...runtime.getSnapshot(),
        phase: 'PRIVACY_STATUS_ONLY',
        writeAuthority: 'FROZEN',
        privacyStatus: {
          access: 'PRIVACY_STATUS_ONLY',
          receiptSource: 'EPHEMERAL',
          expiresAt: '1970-01-01T00:05:01.000Z',
          requestState: 'READY',
          deletionRequestStatus: null,
        },
      },
      privacyStatusToken: 'privacy-clock-secret',
      privacyStatusDeadline: {
        issuedAtWall: 1_000,
        expiresAtWall: 301_000,
        issuedAtMonotonic: 1_000,
        expiresAtMonotonic: 301_000,
      },
    });

    await runtime.refreshPrivacyStatus();

    expect(currentDeletionRequest).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNED_OUT',
      privacyStatus: null,
      errorCode: 'MOBILE_PRIVACY_STATUS_REAUTHENTICATION_REQUIRED',
    });
  });

  it('cancels and fences a stale privacy request across logout', async () => {
    let capturedSignal: AbortSignal | undefined;
    let release!: (value: { deletionRequest: null }) => void;
    let markRequestStarted!: () => void;
    const requestStarted = new Promise<void>((resolve) => { markRequestStarted = resolve; });
    const currentDeletionRequest = jest.fn((_token: string, signal?: AbortSignal) => {
      capturedSignal = signal;
      markRequestStarted();
      return new Promise<{ deletionRequest: null }>((resolve) => { release = resolve; });
    });
    const fixture = dependencies({
      secrets: new Map(),
      privacyStatusGateway: { currentDeletionRequest },
    });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: {
        discoverWorkspace: async () => ({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' }),
        challenge: async () => ({ challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
        login: async () => ({
          outcome: 'PRIVACY_ONLY', privacyStatusToken: 'privacy-stale-secret', tokenType: 'Bearer' as const,
          expiresInSeconds: 300, access: 'PRIVACY_STATUS_ONLY' as const,
        }),
      } as never,
    });

    const signingIn = runtime.signIn({ workspace: 'acme', identifier: 'privacy@example.com', password: 'secret' });
    await requestStarted;
    expect(capturedSignal).toBeDefined();
    let signInSettled = false;
    void signingIn.then(() => { signInSettled = true; });
    const loggingOut = runtime.logout();
    expect(capturedSignal?.aborted).toBe(true);
    await loggingOut;
    expect(signInSettled).toBe(false);
    expect((runtime as unknown as { privacyStatusExpiryTimer: unknown }).privacyStatusExpiryTimer).toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', privacyStatus: null });
    release({ deletionRequest: null });
    await signingIn;

    expect((runtime as unknown as { privacyStatusToken: string | null }).privacyStatusToken).toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', privacyStatus: null });
  });

  it('ignores a delayed privacy-only login response after logout owns the runtime', async () => {
    let releaseLogin!: (value: {
      outcome: 'PRIVACY_ONLY'; privacyStatusToken: string; tokenType: 'Bearer';
      expiresInSeconds: number; access: 'PRIVACY_STATUS_ONLY';
    }) => void;
    let markLoginStarted!: () => void;
    const loginStarted = new Promise<void>((resolve) => { markLoginStarted = resolve; });
    const currentDeletionRequest = jest.fn(async () => ({ deletionRequest: null }));
    const fixture = dependencies({
      secrets: new Map(),
      privacyStatusGateway: { currentDeletionRequest },
    });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: {
        discoverWorkspace: async () => ({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' }),
        challenge: async () => ({ challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
        login: jest.fn(() => {
          markLoginStarted();
          return new Promise((resolve) => { releaseLogin = resolve; });
        }),
      } as never,
    });

    const signingIn = runtime.signIn({ workspace: 'acme', identifier: 'privacy@example.com', password: 'secret' });
    await loginStarted;
    await runtime.logout();
    releaseLogin({
      outcome: 'PRIVACY_ONLY', privacyStatusToken: 'privacy-delayed-secret', tokenType: 'Bearer',
      expiresInSeconds: 300, access: 'PRIVACY_STATUS_ONLY',
    });
    await signingIn;

    expect(currentDeletionRequest).not.toHaveBeenCalled();
    expect((runtime as unknown as { privacyStatusToken: string | null }).privacyStatusToken).toBeNull();
    expect((runtime as unknown as { privacyStatusDeadline: unknown }).privacyStatusDeadline).toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', privacyStatus: null });
  });

  it('preserves logout recovery when a stale privacy sign-in rejects after local closure fails', async () => {
    let rejectLogin!: (reason: Error) => void;
    let markLoginStarted!: () => void;
    const loginStarted = new Promise<void>((resolve) => { markLoginStarted = resolve; });
    const fixture = dependencies({ secrets: new Map() });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: {
        discoverWorkspace: async () => ({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' }),
        challenge: async () => ({ challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
        login: jest.fn(() => {
          markLoginStarted();
          return new Promise((_resolve, reject) => { rejectLogin = reject; });
        }),
      } as never,
    });

    const signingIn = runtime.signIn({ workspace: 'acme', identifier: 'privacy@example.com', password: 'secret' });
    await loginStarted;
    const { lock } = armScopedLogoutRuntime(runtime);
    lock.mockRejectedValueOnce(new Error('PRIVATE_LOCK_FAILURE'));
    await runtime.logout();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'LOGOUT_RECOVERY_REQUIRED',
      logout: { state: 'LOCAL_RECOVERY_REQUIRED' },
    });

    rejectLogin(new Error('PRIVATE_DELAYED_LOGIN_REJECTION'));
    await signingIn;

    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'LOGOUT_RECOVERY_REQUIRED',
      logout: { state: 'LOCAL_RECOVERY_REQUIRED' },
    });
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('PRIVATE_DELAYED_LOGIN_REJECTION');
  });

  it('expires a ready privacy session on its generation-bound timer without manual retry', async () => {
    jest.useFakeTimers();
    try {
      let wallNow = Date.parse('2026-08-26T12:00:00.000Z');
      let monotonicNow = 10_000;
      const currentDeletionRequest = jest.fn(async () => ({ deletionRequest: null }));
      const fixture = dependencies({ privacyStatusGateway: { currentDeletionRequest } });
      const runtime = new ProductionMobileRuntime({
        ...fixture.dependencies,
        authGateway: {
          discoverWorkspace: async () => ({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' }),
          challenge: async () => ({ challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
          login: async () => ({
            outcome: 'PRIVACY_ONLY', privacyStatusToken: 'privacy-timer-secret', tokenType: 'Bearer' as const,
            expiresInSeconds: 1, access: 'PRIVACY_STATUS_ONLY' as const,
          }),
        } as never,
        wallNow: () => wallNow,
        monotonicNow: () => monotonicNow,
      });
      await runtime.signIn({ workspace: 'acme', identifier: 'privacy@example.com', password: 'secret' });
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'PRIVACY_STATUS_ONLY', privacyStatus: { requestState: 'READY' },
      });

      wallNow += 1_000;
      monotonicNow += 1_000;
      await jest.advanceTimersByTimeAsync(1_000);

      expect(currentDeletionRequest).toHaveBeenCalledTimes(1);
      expect((runtime as unknown as { privacyStatusToken: string | null }).privacyStatusToken).toBeNull();
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'SIGNED_OUT', privacyStatus: null,
        errorCode: 'MOBILE_PRIVACY_STATUS_REAUTHENTICATION_REQUIRED',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('rechecks privacy expiry when returning to the foreground', async () => {
    jest.useFakeTimers();
    try {
      let wallNow = Date.parse('2026-08-26T12:00:00.000Z');
      let monotonicNow = 10_000;
      const fixture = dependencies({});
      const runtime = new ProductionMobileRuntime({
        ...fixture.dependencies,
        authGateway: {
          discoverWorkspace: async () => ({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' }),
          challenge: async () => ({ challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
          login: async () => ({
            outcome: 'PRIVACY_ONLY', privacyStatusToken: 'privacy-foreground-secret', tokenType: 'Bearer' as const,
            expiresInSeconds: 300, access: 'PRIVACY_STATUS_ONLY' as const,
          }),
        } as never,
        wallNow: () => wallNow,
        monotonicNow: () => monotonicNow,
      });
      await runtime.signIn({ workspace: 'acme', identifier: 'privacy@example.com', password: 'secret' });
      runtime.setForeground(false);
      wallNow += 300_001;
      monotonicNow += 300_001;

      runtime.setForeground(true);

      expect((runtime as unknown as { privacyStatusToken: string | null }).privacyStatusToken).toBeNull();
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'SIGNED_OUT', privacyStatus: null,
        errorCode: 'MOBILE_PRIVACY_STATUS_REAUTHENTICATION_REQUIRED',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('retires the prior privacy timer when a newer limited login replaces it', async () => {
    jest.useFakeTimers();
    try {
      let wallNow = Date.parse('2026-08-26T12:00:00.000Z');
      let monotonicNow = 10_000;
      const login = jest.fn()
        .mockResolvedValueOnce({
          outcome: 'PRIVACY_ONLY', privacyStatusToken: 'privacy-first-secret', tokenType: 'Bearer' as const,
          expiresInSeconds: 1, access: 'PRIVACY_STATUS_ONLY' as const,
        })
        .mockResolvedValueOnce({
          outcome: 'PRIVACY_ONLY', privacyStatusToken: 'privacy-second-secret', tokenType: 'Bearer' as const,
          expiresInSeconds: 300, access: 'PRIVACY_STATUS_ONLY' as const,
        });
      const fixture = dependencies({});
      const runtime = new ProductionMobileRuntime({
        ...fixture.dependencies,
        authGateway: {
          discoverWorkspace: async () => ({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' }),
          challenge: async () => ({ challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
          login,
        } as never,
        wallNow: () => wallNow,
        monotonicNow: () => monotonicNow,
      });

      await runtime.signIn({ workspace: 'acme', identifier: 'privacy@example.com', password: 'secret' });
      await runtime.signIn({ workspace: 'acme', identifier: 'privacy@example.com', password: 'secret' });
      wallNow += 1_000;
      monotonicNow += 1_000;
      await jest.advanceTimersByTimeAsync(1_000);

      expect(login).toHaveBeenCalledTimes(2);
      expect((runtime as unknown as { privacyStatusToken: string | null }).privacyStatusToken)
        .toBe('privacy-second-secret');
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'PRIVACY_STATUS_ONLY', privacyStatus: { requestState: 'READY' },
      });
      await runtime.logout();
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([401, 403])('clears rejected privacy credentials on HTTP %s into routable signed-out access', async (status) => {
    const token = 'privacy-rejected-secret';
    const currentDeletionRequest = jest.fn(async () => {
      throw new MobileApiError(status, 'MOBILE_TOKEN_INVALID', `private ${token}`, null);
    });
    const meCall = jest.fn();
    const bootstrapCall = jest.fn();
    const fixture = dependencies({
      secrets: new Map(),
      privacyStatusGateway: { currentDeletionRequest },
    });
    const deletionStore = new DeletionReceiptStore(fixture.dependencies.secretStore);
    const durableCalls = [
      jest.spyOn(deletionStore, 'load'),
      jest.spyOn(deletionStore, 'loadForScope'),
      jest.spyOn(deletionStore, 'recoverIntent'),
      jest.spyOn(deletionStore, 'commitStatus'),
      jest.spyOn(deletionStore, 'persistCredential'),
      jest.spyOn(deletionStore, 'clearCredential'),
    ];
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      deletionReceiptStore: deletionStore,
      authGateway: {
        discoverWorkspace: async () => ({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' }),
        challenge: async () => ({ challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
        login: async () => ({
          outcome: 'PRIVACY_ONLY', privacyStatusToken: token, tokenType: 'Bearer' as const,
          expiresInSeconds: 300, access: 'PRIVACY_STATUS_ONLY' as const,
        }),
        me: meCall,
        bootstrap: bootstrapCall,
      } as never,
    });

    await runtime.signIn({ workspace: 'acme', identifier: 'privacy@example.com', password: 'secret' });

    expect((runtime as unknown as { privacyStatusToken: string | null }).privacyStatusToken).toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNED_OUT', privacyStatus: null,
      errorCode: 'MOBILE_PRIVACY_STATUS_REAUTHENTICATION_REQUIRED',
    });
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain(token);
    expect(meCall).not.toHaveBeenCalled();
    expect(bootstrapCall).not.toHaveBeenCalled();
    for (const durableCall of durableCalls) expect(durableCall).not.toHaveBeenCalled();
  });

  it.each([
    {
      outcome: 'RESTRICTED',
      response: {
        outcome: 'RESTRICTED' as const,
        accountAccess: blockedAccess,
        accountAccessRevision: ACCOUNT_REVISION_R2,
      },
      phase: 'ACCOUNT_ACTION_REQUIRED',
      markerReason: 'ACCOUNT_RESTRICTED',
    },
    {
      outcome: 'PRIVACY_ONLY',
      response: {
        outcome: 'PRIVACY_ONLY' as const,
        privacyStatusToken: 'privacy-secret-token',
        tokenType: 'Bearer' as const,
        expiresInSeconds: 300,
        access: 'PRIVACY_STATUS_ONLY' as const,
      },
      phase: 'PRIVACY_STATUS_ONLY',
      markerReason: 'PRIVACY_ONLY',
    },
  ])('settles every overlapping authority flight before $outcome query purge and vault lock', async ({
    response, phase, markerReason,
  }) => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-a'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    const fixture = dependencies({ secrets });
    const meResolvers: ((value: typeof me) => void)[] = [];
    const oldMe = jest.fn(() => new Promise<typeof me>((resolve) => { meResolvers.push(resolve); }));
    let notify: () => void = () => undefined;
    const oldSession = {
      currentState: () => 'AUTHENTICATED',
      currentAccountAccess: () => fullAccess,
      currentAccountAccessRevision: () => ACCOUNT_REVISION_R1,
      subscribeAuthority: (listener: () => void) => { notify = listener; return () => undefined; },
      logout: jest.fn(async () => undefined),
    };
    const lock = jest.fn(async () => undefined);
    const clearQueryScope = jest.fn(async () => undefined);
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: {
        discoverWorkspace: async () => ({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' }),
        challenge: async () => ({ challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
        login: async () => response,
        me: async () => me,
        bootstrap: async () => bootstrap,
      } as never,
      randomId: () => '50000000-0000-4000-8000-000000000005',
    });
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime, {
        principal: me.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A' },
      }),
      session: oldSession,
      api: { me: oldMe, bootstrap: async () => bootstrap },
      vault: {
        database: new RuntimeEvidenceDatabase(),
        databaseName: 'neryth-account-a.db',
        vaultId: slot,
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock,
      },
      bootstrap,
    });
    runtime.registerQueryScopeCleaner(clearQueryScope);
    (runtime as unknown as { bindAuthoritySession(value: unknown): void }).bindAuthoritySession(oldSession);

    notify();
    while (oldMe.mock.calls.length < 1) await Promise.resolve();
    notify();
    while (oldMe.mock.calls.length < 2) await Promise.resolve();
    expect((runtime as unknown as { authorityFlights: Set<Promise<void>> }).authorityFlights.size).toBe(2);

    const specialOutcome = runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'secret' });
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const locator = await loadActiveVaultSlot(fixture.dependencies.secretStore);
      if (locator?.offlineDeny) break;
      await Promise.resolve();
    }
    expect(clearQueryScope).not.toHaveBeenCalled();
    expect(lock).not.toHaveBeenCalled();

    meResolvers[0]!(me);
    for (let attempt = 0; attempt < 50
      && (runtime as unknown as { authorityFlights: Set<Promise<void>> }).authorityFlights.size !== 1;
      attempt += 1) await Promise.resolve();
    expect(clearQueryScope).not.toHaveBeenCalled();
    expect(lock).not.toHaveBeenCalled();

    meResolvers[1]!(me);
    await specialOutcome;
    expect((runtime as unknown as { authorityFlights: Set<Promise<void>> }).authorityFlights.size).toBe(0);
    expect(clearQueryScope).toHaveBeenCalledTimes(1);
    expect(lock).toHaveBeenCalledTimes(1);
    expect(oldSession.logout).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({ phase, principal: null, writeAuthority: 'FROZEN' });
    expect(await loadActiveVaultSlot(fixture.dependencies.secretStore)).toMatchObject({
      slot: null,
      slots: [slot],
      offlineDeny: { reason: markerReason },
    });
  });

  it('fences writes synchronously and withholds read-only authority until durable quarantine commits', async () => {
    const database = new RuntimeEvidenceDatabase();
    const gate = database.deferNextTransaction();
    const slot = '10000000-0000-4000-8000-000000000001';
    const runtime = new ProductionMobileRuntime(dependencies({ secrets: new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]) }).dependencies);
    const readOnlyMe = { ...me, accountAccess: readOnlyAccess, accountAccessRevision: ACCOUNT_REVISION_R2 };
    const readOnlyBootstrap = {
      ...readOnlyMe,
      leases: [],
    };
    let notify: () => void = () => undefined;
    const session = {
      currentState: () => 'AUTHENTICATED',
      currentAccountAccess: () => readOnlyAccess,
      currentAccountAccessRevision: () => ACCOUNT_REVISION_R2,
      subscribeAuthority: (listener: () => void) => { notify = listener; return () => undefined; },
    };
    const signer = { destroy: jest.fn() };
    const vault = {
      database, databaseName: 'neryth-test.db', vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId }, lock: jest.fn(),
    };
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: {
        ...runtime.getSnapshot(), phase: 'READY', online: true, principal: me.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A' },
        accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1, writeAuthority: 'FULL',
      },
      vault,
      bootstrap,
      session,
      api: { me: async () => readOnlyMe, bootstrap: async () => readOnlyBootstrap },
      signer,
      syncEngine: { drainReady: jest.fn() },
    });
    (runtime as unknown as { bindAuthoritySession(value: unknown): void }).bindAuthoritySession(session);

    notify();

    expect(signer.destroy).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
      writeAuthority: 'VERIFYING',
    });
    await gate.started;
    expect(runtime.getSnapshot().accountAccess).toEqual(fullAccess);
    gate.release();
    await settleAuthorityFlights(runtime);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'READY',
      accountAccess: readOnlyAccess,
      accountAccessRevision: ACCOUNT_REVISION_R2,
      writeAuthority: 'FROZEN',
    });
  });

  it('rejects a false-success session authority fence before authoritative API dispatch', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const database = new RuntimeEvidenceDatabase();
    database.authorizationFixture = true;
    database.authorizationPrincipal = cloneJson(bootstrap.principal);
    database.authorizationRevision = ACCOUNT_REVISION_R1;
    database.authorizationMode = 'FULL';
    database.authorizationPersistenceVisible = false;
    database.leaseFixtures.set(ids.facilityId, cloneJson(bootstrap.leases[0]!.lease));
    database.bootstrapCacheFixture = {
      bootstrap_json: JSON.stringify(bootstrap),
      received_monotonic_ms: 900,
      cached_at: '2026-08-27T09:00:00.000Z',
      quarantined_at: null,
      quarantine_reason: null,
      account_access_mode: 'FULL',
      account_access_revision: ACCOUNT_REVISION_R1,
    };
    const fixture = dependencies({ secrets: new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]) });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    let notify: () => void = () => undefined;
    const session = {
      currentState: () => 'AUTHENTICATED',
      currentAccountAccess: () => readOnlyAccess,
      currentAccountAccessRevision: () => ACCOUNT_REVISION_R2,
      subscribeAuthority: (listener: () => void) => { notify = listener; return () => undefined; },
    };
    const meRequest = jest.fn(async () => ({
      ...me, accountAccess: readOnlyAccess, accountAccessRevision: ACCOUNT_REVISION_R2,
    }));
    const bootstrapRequest = jest.fn(async () => ({
      ...bootstrap, accountAccess: readOnlyAccess, accountAccessRevision: ACCOUNT_REVISION_R2, leases: [],
    }));
    const vault = {
      database,
      databaseName: 'neryth-session-fence-readback.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: jest.fn(async () => undefined),
    };
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime, {
        principal: bootstrap.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A' },
      }),
      vault,
      bootstrap,
      session,
      api: { me: meRequest, bootstrap: bootstrapRequest },
      signer: { destroy: jest.fn() },
      syncEngine: { drainReady: jest.fn() },
    });
    (runtime as unknown as { bindAuthoritySession(value: unknown): void }).bindAuthoritySession(session);

    notify();
    await settleAuthorityFlights(runtime);

    expect(meRequest).not.toHaveBeenCalled();
    expect(bootstrapRequest).not.toHaveBeenCalled();
    expect(database.bootstrapCacheFixture?.quarantined_at).not.toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'STALE_AUTHORIZATION',
      writeAuthority: 'FROZEN',
      leaseState: 'NO_LEASE',
      errorCode: 'MOBILE_AUTHORITY_PERSISTENCE_FAILED',
    });
  });

  it('keeps FULL R1 writes frozen until a coherent FULL R2 graph is durable', async () => {
    const database = new RuntimeEvidenceDatabase();
    database.authorizationFixture = true;
    database.authorizationRevision = ACCOUNT_REVISION_R2;
    database.leaseFixture = {
      ...bootstrap.leases[0]!.lease,
      leaseId: '00000000-0000-4000-8000-000000000077',
    };
    const gate = database.deferNextTransaction();
    const slot = '10000000-0000-4000-8000-000000000001';
    const runtime = new ProductionMobileRuntime(dependencies({ secrets: new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]) }).dependencies);
    const fullMeR2 = { ...me, accountAccessRevision: ACCOUNT_REVISION_R2 };
    const fullBootstrapR2 = {
      ...fullMeR2,
      leases: [{
        ...bootstrap.leases[0]!,
        lease: database.leaseFixture,
        accountAccessRevision: ACCOUNT_REVISION_R2,
      }],
    };
    let notify: () => void = () => undefined;
    const session = {
      currentState: () => 'AUTHENTICATED',
      currentAccountAccess: () => fullAccess,
      currentAccountAccessRevision: () => ACCOUNT_REVISION_R2,
      subscribeAuthority: (listener: () => void) => { notify = listener; return () => undefined; },
    };
    const oldSigner = { destroy: jest.fn() };
    const nextSigner = { destroy: jest.fn() };
    const signerLoad = jest.spyOn(DeviceSigningKey, 'loadOrCreate').mockResolvedValue(nextSigner as never);
    const vault = {
      database, databaseName: 'neryth-test.db', vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId }, lock: jest.fn(),
    };
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime, {
        principal: me.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A', manifest: me.facilities[0]!.manifest },
      }),
      vault,
      bootstrap,
      session,
      api: { me: async () => fullMeR2, bootstrap: async () => fullBootstrapR2 },
      loginDeviceId: ids.deviceId,
      signer: oldSigner,
      syncEngine: { drainReady: jest.fn() },
    });
    (runtime as unknown as { bindAuthoritySession(value: unknown): void }).bindAuthoritySession(session);

    notify();
    expect(oldSigner.destroy).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      accountAccessRevision: ACCOUNT_REVISION_R1,
      writeAuthority: 'VERIFYING',
    });
    await gate.started;
    expect(signerLoad).not.toHaveBeenCalled();
    gate.release();
    await settleAuthorityFlights(runtime);

    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'READY',
      accountAccessRevision: ACCOUNT_REVISION_R2,
      writeAuthority: 'FULL',
    });
    expect(signerLoad).toHaveBeenCalledTimes(1);
    expect((runtime as unknown as { signer: unknown }).signer).toBe(nextSigner);
    signerLoad.mockRestore();
  });

  it('keeps read endpoints available while rejecting every field mutation in read-only mode', async () => {
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    const listRequests = jest.fn(async () => ({ requests: [] }));
    const createRequest = jest.fn(async () => ({ request: {} }));
    const readOnlyBootstrap = { ...bootstrap, accountAccess: readOnlyAccess, accountAccessRevision: ACCOUNT_REVISION_R2, leases: [] };
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: {
        ...runtime.getSnapshot(), phase: 'READY', online: true, principal: me.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A' },
        accountAccess: readOnlyAccess, accountAccessRevision: ACCOUNT_REVISION_R2, writeAuthority: 'FROZEN',
      },
      bootstrap: readOnlyBootstrap,
      loginDeviceId: ids.deviceId,
      api: { listRequests, createRequest },
    });

    await expect(runtime.field.listRequests()).resolves.toEqual({ requests: [] });
    await expect(runtime.field.createRequest({
      title: 'Leak check', description: 'Read-only must reject', priority: 'LOW', requesterName: 'Tech',
    } as never)).rejects.toMatchObject({ code: 'MOBILE_WRITE_AUTHORITY_REQUIRED' });
    expect(createRequest).not.toHaveBeenCalled();
  });

  it('rolls back a local draft whose runtime generation changes inside the exclusive write transaction', async () => {
    const database = new RuntimeEvidenceDatabase();
    const draft = { ...pendingEvidenceDraft(), status: 'LOCAL_DRAFT' as const };
    const gate = database.deferNextRun(/UPDATE work_item SET base_version=/);
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    armEvidenceRuntime(runtime, database, draft);

    const flight = runtime.persistDraft(draft, draft);
    await gate.started;
    (runtime as unknown as { fenceWriteRuntime(): number }).fenceWriteRuntime();
    gate.release();

    await expect(flight).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    expect(database.workPayload).toBeNull();
    expect(runtime.getSnapshot().writeAuthority).toBe('VERIFYING');
  });

  it('prevents an in-flight evidence upload from sealing or retrying after FULL becomes READ_ONLY', async () => {
    const database = new RuntimeEvidenceDatabase();
    const draft = pendingEvidenceDraft();
    database.workPayload = JSON.stringify(draft);
    database.workSyncState = 'PENDING_EVIDENCE';
    const runtime = new ProductionMobileRuntime({
      ...dependencies({ secrets: new Map([
        [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
        ['neryth.active-vault-slot.v1', JSON.stringify({
          version: 2,
          slot: '10000000-0000-4000-8000-000000000001',
          slots: ['10000000-0000-4000-8000-000000000001'],
          offlineDeny: null,
        })],
      ]) }).dependencies,
      createAttachmentTransport: () => ({}) as never,
    });
    armEvidenceRuntime(runtime, database, draft);
    const readOnlyMe = { ...me, accountAccess: readOnlyAccess, accountAccessRevision: ACCOUNT_REVISION_R2 };
    const readOnlyBootstrap = { ...readOnlyMe, leases: [] };
    let access = fullAccess as typeof fullAccess | typeof readOnlyAccess;
    let revision = ACCOUNT_REVISION_R1;
    let notify: () => void = () => undefined;
    const session = {
      currentState: () => 'AUTHENTICATED',
      currentAccountAccess: () => access,
      currentAccountAccessRevision: () => revision,
      subscribeAuthority: (listener: () => void) => { notify = listener; return () => undefined; },
    };
    Object.assign(runtime as unknown as Record<string, unknown>, {
      session,
      api: { me: async () => readOnlyMe, bootstrap: async () => readOnlyBootstrap },
    });
    (runtime as unknown as { bindAuthoritySession(value: unknown): void }).bindAuthoritySession(session);
    jest.mocked(evidenceRuntime.readProtectedEvidence).mockResolvedValue(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
    let uploadStarted!: () => void;
    let releaseUpload!: () => void;
    const started = new Promise<void>((resolve) => { uploadStarted = resolve; });
    const released = new Promise<void>((resolve) => { releaseUpload = resolve; });
    jest.mocked(evidenceRuntime.uploadSanitizedEvidence).mockImplementation(async (input: any) => {
      uploadStarted();
      await released;
      if (!input.isRuntimeCurrent()) throw new MobileTransportError();
      throw new Error('STALE_UPLOAD_WAS_NOT_FENCED');
    });

    const upload = (runtime as unknown as { resumePendingEvidence(): Promise<void> }).resumePendingEvidence();
    await started;
    access = readOnlyAccess;
    revision = ACCOUNT_REVISION_R2;
    notify();
    releaseUpload();
    await upload;
    await settleAuthorityFlights(runtime);

    expect(runtime.getSnapshot()).toMatchObject({
      writeAuthority: 'FROZEN',
      draft: { status: 'PENDING_EVIDENCE', evidenceItems: [{ localId: draft.evidence!.localId }] },
    });
    expect(database.evidenceRetryState).toBeNull();
    expect(database.workStageState).toBe('SEALED');
    jest.resetAllMocks();
  });

  it('destroys a signer loaded by a stale configure flight and never recreates the sync engine', async () => {
    const database = new RuntimeEvidenceDatabase();
    database.authorizationFixture = true;
    let release!: () => void;
    const loaded = { destroy: jest.fn() };
    const signerLoad = jest.spyOn(DeviceSigningKey, 'loadOrCreate').mockImplementation(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return loaded as never;
    });
    const runtime = new ProductionMobileRuntime({
      ...dependencies({}).dependencies,
      monotonicNow: () => 0,
      wallNow: () => Date.parse(me.principal.issuedAt),
    });
    const session = {
      currentAccountAccess: () => fullAccess,
      currentAccountAccessRevision: () => ACCOUNT_REVISION_R1,
    };
    const vault = {
      database, databaseName: 'neryth-test.db', vaultId: 'vault',
      scope: { companyId: ids.companyId, principalId: ids.principalId }, lock: jest.fn(),
    };
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime, {
        principal: me.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A', manifest: me.facilities[0]!.manifest },
      }),
      vault,
      bootstrap,
      session,
      api: {},
      loginDeviceId: ids.deviceId,
    });
    const generation = (runtime as unknown as { runtimeGeneration: number }).runtimeGeneration;
    const configure = (runtime as unknown as { configureUnlockedRuntime(value: number): Promise<void> })
      .configureUnlockedRuntime(generation);
    for (let attempt = 0; attempt < 20 && !release; attempt += 1) await Promise.resolve();
    expect(signerLoad).toHaveBeenCalledTimes(1);
    (runtime as unknown as { fenceWriteRuntime(): number }).fenceWriteRuntime();
    release();
    await configure;

    expect(loaded.destroy).toHaveBeenCalledTimes(1);
    expect((runtime as unknown as { signer: unknown }).signer).toBeNull();
    expect((runtime as unknown as { syncEngine: unknown }).syncEngine).toBeNull();
    signerLoad.mockRestore();
  });

  it('stages enrollment before publishing a recoverable refresh session without adopting a target key', async () => {
    const fixture = dependencies({});
    const login = {
      outcome: 'SESSION' as const,
      accessToken: 'access-login', refreshToken: 'refresh-login', tokenType: 'Bearer' as const,
      expiresInSeconds: 900, deviceId: ids.deviceId,
      deviceSessionId: '00000000-0000-4000-8000-000000000099', integrityVerification: 'METADATA_ONLY' as const,
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    };
    const authGateway = realSessionAuthGateway({ login });
    const challenge = jest.spyOn(authGateway, 'challenge');
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway,
      randomId: () => '10000000-0000-4000-8000-000000000001',
    });
    const adopt = jest.spyOn(
      (runtime as unknown as {
        biometricVault: { adoptSigningEnrollment: (...args: never[]) => Promise<unknown> };
      }).biometricVault,
      'adoptSigningEnrollment',
    );
    await runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'secret' });
    expect(runtime.getSnapshot().phase).toBe('LOCKED');
    const enrollmentAlias = signingEnrollmentSecretName('acme', 'tech@example.com');
    const enrollmentWrite = fixture.writes.find(({ key }) => key === enrollmentAlias);
    const signingKeyWrite = fixture.writes.findIndex(({ key }) => key.startsWith('neryth.signing_key.'));
    const refreshWrite = fixture.writes.findIndex(({ key }) => key === ACTIVE_REFRESH_TOKEN_KEY);
    expect(enrollmentWrite).toEqual(expect.objectContaining({ key: enrollmentAlias }));
    const enrollmentRecord = JSON.parse(enrollmentWrite!.value) as {
      v: number;
      state: string;
      privateKeyHex?: string;
      publicKeySpkiBase64Url: string;
    };
    expect(enrollmentRecord).toMatchObject({ v: 1, state: 'STAGED' });
    expect(enrollmentRecord.privateKeyHex).toEqual(expect.any(String));
    expect(signingKeyWrite).toBe(-1);
    expect(adopt).not.toHaveBeenCalled();
    expect(challenge).toHaveBeenCalledWith(expect.objectContaining({
      publicKey: enrollmentRecord.publicKeySpkiBase64Url,
    }));
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
    expect(refreshWrite).toBeGreaterThan(fixture.writes.indexOf(enrollmentWrite!));
    expect((runtime as unknown as { pendingSigningEnrollmentIdentity: unknown })
      .pendingSigningEnrollmentIdentity).toEqual(expect.objectContaining({
      workspace: 'acme',
      identifier: 'tech@example.com',
      companyId: ids.companyId,
      principalId: ids.principalId,
      installationId: expect.any(String),
      deviceId: ids.deviceId,
      adoptionId: expect.any(String),
      enrollmentAlias,
      publicKeySpkiBase64Url: enrollmentRecord.publicKeySpkiBase64Url,
      journal: expect.objectContaining({ state: 'AWAITING_VAULT_PROOF' }),
      freshPasswordScopeProof: expect.any(Object),
      signInAttempt: 1,
      runtimeGeneration: 1,
    }));
    expect(JSON.stringify((runtime as unknown as { pendingSigningEnrollmentIdentity: unknown })
      .pendingSigningEnrollmentIdentity)).not.toContain('access-login');
    adopt.mockRestore();
  });

  it('requires password reauthentication before opening a cold durable signing journal', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [`neryth.vault-slot.${slot}`, '11'.repeat(32)],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const fixture = dependencies({ secrets });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: realSessionAuthGateway(),
      randomId: () => '10000000-0000-4000-8000-000000000002',
    });
    await runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'password' });
    const installationId = secrets.get('neryth.installation-id.v1');
    expect(installationId).toEqual(expect.any(String));
    const journalAlias = signingAdoptionJournalSecretName(
      ids.companyId,
      ids.principalId,
      installationId!,
    );
    const journal = secrets.get(journalAlias);
    expect(journal).toEqual(expect.any(String));
    expect(JSON.parse(journal!)).toMatchObject({ state: 'AWAITING_VAULT_PROOF' });

    const locator = await loadActiveVaultSlot(fixture.dependencies.secretStore);
    expect(locator).toMatchObject({
      slot: null,
      slots: [slot],
      offlineDeny: { reason: 'IDENTITY_TRANSITION' },
    });
    const cold = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: realSessionAuthGateway(),
    });
    cold.setOnline(false);
    await cold.start();
    expect(cold.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      writeAuthority: 'FROZEN',
      errorCode: 'REAUTHENTICATION_REQUIRED',
    });
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
    expect(JSON.parse(secrets.get(journalAlias)!)).toMatchObject({ state: 'AWAITING_VAULT_PROOF' });
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
  });

  it('writes A offline deny before B journal and keeps a post-journal crash closed on cold start', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-a'],
      [`neryth.vault-slot.${slot}`, '11'.repeat(32)],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const fixture = dependencies({ secrets });
    const baseStore = fixture.dependencies.secretStore;
    let crashAfterJournalCommit = true;
    const crashStore = {
      get: baseStore.get,
      set: async (key: string, value: string, ...metadata: unknown[]) => {
        await baseStore.set(key, value, ...metadata);
        if (key.startsWith('neryth.signing-adoption-journal.') && crashAfterJournalCommit) {
          crashAfterJournalCommit = false;
          throw new Error('SIMULATED_PROCESS_DEATH_AFTER_JOURNAL_COMMIT');
        }
      },
      remove: baseStore.remove,
    };
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      secretStore: crashStore,
      authGateway: realSessionAuthGateway(),
    });

    await runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'password' });

    const denyWrite = fixture.writes.findIndex(({ key, value }) =>
      key === 'neryth.active-vault-slot.v1' && value.includes('"IDENTITY_TRANSITION"'));
    const journalWrite = fixture.writes.findIndex(({ key }) =>
      key.startsWith('neryth.signing-adoption-journal.'));
    expect(denyWrite).toBeGreaterThanOrEqual(0);
    expect(journalWrite).toBeGreaterThan(denyWrite);
    expect(await loadActiveVaultSlot(baseStore)).toMatchObject({
      slot: null,
      slots: [slot],
      offlineDeny: { reason: 'IDENTITY_TRANSITION' },
    });
    const installationId = secrets.get('neryth.installation-id.v1');
    expect(installationId).toEqual(expect.any(String));
    const journalAlias = signingAdoptionJournalSecretName(ids.companyId, ids.principalId, installationId!);
    expect(JSON.parse(secrets.get(journalAlias)!)).toMatchObject({ state: 'AWAITING_VAULT_PROOF' });

    const cold = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: realSessionAuthGateway(),
    });
    cold.setOnline(false);
    await cold.start();
    expect(cold.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      writeAuthority: 'FROZEN',
    });
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
    expect(JSON.parse(secrets.get(journalAlias)!)).toMatchObject({ state: 'AWAITING_VAULT_PROOF' });
  });

  it('does not restore the old FULL runtime when signing journal read fails after fencing', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const fixture = dependencies({ secrets: new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]) });
    const oldSession = { requireSignIn: jest.fn() };
    const oldVault = {
      database: new RuntimeEvidenceDatabase(),
      databaseName: 'neryth-old-full.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: jest.fn(async () => undefined),
    };
    const oldSigner = { destroy: jest.fn() };
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: realSessionAuthGateway(),
    });
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: {
        ...runtime.getSnapshot(),
        phase: 'READY',
        principal: me.principal,
        writeAuthority: 'FULL',
      },
      session: oldSession,
      vault: oldVault,
      bootstrap,
      api: {},
      authorization: {},
      signer: oldSigner,
      syncEngine: {},
      loginDeviceId: ids.deviceId,
    });
    const journalRead = jest.spyOn(
      (runtime as unknown as {
        biometricVault: { readSigningAdoptionJournal: () => Promise<unknown> };
      }).biometricVault,
      'readSigningAdoptionJournal',
    ).mockRejectedValue(new Error('journal read failed'));

    await runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'password' });

    expect(journalRead).toHaveBeenCalledTimes(1);
    expect(oldSession.requireSignIn).toHaveBeenCalledTimes(1);
    expect(oldVault.lock).toHaveBeenCalledTimes(1);
    expect(oldSigner.destroy).toHaveBeenCalledTimes(1);
    expect((runtime as unknown as { signer: unknown }).signer).toBeNull();
    expect((runtime as unknown as { syncEngine: unknown }).syncEngine).toBeNull();
    expect((runtime as unknown as { authorization: unknown }).authorization).toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNED_OUT',
      writeAuthority: 'FROZEN',
      principal: null,
    });
    journalRead.mockRestore();
  });

  it('requires a fresh branded password session after an adoption proof failure and resumes its journal', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [`neryth.vault-slot.${slot}`, '11'.repeat(32)],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot: null, slots: [slot], offlineDeny: null,
      })],
    ]);
    const fixture = dependencies({ secrets });
    const database = new RuntimeEvidenceDatabase();
    const databaseOpener = {
      exists: jest.fn(async () => true),
      open: jest.fn(async () => database),
    };
    let openedVault: Awaited<ReturnType<typeof openOpaquePrincipalVault>> | null = null;
    fixture.dependencies.openVault.mockImplementation(async (input) => {
      openedVault = await openOpaquePrincipalVault({ ...input, databaseOpener });
      jest.spyOn(openedVault, 'lock');
      return openedVault;
    });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: realSessionAuthGateway(),
      createApi: () => ({
        me: async () => me,
        bootstrap: async () => bootstrap,
        myWork: async (_facilityId: string, cursor: string | null) => ({
          protocolVersion: 2, schemaVersion: 1, cursor, nextCursor: null, changes: [],
        }),
        logout: async () => undefined,
      }) as never,
    });
    await runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'password' });
    const biometricVault = (runtime as unknown as {
      biometricVault: {
        issueFreshPasswordScopeProof: (...args: any[]) => unknown;
        issueOpenedVaultSigningAdoptionProof: (...args: any[]) => unknown;
      };
    }).biometricVault;
    const issueFresh = jest.spyOn(biometricVault, 'issueFreshPasswordScopeProof');
    const issueOpened = jest.spyOn(biometricVault, 'issueOpenedVaultSigningAdoptionProof')
      .mockImplementation(() => { throw new Error('forced opened proof failure'); });

    await expect(runtime.unlock()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    expect(openedVault).not.toBeNull();
    const firstOpenedVault = openedVault!;
    expect(firstOpenedVault.lock).toHaveBeenCalledTimes(1);
    expect((runtime as unknown as { pendingSigningEnrollmentIdentity: unknown })
      .pendingSigningEnrollmentIdentity).toBeNull();
    expect((runtime as unknown as { passwordAuthentication: unknown }).passwordAuthentication).toBeNull();
    expect((runtime as unknown as { passwordSessionMayClearOfflineDeny: boolean })
      .passwordSessionMayClearOfflineDeny).toBe(false);
    expect(issueFresh).not.toHaveBeenCalled();
    expect(issueOpened).toHaveBeenCalledTimes(1);
    await expect(runtime.deliveryAccessToken()).rejects.toThrow('MOBILE_DELIVERY_UNAVAILABLE');
    await expect(runtime.unlock()).rejects.toThrow('MOBILE_VAULT_UNLOCK_FORBIDDEN');
    const installationId = secrets.get('neryth.installation-id.v1');
    expect(installationId).toEqual(expect.any(String));
    const journalAlias = signingAdoptionJournalSecretName(ids.companyId, ids.principalId, installationId!);
    expect(JSON.parse(secrets.get(journalAlias)!)).toMatchObject({ state: 'AWAITING_VAULT_PROOF' });
    issueFresh.mockRestore();
    issueOpened.mockRestore();

    const relaunched = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: realSessionAuthGateway(),
    });
    const opensBeforeRelaunch = fixture.dependencies.openVault.mock.calls.length;
    await relaunched.start();
    expect(relaunched.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      writeAuthority: 'FROZEN',
    });
    expect(fixture.dependencies.openVault.mock.calls.length).toBe(opensBeforeRelaunch);

    await runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'password' });
    expect((runtime as unknown as { pendingSigningEnrollmentIdentity: unknown })
      .pendingSigningEnrollmentIdentity).not.toBeNull();
    await runtime.unlock();
    expect(secrets.get(journalAlias)).toBeUndefined();
    expect(runtime.getSnapshot().phase).toBe('READY');
    runtime.setForeground(false);
  });

  it.each([
    ['TARGET_VERIFIED', 'SIGNING_ADOPTION_JOURNAL_TARGET_VERIFIED_READBACK', 'TARGET_VERIFIED'],
    ['ENROLLMENT_PUBLIC_ONLY', 'SIGNING_ADOPTION_JOURNAL_ENROLLMENT_PUBLIC_ONLY_READBACK', 'ENROLLMENT_PUBLIC_ONLY'],
    ['COMMITTED', 'SIGNING_ADOPTION_JOURNAL_COMMITTED_READBACK', 'COMMITTED'],
    ['ADOPTED_PUBLIC/no-journal', 'SIGNING_ADOPTION_JOURNAL_REMOVED_READBACK', null],
  ] as const)('resumes durable signing state %s in a new runtime', async (
    _label,
    checkpointName,
    expectedJournalState,
  ) => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [`neryth.vault-slot.${slot}`, '11'.repeat(32)],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot: null, slots: [slot], offlineDeny: null,
      })],
    ]);
    const fixture = dependencies({ secrets });
    const database = new RuntimeEvidenceDatabase();
    const databaseOpener = {
      exists: jest.fn(async () => true),
      open: jest.fn(async () => database),
    };
    fixture.dependencies.openVault.mockImplementation((input) => openOpaquePrincipalVault({
      ...input,
      databaseOpener,
    }));
    const createApi = () => ({
      me: async () => me,
      bootstrap: async () => bootstrap,
      myWork: async (_facilityId: string, cursor: string | null) => ({
        protocolVersion: 2, schemaVersion: 1, cursor, nextCursor: null, changes: [],
      }),
      logout: async () => undefined,
    }) as never;
    const gateway = realSessionAuthGateway();
    const authority = createVaultOpeningAuthority();
    let failCheckpoint = true;
    const controller = new BiometricVaultController(
      fixture.dependencies.secretStore,
      undefined,
      async (name) => {
        if (name === checkpointName && failCheckpoint) {
          failCheckpoint = false;
          throw new Error(`SIMULATED_CRASH_${checkpointName}`);
        }
      },
      {
        wallNow: fixture.dependencies.wallNow,
        monotonicNow: fixture.dependencies.monotonicNow,
        passwordProofTtlMs: 60_000,
      },
      { passwordSessionOwner: gateway, vaultOpeningAuthority: authority },
    );
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: gateway,
      biometricVault: controller,
      vaultOpeningAuthority: authority,
      createApi,
    });
    await runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'password' });
    await expect(runtime.unlock()).rejects.toThrow('REAUTHENTICATION_REQUIRED');

    const installationId = secrets.get('neryth.installation-id.v1');
    expect(installationId).toEqual(expect.any(String));
    const journalAlias = signingAdoptionJournalSecretName(ids.companyId, ids.principalId, installationId!);
    const storedJournal = secrets.get(journalAlias);
    if (expectedJournalState === null) {
      expect(storedJournal).toBeUndefined();
      expect(JSON.parse(secrets.get(signingEnrollmentSecretName('acme', 'tech@example.com'))!))
        .toMatchObject({ v: 1, state: 'ADOPTED_PUBLIC' });
    } else {
      expect(JSON.parse(storedJournal!)).toMatchObject({ v: 1, state: expectedJournalState });
    }

    const resumedGateway = realSessionAuthGateway();
    const resumedController = new BiometricVaultController(
      fixture.dependencies.secretStore,
      undefined,
      undefined,
      {
        wallNow: fixture.dependencies.wallNow,
        monotonicNow: fixture.dependencies.monotonicNow,
        passwordProofTtlMs: 60_000,
      },
      { passwordSessionOwner: resumedGateway, vaultOpeningAuthority: authority },
    );
    const resumed = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: resumedGateway,
      biometricVault: resumedController,
      vaultOpeningAuthority: authority,
      createApi,
    });
    await resumed.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'password' });
    await resumed.unlock();
    expect(resumed.getSnapshot().phase).toBe('READY');
    expect(secrets.get(journalAlias)).toBeUndefined();
    resumed.setForeground(false);
  });

  it('rotates the fixed refresh slot, keeps access memory-only, and locks before opening tenant data', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const fixture = dependencies({ secrets: new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]) });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    const firstStart = runtime.start();
    const concurrentStart = runtime.start();
    expect(concurrentStart).toBe(firstStart);
    await Promise.all([firstStart, concurrentStart]);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'LOCKED', online: true, principal: { companyId: ids.companyId, principalId: ids.principalId },
      activeFacility: null,
      facilitySelection: { status: 'UNAVAILABLE', selectedFacilityId: null },
    });
    expect(fixture.writes).toEqual([
      { key: ACTIVE_REFRESH_TOKEN_KEY, value: 'refresh-rotated' },
      { key: 'neryth.pending-authority.v1', value: expect.any(String) },
    ]);
    expect(JSON.parse(fixture.writes[1]!.value)).toMatchObject({
      version: 1,
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: me.principal.authzVersion,
      authorizationRevision: me.authorizationRevision,
    });
    expect(JSON.stringify(fixture.writes)).not.toContain('access-rotated');
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
  });

  it('durably blocks offline relaunch after a cold-start authority candidate publish', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const pendingAuthorityKey = 'neryth.pending-authority.v1';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [`neryth.vault-slot.${slot}`, '11'.repeat(32)],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const signingKeyName = await scopedSecretName('SIGNING_KEY', ids.companyId, ids.principalId);
    const signingMarkerName = await scopedSecretName('PROVISIONING_MARKER', ids.companyId, ids.principalId);
    secrets.set(signingKeyName, '01'.repeat(32));
    secrets.set(signingMarkerName, 'neryth-signing-v1');
    const database = new RuntimeEvidenceDatabase();
    const oldDraft = {
      ...pendingEvidenceDraft(),
      title: 'F-old cold-start title',
      assetName: 'F-old cold-start asset',
      status: 'LOCAL_DRAFT' as const,
    };
    database.authorizationFixture = true;
    database.authorizationPrincipal = cloneJson(me.principal);
    database.authorizationRevision = ACCOUNT_REVISION_R1;
    database.leaseFixture = cloneJson(bootstrap.leases[0]!.lease);
    database.leaseFixtures = new Map([[ids.facilityId, cloneJson(bootstrap.leases[0]!.lease)]]);
    database.workPayload = JSON.stringify(oldDraft);
    database.workSyncState = 'LOCAL_DRAFT';
    database.bootstrapCacheFixture = {
      bootstrap_json: JSON.stringify(bootstrap),
      received_monotonic_ms: 900,
      cached_at: oldDraft.updatedAt,
      quarantined_at: null,
      account_access_mode: 'FULL',
      account_access_revision: ACCOUNT_REVISION_R1,
    };
    const candidatePrincipal = {
      ...me.principal,
      authzVersion: me.principal.authzVersion + 1,
    };
    const candidateFacility = {
      ...me.facilities[0]!,
      manifest: { ...me.facilities[0]!.manifest, authzVersion: candidatePrincipal.authzVersion },
    };
    const candidateBootstrap = {
      ...bootstrap,
      principal: candidatePrincipal,
      facilities: [candidateFacility],
      leases: [{
        ...bootstrap.leases[0]!,
        lease: {
          ...bootstrap.leases[0]!.lease,
          leaseId: '00000000-0000-4000-8000-000000000009',
          authzVersion: candidatePrincipal.authzVersion,
        },
        authorizationRevision: 'fingerprint-v2',
      }],
      authorizationRevision: 'fingerprint-v2',
    } as unknown as MobileBootstrapV2Response;
    const candidateMe = {
      ...me,
      principal: candidatePrincipal,
      facilities: [candidateFacility],
      authorizationRevision: 'fingerprint-v2',
    } as unknown as MobileMeV2Response;
    const fixture = dependencies({ secrets });
    const gateway = realSessionAuthGateway({ me: candidateMe, bootstrap: candidateBootstrap });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: gateway,
      createApi: () => ({
        me: async () => candidateMe,
        bootstrap: async () => candidateBootstrap,
        logout: async () => undefined,
      }) as never,
    });
    await runtime.start();

    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'LOCKED',
      principal: { companyId: ids.companyId, principalId: ids.principalId, authzVersion: candidatePrincipal.authzVersion },
      activeFacility: null,
      workItems: [],
      cachedWork: null,
      draft: null,
      assignedProjectionState: 'UNAVAILABLE',
      writeAuthority: 'UNKNOWN',
      leaseState: 'NO_LEASE',
    });
    expect(secrets.get(pendingAuthorityKey)).toEqual(expect.any(String));
    expect(JSON.parse(secrets.get(pendingAuthorityKey)!)).toMatchObject({
      version: 1,
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: candidatePrincipal.authzVersion,
      authorizationRevision: 'fingerprint-v2',
    });
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();

    const replacementSecrets = freshProcessSecretStore(secrets).store;
    const replacement = new ProductionMobileRuntime({
      ...fixture.dependencies,
      secretStore: replacementSecrets,
      authGateway: gateway,
      createApi: () => ({
        me: async () => candidateMe,
        bootstrap: async () => candidateBootstrap,
        logout: async () => undefined,
      }) as never,
    });
    replacement.setOnline(false);
    await replacement.start();
    expect(replacement.getSnapshot()).toMatchObject({
      phase: 'LOCKED_OFFLINE',
      principal: null,
      activeFacility: null,
      workItems: [],
      cachedWork: null,
      draft: null,
      assignedProjectionState: 'UNAVAILABLE',
      writeAuthority: 'UNKNOWN',
      leaseState: 'NO_LEASE',
      errorCode: 'MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED',
    });
    await expect(replacement.unlock()).rejects.toThrow('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED');
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
    expect(database.workPayload).toBe(JSON.stringify(oldDraft));
    expect(database.bootstrapCacheFixture?.quarantined_at).toBeNull();

    const vault = {
      database,
      databaseName: 'neryth-cold-start.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: jest.fn(async () => undefined),
    };
    fixture.dependencies.openVault.mockResolvedValue(vault);
    await expect(runtime.unlock()).resolves.toBe(vault);
    expect(secrets.get(pendingAuthorityKey)).toBeUndefined();
  });

  it.each(['offline', 'background'] as const)(
    'leaves a cold-start authority marker before bootstrap failure and blocks old-slot relaunch (%s)',
    async (lifecycleDrop) => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const pendingAuthorityKey = 'neryth.pending-authority.v1';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [`neryth.vault-slot.${slot}`, '11'.repeat(32)],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const database = new RuntimeEvidenceDatabase();
    const oldDraft = {
      ...pendingEvidenceDraft(),
      title: 'F-old rejected bootstrap title',
      assetName: 'F-old rejected bootstrap asset',
      status: 'LOCAL_DRAFT' as const,
    };
    database.authorizationFixture = true;
    database.authorizationPrincipal = cloneJson(me.principal);
    database.authorizationRevision = ACCOUNT_REVISION_R1;
    database.leaseFixture = cloneJson(bootstrap.leases[0]!.lease);
    database.leaseFixtures = new Map([[ids.facilityId, cloneJson(bootstrap.leases[0]!.lease)]]);
    database.workPayload = JSON.stringify(oldDraft);
    database.workSyncState = 'LOCAL_DRAFT';
    database.bootstrapCacheFixture = {
      bootstrap_json: JSON.stringify(bootstrap),
      received_monotonic_ms: 900,
      cached_at: oldDraft.updatedAt,
      quarantined_at: null,
      account_access_mode: 'FULL',
      account_access_revision: ACCOUNT_REVISION_R1,
    };
    const candidatePrincipal = {
      ...me.principal,
      authzVersion: me.principal.authzVersion + 1,
    };
    const candidateFacility = {
      ...me.facilities[0]!,
      manifest: { ...me.facilities[0]!.manifest, authzVersion: candidatePrincipal.authzVersion },
    };
    const candidateMe = {
      ...me,
      principal: candidatePrincipal,
      facilities: [candidateFacility],
      authorizationRevision: 'fingerprint-v2',
    } as unknown as MobileMeV2Response;
    let markBootstrapStarted!: () => void;
    let rejectBootstrap!: (reason?: unknown) => void;
    const bootstrapStarted = new Promise<void>((resolve) => { markBootstrapStarted = resolve; });
    const bootstrapGate = new Promise<MobileBootstrapV2Response>((_resolve, reject) => {
      rejectBootstrap = reject;
    });
    const fixture = dependencies({ secrets });
    const oldVault = {
      database,
      databaseName: 'neryth-cold-rejected-bootstrap.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: jest.fn(async () => undefined),
    };
    fixture.dependencies.openVault.mockResolvedValue(oldVault);
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      createApi: () => ({
        me: async () => candidateMe,
        bootstrap: async () => {
          markBootstrapStarted();
          return bootstrapGate;
        },
        logout: async () => undefined,
      }) as never,
    });

    const start = runtime.start();
    await bootstrapStarted;
    const markerBeforeFailure = secrets.get(pendingAuthorityKey);
    if (lifecycleDrop === 'offline') runtime.setOnline(false);
    else runtime.setForeground(false);
    rejectBootstrap(new MobileTransportError());
    if (lifecycleDrop === 'offline') await start;

    // The receipt must precede bootstrap dispatch; otherwise a process death
    // in this window leaves the old encrypted slot eligible for offline open.
    expect(markerBeforeFailure).toEqual(expect.any(String));
    expect(JSON.parse(markerBeforeFailure!)).toMatchObject({
      version: 1,
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: candidatePrincipal.authzVersion,
      authorizationRevision: 'fingerprint-v2',
    });

    const replacementSecrets = freshProcessSecretStore(secrets).store;
    const replacement = new ProductionMobileRuntime({
      ...fixture.dependencies,
      secretStore: replacementSecrets,
      createApi: () => ({
        me: async () => candidateMe,
        bootstrap: async () => candidateMe as unknown as MobileBootstrapV2Response,
        logout: async () => undefined,
      }) as never,
    });
    replacement.setOnline(false);
    await replacement.start();
    expect(replacement.getSnapshot()).toMatchObject({
      phase: 'LOCKED_OFFLINE',
      principal: null,
      activeFacility: null,
      workItems: [],
      cachedWork: null,
      draft: null,
      assignedProjectionState: 'UNAVAILABLE',
      writeAuthority: 'UNKNOWN',
      leaseState: 'NO_LEASE',
      errorCode: 'MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED',
    });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(replacement.unlock()).rejects.toThrow('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED');
    consoleError.mockRestore();
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
    expect(database.workPayload).toBe(JSON.stringify(oldDraft));
    expect(database.bootstrapCacheFixture?.quarantined_at).toBeNull();
    if (lifecycleDrop === 'background') {
      runtime.setForeground(true);
      await start;
    }
    },
  );

  it('atomically denies retained offline vaults after an explicit rejection and survives restart ambiguity', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 1, slot, slots: [slot] })],
    ]);
    const rejected = dependencies({
      secrets,
      refresh: async () => { throw new MobileApiError(401, 'MOBILE_DEVICE_NOT_AUTHORIZED', 'secret detail', null); },
    });
    const runtime = new ProductionMobileRuntime({
      ...rejected.dependencies,
      randomId: () => '90000000-0000-4000-8000-000000000009',
    });
    await runtime.start();

    const denied = await loadActiveVaultSlot(rejected.dependencies.secretStore);
    expect(denied).toEqual({
      version: 2,
      slot: null,
      slots: [slot],
      offlineDeny: {
        version: 1,
        reason: 'EXPLICIT_AUTH_REJECTION',
        nonce: '90000000-0000-4000-8000-000000000009',
      },
    });
    expect(JSON.stringify(denied)).not.toContain('MOBILE_DEVICE_NOT_AUTHORIZED');
    expect(JSON.stringify(denied)).not.toContain('refresh-old');
    expect(JSON.stringify(denied)).not.toContain('secret detail');

    const ambiguous = dependencies({ secrets, refresh: async () => { throw new MobileTransportError(); } });
    const relaunched = new ProductionMobileRuntime(ambiguous.dependencies);
    await relaunched.start();
    expect(relaunched.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      errorCode: 'REAUTHENTICATION_REQUIRED',
      principal: null,
      writeAuthority: 'FROZEN',
    });
    expect(ambiguous.dependencies.openVault).not.toHaveBeenCalled();
  });

  it('keeps the current process denied and removes the locator alias when marker persistence fails', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 1, slot, slots: [slot] })],
    ]);
    const fixture = dependencies({
      secrets,
      refresh: async () => { throw new MobileApiError(403, 'MOBILE_ACCESS_DISABLED', 'private detail', null); },
    });
    const baseStore = fixture.dependencies.secretStore;
    const failingStore = {
      get: baseStore.get,
      set: async (key: string, value: string) => {
        if (key === 'neryth.active-vault-slot.v1' && value.includes('offlineDeny') && !value.includes('"offlineDeny":null')) {
          throw new Error('SECURE_STORE_WRITE_FAILED');
        }
        await baseStore.set(key, value);
      },
      remove: baseStore.remove,
    };
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      secretStore: failingStore,
      randomId: () => '90000000-0000-4000-8000-000000000009',
    });

    await runtime.start();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED', errorCode: 'REAUTHENTICATION_REQUIRED',
    });
    expect(secrets.has('neryth.active-vault-slot.v1')).toBe(false);
    runtime.setOnline(false);
    await expect(runtime.unlock()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
  });

  it('clears an offline deny marker only after password SESSION coherence and durable bootstrap persistence', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-revoked'],
      [`neryth.vault-slot.${slot}`, '11'.repeat(32)],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2,
        slot: null,
        slots: [slot],
        offlineDeny: {
          version: 1,
          reason: 'EXPLICIT_AUTH_REJECTION',
          nonce: '90000000-0000-4000-8000-000000000009',
        },
      })],
    ]);
    const fixture = dependencies({ secrets });
    const database = new RuntimeEvidenceDatabase();
    database.bootstrapCachePersistenceVisible = false;
    const login = {
      outcome: 'SESSION' as const,
      accessToken: 'password-access', refreshToken: 'password-refresh', tokenType: 'Bearer' as const,
      expiresInSeconds: 900, deviceId: ids.deviceId,
      deviceSessionId: '00000000-0000-4000-8000-000000000006', integrityVerification: 'METADATA_ONLY' as const,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    };
    const databaseOpener = {
      exists: jest.fn(async () => true),
      open: jest.fn(async () => database),
    };
    fixture.dependencies.openVault.mockImplementation((input) => openOpaquePrincipalVault({
      ...input,
      databaseOpener,
    }));
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: realSessionAuthGateway({
        login,
        refresh: {
          accessToken: 'rotated', refreshToken: 'rotated-refresh', tokenType: 'Bearer', expiresInSeconds: 900,
          accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
        },
      }),
      randomId: () => '80000000-0000-4000-8000-000000000008',
    });

    await runtime.start();
    await runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'password' });
    expect((await loadActiveVaultSlot(fixture.dependencies.secretStore))?.offlineDeny).not.toBeNull();
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(runtime.unlock()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED', writeAuthority: 'FROZEN', errorCode: 'REAUTHENTICATION_REQUIRED',
    });
    const adoptedEnrollment = JSON.parse(
      secrets.get(signingEnrollmentSecretName('acme', 'tech@example.com'))!,
    ) as Record<string, unknown>;
    expect(adoptedEnrollment).toMatchObject({ v: 1, state: 'ADOPTED_PUBLIC' });
    expect(adoptedEnrollment).not.toHaveProperty('privateKeyHex');
    expect((runtime as unknown as { pendingSigningEnrollmentIdentity: unknown })
      .pendingSigningEnrollmentIdentity).toBeNull();
    expect(await loadActiveVaultSlot(fixture.dependencies.secretStore)).toMatchObject({
      slot: null,
      offlineDeny: { reason: 'IDENTITY_TRANSITION' },
    });
    database.bootstrapCachePersistenceVisible = true;
    await runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'password' });
    await runtime.unlock();
    expect(await loadActiveVaultSlot(fixture.dependencies.secretStore)).toEqual({
      version: 2,
      slot,
      slots: [slot],
      offlineDeny: null,
    });
    consoleError.mockRestore();
  });

  it('locks a deferred vault handle locally and never republishes its principal after logout', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    let releaseOpen!: (vault: any) => void;
    let markOpenStarted!: () => void;
    const openFlight = new Promise<any>((resolve) => { releaseOpen = resolve; });
    const openStarted = new Promise<void>((resolve) => { markOpenStarted = resolve; });
    const fixture = dependencies({ secrets });
    fixture.dependencies.openVault.mockImplementation(async () => {
      markOpenStarted();
      return openFlight;
    });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    await runtime.start();
    const unlock = runtime.unlock();
    await openStarted;
    const logout = runtime.logout();
    const lock = jest.fn(async () => undefined);
    releaseOpen({
      database: new RuntimeEvidenceDatabase(),
      databaseName: 'neryth-deferred.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock,
    });

    await expect(unlock).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await logout;
    expect(lock).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', principal: null, activeFacility: null });
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(ids.principalId);
    consoleError.mockRestore();
  });

  it('fences a deferred user unlock on background and closes its late vault handle exactly once', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    let releaseOpen!: (vault: PrincipalVaultSession) => void;
    let markOpenStarted!: () => void;
    const openStarted = new Promise<void>((resolve) => { markOpenStarted = resolve; });
    const openFlight = new Promise<PrincipalVaultSession>((resolve) => { releaseOpen = resolve; });
    const lock = jest.fn(async () => undefined);
    const fixture = dependencies({ secrets });
    fixture.dependencies.openVault.mockImplementation(async () => {
      markOpenStarted();
      return openFlight;
    });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    const resumeOnline = jest.spyOn(runtime, 'resumeOnline');
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await runtime.start();

    const unlock = runtime.unlock();
    await openStarted;
    runtime.setForeground(false);
    releaseOpen({
      database: new RuntimeEvidenceDatabase(),
      databaseName: 'neryth-background-open.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock,
    });

    await expect(unlock).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await waitForRuntimeCondition(() => lock.mock.calls.length === 1, 'background late vault lock');
    expect(fixture.dependencies.openVault).toHaveBeenCalledTimes(1);
    expect(lock).toHaveBeenCalledTimes(1);
    expect(resumeOnline).not.toHaveBeenCalled();
    expect((runtime as unknown as { vault: unknown }).vault).toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'LOCKED', writeAuthority: 'UNKNOWN' });
    consoleError.mockRestore();
  });

  it('fences a background unlock while configuring and never resumes the late continuation', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    const database = new RuntimeEvidenceDatabase();
    database.authorizationFixture = true;
    database.authorizationPrincipal = bootstrap.principal;
    database.authorizationRevision = ACCOUNT_REVISION_R1;
    database.authorizationMode = 'FULL';
    database.leaseFixtures.set(ids.facilityId, bootstrap.leases[0]!.lease);
    database.facilitySelection = {
      company_id: ids.companyId,
      principal_id: ids.principalId,
      authz_version: ids.authzVersion,
      facility_id: ids.facilityId,
      revision: 1,
      updated_at: '2026-08-05T00:00:00.000Z',
    };
    const fixture = dependencies({ secrets });
    const provisionedSigner = await DeviceSigningKey.loadOrCreate({
      companyId: ids.companyId,
      principalId: ids.principalId,
      secretStore: fixture.dependencies.secretStore,
      allowCreate: true,
    });
    provisionedSigner.destroy();
    const lock = jest.fn(async () => undefined);
    fixture.dependencies.openVault.mockResolvedValue({
      database,
      databaseName: 'neryth-background-configure.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock,
    });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    const persistenceRead = database.deferNextGetFirst(/FROM authorization_snapshot/);
    const resumeOnline = jest.spyOn(runtime, 'resumeOnline');
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await runtime.start();

    const unlock = runtime.unlock();
    await persistenceRead.started;
    persistenceRead.release();
    const candidatePersistenceRead = database.deferNextGetFirst(/FROM authorization_snapshot/);
    await candidatePersistenceRead.started;
    candidatePersistenceRead.release();
    const configureRead = database.deferNextGetFirst(/FROM authorization_snapshot/);
    await configureRead.started;
    expect((runtime as unknown as { vault: unknown }).vault).not.toBeNull();
    runtime.setForeground(false);
    expect((runtime as unknown as { vault: unknown }).vault).toBeNull();
    configureRead.release();

    await expect(unlock).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await waitForRuntimeCondition(() => lock.mock.calls.length === 1, 'background configure vault lock');
    expect((runtime as unknown as {
      authorization: unknown;
      syncEngine: unknown;
      signer: unknown;
    })).toMatchObject({ authorization: null, syncEngine: null, signer: null });
    expect(resumeOnline).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'LOCKED', writeAuthority: 'UNKNOWN' });
    expect(runtime.getSnapshot().phase).not.toBe('READY');
    consoleError.mockRestore();
  });

  it('fences a background unlock while online resume is in flight and closes the committed vault immediately', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    const database = new RuntimeEvidenceDatabase();
    database.authorizationFixture = true;
    database.authorizationPrincipal = bootstrap.principal;
    database.authorizationRevision = ACCOUNT_REVISION_R1;
    database.authorizationMode = 'FULL';
    database.leaseFixtures.set(ids.facilityId, bootstrap.leases[0]!.lease);
    database.facilitySelection = {
      company_id: ids.companyId,
      principal_id: ids.principalId,
      authz_version: ids.authzVersion,
      facility_id: ids.facilityId,
      revision: 1,
      updated_at: '2026-08-05T00:00:00.000Z',
    };
    const fixture = dependencies({ secrets });
    const provisionedSigner = await DeviceSigningKey.loadOrCreate({
      companyId: ids.companyId,
      principalId: ids.principalId,
      secretStore: fixture.dependencies.secretStore,
      allowCreate: true,
    });
    provisionedSigner.destroy();
    const lock = jest.fn(async () => undefined);
    fixture.dependencies.openVault.mockResolvedValue({
      database,
      databaseName: 'neryth-background-resume.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock,
    });
    let meCalls = 0;
    let markResumeStarted!: () => void;
    let releaseResume!: () => void;
    const resumeStarted = new Promise<void>((resolve) => { markResumeStarted = resolve; });
    const resumeGate = new Promise<void>((resolve) => { releaseResume = resolve; });
    const apiMe = jest.fn(async () => {
      meCalls += 1;
      if (meCalls === 2) {
        markResumeStarted();
        await resumeGate;
      }
      return me;
    });
    const apiBootstrap = jest.fn(async () => bootstrap);
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      createApi: () => ({
        me: apiMe,
        bootstrap: apiBootstrap,
        logout: async () => undefined,
      }) as never,
    });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await runtime.start();

    const unlock = runtime.unlock();
    await resumeStarted;
    expect((runtime as unknown as { vault: unknown }).vault).not.toBeNull();
    runtime.setForeground(false);
    expect((runtime as unknown as { vault: unknown }).vault).toBeNull();
    releaseResume();

    await expect(unlock).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await waitForRuntimeCondition(() => lock.mock.calls.length === 1, 'background resume vault lock');
    expect(fixture.dependencies.openVault).toHaveBeenCalledTimes(1);
    expect(apiMe).toHaveBeenCalledTimes(2);
    expect(apiBootstrap).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'LOCKED', writeAuthority: 'UNKNOWN' });
    expect(runtime.getSnapshot().phase).not.toBe('READY');
    consoleError.mockRestore();
  });

  it('fences executeOnline authority hydration across a background-active ABA', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    const fixture = dependencies({ secrets });
    let meCalls = 0;
    let markResumeStarted!: () => void;
    let releaseResume!: () => void;
    const resumeStarted = new Promise<void>((resolve) => { markResumeStarted = resolve; });
    const resumeGate = new Promise<void>((resolve) => { releaseResume = resolve; });
    const backgroundMe = {
      ...me,
      principal: { ...me.principal, principalId: '00000000-0000-0000-0000-000000000299' },
    };
    const backgroundBootstrap = {
      ...bootstrap,
      principal: backgroundMe.principal,
    };
    const apiMe = jest.fn(async () => {
      meCalls += 1;
      if (meCalls === 2) {
        markResumeStarted();
        await resumeGate;
        return backgroundMe;
      }
      return me;
    });
    const apiBootstrap = jest.fn(async () => (
      apiMe.mock.calls.length === 2 ? backgroundBootstrap : bootstrap
    ));
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      createApi: () => ({
        me: apiMe,
        bootstrap: apiBootstrap,
        logout: async () => undefined,
      }) as never,
    });
    await runtime.start();

    const database = new RuntimeEvidenceDatabase();
    const oldDraft = { ...pendingEvidenceDraft(), status: 'CACHED' as const };
    database.authorizationFixture = true;
    database.authorizationPrincipal = cloneJson(bootstrap.principal);
    database.authorizationRevision = ACCOUNT_REVISION_R1;
    database.leaseFixtures.set(ids.facilityId, cloneJson(bootstrap.leases[0]!.lease));
    database.bootstrapCacheFixture = {
      bootstrap_json: JSON.stringify(bootstrap),
      received_monotonic_ms: 900,
      cached_at: oldDraft.updatedAt,
      quarantined_at: null,
      account_access_mode: bootstrap.accountAccess.mode,
      account_access_revision: bootstrap.accountAccessRevision,
    };
    database.workPayload = JSON.stringify(oldDraft);
    database.workSyncState = 'CACHED';
    Object.assign(runtime as unknown as Record<string, unknown>, {
      vault: {
        database,
        databaseName: 'neryth-online-background-hydration.db',
        vaultId: slot,
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock: jest.fn(async () => undefined),
      },
    });
    const staleResume = runtime.resumeOnline();
    await resumeStarted;
    runtime.setForeground(false);
    releaseResume();
    await staleResume;

    expect(apiMe).toHaveBeenCalledTimes(2);
    // The verified B response fences A across the lifecycle drop; a fresh
    // bootstrap retry is not allowed to resurrect the old authority.
    expect(apiBootstrap).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'STALE_AUTHORIZATION',
      activeFacility: null,
      workItems: [],
      cachedWork: null,
      draft: null,
      assignedProjectionState: 'UNAVAILABLE',
      writeAuthority: 'FROZEN',
      leaseState: 'NO_LEASE',
      errorCode: 'MOBILE_AUTHORIZATION_SCOPE_MISMATCH',
    });
    expect(database.bootstrapCacheFixture?.quarantined_at).not.toBeNull();
    expect(database.leaseQuarantineAt.size).toBe(1);
    // Cached work remains encrypted and recoverable, but the cache/lease
    // barriers make it unreachable to an offline replacement runtime.
    expect(database.workPayload).toBe(JSON.stringify(oldDraft));
    expect(database.workSyncState).toBe('CACHED');
  });

  it('rejects a stale unlock after its final online hydration await without republishing the old principal', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    const fixture = dependencies({ secrets });
    const provisionedSigner = await DeviceSigningKey.loadOrCreate({
      companyId: ids.companyId,
      principalId: ids.principalId,
      secretStore: fixture.dependencies.secretStore,
      allowCreate: true,
    });
    provisionedSigner.destroy();
    const lock = jest.fn(async () => undefined);
    fixture.dependencies.openVault.mockResolvedValue({
      database: new RuntimeEvidenceDatabase(),
      databaseName: 'neryth-final-await.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock,
    });
    let markResumeStarted!: () => void;
    let releaseResume!: () => void;
    const resumeStarted = new Promise<void>((resolve) => { markResumeStarted = resolve; });
    const resumeGate = new Promise<void>((resolve) => { releaseResume = resolve; });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    const resumeOnline = jest.spyOn(runtime, 'resumeOnline').mockImplementation(async () => {
      markResumeStarted();
      await resumeGate;
    });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await runtime.start();

    const unlock = runtime.unlock();
    await resumeStarted;
    const logout = runtime.logout();
    releaseResume();
    await logout;

    await expect(unlock).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    expect(lock).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNED_OUT', principal: null, activeFacility: null, cachedWork: null, draft: null,
    });
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain(ids.principalId);
    resumeOnline.mockRestore();
    consoleError.mockRestore();
  });

  it('returns one exact unlock promise for a current generation and rejects a stale generation', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [`neryth.vault-slot.${slot}`, '11'.repeat(32)],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    const fixture = dependencies({ secrets });
    let releaseOpen!: (vault: PrincipalVaultSession) => void;
    let markOpenStarted!: () => void;
    const openStarted = new Promise<void>((resolve) => { markOpenStarted = resolve; });
    const openFlight = new Promise<PrincipalVaultSession>((resolve) => { releaseOpen = resolve; });
    const openedVault = {
      database: new RuntimeEvidenceDatabase(),
      databaseName: 'neryth-unlock-flight.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: jest.fn(async () => undefined),
    };
    fixture.dependencies.openVault.mockImplementation(async () => {
      markOpenStarted();
      return openFlight;
    });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    await runtime.start();

    const first = runtime.unlock();
    await openStarted;
    const duplicate = runtime.unlock();
    expect(duplicate).toBe(first);

    (runtime as unknown as { fenceWriteRuntime(): number }).fenceWriteRuntime();
    const stale = runtime.unlock();
    await expect(stale).rejects.toThrow('MOBILE_VAULT_UNLOCK_BUSY');
    releaseOpen(openedVault);
    await expect(first).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
  });

  it.each([
    {
      label: 'unchanged FULL', accountAccess: fullAccess, revision: ACCOUNT_REVISION_R1,
      writeAuthority: 'UNKNOWN', disconnectBeforeRetry: false,
    },
    {
      label: 'READ_ONLY', accountAccess: readOnlyAccess, revision: ACCOUNT_REVISION_R2,
      writeAuthority: 'FROZEN', disconnectBeforeRetry: false,
    },
    {
      label: 'READ_ONLY followed by connection loss', accountAccess: readOnlyAccess, revision: ACCOUNT_REVISION_R2,
      writeAuthority: 'FROZEN', disconnectBeforeRetry: true,
    },
  ])('recovers a retriable locked state when a same-session 401 refresh publishes $label during final hydration', async ({
    accountAccess, revision, writeAuthority, disconnectBeforeRetry,
  }) => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-initial'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    const database = new RuntimeEvidenceDatabase();
    const lockFirst = jest.fn(async () => undefined);
    const lockSecond = jest.fn(async () => undefined);
    const openVault = jest.fn()
      .mockResolvedValueOnce({
        database,
        databaseName: 'neryth-refresh-first.db',
        vaultId: slot,
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock: lockFirst,
      })
      .mockResolvedValueOnce({
        database,
        databaseName: 'neryth-refresh-second.db',
        vaultId: slot,
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock: lockSecond,
      });
    const refreshedMe = { ...me, accountAccess, accountAccessRevision: revision };
    const refreshedBootstrap = {
      ...bootstrap,
      accountAccess,
      accountAccessRevision: revision,
      leases: accountAccess.mode === 'FULL'
        ? bootstrap.leases.map((entry) => ({ ...entry, accountAccessRevision: revision }))
        : [],
    };
    let meRequests = 0;
    const fetcher = jest.fn(async (request: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(request)).pathname;
      const authorization = new Headers(init?.headers).get('authorization');
      if (path === '/api/v1/mobile/me') {
        meRequests += 1;
        if (meRequests === 2 && authorization === 'Bearer access-initial') return mobileResponse({}, 401);
        return mobileResponse(authorization === 'Bearer access-refreshed' ? refreshedMe : me);
      }
      if (path === '/api/v1/mobile/bootstrap') {
        return mobileResponse(authorization === 'Bearer access-refreshed' ? refreshedBootstrap : bootstrap);
      }
      if (path === '/api/v1/mobile/offline-lease/refresh') {
        return mobileResponse(refreshedBootstrap.leases[0]);
      }
      if (path === '/api/v1/mobile/field/my-work') {
        return mobileResponse({ protocolVersion: 2, schemaVersion: 1, cursor: null, nextCursor: null, changes: [] });
      }
      throw new Error(`UNEXPECTED_MOBILE_PATH:${path}`);
    });
    let refreshCalls = 0;
    let authorityGate: ReturnType<RuntimeEvidenceDatabase['deferNextTransaction']> | null = null;
    const runtimeDependencies = dependencies({ secrets }).dependencies;
    const secretStore = runtimeDependencies.secretStore;
    const provisionedSigner = await DeviceSigningKey.loadOrCreate({
      companyId: ids.companyId,
      principalId: ids.principalId,
      secretStore,
      allowCreate: true,
    });
    provisionedSigner.destroy();
    const refresh = jest.fn(async () => {
      refreshCalls += 1;
      if (refreshCalls === 1) {
        return {
          accessToken: 'access-initial', refreshToken: 'refresh-initial', tokenType: 'Bearer', expiresInSeconds: 900,
          accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
        };
      }
      authorityGate = database.deferNextTransaction();
      return {
        accessToken: 'access-refreshed', refreshToken: 'refresh-refreshed', tokenType: 'Bearer', expiresInSeconds: 900,
        accountAccess, accountAccessRevision: revision,
      };
    });
    const runtime = new ProductionMobileRuntime({
      authGateway: { refresh } as never,
      secretStore,
      logoutIntentFence: runtimeDependencies.logoutIntentFence,
      openVault,
      createApi: (session) => new MobileApiClient('https://api.neryth.test', session, fetcher as typeof fetch),
      platform: 'IOS',
      deviceName: 'Test iPhone',
      wallNow: () => Date.parse('2026-08-05T00:00:00.000Z'),
      monotonicNow: () => 1_000,
    });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await runtime.start();
    const observedPhases: string[] = [];
    const unsubscribe = runtime.subscribe(() => { observedPhases.push(runtime.getSnapshot().phase); });

    const firstUnlock = runtime.unlock();
    await expect(firstUnlock).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    expect(authorityGate).not.toBeNull();
    await authorityGate!.started;
    expect(lockFirst).toHaveBeenCalledTimes(1);
    expect((runtime as unknown as { vault: unknown }).vault).toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'LOCKED',
      accountAccess,
      accountAccessRevision: revision,
      writeAuthority,
      errorCode: 'MOBILE_VAULT_UNLOCK_FAILED',
    });
    expect((runtime as unknown as { authorityBootstrapRefreshRequired: boolean })
      .authorityBootstrapRefreshRequired).toBe(accountAccess.mode === 'READ_ONLY');
    expect(observedPhases).not.toContain('READY');

    if (disconnectBeforeRetry) runtime.setOnline(false);
    const secondUnlock = runtime.unlock();
    await Promise.resolve();
    await Promise.resolve();
    expect(openVault).toHaveBeenCalledTimes(1);
    authorityGate!.release();
    if (disconnectBeforeRetry) {
      await expect(secondUnlock).rejects.toThrow('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED');
      expect(openVault).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'LOCKED_OFFLINE', online: false, accountAccess: readOnlyAccess,
        accountAccessRevision: ACCOUNT_REVISION_R2, writeAuthority: 'FROZEN',
        errorCode: 'MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED',
      });
      expect(await loadActiveVaultSlot(secretStore)).toMatchObject({
        slot,
        offlineDeny: null,
      });
      expect(refresh).toHaveBeenCalledTimes(2);
      runtime.setOnline(true);
      await expect(runtime.unlock()).resolves.toMatchObject({ databaseName: 'neryth-refresh-second.db' });
    } else {
      await expect(secondUnlock).resolves.toMatchObject({ databaseName: 'neryth-refresh-second.db' });
    }
    expect((runtime as unknown as { authorityBootstrapRefreshRequired: boolean })
      .authorityBootstrapRefreshRequired).toBe(false);
    expect(lockSecond).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'READY', accountAccess, accountAccessRevision: revision,
      writeAuthority: accountAccess.mode === 'FULL' ? 'FULL' : 'FROZEN',
    });
    unsubscribe();
    consoleError.mockRestore();
  });

  it('isolates READ_ONLY logout cleanup failures, survives relaunch, and retries each sparse resource once', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    const fixture = dependencies({ secrets });
    const lock = jest.fn()
      .mockRejectedValueOnce(new Error('LOCK_FAILED'))
      .mockResolvedValue(undefined);
    const vault = {
      database: new RuntimeEvidenceDatabase(),
      databaseName: 'neryth-read-only.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock,
    };
    const serverLogout = jest.fn()
      .mockRejectedValueOnce(new Error('SERVER_UNAVAILABLE'))
      .mockResolvedValue(undefined);
    const clearQueryScope = jest.fn()
      .mockRejectedValueOnce(new Error('QUERY_PURGE_FAILED'))
      .mockResolvedValue(undefined);
    const removeSession = jest.fn()
      .mockRejectedValueOnce(new Error('TOKEN_REMOVE_FAILED'))
      .mockResolvedValue(undefined);
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      createApi: () => ({ logout: serverLogout }) as never,
      randomId: () => '70000000-0000-4000-8000-000000000007',
    });
    runtime.registerQueryScopeCleaner(clearQueryScope);
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime, {
        accountAccess: readOnlyAccess,
        accountAccessRevision: ACCOUNT_REVISION_R1,
        writeAuthority: 'FROZEN',
        principal: me.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A' },
      }),
      session: { logout: removeSession },
      api: { logout: serverLogout },
      vault,
      bootstrap: {
        ...bootstrap,
        accountAccess: readOnlyAccess,
        leases: bootstrap.leases.map((entry) => ({ ...entry, accountAccess: readOnlyAccess })),
      },
      signer: null,
    });

    await expect(runtime.logout()).resolves.toBeUndefined();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'LOGOUT_RECOVERY_REQUIRED',
      principal: null,
      activeFacility: null,
      cachedWork: null,
      draft: null,
      writeAuthority: 'FROZEN',
      errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
      logout: {
        state: 'LOCAL_RECOVERY_REQUIRED',
        pendingSteps: ['SESSION', 'LOCAL_CACHE', 'VAULT', 'SERVER'],
        serverStatus: 'REJECTED',
      },
    });
    const denied = await loadActiveVaultSlot(fixture.dependencies.secretStore);
    expect(denied).toMatchObject({ slot: null, slots: [slot], offlineDeny: { reason: 'AUTHORITY_PERSISTENCE_FAILED' } });
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    const relaunched = new ProductionMobileRuntime(fixture.dependencies);
    await relaunched.start();
    expect(relaunched.getSnapshot()).toMatchObject({
      phase: 'LOGOUT_RECOVERY_REQUIRED',
      principal: null,
      writeAuthority: 'FROZEN',
    });

    const firstRetry = runtime.retryLogoutRecovery();
    const joinedRetry = runtime.retryLogoutRecovery();
    expect(joinedRetry).toBe(firstRetry);
    await firstRetry;
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
    expect(clearQueryScope).toHaveBeenCalledTimes(2);
    expect(lock).toHaveBeenCalledTimes(2);
    expect(removeSession).toHaveBeenCalledTimes(2);
    expect(serverLogout).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(runtime.getSnapshot())).not.toMatch(/LOCK_FAILED|QUERY_PURGE_FAILED|TOKEN_REMOVE_FAILED|SERVER_UNAVAILABLE/);
  });

  it.each([
    ['pending queue freeze', 'PENDING_QUEUE', 'PENDING_OPERATIONS', false, 'PENDING_QUEUE_FREEZE_FAILED'],
    ['evidence lifecycle', 'EVIDENCE', 'EVIDENCE', false, 'EVIDENCE_LIFECYCLE_FREEZE_FAILED'],
    ['evidence pending preservation', 'EVIDENCE', 'EVIDENCE', false, 'EVIDENCE_PENDING_NOT_PRESERVED'],
    ['session secret removal', 'SESSION_SECRET', 'SESSION', true, 'REFRESH_TOKEN_REMOVE_FAILED'],
    ['signing key destruction', 'SIGNING_KEY', 'SIGNING', true, 'SIGNING_KEY_LOCK_FAILED'],
    ['query cache clearing', 'QUERY_SCOPE', 'LOCAL_CACHE', true, 'QUERY_SCOPE_CLEAR_FAILED'],
    ['vault locking', 'VAULT', 'VAULT', true, 'VAULT_LOCK_FAILED'],
  ] as const)(
    'maps a %s failure to a safe local recovery receipt and retries exactly once',
    async (_label, step, presentationStep, pendingPreserved, failureCode) => {
      const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
      armScopedLogoutRuntime(runtime);
      const completed = logoutResult();
      const hiddenRefreshSecret = 'refresh-secret-must-not-enter-snapshot';
      const retry = jest.fn(async () => {
        if (hiddenRefreshSecret.length === 0) throw new Error('unreachable');
        return completed;
      });
      const recovery: MobileLogoutRecoveryHandle = {
        pendingSteps: () => [step],
        retry,
      };
      const initial = logoutResult({
        errorCode: failureCode,
        pending: [step],
        pendingPreserved,
        recovery,
      });
      const coordinatorLogout = jest.spyOn(MobileLogoutCoordinator.prototype, 'logout')
        .mockResolvedValue(initial);
      try {
        await runtime.logout();
        expect(runtime.getSnapshot()).toMatchObject({
          phase: 'LOGOUT_RECOVERY_REQUIRED',
          principal: null,
          writeAuthority: 'FROZEN',
          logout: {
            state: 'LOCAL_RECOVERY_REQUIRED',
            pendingSteps: [presentationStep],
            pendingPreserved,
            serverStatus: 'CONFIRMED',
          },
        });
        const serialized = JSON.stringify(runtime.getSnapshot());
        expect(serialized).not.toContain(hiddenRefreshSecret);
        expect(serialized).not.toContain(failureCode);
        await expect(runtime.signIn({ workspace: 'acme', identifier: 'tech', password: 'secret' }))
          .rejects.toThrow('MOBILE_LOGOUT_RECOVERY_REQUIRED');

        const firstRetry = runtime.retryLogoutRecovery();
        const joinedRetry = runtime.retryLogoutRecovery();
        expect(joinedRetry).toBe(firstRetry);
        await firstRetry;
        expect(retry).toHaveBeenCalledTimes(1);
        expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
      } finally {
        coordinatorLogout.mockRestore();
      }
    },
  );

  it.each(['REJECTED', 'TIMED_OUT'] as const)(
    'isolates a locally closed but %s server revoke and preserves its bounded receipt',
    async (serverStatus) => {
      const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
      armScopedLogoutRuntime(runtime);
      const completed = logoutResult();
      const retry = jest.fn(async () => completed);
      const recovery: MobileLogoutRecoveryHandle = {
        pendingSteps: () => ['SERVER'],
        retry,
      };
      const initial = logoutResult({
        errorCode: serverStatus === 'TIMED_OUT' ? 'SERVER_LOGOUT_TIMEOUT' : 'SERVER_LOGOUT_UNCONFIRMED',
        pending: ['SERVER'],
        recovery,
        serverStatus,
      });
      const coordinatorLogout = jest.spyOn(MobileLogoutCoordinator.prototype, 'logout')
        .mockResolvedValue(initial);
      try {
        await runtime.logout();
        expect(runtime.getSnapshot()).toMatchObject({
          phase: 'SERVER_REVOKE_UNCONFIRMED',
          principal: null,
          logout: {
            state: 'SERVER_UNCONFIRMED',
            pendingSteps: ['SERVER'],
            serverStatus,
          },
        });
        const firstRetry = runtime.retryLogoutRecovery();
        const joinedRetry = runtime.retryLogoutRecovery();
        expect(joinedRetry).toBe(firstRetry);
        await firstRetry;
        expect(retry).toHaveBeenCalledTimes(1);
        expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
      } finally {
        coordinatorLogout.mockRestore();
      }
    },
  );

  it('keeps an opaque recovery handle after an unexpected retry rejection', async () => {
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    armScopedLogoutRuntime(runtime);
    const completed = logoutResult();
    const retry = jest.fn()
      .mockRejectedValueOnce(new Error('PRIVATE_RETRY_CAUSE'))
      .mockResolvedValue(completed);
    const recovery: MobileLogoutRecoveryHandle = {
      pendingSteps: () => ['QUERY_SCOPE'],
      retry,
    };
    const initial = logoutResult({
      errorCode: 'QUERY_SCOPE_CLEAR_FAILED',
      pending: ['QUERY_SCOPE'],
      recovery,
    });
    const coordinatorLogout = jest.spyOn(MobileLogoutCoordinator.prototype, 'logout')
      .mockResolvedValue(initial);
    try {
      await runtime.logout();
      await expect(runtime.retryLogoutRecovery()).rejects.toThrow('MOBILE_LOGOUT_RECOVERY_RETRY_FAILED');
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'LOGOUT_RECOVERY_REQUIRED',
        logout: { pendingSteps: ['LOCAL_CACHE'] },
      });
      expect(JSON.stringify(runtime.getSnapshot())).not.toContain('PRIVATE_RETRY_CAUSE');

      await runtime.retryLogoutRecovery();
      expect(retry).toHaveBeenCalledTimes(2);
      expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
    } finally {
      coordinatorLogout.mockRestore();
    }
  });

  it('retries a settled scoped server rejection with one new non-overlapping revoke', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    const fixture = dependencies({ secrets });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    const { serverLogout } = armScopedLogoutRuntime(runtime);
    serverLogout
      .mockRejectedValueOnce(new Error('SERVER_REJECTED_PRIVATE_DETAIL'))
      .mockResolvedValue(undefined);

    await runtime.logout();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SERVER_REVOKE_UNCONFIRMED',
      logout: { serverStatus: 'REJECTED', pendingSteps: ['SERVER'] },
    });
    expect(serverLogout).toHaveBeenCalledTimes(1);
    expect(await loadActiveVaultSlot(fixture.dependencies.secretStore)).toMatchObject({
      slot: null,
      offlineDeny: { reason: 'AUTHORITY_PERSISTENCE_FAILED' },
    });
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    const relaunched = new ProductionMobileRuntime(fixture.dependencies);
    await relaunched.start();
    expect(relaunched.getSnapshot().phase).toBe('LOGOUT_RECOVERY_REQUIRED');

    await runtime.retryLogoutRecovery();
    expect(serverLogout).toHaveBeenCalledTimes(2);
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('SERVER_REJECTED_PRIVATE_DETAIL');
  });

  it('withholds recovery publication until the offline-deny readback barrier commits', async () => {
    const locatorKey = 'neryth.active-vault-slot.v1';
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [locatorKey, JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    let releaseMarker!: () => void;
    let markerStarted!: () => void;
    const markerStartedPromise = new Promise<void>((resolve) => { markerStarted = resolve; });
    const markerRelease = new Promise<void>((resolve) => { releaseMarker = resolve; });
    const secretStore: RuntimeTestSecretStore = {
      get: async (key) => secrets.get(key) ?? null,
      set: async (key, value) => {
        if (key === locatorKey && value.includes('AUTHORITY_PERSISTENCE_FAILED')) {
          markerStarted();
          await markerRelease;
        }
        secrets.set(key, value);
      },
      remove: async (key) => { secrets.delete(key); },
    };
    const runtime = new ProductionMobileRuntime(dependencies({ secretStore }).dependencies);
    const { serverLogout } = armScopedLogoutRuntime(runtime);
    serverLogout.mockRejectedValue(new Error('SERVER_REJECTED_PRIVATE_DETAIL'));

    const logout = runtime.logout();
    await markerStartedPromise;

    expect(runtime.getSnapshot().phase).toBe('SIGNING_OUT');
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    releaseMarker();
    await logout;

    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SERVER_REVOKE_UNCONFIRMED',
      logout: { serverStatus: 'REJECTED' },
    });
  });

  it('uses confirmed locator removal as the independent fallback when marker persistence fails', async () => {
    const locatorKey = 'neryth.active-vault-slot.v1';
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [locatorKey, JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    const secretStore: RuntimeTestSecretStore = {
      get: async (key) => secrets.get(key) ?? null,
      set: async (key, value) => {
        if (key === locatorKey && value.includes('AUTHORITY_PERSISTENCE_FAILED')) {
          throw new Error('PRIVATE_MARKER_WRITE_FAILURE');
        }
        secrets.set(key, value);
      },
      remove: async (key) => { secrets.delete(key); },
    };
    const refresh = jest.fn(async () => ({
      accessToken: 'should-not-run', refreshToken: 'should-not-run', tokenType: 'Bearer', expiresInSeconds: 900,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    }));
    const fixture = dependencies({ secretStore, refresh });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    const { serverLogout } = armScopedLogoutRuntime(runtime);
    serverLogout.mockRejectedValue(new Error('PRIVATE_SERVER_REJECTION'));

    await runtime.logout();

    expect(runtime.getSnapshot().phase).toBe('SERVER_REVOKE_UNCONFIRMED');
    expect(await loadActiveVaultSlot(secretStore)).toBeNull();
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    const relaunched = new ProductionMobileRuntime(fixture.dependencies);
    await relaunched.start();
    expect(relaunched.getSnapshot().phase).toBe('LOGOUT_RECOVERY_REQUIRED');
    expect(refresh).not.toHaveBeenCalled();
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('PRIVATE_MARKER_WRITE_FAILURE');
  });

  it('keeps relaunch denied by the marker while refresh removal remains retry-owned', async () => {
    const locatorKey = 'neryth.active-vault-slot.v1';
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [locatorKey, JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    let failRefreshRemoval = true;
    const secretStore: RuntimeTestSecretStore = {
      get: async (key) => secrets.get(key) ?? null,
      set: async (key, value) => { secrets.set(key, value); },
      remove: async (key) => {
        if (failRefreshRemoval && key === ACTIVE_REFRESH_TOKEN_KEY) {
          throw new Error('PRIVATE_REFRESH_REMOVE_FAILURE');
        }
        secrets.delete(key);
      },
    };
    const refresh = jest.fn(async () => ({
      accessToken: 'should-not-run', refreshToken: 'should-not-run', tokenType: 'Bearer', expiresInSeconds: 900,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    }));
    const fixture = dependencies({ secretStore, refresh });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    armScopedLogoutRuntime(runtime);

    await runtime.logout();

    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNING_OUT',
      logout: { pendingSteps: ['SESSION'] },
    });
    expect(await loadActiveVaultSlot(secretStore)).toMatchObject({
      slot: null,
      offlineDeny: { reason: 'AUTHORITY_PERSISTENCE_FAILED' },
    });
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(true);
    const relaunched = new ProductionMobileRuntime(fixture.dependencies);
    await relaunched.start();
    expect(relaunched.getSnapshot().phase).toBe('LOGOUT_RECOVERY_REQUIRED');
    expect(refresh).not.toHaveBeenCalled();

    failRefreshRemoval = false;
    await runtime.retryLogoutRecovery();

    expect(runtime.getSnapshot().phase).toBe('SIGNED_OUT');
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('PRIVATE_REFRESH_REMOVE_FAILURE');
  });

  it('keeps failed durable barriers retry-owned instead of deadlocking in SIGNING_OUT', async () => {
    const locatorKey = 'neryth.active-vault-slot.v1';
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [locatorKey, JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    let failBarriers = true;
    const secretStore: RuntimeTestSecretStore = {
      get: async (key) => secrets.get(key) ?? null,
      set: async (key, value) => {
        if (failBarriers && key === locatorKey) throw new Error('PRIVATE_MARKER_FAILURE');
        secrets.set(key, value);
      },
      remove: async (key) => {
        if (failBarriers && (key === locatorKey || key === ACTIVE_REFRESH_TOKEN_KEY)) {
          throw new Error('PRIVATE_REMOVE_FAILURE');
        }
        secrets.delete(key);
      },
    };
    const runtime = new ProductionMobileRuntime(dependencies({ secretStore }).dependencies);
    armScopedLogoutRuntime(runtime);

    await runtime.logout();

    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNING_OUT',
      logout: { pendingSteps: ['SESSION'] },
    });
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(true);
    failBarriers = false;

    await runtime.retryLogoutRecovery();

    expect(runtime.getSnapshot().phase).toBe('SIGNED_OUT');
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect(await loadActiveVaultSlot(secretStore)).toMatchObject({ slot: null });
    expect(JSON.stringify(runtime.getSnapshot())).not.toMatch(/PRIVATE_MARKER_FAILURE|PRIVATE_REMOVE_FAILURE/);
  });

  it('removes an orphaned pending-authority marker before completing local logout', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const pendingAuthorityKey = 'neryth.pending-authority.v1';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const fixture = dependencies({ secrets });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    const owner = await (runtime as unknown as {
      ensurePendingAuthoritativeAuthorityMarker(scope: {
        vaultSlot: string;
        companyId: string;
        principalId: string;
        authzVersion: number;
        authorizationRevision: string;
        accountAccessRevision: string;
        role: typeof bootstrap.principal.role;
        assignedFacilityIds: readonly string[];
        authorityFingerprint: string;
      }): Promise<unknown>;
    }).ensurePendingAuthoritativeAuthorityMarker({
      vaultSlot: slot,
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: bootstrap.principal.authzVersion,
      authorizationRevision: bootstrap.authorizationRevision,
      accountAccessRevision: bootstrap.accountAccessRevision,
      role: bootstrap.principal.role,
      assignedFacilityIds: [...bootstrap.principal.assignedFacilityIds].sort(),
      authorityFingerprint: '1'.repeat(64),
    });
    Object.assign(runtime as unknown as Record<string, unknown>, {
      pendingAuthoritativeAuthorityOwner: owner,
    });
    armScopedLogoutRuntime(runtime);

    await runtime.logout();

    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect((await loadActiveVaultSlot(fixture.dependencies.secretStore))?.slot).toBeNull();
    expect(secrets.has(pendingAuthorityKey)).toBe(false);
  });

  it('keeps logout recovery owned until pending-authority removal has exact null readback', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const pendingAuthorityKey = 'neryth.pending-authority.v1';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
      [pendingAuthorityKey, pendingAuthorityMarkerBytes(slot)],
    ]);
    let blockPendingMarkerRemoval = true;
    const secretStore: RuntimeTestSecretStore = {
      get: async (key) => secrets.get(key) ?? null,
      set: async (key, value) => { secrets.set(key, value); },
      remove: async (key) => {
        if (blockPendingMarkerRemoval && key === pendingAuthorityKey) return;
        secrets.delete(key);
      },
    };
    const runtime = new ProductionMobileRuntime(dependencies({ secretStore }).dependencies);
    armScopedLogoutRuntime(runtime);

    await runtime.logout();

    expect(runtime.getSnapshot().phase).not.toBe('SIGNED_OUT');
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect(secrets.has(pendingAuthorityKey)).toBe(true);

    blockPendingMarkerRemoval = false;
    await runtime.retryLogoutRecovery();

    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
    expect(secrets.has(pendingAuthorityKey)).toBe(false);
  });

  it('recovers when pending-authority removal commits before its first readback fails', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const pendingAuthorityKey = 'neryth.pending-authority.v1';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
      [pendingAuthorityKey, pendingAuthorityMarkerBytes(slot)],
    ]);
    let failFirstAbsentMarkerReadback = true;
    const secretStore: RuntimeTestSecretStore = {
      get: async (key) => {
        if (key === pendingAuthorityKey && !secrets.has(key) && failFirstAbsentMarkerReadback) {
          failFirstAbsentMarkerReadback = false;
          throw new Error('PRIVATE_POST_REMOVE_READBACK_FAILURE');
        }
        return secrets.get(key) ?? null;
      },
      set: async (key, value) => { secrets.set(key, value); },
      remove: async (key) => { secrets.delete(key); },
    };
    const runtime = new ProductionMobileRuntime(dependencies({ secretStore }).dependencies);
    armScopedLogoutRuntime(runtime);

    await runtime.logout();

    expect(runtime.getSnapshot().phase).not.toBe('SIGNED_OUT');
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect(secrets.has(pendingAuthorityKey)).toBe(false);

    await runtime.retryLogoutRecovery();

    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('PRIVATE_POST_REMOVE_READBACK_FAILURE');
  });

  it('checks an independent durable logout intent before any credential read after every SecureStore barrier rejects', async () => {
    const locatorKey = 'neryth.active-vault-slot.v1';
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [locatorKey, JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    let failBarriers = true;
    const credentialReads: string[] = [];
    const secretStore: RuntimeTestSecretStore = {
      get: async (key) => {
        credentialReads.push(key);
        return secrets.get(key) ?? null;
      },
      set: async (key, value) => {
        if (failBarriers && key === locatorKey) throw new Error('PRIVATE_MARKER_FAILURE');
        secrets.set(key, value);
      },
      remove: async (key) => {
        if (failBarriers && (key === locatorKey || key === ACTIVE_REFRESH_TOKEN_KEY)) {
          throw new Error('PRIVATE_REMOVE_FAILURE');
        }
        secrets.delete(key);
      },
    };
    const refresh = jest.fn(async () => ({
      accessToken: 'revived-access', refreshToken: 'revived-refresh', tokenType: 'Bearer', expiresInSeconds: 900,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    }));
    const nativeFence = logoutIntentFenceFixture();
    const firstFixture = dependencies({ secretStore, refresh });
    const first = new ProductionMobileRuntime({
      ...firstFixture.dependencies,
      logoutIntentFence: nativeFence,
    } as never);
    armScopedLogoutRuntime(first);

    await first.logout();

    expect(nativeFence.begin).toHaveBeenCalledTimes(1);
    expect(first.getSnapshot().phase).toBe('SIGNING_OUT');
    expect(secrets.get(ACTIVE_REFRESH_TOKEN_KEY)).toBe('refresh-old');
    credentialReads.length = 0;
    const sweepEvidencePlaintext = jest.fn(async () => undefined);

    const relaunched = new ProductionMobileRuntime({
      ...dependencies({ secretStore, refresh }).dependencies,
      logoutIntentFence: nativeFence,
      sweepEvidencePlaintext,
    } as never);
    await relaunched.start();

    expect(nativeFence.read).toHaveBeenCalled();
    expect(sweepEvidencePlaintext).toHaveBeenCalledTimes(1);
    expect(credentialReads).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
    expect(relaunched.getSnapshot()).toMatchObject({
      phase: 'LOGOUT_RECOVERY_REQUIRED',
      logout: { state: 'LOCAL_RECOVERY_REQUIRED' },
    });

    failBarriers = false;
    await relaunched.retryLogoutRecovery();

    expect(nativeFence.clear).toHaveBeenCalledTimes(1);
    expect(relaunched.getSnapshot().phase).toBe('SIGNED_OUT');
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    const third = new ProductionMobileRuntime({
      ...dependencies({ secretStore, refresh }).dependencies,
      logoutIntentFence: nativeFence,
    } as never);
    await third.start();
    expect(third.getSnapshot().phase).toBe('REAUTHENTICATION_REQUIRED');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('fails closed without credential reads when the native logout intent is unreadable or corrupt', async () => {
    const credentialReads: string[] = [];
    const secretStore: RuntimeTestSecretStore = {
      get: async (key) => {
        credentialReads.push(key);
        return key === ACTIVE_REFRESH_TOKEN_KEY ? 'refresh-old' : null;
      },
      set: async () => undefined,
      remove: async () => undefined,
    };
    const refresh = jest.fn(async () => ({
      accessToken: 'revived-access', refreshToken: 'revived-refresh', tokenType: 'Bearer', expiresInSeconds: 900,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    }));
    const nativeFence: RuntimeTestLogoutIntentFence = {
      begin: async () => ({ version: 1, nonce: '20000000-0000-4000-8000-000000000002' }),
      read: async () => { throw new Error('PRIVATE_CORRUPT_NATIVE_STATE'); },
      clear: async () => undefined,
    };
    const sweepEvidencePlaintext = jest.fn(async () => undefined);
    const runtime = new ProductionMobileRuntime({
      ...dependencies({ secretStore, refresh }).dependencies,
      logoutIntentFence: nativeFence,
      sweepEvidencePlaintext,
    });

    await runtime.start();

    expect(credentialReads).toEqual([]);
    expect(sweepEvidencePlaintext).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'LOGOUT_RECOVERY_REQUIRED',
      logout: { state: 'LOCAL_RECOVERY_REQUIRED' },
    });
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('PRIVATE_CORRUPT_NATIVE_STATE');
  });

  it('requires a fresh single-flight plaintext sweep before clearing a later logout fence', async () => {
    let cleanupFails = false;
    const sweepEvidencePlaintext = jest.fn(async () => {
      if (cleanupFails) throw new Error('private later plaintext path');
    });
    const nativeFence = logoutIntentFenceFixture();
    const runtime = new ProductionMobileRuntime({
      ...dependencies({}).dependencies,
      logoutIntentFence: nativeFence,
      sweepEvidencePlaintext,
    } as never);

    await runtime.start();
    expect(sweepEvidencePlaintext).toHaveBeenCalledTimes(1);
    armScopedLogoutRuntime(runtime);
    cleanupFails = true;

    await runtime.logout();

    expect(sweepEvidencePlaintext).toHaveBeenCalledTimes(2);
    expect(nativeFence.clear).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNING_OUT',
      writeAuthority: 'FROZEN',
      errorCode: 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED',
    });
    cleanupFails = false;
    const firstRetry = runtime.retryLogoutRecovery();
    const concurrentRetry = runtime.retryLogoutRecovery();
    expect(concurrentRetry).toBe(firstRetry);
    await Promise.all([firstRetry, concurrentRetry]);

    expect(sweepEvidencePlaintext).toHaveBeenCalledTimes(3);
    expect(nativeFence.clear).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot().phase).toBe('SIGNED_OUT');
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('private later plaintext path');
  });

  it('keeps pending logout recovery fenced until evidence plaintext cleanup is confirmed', async () => {
    const locatorKey = 'neryth.active-vault-slot.v1';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [locatorKey, JSON.stringify({
        version: 2, slot: null, slots: [], offlineDeny: null,
      })],
    ]);
    const credentialRead = jest.fn(async (key: string) => secrets.get(key) ?? null);
    const nativeFence = logoutIntentFenceFixture();
    await nativeFence.begin();
    let cleanupFails = true;
    const sweepEvidencePlaintext = jest.fn(async () => {
      if (cleanupFails) throw new Error('private filesystem detail');
    });
    const runtime = new ProductionMobileRuntime({
      ...dependencies({
        secretStore: {
          get: credentialRead,
          set: async (key, value) => { secrets.set(key, value); },
          remove: async (key) => { secrets.delete(key); },
        },
      }).dependencies,
      logoutIntentFence: nativeFence,
      sweepEvidencePlaintext,
    } as never);

    await runtime.start();

    expect(credentialRead).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'LOGOUT_RECOVERY_REQUIRED',
      writeAuthority: 'FROZEN',
      errorCode: 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED',
    });

    await runtime.retryLogoutRecovery();

    expect(nativeFence.clear).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNING_OUT',
      writeAuthority: 'FROZEN',
      errorCode: 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED',
    });

    cleanupFails = false;
    await runtime.retryLogoutRecovery();

    expect(nativeFence.clear).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot().phase).toBe('SIGNED_OUT');
    expect(sweepEvidencePlaintext).toHaveBeenCalledTimes(3);
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('private filesystem detail');
  });

  it('sweeps owned evidence plaintext before reading credentials on relaunch', async () => {
    const events: string[] = [];
    const secretStore: RuntimeTestSecretStore = {
      get: async () => {
        events.push('credential-read');
        return null;
      },
      set: async () => undefined,
      remove: async () => undefined,
    };
    const runtime = new ProductionMobileRuntime({
      ...dependencies({ secretStore }).dependencies,
      sweepEvidencePlaintext: async () => { events.push('evidence-sweep'); },
    });

    await runtime.start();

    expect(events[0]).toBe('evidence-sweep');
    expect(events).toContain('credential-read');
  });

  it('keeps a background cold start free of credential, refresh, and vault-open side effects until foreground', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const secretStore: RuntimeTestSecretStore = {
      get: jest.fn(async (key) => secrets.get(key) ?? null),
      set: async (key, value) => { secrets.set(key, value); },
      remove: async (key) => { secrets.delete(key); },
    };
    const refresh = jest.fn(async () => ({
      accessToken: 'access-rotated', refreshToken: 'refresh-rotated', tokenType: 'Bearer', expiresInSeconds: 900,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    }));
    const nativeFence = logoutIntentFenceFixture();
    const fixture = dependencies({ secretStore, refresh, logoutIntentFence: nativeFence });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);

    runtime.setForeground(false);
    const start = runtime.start();
    expect(runtime.start()).toBe(start);
    await waitForRuntimeCondition(
      () => nativeFence.read.mock.calls.length === 1,
      'background cold start native fence read',
    );

    expect(secretStore.get).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe('STARTING');

    runtime.setForeground(true);
    await start;

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe('LOCKED');
  });

  it('fences a stale startup continuation at a credential await and resumes exactly once in foreground', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    let credentialReadStarted!: () => void;
    let releaseCredentialRead!: () => void;
    const credentialReadGate = new Promise<void>((resolve) => { releaseCredentialRead = resolve; });
    const credentialReadObserved = new Promise<void>((resolve) => { credentialReadStarted = resolve; });
    const secretStore: RuntimeTestSecretStore = {
      get: jest.fn(async (key) => {
        if (key === ACTIVE_REFRESH_TOKEN_KEY) {
          credentialReadStarted();
          await credentialReadGate;
        }
        return secrets.get(key) ?? null;
      }),
      set: async (key, value) => { secrets.set(key, value); },
      remove: async (key) => { secrets.delete(key); },
    };
    const refresh = jest.fn(async () => ({
      accessToken: 'access-rotated', refreshToken: 'refresh-rotated', tokenType: 'Bearer', expiresInSeconds: 900,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    }));
    const fixture = dependencies({ secretStore, refresh });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);

    const start = runtime.start();
    await credentialReadObserved;
    runtime.setForeground(false);
    releaseCredentialRead();
    await waitForRuntimeCondition(
      () => (runtime as unknown as { foregroundWaiters: Set<unknown> }).foregroundWaiters.size === 1,
      'stale startup waits for foreground',
    );

    expect(refresh).not.toHaveBeenCalled();
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
    runtime.setForeground(true);
    await start;

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe('LOCKED');
  });

  it('keeps a pre-dispatch startup refresh retryable across background and active resume', async () => {
    const slot = '00000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    let runtime!: ProductionMobileRuntime;
    let tokenReads = 0;
    const secretStore: RuntimeTestSecretStore = {
      get: jest.fn(async (key) => {
        if (key === ACTIVE_REFRESH_TOKEN_KEY) {
          tokenReads += 1;
          // The third token read is the AccessSession claim immediately before
          // its refresh callback dispatches. Fence precisely at that edge.
          if (tokenReads === 3) runtime.setForeground(false);
        }
        return secrets.get(key) ?? null;
      }),
      set: jest.fn(async (key, value) => { secrets.set(key, value); }),
      remove: jest.fn(async (key) => { secrets.delete(key); }),
    };
    const refresh = jest.fn(async () => ({
      accessToken: 'access-after-resume',
      refreshToken: 'refresh-after-resume',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    }));
    const fixture = dependencies({ secretStore, refresh });
    runtime = new ProductionMobileRuntime(fixture.dependencies);

    const start = runtime.start();
    await waitForRuntimeCondition(
      () => tokenReads >= 3
        && !(runtime as unknown as { foreground: boolean }).foreground
        && (runtime as unknown as { foregroundWaiters: Set<unknown> }).foregroundWaiters.size > 0,
      'pre-dispatch refresh foreground wait',
    );
    expect(refresh).not.toHaveBeenCalled();
    expect((runtime as unknown as { session: MemoryAccessSession | null }).session?.currentState())
      .not.toBe('SIGN_IN_REQUIRED');

    runtime.setForeground(true);
    await start;

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot().phase).toBe('LOCKED');
    expect((runtime as unknown as { session: MemoryAccessSession | null }).session?.currentState())
      .toBe('AUTHENTICATED');
  });

  it('allows an in-flight startup refresh to rotate durably but fences authoritative API reads until foreground', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    let resolveFirstRefresh!: (value: unknown) => void;
    let refreshStarted!: () => void;
    const firstRefresh = new Promise<unknown>((resolve) => { resolveFirstRefresh = resolve; });
    const refresh = jest.fn()
      .mockImplementationOnce(() => {
        refreshStarted();
        return firstRefresh;
      })
      .mockResolvedValue({
        accessToken: 'access-fresh', refreshToken: 'refresh-fresh', tokenType: 'Bearer', expiresInSeconds: 900,
        accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
      });
    const setCredential = jest.fn(async (key: string, value: string) => { secrets.set(key, value); });
    const secretStore: RuntimeTestSecretStore = {
      get: jest.fn(async (key) => secrets.get(key) ?? null),
      set: setCredential,
      remove: jest.fn(async (key) => { secrets.delete(key); }),
    };
    const apiMe = jest.fn(async () => me);
    const apiBootstrap = jest.fn(async () => bootstrap);
    const fixture = dependencies({ secretStore, refresh });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      createApi: () => ({
        me: apiMe,
        bootstrap: apiBootstrap,
        logout: async () => undefined,
      }) as never,
    });
    const phases: string[] = [];
    runtime.subscribe(() => { phases.push(runtime.getSnapshot().phase); });
    const firstRefreshStarted = new Promise<void>((resolve) => { refreshStarted = resolve; });
    const start = runtime.start();
    await firstRefreshStarted;

    runtime.setForeground(false);
    resolveFirstRefresh({
      accessToken: 'access-stale', refreshToken: 'refresh-stale', tokenType: 'Bearer', expiresInSeconds: 900,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    });
    for (let attempt = 0; attempt < 8; attempt += 1) await Promise.resolve();

    await waitForRuntimeCondition(
      () => setCredential.mock.calls.some(([, value]) => value === 'refresh-stale'),
      'in-flight refresh durable rotation',
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(secrets.get(ACTIVE_REFRESH_TOKEN_KEY)).toBe('refresh-stale');
    expect(apiMe).not.toHaveBeenCalled();
    expect(apiBootstrap).not.toHaveBeenCalled();
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe('STARTING');
    expect(phases).not.toContain('LOCKED');

    runtime.setForeground(true);
    await start;

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(setCredential).toHaveBeenCalledWith(ACTIVE_REFRESH_TOKEN_KEY, 'refresh-stale', 'REFRESH_TOKEN');
    expect(apiMe).toHaveBeenCalledTimes(1);
    expect(apiBootstrap).toHaveBeenCalledTimes(1);
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe('LOCKED');
  });

  it('allows a startup refresh rotation to finish through SecureStore while fencing API hydration until foreground', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    let releaseRotationWrite!: () => void;
    let rotationWriteStarted!: () => void;
    const rotationWriteGate = new Promise<void>((resolve) => { releaseRotationWrite = resolve; });
    const rotationWriteObserved = new Promise<void>((resolve) => { rotationWriteStarted = resolve; });
    const secretStore: RuntimeTestSecretStore = {
      get: jest.fn(async (key) => secrets.get(key) ?? null),
      set: jest.fn(async (key, value) => {
        if (key === ACTIVE_REFRESH_TOKEN_KEY && value === 'refresh-stale') {
          rotationWriteStarted();
          await rotationWriteGate;
        }
        secrets.set(key, value);
      }),
      remove: jest.fn(async (key) => { secrets.delete(key); }),
    };
    const refresh = jest.fn().mockResolvedValueOnce({
      accessToken: 'access-stale', refreshToken: 'refresh-stale', tokenType: 'Bearer', expiresInSeconds: 900,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    });
    const apiMe = jest.fn(async () => me);
    const apiBootstrap = jest.fn(async () => bootstrap);
    const fixture = dependencies({ secretStore, refresh });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      createApi: () => ({
        me: apiMe,
        bootstrap: apiBootstrap,
        logout: async () => undefined,
      }) as never,
    });
    const start = runtime.start();
    await rotationWriteObserved;

    runtime.setForeground(false);
    releaseRotationWrite();
    await waitForRuntimeCondition(
      () => secrets.get(ACTIVE_REFRESH_TOKEN_KEY) === 'refresh-stale',
      'stale rotation durable write',
    );

    expect(secrets.get(ACTIVE_REFRESH_TOKEN_KEY)).toBe('refresh-stale');
    expect(apiMe).not.toHaveBeenCalled();
    expect(apiBootstrap).not.toHaveBeenCalled();
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe('STARTING');

    runtime.setForeground(true);
    await start;

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(secrets.get(ACTIVE_REFRESH_TOKEN_KEY)).toBe('refresh-stale');
    expect(apiMe).toHaveBeenCalledTimes(1);
    expect(apiBootstrap).toHaveBeenCalledTimes(1);
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe('LOCKED');
  });

  it('fails closed without credential access when evidence plaintext cleanup cannot be confirmed', async () => {
    const credentialRead = jest.fn(async () => 'refresh-old');
    let cleanupFails = true;
    const sweepEvidencePlaintext = jest.fn(async () => {
      if (cleanupFails) throw new Error('private filesystem detail');
    });
    const refresh = jest.fn(async () => ({
      accessToken: 'revived-access', refreshToken: 'revived-refresh', tokenType: 'Bearer', expiresInSeconds: 900,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    }));
    const runtime = new ProductionMobileRuntime({
      ...dependencies({
        refresh,
        secretStore: {
          get: credentialRead,
          set: async () => undefined,
          remove: async () => undefined,
        },
      }).dependencies,
      sweepEvidencePlaintext,
    });

    await runtime.start();

    expect(credentialRead).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNED_OUT',
      writeAuthority: 'FROZEN',
      errorCode: 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED',
    });
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('private filesystem detail');

    await expect(runtime.signIn({
      workspace: 'acme', identifier: 'tech@example.com', password: 'password',
    })).rejects.toThrow('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
    expect(credentialRead).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();

    cleanupFails = false;
    await runtime.start();

    expect(sweepEvidencePlaintext).toHaveBeenCalledTimes(3);
    expect(credentialRead).toHaveBeenCalled();
  });

  it('does not read credentials or refresh when logout begins after the startup fence read', async () => {
    const locatorKey = 'neryth.active-vault-slot.v1';
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [locatorKey, JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    const credentialReads: string[] = [];
    const secretStore: RuntimeTestSecretStore = {
      get: async (key) => {
        credentialReads.push(key);
        return secrets.get(key) ?? null;
      },
      set: async (key, value) => { secrets.set(key, value); },
      remove: async (key) => { secrets.delete(key); },
    };
    let releaseRead!: () => void;
    let releaseBegin!: () => void;
    const readGate = new Promise<void>((resolve) => { releaseRead = resolve; });
    const beginGate = new Promise<void>((resolve) => { releaseBegin = resolve; });
    let pending: { version: 1; nonce: string } | null = null;
    const nativeFence: RuntimeTestLogoutIntentFence = {
      read: jest.fn(async () => {
        await readGate;
        return null;
      }),
      begin: jest.fn(async () => {
        pending = { version: 1, nonce: '20000000-0000-4000-8000-000000000002' };
        await beginGate;
        return pending;
      }),
      clear: jest.fn(async (receipt) => {
        if (pending?.nonce !== receipt.nonce) throw new Error('LOGOUT_INTENT_NONCE_MISMATCH');
        pending = null;
      }),
    };
    const refresh = jest.fn(async () => ({
      accessToken: 'revived-access', refreshToken: 'revived-refresh', tokenType: 'Bearer', expiresInSeconds: 900,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    }));
    const runtime = new ProductionMobileRuntime({
      ...dependencies({ secretStore, refresh }).dependencies,
      logoutIntentFence: nativeFence,
    });

    const start = runtime.start();
    await Promise.resolve();
    expect(nativeFence.read).toHaveBeenCalledTimes(1);
    const logout = runtime.logout();
    await Promise.resolve();
    expect(nativeFence.begin).toHaveBeenCalledTimes(1);

    releaseRead();
    await start;

    expect(credentialReads).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe('SIGNING_OUT');

    releaseBegin();
    await logout;
    expect(runtime.getSnapshot().phase).toBe('SIGNED_OUT');
  });

  it('does not dispatch refresh when logout begins during the session token read', async () => {
    const locatorKey = 'neryth.active-vault-slot.v1';
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [locatorKey, JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    let releaseTokenRead!: () => void;
    let tokenReadStarted!: () => void;
    const tokenReadGate = new Promise<void>((resolve) => { releaseTokenRead = resolve; });
    const tokenReadObserved = new Promise<void>((resolve) => { tokenReadStarted = resolve; });
    let refreshReads = 0;
    const secretStore: RuntimeTestSecretStore = {
      get: async (key) => {
        if (key === ACTIVE_REFRESH_TOKEN_KEY && ++refreshReads === 2) {
          tokenReadStarted();
          await tokenReadGate;
        }
        return secrets.get(key) ?? null;
      },
      set: async (key, value) => { secrets.set(key, value); },
      remove: async (key) => { secrets.delete(key); },
    };
    let releaseBegin!: () => void;
    const beginGate = new Promise<void>((resolve) => { releaseBegin = resolve; });
    const nativeFence = logoutIntentFenceFixture();
    const committedBegin = nativeFence.begin.getMockImplementation()!;
    nativeFence.begin.mockImplementationOnce(async () => {
      await beginGate;
      return committedBegin();
    });
    const refresh = jest.fn(async () => ({
      accessToken: 'revived-access', refreshToken: 'revived-refresh', tokenType: 'Bearer', expiresInSeconds: 900,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    }));
    const runtime = new ProductionMobileRuntime({
      ...dependencies({ secretStore, refresh }).dependencies,
      logoutIntentFence: nativeFence,
    });

    const start = runtime.start();
    await tokenReadObserved;
    const logout = runtime.logout();
    await Promise.resolve();
    expect(nativeFence.begin).toHaveBeenCalledTimes(1);

    releaseTokenRead();
    await start;

    expect(refresh).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe('SIGNING_OUT');

    releaseBegin();
    await logout;
    expect(runtime.getSnapshot().phase).toBe('SIGNED_OUT');
  });

  it('bounds a hung native fence read and enters recovery without credential access', async () => {
    jest.useFakeTimers();
    try {
      const credentialReads: string[] = [];
      const never = new Promise<never>(() => undefined);
      const nativeFence: RuntimeTestLogoutIntentFence = {
        read: jest.fn(() => never),
        begin: jest.fn(() => never),
        clear: jest.fn(async () => undefined),
      };
      const secretStore: RuntimeTestSecretStore = {
        get: async (key) => {
          credentialReads.push(key);
          return key === ACTIVE_REFRESH_TOKEN_KEY ? 'refresh-old' : null;
        },
        set: async () => undefined,
        remove: async () => undefined,
      };
      const refresh = jest.fn();
      const runtime = new ProductionMobileRuntime({
        ...dependencies({ secretStore, refresh }).dependencies,
        logoutIntentFence: nativeFence,
        logoutQuiescenceTimeoutMs: 1_000,
      } as never);

      const start = runtime.start();
      await jest.advanceTimersByTimeAsync(1_000);
      await start;

      expect(nativeFence.read).toHaveBeenCalledTimes(1);
      expect(credentialReads).toEqual([]);
      expect(refresh).not.toHaveBeenCalled();
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'LOGOUT_RECOVERY_REQUIRED',
        logout: { state: 'LOCAL_RECOVERY_REQUIRED' },
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a timed-out native clear exact and retry-owned without duplicating the flight', async () => {
    jest.useFakeTimers();
    try {
      let releaseClear!: () => void;
      const clearGate = new Promise<void>((resolve) => { releaseClear = resolve; });
      const nativeFence = logoutIntentFenceFixture();
      const committedClear = nativeFence.clear.getMockImplementation()!;
      nativeFence.clear.mockImplementationOnce(async (receipt) => {
        await clearGate;
        await committedClear(receipt);
      });
      const runtime = new ProductionMobileRuntime({
        ...dependencies({ logoutIntentFence: nativeFence }).dependencies,
        logoutIntentFence: nativeFence,
        logoutQuiescenceTimeoutMs: 1_000,
      } as never);
      armScopedLogoutRuntime(runtime);

      const logout = runtime.logout();
      await jest.advanceTimersByTimeAsync(1_000);
      await logout;

      expect(nativeFence.clear).toHaveBeenCalledTimes(1);
      expect(nativeFence.clear).toHaveBeenCalledWith({
        version: 1,
        nonce: '20000000-0000-4000-8000-000000000002',
      });
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'SIGNING_OUT',
        logout: { state: 'LOCAL_RECOVERY_REQUIRED' },
      });

      releaseClear();
      await Promise.resolve();
      await runtime.retryLogoutRecovery();

      expect(nativeFence.clear).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot().phase).toBe('SIGNED_OUT');
    } finally {
      jest.useRealTimers();
    }
  });

  it('commits the native intent before server revoke or any local logout closure step', async () => {
    let releaseBegin!: () => void;
    const beginGate = new Promise<void>((resolve) => { releaseBegin = resolve; });
    const nativeFence = logoutIntentFenceFixture();
    const commitBegin = nativeFence.begin.getMockImplementation()!;
    nativeFence.begin.mockImplementationOnce(async () => {
      await beginGate;
      return commitBegin();
    });
    const runtime = new ProductionMobileRuntime({
      ...dependencies({ logoutIntentFence: nativeFence }).dependencies,
      logoutIntentFence: nativeFence,
    });
    const { clearQueryScope, database, lock, serverLogout } = armScopedLogoutRuntime(runtime);

    const logout = runtime.logout();
    await Promise.resolve();

    expect(nativeFence.begin).toHaveBeenCalledTimes(1);
    expect(serverLogout).not.toHaveBeenCalled();
    expect(database.runs).toEqual([]);
    expect(clearQueryScope).not.toHaveBeenCalled();
    expect(lock).not.toHaveBeenCalled();

    releaseBegin();
    await logout;

    expect(serverLogout).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot().phase).toBe('SIGNED_OUT');
  });

  it('keeps native begin failure retry-owned without touching credentials or logout effects', async () => {
    const nativeFence = logoutIntentFenceFixture();
    nativeFence.begin.mockRejectedValueOnce(new Error('PRIVATE_NATIVE_BEGIN_FAILURE'));
    const secretStore: RuntimeTestSecretStore = {
      get: jest.fn(async () => null),
      set: jest.fn(async () => undefined),
      remove: jest.fn(async () => undefined),
    };
    const runtime = new ProductionMobileRuntime({
      ...dependencies({ secretStore, logoutIntentFence: nativeFence }).dependencies,
      logoutIntentFence: nativeFence,
    });
    const { clearQueryScope, lock, serverLogout } = armScopedLogoutRuntime(runtime);

    await runtime.logout();

    expect(secretStore.get).not.toHaveBeenCalled();
    expect(secretStore.set).not.toHaveBeenCalled();
    expect(secretStore.remove).not.toHaveBeenCalled();
    expect(serverLogout).not.toHaveBeenCalled();
    expect(clearQueryScope).not.toHaveBeenCalled();
    expect(lock).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNING_OUT',
      logout: { state: 'LOCAL_RECOVERY_REQUIRED' },
    });
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('PRIVATE_NATIVE_BEGIN_FAILURE');

    await runtime.retryLogoutRecovery();

    expect(nativeFence.begin).toHaveBeenCalledTimes(2);
    expect(serverLogout).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot().phase).toBe('SIGNED_OUT');
  });

  it('keeps cold start bounded behind the native intent while both SecureStore barriers remain hung', async () => {
    jest.useFakeTimers();
    try {
      const locatorKey = 'neryth.active-vault-slot.v1';
      const slot = '10000000-0000-4000-8000-000000000001';
      const secrets = new Map([
        [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
        [locatorKey, JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
      ]);
      const never = new Promise<void>(() => undefined);
      const credentialReads: string[] = [];
      const secretStore: RuntimeTestSecretStore = {
        get: async (key) => {
          credentialReads.push(key);
          return secrets.get(key) ?? null;
        },
        set: async (key) => {
          if (key === locatorKey) await never;
        },
        remove: async (key) => {
          if (key === locatorKey || key === ACTIVE_REFRESH_TOKEN_KEY) await never;
        },
      };
      const refresh = jest.fn(async () => ({
        accessToken: 'revived-access', refreshToken: 'revived-refresh', tokenType: 'Bearer', expiresInSeconds: 900,
        accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
      }));
      const nativeFence = logoutIntentFenceFixture();
      const first = new ProductionMobileRuntime({
        ...dependencies({ secretStore, refresh }).dependencies,
        logoutIntentFence: nativeFence,
        logoutQuiescenceTimeoutMs: 1_000,
      } as never);
      armScopedLogoutRuntime(first);

      const logout = first.logout();
      await jest.advanceTimersByTimeAsync(1_000);
      await logout;
      expect(first.getSnapshot().phase).toBe('SIGNING_OUT');
      credentialReads.length = 0;

      const relaunched = new ProductionMobileRuntime({
        ...dependencies({ secretStore, refresh }).dependencies,
        logoutIntentFence: nativeFence,
        logoutQuiescenceTimeoutMs: 1_000,
      } as never);
      await relaunched.start();

      expect(credentialReads).toEqual([]);
      expect(refresh).not.toHaveBeenCalled();
      expect(relaunched.getSnapshot().phase).toBe('LOGOUT_RECOVERY_REQUIRED');
    } finally {
      jest.useRealTimers();
    }
  });

  it('bounds hung durable barriers and keeps an explicit retry surface', async () => {
    jest.useFakeTimers();
    try {
      const locatorKey = 'neryth.active-vault-slot.v1';
      const slot = '10000000-0000-4000-8000-000000000001';
      const secrets = new Map([
        [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
        [locatorKey, JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
      ]);
      const never = new Promise<void>(() => undefined);
      const secretStore: RuntimeTestSecretStore = {
        get: async (key) => secrets.get(key) ?? null,
        set: async (key, value) => {
          if (key === locatorKey && value.includes('AUTHORITY_PERSISTENCE_FAILED')) await never;
          secrets.set(key, value);
        },
        remove: async (key) => {
          if (key === ACTIVE_REFRESH_TOKEN_KEY) await never;
          secrets.delete(key);
        },
      };
      const runtime = new ProductionMobileRuntime({
        ...dependencies({ secretStore }).dependencies,
        logoutQuiescenceTimeoutMs: 1_000,
      });
      armScopedLogoutRuntime(runtime);

      const logout = runtime.logout();
      await jest.advanceTimersByTimeAsync(1_000);
      await logout;

      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'SIGNING_OUT',
        logout: { pendingSteps: ['SESSION'] },
      });
      const retry = runtime.retryLogoutRecovery();
      await jest.advanceTimersByTimeAsync(1_000);
      await retry;
      expect(runtime.getSnapshot().phase).toBe('SIGNING_OUT');
    } finally {
      jest.useRealTimers();
    }
  });

  it('resets durable barrier ownership for each later logout generation', async () => {
    const locatorKey = 'neryth.active-vault-slot.v1';
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-one'],
      [locatorKey, JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    const fixture = dependencies({ secrets });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);

    armScopedLogoutRuntime(runtime);
    await runtime.logout();
    expect(runtime.getSnapshot().phase).toBe('SIGNED_OUT');

    secrets.set(ACTIVE_REFRESH_TOKEN_KEY, 'refresh-two');
    secrets.set(locatorKey, JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null }));
    armScopedLogoutRuntime(runtime);
    await runtime.logout();

    expect(runtime.getSnapshot().phase).toBe('SIGNED_OUT');
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect(fixture.writes.filter(({ key, value }) => key === locatorKey
      && value.includes('AUTHORITY_PERSISTENCE_FAILED'))).toHaveLength(2);
  });

  it.each([
    ['pending queue', 1, 'PENDING_OPERATIONS'],
    ['evidence preservation', 2, 'EVIDENCE'],
  ] as const)(
    'does not skip %s cleanup when the runtime has only a partial resource graph',
    async (_label, failedTransaction, presentationStep) => {
      const database = new RuntimeEvidenceDatabase();
      const runTransaction = database.withExclusiveTransactionAsync.bind(database);
      let transactionCalls = 0;
      database.withExclusiveTransactionAsync = async (task) => {
        transactionCalls += 1;
        if (transactionCalls === failedTransaction) throw new Error('PRIVATE_TRANSACTION_FAILURE');
        await runTransaction(task);
      };
      const lock = jest.fn(async () => undefined);
      const removeSession = jest.fn(async () => undefined);
      const serverLogout = jest.fn(async () => undefined);
      const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
      Object.assign(runtime as unknown as Record<string, unknown>, {
        snapshot: readySnapshot(runtime, { principal: me.principal }),
        vault: {
          database,
          databaseName: 'neryth-sparse-preservation.db',
          vaultId: '10000000-0000-4000-8000-000000000001',
          scope: { companyId: ids.companyId, principalId: ids.principalId },
          lock,
        },
        bootstrap,
        session: { logout: removeSession },
        api: { logout: serverLogout },
        signer: null,
      });

      await runtime.logout();
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'LOGOUT_RECOVERY_REQUIRED',
        logout: {
          pendingSteps: [presentationStep, 'VAULT'],
          pendingPreserved: false,
        },
      });
      expect(lock).not.toHaveBeenCalled();
      expect(removeSession).toHaveBeenCalledTimes(1);
      expect(serverLogout).toHaveBeenCalledTimes(1);

      await runtime.retryLogoutRecovery();
      expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
      expect(lock).toHaveBeenCalledTimes(1);
      expect(removeSession).toHaveBeenCalledTimes(1);
      expect(serverLogout).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(runtime.getSnapshot())).not.toContain('PRIVATE_TRANSACTION_FAILURE');
    },
  );

  it('freezes real OFFLINE_NO_CACHE rows from vault scope before an invalidating vault lock', async () => {
    const database = new RuntimeEvidenceDatabase();
    const runTransaction = database.withExclusiveTransactionAsync.bind(database);
    const getFirst = database.getFirstAsync.bind(database);
    let transactionCalls = 0;
    let databaseClosed = false;
    database.withExclusiveTransactionAsync = async (task) => {
      if (databaseClosed) throw new Error('DATABASE_ALREADY_LOCKED');
      transactionCalls += 1;
      if (transactionCalls === 1) throw new Error('QUEUE_FREEZE_RETRY_REQUIRED');
      await runTransaction(task);
    };
    database.getFirstAsync = async <T,>(sql: string) => {
      if (databaseClosed) throw new Error('DATABASE_ALREADY_LOCKED');
      if (sql.includes('FROM evidence_metadata')) return { count: 1 } as T;
      return getFirst<T>(sql);
    };
    const lock = jest.fn(async () => { databaseClosed = true; });
    const fixture = dependencies({ secrets: new Map([[ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old']]) });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: {
        ...runtime.getSnapshot(),
        phase: 'OFFLINE_NO_CACHE',
        online: false,
        writeAuthority: 'FROZEN',
      },
      vault: {
        database,
        databaseName: 'neryth-offline-no-cache.db',
        vaultId: '10000000-0000-4000-8000-000000000001',
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock,
      },
      bootstrap: null,
      session: null,
      api: null,
      signer: null,
    });

    await runtime.logout();

    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'LOGOUT_RECOVERY_REQUIRED',
      logout: { pendingSteps: ['PENDING_OPERATIONS', 'VAULT'], pendingPreserved: false },
    });
    expect(lock).not.toHaveBeenCalled();
    expect(databaseClosed).toBe(false);
    expect(database.runs.some(({ sql, params }) => sql.includes('UPDATE evidence_metadata')
      && params.includes(ids.companyId) && params.includes(ids.principalId))).toBe(true);

    await runtime.retryLogoutRecovery();

    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
    expect(lock).toHaveBeenCalledTimes(1);
    expect(databaseClosed).toBe(true);
    expect(database.runs.some(({ sql, params }) => sql.includes('UPDATE sync_batch_runtime')
      && params.includes(ids.companyId) && params.includes(ids.principalId))).toBe(true);
  });

  it('fails closed without touching the database when bootstrap and vault scopes disagree', async () => {
    const database = new RuntimeEvidenceDatabase();
    const lock = jest.fn(async () => undefined);
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime, { principal: me.principal }),
      vault: {
        database,
        databaseName: 'neryth-scope-mismatch.db',
        vaultId: '10000000-0000-4000-8000-000000000001',
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock,
      },
      bootstrap: {
        ...bootstrap,
        principal: { ...bootstrap.principal, principalId: '00000000-0000-4000-8000-000000000099' },
      },
      session: { logout: jest.fn(async () => undefined) },
      api: { logout: jest.fn(async () => undefined) },
      signer: { destroy: jest.fn() },
    });

    await runtime.logout();

    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'LOGOUT_RECOVERY_REQUIRED',
      logout: {
        pendingSteps: ['PENDING_OPERATIONS', 'EVIDENCE', 'VAULT'],
        pendingPreserved: false,
      },
    });
    expect(database.runs).toHaveLength(0);
    expect(lock).not.toHaveBeenCalled();
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('MOBILE_LOGOUT_SCOPE_MISMATCH');
  });

  it('bounds a sparse server timeout and observes the same revoke flight without overlap', async () => {
    jest.useFakeTimers();
    try {
      let confirmServer!: () => void;
      const serverLogout = jest.fn(() => new Promise<void>((resolve) => { confirmServer = resolve; }));
      const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
      Object.assign(runtime as unknown as Record<string, unknown>, {
        snapshot: readySnapshot(runtime, { principal: me.principal }),
        api: { logout: serverLogout },
      });

      const logout = runtime.logout();
      await jest.advanceTimersByTimeAsync(2_999);
      expect(runtime.getSnapshot().phase).toBe('SIGNING_OUT');
      await jest.advanceTimersByTimeAsync(1);
      await logout;
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'SERVER_REVOKE_UNCONFIRMED',
        logout: { state: 'SERVER_UNCONFIRMED', pendingSteps: ['SERVER'], serverStatus: 'TIMED_OUT' },
      });
      expect(serverLogout).toHaveBeenCalledTimes(1);

      const retry = runtime.retryLogoutRecovery();
      await jest.advanceTimersByTimeAsync(2_999);
      expect(serverLogout).toHaveBeenCalledTimes(1);
      confirmServer();
      await retry;
      expect(serverLogout).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
    } finally {
      jest.useRealTimers();
    }
  });

  it('restores the locked phase and publishes only a safe vault failure code', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const fixture = dependencies({ secrets: new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]) });
    fixture.dependencies.openVault.mockRejectedValue(
      new VaultError('SQLCIPHER_UNAVAILABLE', 'native details must not be published'),
    );
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    await runtime.start();

    await expect(runtime.unlock()).rejects.toMatchObject({ code: 'SQLCIPHER_UNAVAILABLE' });
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'LOCKED',
      errorCode: 'SQLCIPHER_UNAVAILABLE',
    });
    expect(consoleError).toHaveBeenCalledWith(
      'NERYTH_MOBILE_VAULT_UNLOCK_FAILED',
      'SQLCIPHER_UNAVAILABLE',
    );
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('native details');
    consoleError.mockRestore();
  });

  it('preserves a bounded transient biometric result through the production vault adapter', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    const cause = new Error('BIOMETRIC_TIMEOUT');
    const secretStore = {
      get: jest.fn(async (key: string) => {
        if (key === `neryth.vault-slot.${slot}`) throw cause;
        return secrets.get(key) ?? null;
      }),
      set: jest.fn(async (key: string, value: string) => { secrets.set(key, value); }),
      remove: jest.fn(async (key: string) => { secrets.delete(key); }),
    };
    const fixture = dependencies({ secrets, secretStore });
    const databaseOpener = { exists: jest.fn().mockResolvedValue(true), open: jest.fn() };
    fixture.dependencies.openVault.mockImplementation((input) => openOpaquePrincipalVault({
      ...input,
      databaseOpener,
    }));
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    await runtime.start();

    await expect(runtime.unlock()).rejects.toBe(cause);
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'LOCKED', errorCode: 'BIOMETRIC_TIMEOUT' });
    expect(consoleError).toHaveBeenCalledWith('NERYTH_MOBILE_VAULT_UNLOCK_FAILED', 'BIOMETRIC_TIMEOUT');
    expect(databaseOpener.open).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('fails a cold STAGED enrollment closed before signer or sync authority exists', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const database = new RuntimeEvidenceDatabase();
    database.authorizationFixture = true;
    const lockFailure = new Error('private close failure');
    const lock = jest.fn(async () => { throw lockFailure; });
    const openedVault = {
      database,
      databaseName: 'neryth-test.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock,
    };
    const fixture = dependencies({ secrets: new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]) });
    fixture.dependencies.openVault.mockResolvedValue(openedVault);
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      monotonicNow: () => 0,
      wallNow: () => Date.parse(me.principal.issuedAt),
    });
    const biometricVault = (runtime as unknown as {
      biometricVault: {
        loadOrCreateSigningEnrollment(input: { workspace: string; identifier: string }): Promise<{
          challengeKey: DeviceSigningKey;
        }>;
      };
    }).biometricVault;
    const stagedSigner = await biometricVault.loadOrCreateSigningEnrollment({
      workspace: 'acme',
      identifier: 'tech@example.com',
    });
    stagedSigner.challengeKey.destroy();
    await runtime.start();

    await expect(runtime.unlock()).rejects.toThrow('SIGNING_KEY_MISSING');

    expect(lock).toHaveBeenCalledTimes(1);
    expect((runtime as unknown as { vault: unknown }).vault).toBeNull();
    expect((runtime as unknown as { signer: unknown }).signer).toBeNull();
    expect((runtime as unknown as { syncEngine: unknown }).syncEngine).toBeNull();
    expect((runtime as unknown as { pendingVaultLock: unknown }).pendingVaultLock).toBe(openedVault);
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'LOCKED', errorCode: 'MOBILE_VAULT_UNLOCK_FAILED' });
    consoleError.mockRestore();
  });

  it('rejects a stale pending enrollment scope before adoption, migration, signer, or sync authority', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const database = new RuntimeEvidenceDatabase();
    const lock = jest.fn(async () => undefined);
    const openedVault = {
      database,
      databaseName: 'neryth-test.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock,
    };
    const fixture = dependencies({ secrets: new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]) });
    fixture.dependencies.openVault.mockResolvedValue(openedVault);
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    await runtime.start();
    const internal = runtime as unknown as {
      biometricVault: {
        adoptSigningEnrollment: (...args: any[]) => Promise<DeviceSigningKey>;
        migrateLegacyAliases: () => Promise<void>;
      };
      runtimeGeneration: number;
      signInAttempt: number;
      pendingSigningEnrollmentIdentity: unknown;
      vault: unknown;
      signer: unknown;
      syncEngine: unknown;
    };
    internal.pendingSigningEnrollmentIdentity = Object.freeze({
      workspace: 'acme',
      identifier: 'tech@example.com',
      companyId: '00000000-0000-4000-8000-000000000099',
      principalId: ids.principalId,
      signInAttempt: internal.signInAttempt,
      runtimeGeneration: internal.runtimeGeneration,
    });
    const adopt = jest.spyOn(internal.biometricVault, 'adoptSigningEnrollment');
    const migrate = jest.spyOn(internal.biometricVault, 'migrateLegacyAliases');
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(runtime.unlock()).rejects.toThrow('MOBILE_SIGNING_ENROLLMENT_SCOPE_STALE');

    expect(adopt).not.toHaveBeenCalled();
    expect(migrate).not.toHaveBeenCalled();
    expect(lock).not.toHaveBeenCalled();
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
    expect(internal.pendingSigningEnrollmentIdentity).toBeNull();
    expect(internal.vault).toBeNull();
    expect(internal.signer).toBeNull();
    expect(internal.syncEngine).toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'LOCKED',
      writeAuthority: 'UNKNOWN',
      errorCode: 'MOBILE_SIGNING_ENROLLMENT_SCOPE_STALE',
    });
    consoleError.mockRestore();
  });

  it('offers biometric offline unlock only when an opaque active vault slot already exists', async () => {
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 1, slot: '10000000-0000-4000-8000-000000000001' })],
    ]);
    const fixture = dependencies({ secrets });
    const fetcher = jest.fn(async () => { throw new Error('fetch must not be dispatched while known offline'); });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: new MobilePublicAuthGateway('https://api.neryth.test', fetcher as typeof fetch),
    });
    runtime.setOnline(false);
    const firstStart = runtime.start();
    const concurrentStart = runtime.start();
    expect(concurrentStart).toBe(firstStart);
    await Promise.all([firstStart, concurrentStart]);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'LOCKED_OFFLINE', online: false, principal: null, errorCode: 'MOBILE_TRANSPORT_UNAVAILABLE',
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(secrets.get(ACTIVE_REFRESH_TOKEN_KEY)).toBe('refresh-old');
    expect(await loadActiveVaultSlot(fixture.dependencies.secretStore)).toMatchObject({
      slot: '10000000-0000-4000-8000-000000000001', offlineDeny: null,
    });
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
  });

  it.each([
    ['ambiguous response loss', () => { throw new Error('response lost'); }, 'TERMINAL_REFRESH'],
    ['malformed refresh response', () => ({ malformed: true }), 'TERMINAL_REFRESH'],
    ['explicit 401 rejection', () => { throw new MobileApiError(401, 'MOBILE_REFRESH_REJECTED', 'detail', null); }, 'EXPLICIT_AUTH_REJECTION'],
    ['explicit 403 rejection', () => { throw new MobileApiError(403, 'MOBILE_REFRESH_REJECTED', 'detail', null); }, 'EXPLICIT_AUTH_REJECTION'],
  ])('durably fences %s across runtime restarts', async (_label, refreshOutcome, expectedReason) => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    const refresh = jest.fn(async () => refreshOutcome());
    const fixture = dependencies({ secrets, refresh });
    const first = new ProductionMobileRuntime(fixture.dependencies);

    await first.start();
    expect(first.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      writeAuthority: 'FROZEN',
      errorCode: 'REAUTHENTICATION_REQUIRED',
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(await loadActiveVaultSlot(fixture.dependencies.secretStore)).toMatchObject({
      slot: null,
      slots: [slot],
      offlineDeny: { reason: expectedReason },
    });
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);

    first.setOnline(false);
    first.setOnline(true);
    first.setForeground(false);
    first.setForeground(true);
    await first.resumeOnline();
    expect(refresh).toHaveBeenCalledTimes(1);

    const second = new ProductionMobileRuntime(fixture.dependencies);
    await second.start();
    expect(second.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      errorCode: 'REAUTHENTICATION_REQUIRED',
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('durably fences a rotated refresh when the SecureStore commit fails after writing', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    let rejectRotatedCommit = true;
    const base = dependencies({ secrets });
    const secretStore = {
      get: base.dependencies.secretStore.get,
      set: async (key: string, value: string, _secretClass?: string) => {
        await base.dependencies.secretStore.set(key, value);
        if (key === ACTIVE_REFRESH_TOKEN_KEY && value === 'refresh-rotated' && rejectRotatedCommit) {
          rejectRotatedCommit = false;
          throw new Error('simulated post-write failure');
        }
      },
      remove: base.dependencies.secretStore.remove,
    };
    const refresh = jest.fn(async () => ({
      accessToken: 'access-rotated', refreshToken: 'refresh-rotated', tokenType: 'Bearer', expiresInSeconds: 900,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    }));
    const first = new ProductionMobileRuntime({
      ...base.dependencies,
      secretStore,
      authGateway: { refresh } as never,
    });

    await first.start();
    expect(first.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED', errorCode: 'REAUTHENTICATION_REQUIRED',
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(await loadActiveVaultSlot(secretStore)).toMatchObject({
      slot: null, offlineDeny: { reason: 'TERMINAL_REFRESH' },
    });
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);

    const second = new ProductionMobileRuntime({
      ...base.dependencies,
      secretStore,
      authGateway: { refresh } as never,
    });
    await second.start();
    expect(second.getSnapshot().phase).toBe('REAUTHENTICATION_REQUIRED');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('uses the same durable terminal fence for an unlocked foreground refresh and its relaunch', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    const fixture = dependencies({ secrets });
    const refresh = jest.fn(async () => { throw new Error('response lost after dispatch'); });
    const session = new MemoryAccessSession(null, fixture.dependencies.secretStore, refresh, ACTIVE_REFRESH_TOKEN_KEY);
    await session.publishLogin({
      outcome: 'SESSION',
      accessToken: 'access-old', refreshToken: 'refresh-old', tokenType: 'Bearer', expiresInSeconds: 900,
      deviceId: ids.deviceId, deviceSessionId: '00000000-0000-4000-8000-000000000006',
      integrityVerification: 'METADATA_ONLY', accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    });
    const database = new RuntimeEvidenceDatabase();
    const vault = {
      database,
      databaseName: 'neryth-terminal-refresh.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: jest.fn(async () => undefined),
    };
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      createApi: () => ({
        me: async () => {
          await session.refresh();
          return me;
        },
        bootstrap: async () => bootstrap,
      }) as never,
    });
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime, {
        principal: me.principal,
        activeFacility: { ...me.facilities[0], manifest: me.facilities[0]!.manifest },
      }),
      session,
      vault,
      bootstrap,
    });
    (runtime as unknown as { bindAuthoritySession(value: MemoryAccessSession): void }).bindAuthoritySession(session);

    await runtime.resumeOnline();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED', errorCode: 'REAUTHENTICATION_REQUIRED', writeAuthority: 'FROZEN',
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(await loadActiveVaultSlot(fixture.dependencies.secretStore)).toMatchObject({
      slot: null, slots: [slot], offlineDeny: { reason: 'TERMINAL_REFRESH' },
    });
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect(database.runs.some(({ sql }) => sql.includes("sync_state='FROZEN'"))).toBe(true);

    runtime.setOnline(false);
    runtime.setOnline(true);
    runtime.setForeground(false);
    runtime.setForeground(true);
    await runtime.resumeOnline();
    await runtime.start();
    expect(refresh).toHaveBeenCalledTimes(1);

    const relaunched = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: { refresh } as never,
    });
    await relaunched.start();
    expect(relaunched.getSnapshot().phase).toBe('REAUTHENTICATION_REQUIRED');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('fails closed without retrying when both terminal marker and refresh removal fail', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const locatorKey = 'neryth.active-vault-slot.v1';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [locatorKey, JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
    ]);
    const refresh = jest.fn(async () => { throw new Error('response lost'); });
    const secretStore = {
      get: async (key: string) => secrets.get(key) ?? null,
      set: async (key: string, value: string) => {
        if (key === locatorKey && value.includes('TERMINAL_REFRESH')) throw new Error('marker write failed');
        secrets.set(key, value);
      },
      remove: async () => { throw new Error('secret removal failed'); },
    };
    const base = dependencies({ secrets });
    const runtime = new ProductionMobileRuntime({
      ...base.dependencies,
      secretStore,
      authGateway: { refresh } as never,
    });

    const terminalStart = runtime.start();
    const concurrentTerminalStart = runtime.start();
    expect(concurrentTerminalStart).toBe(terminalStart);
    await Promise.all([terminalStart, concurrentTerminalStart]);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      writeAuthority: 'FROZEN',
      errorCode: 'MOBILE_REFRESH_FENCE_PERSISTENCE_FAILED',
    });
    runtime.setOnline(false);
    runtime.setOnline(true);
    runtime.setForeground(false);
    runtime.setForeground(true);
    await runtime.resumeOnline();
    await runtime.start();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('treats an orphan refresh secret as terminal but keeps a clean first install sign-in capable', async () => {
    const orphanSecrets = new Map([[ACTIVE_REFRESH_TOKEN_KEY, 'refresh-orphan']]);
    const orphanRefresh = jest.fn(async () => ({
      accessToken: 'never', refreshToken: 'never', tokenType: 'Bearer', expiresInSeconds: 900,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    }));
    const orphanFixture = dependencies({ secrets: orphanSecrets, refresh: orphanRefresh });
    const orphan = new ProductionMobileRuntime(orphanFixture.dependencies);
    await orphan.start();
    expect(orphan.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED', errorCode: 'REAUTHENTICATION_REQUIRED',
    });
    expect(orphanRefresh).not.toHaveBeenCalled();
    expect(orphanSecrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);

    const invalidLocatorSecrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-orphan'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 99, slot: null })],
    ]);
    const invalidLocatorFixture = dependencies({ secrets: invalidLocatorSecrets, refresh: orphanRefresh });
    const invalidLocator = new ProductionMobileRuntime(invalidLocatorFixture.dependencies);
    await invalidLocator.start();
    expect(invalidLocator.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED', errorCode: 'REAUTHENTICATION_REQUIRED',
    });
    expect(orphanRefresh).not.toHaveBeenCalled();
    expect(invalidLocatorSecrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect(await loadActiveVaultSlot(invalidLocatorFixture.dependencies.secretStore)).toMatchObject({
      slot: null, slots: [], offlineDeny: { reason: 'TERMINAL_REFRESH' },
    });

    const cleanRefresh = jest.fn();
    const cleanFixture = dependencies({ secrets: new Map(), refresh: cleanRefresh });
    const clean = new ProductionMobileRuntime(cleanFixture.dependencies);
    await clean.start();
    expect(clean.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', errorCode: null });
    expect(cleanRefresh).not.toHaveBeenCalled();
    expect(await loadActiveVaultSlot(cleanFixture.dependencies.secretStore)).toBeNull();

    const residualSlot = '10000000-0000-4000-8000-000000000001';
    const loggedOutFixture = dependencies({
      secrets: new Map([[
        'neryth.active-vault-slot.v1',
        JSON.stringify({ version: 2, slot: residualSlot, slots: [residualSlot], offlineDeny: null }),
      ]]),
      refresh: cleanRefresh,
    });
    const loggedOut = new ProductionMobileRuntime(loggedOutFixture.dependencies);
    await loggedOut.start();
    expect(loggedOut.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', errorCode: null });
    expect(cleanRefresh).not.toHaveBeenCalled();
    await expect(loggedOut.unlock()).rejects.toThrow('MOBILE_VAULT_UNLOCK_FORBIDDEN');
  });

  it('recovers the original encrypted vault after an A to B to A principal switch using opaque slots only', async () => {
    const slotA = '10000000-0000-4000-8000-000000000001';
    const slotB = '20000000-0000-4000-8000-000000000002';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 1, slot: slotB, slots: [slotB, slotA] })],
    ]);
    const fixture = dependencies({ secrets });
    const provisionedSigner = await DeviceSigningKey.loadOrCreate({
      companyId: ids.companyId,
      principalId: ids.principalId,
      secretStore: fixture.dependencies.secretStore,
      allowCreate: true,
    });
    provisionedSigner.destroy();
    const database = new RuntimeEvidenceDatabase();
    fixture.dependencies.openVault.mockImplementation(async ({ slot }: { slot: string }) => {
      if (slot === slotB) throw new VaultError('VAULT_SCOPE_MISMATCH', 'Different principal');
      return {
        database,
        databaseName: `neryth-slot-${slot}.db`,
        vaultId: slot,
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock: async () => undefined,
      };
    });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    await runtime.start();
    runtime.setOnline(false);
    await expect(runtime.unlock()).rejects.toThrow('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED');
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();

    runtime.setOnline(true);
    await expect(runtime.unlock()).resolves.toBeDefined();
    expect(fixture.dependencies.openVault.mock.calls.map(([input]) => input.slot)).toEqual([slotB, slotA]);
    expect(JSON.parse(secrets.get('neryth.active-vault-slot.v1')!)).toEqual({
      version: 2,
      slot: slotA,
      slots: [slotA, slotB],
      offlineDeny: null,
    });
    expect(secrets.get('neryth.pending-authority.v1')).toBeUndefined();

    const relaunched = new ProductionMobileRuntime(fixture.dependencies);
    relaunched.setOnline(false);
    await relaunched.start();
    await expect(relaunched.unlock()).resolves.toBeDefined();
    expect(relaunched.getSnapshot().phase).toBe('OFFLINE_NO_CACHE');
  });

  it('keeps A active during B authentication and publishes the verified B identity together', async () => {
    const slotA = '10000000-0000-4000-8000-000000000001';
    const companyB = '00000000-0000-4000-8000-000000000101';
    const principalB = '00000000-0000-4000-8000-000000000102';
    const facilityB = '00000000-0000-4000-8000-000000000103';
    const deviceB = '00000000-0000-4000-8000-000000000104';
    const meB = {
      ...me,
      principal: { ...me.principal, companyId: companyB, principalId: principalB, assignedFacilityIds: [facilityB] },
      facilities: [{
        id: facilityB,
        name: 'Vessel B',
        manifest: {
          ...me.facilities[0]!.manifest,
          companyId: companyB,
          facilityId: facilityB,
        },
      }],
    };
    const bootstrapB = {
      ...meB,
      leases: [{
        lease: {
          ...bootstrap.leases[0]!.lease,
          leaseId: '00000000-0000-4000-8000-000000000105',
          companyId: companyB,
          principalId: principalB,
          facilityId: facilityB,
          deviceId: deviceB,
        },
        leaseToken: 'signed-lease-b',
        authorizationRevision: meB.authorizationRevision,
        accountAccess: fullAccess,
        accountAccessRevision: ACCOUNT_REVISION_R1,
      }],
    };
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-a'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 1, slot: slotA, slots: [slotA] })],
    ]);
    const fixture = dependencies({ secrets });
    const loginB = {
      outcome: 'SESSION' as const,
      accessToken: 'access-b', refreshToken: 'refresh-b', tokenType: 'Bearer' as const,
      expiresInSeconds: 900, deviceId: deviceB,
      deviceSessionId: '00000000-0000-4000-8000-000000000106', integrityVerification: 'METADATA_ONLY' as const,
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    };
    const onlineB = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: {
        discoverWorkspace: async () => {
          expect(JSON.parse(secrets.get('neryth.active-vault-slot.v1')!).slot).toBe(slotA);
          expect(secrets.get(ACTIVE_REFRESH_TOKEN_KEY)).toBe('refresh-a');
          return { workspaceToken: 'workspace-b', expiresInSeconds: 60, next: 'CHALLENGE' };
        },
        challenge: async () => ({ challenge: 'challenge-b', challengeToken: 'challenge-token-b', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
        login: async () => loginB,
        me: async () => meB,
        bootstrap: async () => bootstrapB,
        refresh: async () => ({
          accessToken: 'access-b2', refreshToken: 'refresh-b2', tokenType: 'Bearer', expiresInSeconds: 900,
          accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
        }),
      } as never,
      randomId: () => '30000000-0000-4000-8000-000000000003',
    });
    await onlineB.signIn({ workspace: 'company-b', identifier: 'tech-b@example.com', password: 'secret' });
    expect(onlineB.getSnapshot()).toMatchObject({ phase: 'LOCKED', principal: { companyId: companyB, principalId: principalB } });
    expect(JSON.parse(secrets.get('neryth.active-vault-slot.v1')!)).toEqual({
      version: 2,
      slot: null,
      slots: [slotA],
      offlineDeny: {
        version: 1,
        reason: 'IDENTITY_TRANSITION',
        nonce: '30000000-0000-4000-8000-000000000003',
      },
    });

    const coldB = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: { refresh: async () => { throw new MobileTransportError(); } } as never,
    });
    await coldB.start();
    expect(coldB.getSnapshot()).toMatchObject({ phase: 'REAUTHENTICATION_REQUIRED', principal: null });
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
  });

  it('denies A offline before committing B refresh state and survives the exact crash window', async () => {
    const slotA = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-a'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot: slotA, slots: [slotA], offlineDeny: null })],
    ]);
    const fixture = dependencies({ secrets });
    const baseStore = fixture.dependencies.secretStore;
    let crashAfterRefreshWrite = true;
    const crashStore = {
      get: baseStore.get,
      set: async (key: string, value: string, secretClass?: string) => {
        void secretClass;
        await baseStore.set(key, value);
        if (key === ACTIVE_REFRESH_TOKEN_KEY && value === 'refresh-b' && crashAfterRefreshWrite) {
          crashAfterRefreshWrite = false;
          throw new Error('SIMULATED_PROCESS_DEATH_AFTER_REFRESH_WRITE');
        }
      },
      remove: baseStore.remove,
    };
    const login = {
      outcome: 'SESSION' as const,
      accessToken: 'access-b', refreshToken: 'refresh-b', tokenType: 'Bearer' as const,
      expiresInSeconds: 900, deviceId: ids.deviceId,
      deviceSessionId: '00000000-0000-4000-8000-000000000106', integrityVerification: 'METADATA_ONLY' as const,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    };
    const oldSession = { requireSignIn: jest.fn() };
    const oldVault = {
      database: new RuntimeEvidenceDatabase(),
      databaseName: 'neryth-account-a.db',
      vaultId: slotA,
      scope: {
        companyId: '00000000-0000-4000-8000-000000000101',
        principalId: '00000000-0000-4000-8000-000000000102',
      },
      lock: jest.fn(async () => undefined),
    };
    const interrupted = new ProductionMobileRuntime({
      ...fixture.dependencies,
      secretStore: crashStore,
      authGateway: realSessionAuthGateway({
        login,
        refresh: {
          accessToken: 'access-b2', refreshToken: 'refresh-b2', tokenType: 'Bearer', expiresInSeconds: 900,
          accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
        },
      }),
      randomId: () => '30000000-0000-4000-8000-000000000003',
    });
    Object.assign(interrupted as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(interrupted, {
        principal: {
          ...me.principal,
          companyId: oldVault.scope.companyId,
          principalId: oldVault.scope.principalId,
        },
      }),
      session: oldSession,
      vault: oldVault,
      bootstrap,
    });

    await interrupted.signIn({ workspace: 'company-b', identifier: 'b@example.com', password: 'password' });
    expect(oldVault.lock).toHaveBeenCalledTimes(1);
    // The shared coordinator compensates a set that throws after the native
    // write, so the ambiguous B credential is never left durable.
    expect(secrets.get(ACTIVE_REFRESH_TOKEN_KEY)).toBeUndefined();
    expect(await loadActiveVaultSlot(crashStore)).toEqual({
      version: 2,
      slot: null,
      slots: [slotA],
      offlineDeny: {
        version: 1,
        reason: 'IDENTITY_TRANSITION',
        nonce: '30000000-0000-4000-8000-000000000003',
      },
    });
    expect(interrupted.getSnapshot()).toMatchObject({
      phase: 'SIGNED_OUT', principal: null, errorCode: 'REFRESH_TOKEN_COMMIT_FAILED',
    });

    const ambiguous = dependencies({ secrets, refresh: async () => { throw new MobileTransportError(); } });
    const relaunched = new ProductionMobileRuntime(ambiguous.dependencies);
    await relaunched.start();
    expect(relaunched.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED', principal: null, errorCode: 'REAUTHENTICATION_REQUIRED',
    });
    expect(ambiguous.dependencies.openVault).not.toHaveBeenCalled();

    const recoveredDatabase = new RuntimeEvidenceDatabase();
    const recoveredVaultId = '30000000-0000-4000-8000-000000000003';
    const recoveredDatabaseOpener = {
      exists: jest.fn(async () => true),
      open: jest.fn(async () => recoveredDatabase),
    };
    fixture.dependencies.openVault.mockImplementation(async ({
      slot,
      secretStore,
      vaultOpeningAuthority,
    }: {
      slot: string;
      secretStore: {
        get(key: string, secretClass: string): Promise<string | null>;
        set(key: string, value: string, secretClass: string): Promise<void>;
        remove(key: string): Promise<void>;
      };
      vaultOpeningAuthority: Parameters<typeof openOpaquePrincipalVault>[0]['vaultOpeningAuthority'];
    }) => {
      if (slot === slotA) throw new VaultError('VAULT_SCOPE_MISMATCH', 'retained account A vault');
      await secretStore.set(`neryth.vault-slot.${slot}`, '22'.repeat(32), 'VAULT_KEY');
      return openOpaquePrincipalVault({
        slot,
        expectedScope: { companyId: ids.companyId, principalId: ids.principalId },
        secretStore,
        ...(vaultOpeningAuthority ? { vaultOpeningAuthority } : {}),
        databaseOpener: recoveredDatabaseOpener,
      });
    });
    await interrupted.signIn({ workspace: 'company-b', identifier: 'b@example.com', password: 'password' });
    interrupted.setOnline(false);
    await interrupted.unlock();
    expect(await loadActiveVaultSlot(crashStore)).toEqual({
      version: 2,
      slot: recoveredVaultId,
      slots: [recoveredVaultId, slotA],
      offlineDeny: null,
    });
  });

  it('preserves the current vault, session, refresh token and locator when a new login fails', async () => {
    const slotA = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-a'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 1, slot: slotA, slots: [slotA] })],
    ]);
    const fixture = dependencies({ secrets });
    const existingSession = {
      currentAccessToken: () => 'access-a',
      refresh: jest.fn(async () => 'access-a-refreshed'),
    };
    const existingVault = {
      database: {} as SqlDatabase,
      databaseName: 'neryth-slot-a.db',
      vaultId: slotA,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: jest.fn(async () => undefined),
    };
    const interrupted = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: {
        discoverWorkspace: async () => { throw new Error('SIMULATED_PROCESS_DEATH'); },
      } as never,
    });
    Object.assign(interrupted as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(interrupted, {
        principal: me.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A' },
      }),
      session: existingSession,
      vault: existingVault,
      bootstrap,
    });
    await interrupted.signIn({ workspace: 'company-b', identifier: 'tech-b@example.com', password: 'secret' });
    expect(JSON.parse(secrets.get('neryth.active-vault-slot.v1')!)).toEqual({
      version: 2,
      slot: slotA,
      slots: [slotA],
      offlineDeny: null,
    });
    expect(secrets.get(ACTIVE_REFRESH_TOKEN_KEY)).toBe('refresh-a');
    expect(interrupted.getSnapshot()).toMatchObject({
      phase: 'READY',
      principal: { companyId: ids.companyId, principalId: ids.principalId },
      activeFacility: { id: ids.facilityId, name: 'Vessel A' },
      errorCode: 'SIMULATED_PROCESS_DEATH',
    });
    const runtimeState = interrupted as unknown as { session: unknown; vault: unknown };
    expect(runtimeState.session).toBe(existingSession);
    expect(runtimeState.vault).toBe(existingVault);
    expect(existingVault.lock).not.toHaveBeenCalled();
  });

  it('fences and settles account A flights before awaiting the A vault lock during a password-backed B transition', async () => {
    const slotA = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-a'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot: slotA, slots: [slotA], offlineDeny: null })],
    ]);
    const fixture = dependencies({ secrets });
    let releaseOldFlight!: () => void;
    const oldFlightGate = new Promise<void>((resolve) => { releaseOldFlight = resolve; });
    const uploadFlights = new Map<string, Promise<void>>();
    const oldFlight = oldFlightGate.finally(() => uploadFlights.delete('account-a-flight'));
    uploadFlights.set('account-a-flight', oldFlight);
    const oldSession = { requireSignIn: jest.fn() };
    const oldVault = {
      database: new RuntimeEvidenceDatabase(),
      databaseName: 'neryth-account-a.db',
      vaultId: slotA,
      scope: {
        companyId: '00000000-0000-4000-8000-000000000101',
        principalId: '00000000-0000-4000-8000-000000000102',
      },
      lock: jest.fn(async () => undefined),
    };
    const login = {
      outcome: 'SESSION' as const,
      accessToken: 'access-b', refreshToken: 'refresh-b', tokenType: 'Bearer' as const,
      expiresInSeconds: 900, deviceId: ids.deviceId,
      deviceSessionId: '00000000-0000-4000-8000-000000000106', integrityVerification: 'METADATA_ONLY' as const,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    };
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: {
        discoverWorkspace: async () => ({ workspaceToken: 'workspace-b', expiresInSeconds: 60, next: 'CHALLENGE' }),
        challenge: async () => ({ challenge: 'challenge-b', challengeToken: 'challenge-b', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
        login: async () => login,
        me: async () => me,
        bootstrap: async () => bootstrap,
        refresh: async () => ({
          accessToken: 'access-b2', refreshToken: 'refresh-b2', tokenType: 'Bearer', expiresInSeconds: 900,
          accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
        }),
      } as never,
    });
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime, {
        principal: {
          ...me.principal,
          companyId: oldVault.scope.companyId,
          principalId: oldVault.scope.principalId,
        },
      }),
      session: oldSession,
      vault: oldVault,
      bootstrap: {
        ...bootstrap,
        principal: {
          ...bootstrap.principal,
          companyId: oldVault.scope.companyId,
          principalId: oldVault.scope.principalId,
        },
      },
      uploadFlights,
    });

    const transition = runtime.signIn({ workspace: 'company-b', identifier: 'b@example.com', password: 'password' });
    while (!oldSession.requireSignIn.mock.calls.length) await Promise.resolve();
    expect(oldVault.lock).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().writeAuthority).toBe('VERIFYING');
    releaseOldFlight();
    await transition;

    expect(oldVault.lock).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'LOCKED',
      principal: { companyId: ids.companyId, principalId: ids.principalId },
    });
  });

  it('does not lock A under an active flight when the identity deny readback fails, then retries closure before B auth', async () => {
    const slotA = '10000000-0000-4000-8000-000000000001';
    const locatorKey = 'neryth.active-vault-slot.v1';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-a'],
      [locatorKey, JSON.stringify({ version: 2, slot: slotA, slots: [slotA], offlineDeny: null })],
    ]);
    let failIdentityDenyReadback = false;
    let failNextIdentityDenyReadback = true;
    const secretStore: RuntimeTestSecretStore = {
      get: async (key) => {
        if (key === locatorKey && failIdentityDenyReadback) {
          failIdentityDenyReadback = false;
          throw new Error('IDENTITY_DENY_READBACK_FAILED');
        }
        return secrets.get(key) ?? null;
      },
      set: async (key, value) => {
        secrets.set(key, value);
        if (key === locatorKey && value.includes('IDENTITY_TRANSITION') && failNextIdentityDenyReadback) {
          failNextIdentityDenyReadback = false;
          failIdentityDenyReadback = true;
        }
      },
      remove: async (key) => { secrets.delete(key); },
    };
    const fixture = dependencies({ secretStore });
    let releaseOldFlight!: () => void;
    const oldFlightGate = new Promise<void>((resolve) => { releaseOldFlight = resolve; });
    const uploadFlights = new Map<string, Promise<void>>();
    const oldFlight = oldFlightGate.finally(() => uploadFlights.delete('account-a-flight'));
    uploadFlights.set('account-a-flight', oldFlight);
    const oldSession = { requireSignIn: jest.fn() };
    const oldVault = {
      database: new RuntimeEvidenceDatabase(),
      databaseName: 'neryth-account-a.db',
      vaultId: slotA,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: jest.fn(async () => undefined),
    };
    const login = {
      outcome: 'SESSION' as const,
      accessToken: 'access-b', refreshToken: 'refresh-b', tokenType: 'Bearer' as const,
      expiresInSeconds: 900, deviceId: ids.deviceId,
      deviceSessionId: '00000000-0000-4000-8000-000000000106', integrityVerification: 'METADATA_ONLY' as const,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    };
    const authGateway = {
      discoverWorkspace: async () => ({ workspaceToken: 'workspace-b', expiresInSeconds: 60, next: 'CHALLENGE' }),
      challenge: async () => ({ challenge: 'challenge-b', challengeToken: 'challenge-b', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
      login: async () => login,
      me: async () => me,
      bootstrap: async () => bootstrap,
      refresh: async () => ({
        accessToken: 'access-b2', refreshToken: 'refresh-b2', tokenType: 'Bearer' as const, expiresInSeconds: 900,
        accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
      }),
    };
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: authGateway as never,
      randomId: () => '40000000-0000-4000-8000-000000000004',
    });
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime, {
        principal: me.principal,
      }),
      session: oldSession,
      vault: oldVault,
      bootstrap,
      uploadFlights,
    });

    const firstTransition = runtime.signIn({ workspace: 'company-b', identifier: 'b@example.com', password: 'password' });
    while (!oldSession.requireSignIn.mock.calls.length) await Promise.resolve();
    await firstTransition;

    expect(oldVault.lock).not.toHaveBeenCalled();
    expect((runtime as unknown as { pendingVaultLock: unknown }).pendingVaultLock).toBe(oldVault);
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', writeAuthority: 'FROZEN' });
    expect(await loadActiveVaultSlot(fixture.dependencies.secretStore)).toMatchObject({
      slot: null,
      slots: [slotA],
      offlineDeny: { reason: 'IDENTITY_TRANSITION' },
    });

    releaseOldFlight();
    await oldFlight;
    await runtime.signIn({ workspace: 'company-b', identifier: 'b@example.com', password: 'password' });

    expect(oldVault.lock).toHaveBeenCalledTimes(1);
    expect((runtime as unknown as { pendingVaultLock: unknown }).pendingVaultLock).toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'LOCKED', principal: me.principal });
  });

  it('retains the A vault for controlled closure when B transition quiescence times out', async () => {
    jest.useFakeTimers();
    try {
      const slotA = '10000000-0000-4000-8000-000000000001';
      const secrets = new Map([
        [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-a'],
        ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot: slotA, slots: [slotA], offlineDeny: null })],
      ]);
      const fixture = dependencies({ secrets });
      let releaseOldFlight!: () => void;
      const oldFlightGate = new Promise<void>((resolve) => { releaseOldFlight = resolve; });
      const uploadFlights = new Map<string, Promise<void>>();
      const oldFlight = oldFlightGate.finally(() => uploadFlights.delete('account-a-flight'));
      uploadFlights.set('account-a-flight', oldFlight);
      const oldSession = { requireSignIn: jest.fn() };
      const oldVault = {
        database: new RuntimeEvidenceDatabase(),
        databaseName: 'neryth-account-a.db',
        vaultId: slotA,
        scope: {
          companyId: '00000000-0000-4000-8000-000000000101',
          principalId: '00000000-0000-4000-8000-000000000102',
        },
        lock: jest.fn(async () => undefined),
      };
      const login = {
        outcome: 'SESSION' as const,
        accessToken: 'access-b', refreshToken: 'refresh-b', tokenType: 'Bearer' as const,
        expiresInSeconds: 900, deviceId: ids.deviceId,
        deviceSessionId: '00000000-0000-4000-8000-000000000106', integrityVerification: 'METADATA_ONLY' as const,
        accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
      };
      const runtime = new ProductionMobileRuntime({
        ...fixture.dependencies,
        authGateway: {
          discoverWorkspace: async () => ({ workspaceToken: 'workspace-b', expiresInSeconds: 60, next: 'CHALLENGE' }),
          challenge: async () => ({ challenge: 'challenge-b', challengeToken: 'challenge-b', expiresInSeconds: 60, integrityVerification: 'METADATA_ONLY' }),
          login: async () => login,
          me: async () => me,
          bootstrap: async () => bootstrap,
          refresh: async () => ({
            accessToken: 'access-b2', refreshToken: 'refresh-b2', tokenType: 'Bearer', expiresInSeconds: 900,
            accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
          }),
        } as never,
        logoutQuiescenceTimeoutMs: 1_000,
        randomId: () => '40000000-0000-4000-8000-000000000004',
      });
      Object.assign(runtime as unknown as Record<string, unknown>, {
        snapshot: readySnapshot(runtime, {
          principal: {
            ...me.principal,
            companyId: oldVault.scope.companyId,
            principalId: oldVault.scope.principalId,
          },
        }),
        session: oldSession,
        vault: oldVault,
        bootstrap,
        uploadFlights,
      });

      const transition = runtime.signIn({ workspace: 'company-b', identifier: 'b@example.com', password: 'password' });
      while (!oldSession.requireSignIn.mock.calls.length) await Promise.resolve();
      await jest.advanceTimersByTimeAsync(1_000);
      await transition;

      expect(oldVault.lock).not.toHaveBeenCalled();
      expect((runtime as unknown as { pendingVaultLock: unknown }).pendingVaultLock).toBe(oldVault);
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'SIGNED_OUT', principal: null, errorCode: 'MOBILE_IDENTITY_TRANSITION_QUIESCENCE_TIMEOUT',
      });
      expect(await loadActiveVaultSlot(fixture.dependencies.secretStore)).toMatchObject({
        slot: null,
        slots: [slotA],
        offlineDeny: { reason: 'IDENTITY_TRANSITION' },
      });
      // The accepted B login owns its durable rotation even when the old
      // vault quiescence barrier times out; the exact A vault remains pending
      // for closure and is never resurrected.
      expect(secrets.get(ACTIVE_REFRESH_TOKEN_KEY)).toBe('refresh-b');

      releaseOldFlight();
      await oldFlight;
      await (runtime as unknown as { retryPendingVaultClosure(): Promise<void> }).retryPendingVaultClosure();
      expect(oldVault.lock).toHaveBeenCalledTimes(1);
      expect((runtime as unknown as { pendingVaultLock: unknown }).pendingVaultLock).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    [401, 'MOBILE_AUTHORIZATION_CHANGED'],
    [403, 'MOBILE_ACCESS_DISABLED'],
  ])('never converts an explicit %s refresh rejection into offline unlock', async (status, code) => {
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({ version: 1, slot: '10000000-0000-4000-8000-000000000001' })],
    ]);
    const fixture = dependencies({
      secrets,
      refresh: async () => { throw new MobileApiError(status, code, 'Access rejected', null); },
    });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    await runtime.start();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED', errorCode: 'REAUTHENTICATION_REQUIRED',
    });
    expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
  });

  it('fails closed as signed out when no API origin is configured', async () => {
    const fixture = dependencies({});
    const runtime = new ProductionMobileRuntime({ ...fixture.dependencies, authGateway: null });
    await runtime.start();
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', errorCode: 'MOBILE_API_ORIGIN_REQUIRED' });
  });

  it('quarantines cached authorization without claiming revocation when a device session is unauthorized online', async () => {
    const database = new RuntimeEvidenceDatabase();
    const fixture = dependencies({});
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      createApi: () => ({
        me: async () => { throw new MobileApiError(401, 'MOBILE_DEVICE_NOT_AUTHORIZED', 'revoked detail', null); },
        bootstrap: async () => bootstrap,
      }) as never,
    });
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime, {
        principal: me.principal,
        activeFacility: { ...me.facilities[0], manifest: me.facilities[0]!.manifest },
      }),
      vault: {
        database,
        databaseName: 'neryth-test.db',
        vaultId: '10000000-0000-4000-8000-000000000001',
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock: jest.fn(),
      },
      bootstrap,
      session: { currentAccessToken: () => 'mobile-access-token', refresh: jest.fn() },
    });

    await runtime.resumeOnline();

    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED', errorCode: 'REAUTHENTICATION_REQUIRED',
      leaseState: 'NO_LEASE', writeAuthority: 'FROZEN',
    });
    expect(database.runs.some(({ sql }) => sql.includes("sync_state='FROZEN'"))).toBe(true);
  });

  it('commits a 202 receipt, closes locally without /auth/logout and returns one exact flight on double tap', async () => {
    const keyName = await scopedSecretName('VAULT_KEY', ids.companyId, ids.principalId);
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [keyName, 'a'.repeat(64)],
    ]);
    const fixture = dependencies({ secrets });
    let releaseCreate!: (value: unknown) => void;
    const createDeletionRequest = jest.fn(() => new Promise((resolve) => { releaseCreate = resolve; }));
    const accepted = {
      deletionRequestId: '00000000-0000-4000-8000-000000000030',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-status-secret',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    } as const;
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    const armed = armScopedLogoutRuntime(runtime);
    const genericLogout = armed.serverLogout;
    Object.assign(runtime as unknown as Record<string, unknown>, {
      api: { createDeletionRequest, logout: genericLogout },
    });

    const first = runtime.requestAccountDeletion(' exact-password ', ' private-deletion-rationale ');
    const second = runtime.requestAccountDeletion('ignored-second-password');
    expect(second).toBe(first);
    while (createDeletionRequest.mock.calls.length === 0) await Promise.resolve();
    expect(createDeletionRequest).toHaveBeenCalledTimes(1);
    expect(createDeletionRequest).toHaveBeenCalledWith(expect.objectContaining({
      currentPassword: ' exact-password ',
      reason: 'private-deletion-rationale',
      confirmation: 'DELETE_MY_ACCOUNT',
    }));

    releaseCreate(accepted);
    await expect(first).resolves.toMatchObject({ status: 'PSEUDONYMIZATION_PENDING' });
    expect(genericLogout).not.toHaveBeenCalled();
    expect(armed.lock).toHaveBeenCalledTimes(1);
    expect(armed.clearQueryScope).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: {
        receiptSource: 'DURABLE',
        requestState: 'READY',
        deletionRequestStatus: 'PSEUDONYMIZATION_PENDING',
      },
    });
    expect(JSON.stringify([...secrets.values()])).not.toContain('exact-password');
    expect(JSON.stringify([...secrets.values()])).not.toContain('private-deletion-rationale');
  });

  it('fences accepted deletion even when AppState lock consumed the vault before the 202 response', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const fixture = dependencies({ secrets });
    let releaseCreate!: (value: unknown) => void;
    const createDeletionRequest = jest.fn(() => new Promise((resolve) => { releaseCreate = resolve; }));
    const accepted = {
      deletionRequestId: '00000000-0000-4000-8000-000000000035',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-after-background-lock',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    } as const;
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    const armed = armScopedLogoutRuntime(runtime);
    Object.assign(runtime as unknown as Record<string, unknown>, {
      api: { createDeletionRequest, logout: armed.serverLogout },
    });
    const vault = (runtime as unknown as { vault: PrincipalVaultSession }).vault;

    const deletion = runtime.requestAccountDeletion('exact-password');
    while (createDeletionRequest.mock.calls.length === 0) await Promise.resolve();

    // This is the real lifecycle lock path: it detaches and successfully
    // consumes the handle before the server's accepted receipt arrives.
    await runtime.lockVault(vault);
    expect(armed.lock).toHaveBeenCalledTimes(1);
    expect((runtime as unknown as { vault: PrincipalVaultSession | null }).vault).toBeNull();
    expect((runtime as unknown as { pendingVaultLock: PrincipalVaultSession | null }).pendingVaultLock).toBeNull();

    releaseCreate(accepted);
    await expect(deletion).rejects.toThrow('MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE');

    expect((runtime as unknown as { session: unknown }).session).toBeNull();
    expect((runtime as unknown as { api: unknown }).api).toBeNull();
    expect((runtime as unknown as { bootstrap: unknown }).bootstrap).toBeNull();
    expect((runtime as unknown as { authorization: unknown }).authorization).toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      principal: null,
      privacyStatus: {
        requestState: 'STATUS_RECOVERY_REQUIRED',
        stale: true,
        deletionRequestId: accepted.deletionRequestId,
      },
      errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
    });
    expect(await loadActiveVaultSlot(fixture.dependencies.secretStore)).toMatchObject({
      slot: null,
      offlineDeny: { reason: 'AUTHORITY_PERSISTENCE_FAILED' },
    });
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    await expect(runtime.unlock()).rejects.toThrow('MOBILE_VAULT_UNLOCK_FORBIDDEN');
  });

  it('bounds an accepted deletion arm on background and retries the exact closure before reopening', async () => {
    jest.useFakeTimers();
    try {
      const slot = '10000000-0000-4000-8000-000000000001';
      const secrets = new Map([
        [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
        ['neryth.active-vault-slot.v1', JSON.stringify({
          version: 2, slot, slots: [slot], offlineDeny: null,
        })],
      ]);
      const fixture = dependencies({ secrets });
      const deletionStore = new DeletionReceiptStore(
        fixture.dependencies.secretStore,
        () => Date.parse('2026-08-05T00:00:00.000Z'),
      );
      let releaseArm!: () => void;
      let markArmStarted!: () => void;
      const armStarted = new Promise<void>((resolve) => { markArmStarted = resolve; });
      const armRelease = new Promise<void>((resolve) => { releaseArm = resolve; });
      const originalArmLocalClosure = deletionStore.armLocalClosure.bind(deletionStore);
      let armCalls = 0;
      jest.spyOn(deletionStore, 'armLocalClosure').mockImplementation(async (receipt, nonce) => {
        armCalls += 1;
        if (armCalls === 1) {
          markArmStarted();
          await armRelease;
        }
        return originalArmLocalClosure(receipt, nonce);
      });
      const accepted = {
        deletionRequestId: '00000000-0000-4000-8000-000000000031',
        status: 'PSEUDONYMIZATION_PENDING',
        requestedAt: '2026-08-05T00:00:00.000Z',
        pseudonymizationComplete: false,
        legalAuditReferencesPreserved: true,
        replayed: false,
        privacyStatusToken: 'privacy-deferred-arm',
        tokenType: 'Bearer',
        expiresInSeconds: 900,
        access: 'PRIVACY_STATUS_ONLY',
      } as const;
      const runtime = new ProductionMobileRuntime({
        ...fixture.dependencies,
        deletionReceiptStore: deletionStore,
        logoutQuiescenceTimeoutMs: 20,
      });
      const armed = armScopedLogoutRuntime(runtime);
      const order: string[] = [];
      armed.lock.mockImplementation(async () => { order.push('first-lock'); });
      const secondVault = {
        database: new RuntimeEvidenceDatabase(),
        databaseName: 'neryth-account-deletion-retry.db',
        vaultId: slot,
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock: jest.fn(async () => { order.push('second-lock'); }),
      } as PrincipalVaultSession;
      fixture.dependencies.openVault.mockImplementation(async () => {
        order.push('second-open');
        return secondVault;
      });
      Object.assign(runtime as unknown as Record<string, unknown>, {
        api: {
          createDeletionRequest: jest.fn(async () => accepted),
          logout: armed.serverLogout,
        },
      });

      const deletion = runtime.requestAccountDeletion('exact-password');
      const deletionFailure = expect(deletion).rejects.toThrow('MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE');
      await armStarted;
      runtime.setForeground(false);
      expect(fixture.dependencies.openVault).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(20);
      await jest.advanceTimersByTimeAsync(20);
      await deletionFailure;
      expect(armed.lock).toHaveBeenCalledTimes(1);
      expect(order).toEqual(['first-lock']);
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'PRIVACY_STATUS_ONLY',
        privacyStatus: { requestState: 'STATUS_RECOVERY_REQUIRED', stale: true },
        errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
      });
      expect((runtime as unknown as { vault: PrincipalVaultSession | null }).vault).toBeNull();
      expect((runtime as unknown as { authorization: unknown }).authorization).toBeNull();

      releaseArm();
      for (let attempt = 0; attempt < 20; attempt += 1) await Promise.resolve();
      expect(fixture.dependencies.openVault).not.toHaveBeenCalled();

      runtime.setForeground(true);
      await runtime.refreshPrivacyStatus();

      expect(fixture.dependencies.openVault).toHaveBeenCalledTimes(1);
      expect(armCalls).toBe(2);
      expect(order).toEqual(['first-lock', 'second-open', 'second-lock']);
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'PRIVACY_STATUS_ONLY',
        privacyStatus: {
          requestState: 'READY',
          deletionRequestId: accepted.deletionRequestId,
        },
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('clears a fresh native fence before publishing privacy after closure-pointer retry', async () => {
    const keyName = await scopedSecretName('VAULT_KEY', ids.companyId, ids.principalId);
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [keyName, 'a'.repeat(64)],
    ]);
    let closurePointerClearAttempts = 0;
    const secretStore: RuntimeTestSecretStore = {
      get: async (key: string) => secrets.get(key) ?? null,
      set: async (key: string, value: string) => { secrets.set(key, value); },
      remove: jest.fn(async (key: string) => {
        if (key === deletionReceiptStoreKeys.activeClosure && closurePointerClearAttempts++ === 0) {
          throw new Error('PRIVATE_CLOSURE_POINTER_CLEAR_FAILED');
        }
        secrets.delete(key);
      }),
    };
    const nativeNonces = [
      '20000000-0000-4000-8000-000000000201',
      '20000000-0000-4000-8000-000000000202',
    ];
    let nextNativeNonce = 0;
    let pendingNativeReceipt: { version: 1; nonce: string } | null = null;
    const logoutIntentFence = {
      begin: jest.fn(async () => {
        pendingNativeReceipt ??= {
          version: 1 as const,
          nonce: nativeNonces[nextNativeNonce++]!,
        };
        return pendingNativeReceipt;
      }),
      read: jest.fn(async () => pendingNativeReceipt),
      clear: jest.fn(async (receipt: { version: 1; nonce: string }) => {
        if (!pendingNativeReceipt || pendingNativeReceipt.nonce !== receipt.nonce) {
          throw new Error('LOGOUT_INTENT_NONCE_MISMATCH');
        }
        pendingNativeReceipt = null;
      }),
    };
    const accepted = {
      deletionRequestId: '00000000-0000-4000-8000-000000000203',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-status-retry-secret',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    } as const;
    const fixture = dependencies({ secrets, secretStore, logoutIntentFence });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      randomId: jest.fn()
        .mockReturnValueOnce('00000000-0000-4000-8000-000000000204')
        .mockReturnValueOnce('00000000-0000-4000-8000-000000000205'),
    });
    const armed = armScopedLogoutRuntime(runtime);
    Object.assign(runtime as unknown as Record<string, unknown>, {
      api: { createDeletionRequest: jest.fn(async () => accepted), logout: armed.serverLogout },
    });
    const privacyPublicationFences: (string | null)[] = [];
    runtime.subscribe(() => {
      if (runtime.getSnapshot().phase === 'PRIVACY_STATUS_ONLY') {
        privacyPublicationFences.push(pendingNativeReceipt?.nonce ?? null);
      }
    });

    await runtime.requestAccountDeletion('exact-password');

    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNING_OUT',
      logout: { state: 'LOCAL_RECOVERY_REQUIRED' },
    });
    expect(logoutIntentFence.begin).toHaveBeenCalledTimes(1);
    expect(logoutIntentFence.clear).toHaveBeenCalledTimes(1);
    expect(await logoutIntentFence.read()).toBeNull();
    expect(secrets.has(deletionReceiptStoreKeys.activeClosure)).toBe(true);

    await runtime.retryLogoutRecovery();

    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: { receiptSource: 'DURABLE', deletionRequestId: accepted.deletionRequestId },
    });
    expect(logoutIntentFence.begin).toHaveBeenCalledTimes(2);
    expect(logoutIntentFence.clear).toHaveBeenCalledTimes(2);
    expect(await logoutIntentFence.read()).toBeNull();
    expect(privacyPublicationFences).toEqual([null]);
    expect(secrets.has(deletionReceiptStoreKeys.activeClosure)).toBe(false);
    expect(armed.serverLogout).not.toHaveBeenCalled();
  });

  it('keeps a durable intent and enters status recovery after an ambiguous create response', async () => {
    const keyName = await scopedSecretName('VAULT_KEY', ids.companyId, ids.principalId);
    const secrets = new Map([[ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'], [keyName, 'a'.repeat(64)]]);
    const fixture = dependencies({ secrets });
    const createDeletionRequest = jest.fn(async () => { throw new MobileTransportError(); });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    armScopedLogoutRuntime(runtime);
    Object.assign(runtime as unknown as Record<string, unknown>, {
      api: { createDeletionRequest, logout: jest.fn() },
    });

    await expect(runtime.requestAccountDeletion('password')).rejects.toBeInstanceOf(MobileTransportError);
    expect(runtime.getSnapshot()).toMatchObject({
      writeAuthority: 'FROZEN',
      privacyStatus: { receiptSource: 'EPHEMERAL', requestState: 'STATUS_RECOVERY_REQUIRED' },
    });
    await expect(runtime.requestAccountDeletion('password')).rejects.toThrow('MOBILE_DELETION_STATUS_RECOVERY_REQUIRED');
    expect(createDeletionRequest).toHaveBeenCalledTimes(1);
  });

  it('advances last verification only after durable status success and preserves it on transport failure', async () => {
    let now = Date.parse('2026-08-05T00:00:00.000Z');
    const secrets = new Map<string, string>();
    const currentDeletionRequest = jest.fn()
      .mockResolvedValueOnce({
        deletionRequest: {
          deletionRequestId: '00000000-0000-4000-8000-000000000063',
          status: 'PROCESSING',
          requestedAt: '2026-08-05T00:00:00.000Z',
          pseudonymizationComplete: false,
          legalAuditReferencesPreserved: true,
        },
      })
      .mockRejectedValueOnce(new MobileTransportError());
    const fixture = dependencies({
      secrets,
      privacyStatusGateway: { currentDeletionRequest },
    });
    const deletionStore = new DeletionReceiptStore(fixture.dependencies.secretStore, () => now);
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-4000-8000-000000000062',
      '10000000-0000-4000-8000-000000000001',
    );
    await deletionStore.accept(intent, {
      deletionRequestId: '00000000-0000-4000-8000-000000000063',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-verification-token',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });
    const durable = await deletionStore.loadForScope({
      companyId: ids.companyId,
      principalId: ids.principalId,
    });
    if (durable.state !== 'READY' || durable.authority.kind !== 'RECEIPT') {
      throw new Error('fixture deletion receipt unavailable');
    }
    const receipt = durable.authority;
    const credential = durable.credential;
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      wallNow: () => now,
      deletionReceiptStore: deletionStore,
    });
    (runtime as unknown as {
      activatePrivacyReceipt(
        receiptInput: typeof receipt,
        credentialInput: typeof credential,
      ): void;
    }).activatePrivacyReceipt(receipt, credential);
    now += 60_000;

    await runtime.refreshPrivacyStatus();

    expect(runtime.getSnapshot().privacyStatus).toMatchObject({
      receiptSource: 'DURABLE',
      requestState: 'READY',
      deletionRequestStatus: 'PROCESSING',
      lastVerifiedAt: '2026-08-05T00:01:00.000Z',
      stale: false,
    });
    await expect(deletionStore.loadForScope({
      companyId: ids.companyId,
      principalId: ids.principalId,
    })).resolves.toMatchObject({
      state: 'READY',
      authority: {
        kind: 'RECEIPT',
        deletionRequest: { status: 'PROCESSING' },
        lastVerifiedAt: '2026-08-05T00:01:00.000Z',
      },
    });
    now += 60_000;
    await runtime.refreshPrivacyStatus();
    expect(runtime.getSnapshot().privacyStatus).toMatchObject({
      receiptSource: 'DURABLE',
      requestState: 'RETRYABLE_ERROR',
      lastVerifiedAt: '2026-08-05T00:01:00.000Z',
      stale: true,
    });

    now += 900_001;
    await runtime.refreshPrivacyStatus();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: {
        receiptSource: 'DURABLE',
        requestState: 'STATUS_RECOVERY_REQUIRED',
        deletionRequestId: '00000000-0000-4000-8000-000000000063',
      },
      errorCode: 'MOBILE_PRIVACY_STATUS_REAUTHENTICATION_REQUIRED',
    });
  });

  it.each([
    [401, 'READY'],
    [401, 'NONE'],
    [401, 'QUARANTINED'],
    [401, 'READ_ERROR'],
    [403, 'READY'],
    [403, 'NONE'],
    [403, 'QUARANTINED'],
    [403, 'READ_ERROR'],
  ] as const)(
    'handles durable HTTP %s with %s local authority without overclaiming receipt provenance',
    async (status, storeState) => {
      const now = Date.parse('2026-08-05T00:00:00.000Z');
      const fixture = dependencies({
        secrets: new Map(),
        privacyStatusGateway: {
          currentDeletionRequest: jest.fn(async () => {
            throw new MobileApiError(status, 'MOBILE_TOKEN_INVALID', 'rejected', null);
          }),
        },
      });
      const deletionStore = new DeletionReceiptStore(fixture.dependencies.secretStore, () => now);
      const intent = await deletionStore.beginIntent(
        { companyId: ids.companyId, principalId: ids.principalId },
        '00000000-0000-4000-8000-000000000119',
        '10000000-0000-4000-8000-000000000001',
      );
      await deletionStore.accept(intent, {
        deletionRequestId: '00000000-0000-4000-8000-000000000120',
        status: 'PROCESSING',
        requestedAt: '2026-08-05T00:00:00.000Z',
        pseudonymizationComplete: false,
        legalAuditReferencesPreserved: true,
        replayed: false,
        privacyStatusToken: 'privacy-rejected-durable-token',
        tokenType: 'Bearer',
        expiresInSeconds: 900,
        access: 'PRIVACY_STATUS_ONLY',
      });
      const durable = await deletionStore.loadForScope({
        companyId: ids.companyId,
        principalId: ids.principalId,
      });
      if (durable.state !== 'READY' || durable.authority.kind !== 'RECEIPT') {
        throw new Error('fixture deletion receipt unavailable');
      }
      const receipt = durable.authority;
      const credential = durable.credential;
      const loadForScope = jest.spyOn(deletionStore, 'loadForScope');
      if (storeState === 'READ_ERROR') {
        loadForScope.mockRejectedValueOnce(new Error('secure store unavailable'));
      } else if (storeState !== 'READY') {
        loadForScope.mockResolvedValueOnce({ state: storeState });
      }
      const clearCredential = jest.spyOn(deletionStore, 'clearCredential');
      const runtime = new ProductionMobileRuntime({
        ...fixture.dependencies,
        wallNow: () => now,
        deletionReceiptStore: deletionStore,
      });
      (runtime as unknown as {
        activatePrivacyReceipt(
          receiptInput: typeof receipt,
          credentialInput: typeof credential,
        ): void;
      }).activatePrivacyReceipt(receipt, credential);

      await runtime.refreshPrivacyStatus();

      expect((runtime as unknown as { privacyStatusToken: string | null }).privacyStatusToken).toBeNull();
      expect((runtime as unknown as { privacyStatusDurableBinding: unknown }).privacyStatusDurableBinding)
        .toBeNull();
      expect(clearCredential).toHaveBeenCalledWith({
        companyId: ids.companyId,
        principalId: ids.principalId,
      });
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'PRIVACY_STATUS_ONLY',
        privacyStatus: storeState === 'READY' ? {
          receiptSource: 'DURABLE',
          requestState: 'STATUS_RECOVERY_REQUIRED',
          deletionRequestId: '00000000-0000-4000-8000-000000000120',
          deletionRequestStatus: 'PROCESSING',
        } : {
          receiptSource: 'EPHEMERAL',
          requestState: 'STATUS_RECOVERY_REQUIRED',
          deletionRequestId: null,
          deletionRequestStatus: null,
          requestedAt: null,
          lastVerifiedAt: null,
        },
        errorCode: 'MOBILE_PRIVACY_STATUS_REAUTHENTICATION_REQUIRED',
      });
    },
  );

  it('hydrates principal B without reading or publishing principal A deletion credential', async () => {
    const slotA = '10000000-0000-4000-8000-000000000071';
    const slotB = '10000000-0000-4000-8000-000000000072';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-principal-b'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot: slotB, slots: [slotB, slotA], offlineDeny: null,
      })],
    ]);
    const get = jest.fn(async (key: string) => secrets.get(key) ?? null);
    const set = jest.fn(async (key: string, value: string) => { secrets.set(key, value); });
    const remove = jest.fn(async (key: string) => { secrets.delete(key); });
    const refresh = jest.fn(async () => ({
      accessToken: 'access-principal-b',
      refreshToken: 'refresh-principal-b-rotated',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    }));
    const fixture = dependencies({ secrets, secretStore: { get, set, remove }, refresh });
    const deletionStore = new DeletionReceiptStore(fixture.dependencies.secretStore, fixture.dependencies.wallNow);
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-4000-8000-000000000073',
      slotA,
    );
    await deletionStore.accept(intent, {
      deletionRequestId: '00000000-0000-4000-8000-000000000074',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'principal-a-cold-token',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });
    const principalB = {
      ...me.principal,
      principalId: '00000000-0000-4000-8000-000000000075',
      email: 'cold-principal-b@example.com',
    };
    const bootstrapB = {
      ...bootstrap,
      principal: principalB,
      leases: bootstrap.leases.map(({ lease, ...rest }) => ({
        ...rest,
        lease: { ...lease, principalId: principalB.principalId },
      })),
    };
    const meB = { ...me, principal: principalB };
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      deletionReceiptStore: deletionStore,
      createApi: () => ({
        me: jest.fn(async () => meB),
        bootstrap: jest.fn(async () => bootstrapB),
        logout: jest.fn(async () => undefined),
      }) as never,
    });
    const credentialName = await scopedSecretName('PRIVACY_STATUS_TOKEN', ids.companyId, ids.principalId);
    get.mockClear();

    await runtime.start();

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'LOCKED', privacyStatus: null });
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('00000000-0000-4000-8000-000000000074');
    expect(get.mock.calls.map(([key]) => key)).not.toContain(credentialName);
  });

  it('does not consume principal A deletion authority during principal B ordinary logout', async () => {
    const secrets = new Map([[ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old']]);
    const get = jest.fn(async (key: string) => secrets.get(key) ?? null);
    const set = jest.fn(async (key: string, value: string) => { secrets.set(key, value); });
    const remove = jest.fn(async (key: string) => { secrets.delete(key); });
    const fixture = dependencies({ secrets, secretStore: { get, set, remove } });
    const deletionStore = new DeletionReceiptStore(fixture.dependencies.secretStore, fixture.dependencies.wallNow);
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-4000-8000-000000000081',
      '10000000-0000-4000-8000-000000000001',
    );
    await deletionStore.accept(intent, {
      deletionRequestId: '00000000-0000-4000-8000-000000000082',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'principal-a-privacy-token',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });
    const principalB = {
      ...me.principal,
      principalId: '00000000-0000-4000-8000-000000000083',
      email: 'principal-b@example.com',
    };
    const deviceB = '00000000-0000-4000-8000-000000000084';
    const bootstrapB = {
      ...bootstrap,
      principal: principalB,
      leases: bootstrap.leases.map(({ lease, ...rest }) => ({
        ...rest,
        lease: { ...lease, principalId: principalB.principalId, deviceId: deviceB },
      })),
    };
    const runtime = new ProductionMobileRuntime({ ...fixture.dependencies, deletionReceiptStore: deletionStore });
    const armed = armScopedLogoutRuntime(runtime);
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime, { principal: principalB }),
      vault: {
        database: new RuntimeEvidenceDatabase(),
        databaseName: 'neryth-principal-b-logout.db',
        vaultId: '10000000-0000-4000-8000-000000000083',
        scope: { companyId: ids.companyId, principalId: principalB.principalId },
        lock: jest.fn(async () => undefined),
      },
      bootstrap: bootstrapB,
      loginDeviceId: deviceB,
      authorization: {
        principal: principalB,
        lease: bootstrapB.leases[0]!.lease,
        leaseToken: 'signed-lease-b',
        deviceId: deviceB,
        clock: { permits: () => true, trustedNowMs: () => Date.parse('2026-08-06T00:00:00.000Z') },
        killSwitches: bootstrap.killSwitches,
      },
    });
    const authorityName = await scopedSecretName('DELETION_RECEIPT', ids.companyId, ids.principalId);
    const credentialName = await scopedSecretName('PRIVACY_STATUS_TOKEN', ids.companyId, ids.principalId);
    get.mockClear();

    await runtime.logout();

    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', privacyStatus: null });
    expect(get.mock.calls.map(([key]) => key)).not.toContain(authorityName);
    expect(get.mock.calls.map(([key]) => key)).not.toContain(credentialName);
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('00000000-0000-4000-8000-000000000082');
    expect(armed.serverLogout).toHaveBeenCalledTimes(1);
  });

  it('does not enter privacy mode when the same principal performs an ordinary markers-free logout', async () => {
    const secrets = new Map([[ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old']]);
    const fixture = dependencies({ secrets });
    const deletionStore = new DeletionReceiptStore(fixture.dependencies.secretStore, fixture.dependencies.wallNow);
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-4000-8000-000000000085',
      '10000000-0000-4000-8000-000000000001',
    );
    await deletionStore.accept(intent, {
      deletionRequestId: '00000000-0000-4000-8000-000000000086',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'markers-free-privacy-token',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });
    const runtime = new ProductionMobileRuntime({ ...fixture.dependencies, deletionReceiptStore: deletionStore });
    const armed = armScopedLogoutRuntime(runtime);

    await runtime.logout();

    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', privacyStatus: null });
    expect(armed.serverLogout).toHaveBeenCalledTimes(1);
    await expect(deletionStore.load()).resolves.toMatchObject({
      state: 'READY', authority: { kind: 'RECEIPT', closureState: 'PENDING' },
    });
  });

  it('recovers a process kill after receipt commit without refreshing or calling generic logout', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const fixture = dependencies({ secrets });
    const database = new RuntimeEvidenceDatabase();
    const getFirst = database.getFirstAsync.bind(database);
    database.getFirstAsync = async <T,>(sql: string, ...params: any[]) => {
      if (sql.includes('FROM evidence_metadata')) return { count: 1 } as T;
      return getFirst<T>(sql, ...params);
    };
    const lock = jest.fn(async () => undefined);
    fixture.dependencies.openVault.mockResolvedValue({
      database,
      databaseName: 'neryth-deletion-recovery.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock,
    });
    const deletionStore = new DeletionReceiptStore(
      fixture.dependencies.secretStore,
      () => Date.parse('2026-08-05T00:00:00.000Z'),
    );
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-4000-8000-000000000091',
      slot,
    );
    await deletionStore.accept(intent, {
      deletionRequestId: '00000000-0000-4000-8000-000000000092',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-after-kill',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });
    const refresh = jest.fn(async () => { throw new Error('refresh must stay closed'); });
    const genericLogout = jest.fn(async () => undefined);
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: { refresh } as never,
      createApi: () => ({ logout: genericLogout }) as never,
      deletionReceiptStore: deletionStore,
    });

    await runtime.start();

    expect(refresh).not.toHaveBeenCalled();
    expect(genericLogout).not.toHaveBeenCalled();
    expect(fixture.dependencies.openVault).toHaveBeenCalledWith(expect.objectContaining({
      slot,
      expectedScope: { companyId: ids.companyId, principalId: ids.principalId },
    }));
    expect(database.runs.some(({ sql }) => sql.includes('UPDATE sync_batch_runtime'))).toBe(true);
    expect(database.runs.some(({ sql }) => sql.includes('UPDATE evidence_metadata'))).toBe(true);
    expect(lock).toHaveBeenCalledTimes(1);
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      writeAuthority: 'FROZEN',
      privacyStatus: {
        receiptSource: 'DURABLE',
        requestState: 'READY',
        deletionRequestId: '00000000-0000-4000-8000-000000000092',
        deletionRequestStatus: 'PSEUDONYMIZATION_PENDING',
      },
    });
    await expect(deletionStore.load()).resolves.toMatchObject({
      state: 'READY', authority: { kind: 'RECEIPT', closureState: 'COMPLETE' },
    });
  });

  it('replays local-only closure after a process kill with an exact armed marker and native fence', async () => {
    const slot = '10000000-0000-4000-8000-000000000101';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const logoutIntentFence = logoutIntentFenceFixture();
    const fixture = dependencies({ secrets, logoutIntentFence });
    const database = new RuntimeEvidenceDatabase();
    const getFirst = database.getFirstAsync.bind(database);
    database.getFirstAsync = async <T,>(sql: string, ...params: any[]) => {
      if (sql.includes('FROM evidence_metadata')) return { count: 1 } as T;
      return getFirst<T>(sql, ...params);
    };
    const lock = jest.fn(async () => undefined);
    fixture.dependencies.openVault.mockResolvedValue({
      database,
      databaseName: 'neryth-deletion-armed-recovery.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock,
    });
    const deletionStore = new DeletionReceiptStore(
      fixture.dependencies.secretStore,
      () => Date.parse('2026-08-05T00:00:00.000Z'),
    );
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-4000-8000-000000000102',
      slot,
    );
    const { receipt } = await deletionStore.accept(intent, {
      deletionRequestId: '00000000-0000-4000-8000-000000000103',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-armed-after-kill',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });
    await deletionStore.armLocalClosure(
      receipt,
      '00000000-0000-4000-8000-000000000104',
    );
    await logoutIntentFence.begin();
    const refresh = jest.fn(async () => { throw new Error('refresh must stay closed'); });
    const genericLogout = jest.fn(async () => undefined);
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      authGateway: { refresh } as never,
      createApi: () => ({ logout: genericLogout }) as never,
      deletionReceiptStore: deletionStore,
    });

    await runtime.start();
    expect(runtime.getSnapshot().phase).toBe('LOGOUT_RECOVERY_REQUIRED');
    await runtime.retryLogoutRecovery();

    expect(refresh).not.toHaveBeenCalled();
    expect(genericLogout).not.toHaveBeenCalled();
    expect(fixture.dependencies.openVault).toHaveBeenCalledWith(expect.objectContaining({
      slot,
      expectedScope: { companyId: ids.companyId, principalId: ids.principalId },
    }));
    expect(database.runs.some(({ sql }) => sql.includes('UPDATE sync_batch_runtime'))).toBe(true);
    expect(database.runs.some(({ sql }) => sql.includes('UPDATE evidence_metadata'))).toBe(true);
    expect(lock).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: {
        receiptSource: 'DURABLE',
        deletionRequestId: '00000000-0000-4000-8000-000000000103',
      },
    });
    expect(secrets.has(deletionReceiptStoreKeys.activeClosure)).toBe(false);
  });

  it('retains a failed deferred deletion-recovery lock and retries before foreground reopen', async () => {
    const slot = '10000000-0000-4000-8000-000000000111';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const fixture = dependencies({ secrets });
    const deletionStore = new DeletionReceiptStore(
      fixture.dependencies.secretStore,
      () => Date.parse('2026-08-05T00:00:00.000Z'),
    );
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-4000-8000-000000000110',
      slot,
    );
    await deletionStore.accept(intent, {
      deletionRequestId: '00000000-0000-4000-8000-000000000111',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-after-deferred-recovery',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });
    const database = new RuntimeEvidenceDatabase();
    let resolveFirstVault!: (vault: PrincipalVaultSession) => void;
    let firstOpenStarted!: () => void;
    const firstOpenObserved = new Promise<void>((resolve) => { firstOpenStarted = resolve; });
    const closeOrder: string[] = [];
    const firstVaultLock = jest.fn(async () => {
      closeOrder.push('first-lock');
      if (firstVaultLock.mock.calls.length === 1) throw new Error('PRIVATE_FIRST_LOCK_FAILURE');
    });
    const secondVaultLock = jest.fn(async () => undefined);
    const firstVault = {
      database,
      databaseName: 'neryth-deferred-recovery-first.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: firstVaultLock,
    } as PrincipalVaultSession;
    const secondVault = {
      database,
      databaseName: 'neryth-deferred-recovery-second.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: secondVaultLock,
    } as PrincipalVaultSession;
    fixture.dependencies.openVault
      .mockImplementationOnce(async () => {
        firstOpenStarted();
        return new Promise<PrincipalVaultSession>((resolve) => { resolveFirstVault = resolve; });
      })
      .mockImplementationOnce(async () => {
        closeOrder.push('second-open');
        return secondVault;
      });
    secondVaultLock.mockImplementation(async () => { closeOrder.push('second-lock'); });
    const genericLogout = jest.fn(async () => undefined);
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      createApi: () => ({ logout: genericLogout }) as never,
      deletionReceiptStore: deletionStore,
    });

    const start = runtime.start();
    await firstOpenObserved;
    runtime.setForeground(false);
    resolveFirstVault(firstVault);
    await waitForRuntimeCondition(
      () => firstVaultLock.mock.calls.length === 1,
      'deferred recovery vault lock after background',
    );

    expect(fixture.dependencies.openVault).toHaveBeenCalledTimes(1);
    expect(genericLogout).not.toHaveBeenCalled();
    await expect(deletionStore.loadForScope({
      companyId: ids.companyId,
      principalId: ids.principalId,
    })).resolves.toMatchObject({
      state: 'READY', authority: { kind: 'RECEIPT', closureState: 'PENDING' },
    });
    expect(runtime.getSnapshot().phase).toBe('STARTING');

    runtime.setForeground(true);
    await start;

    expect(fixture.dependencies.openVault).toHaveBeenCalledTimes(2);
    expect(firstVaultLock).toHaveBeenCalledTimes(2);
    expect(secondVaultLock).toHaveBeenCalledTimes(1);
    expect(closeOrder).toEqual(['first-lock', 'first-lock', 'second-open', 'second-lock']);
    expect(genericLogout).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: {
        requestState: 'READY',
        deletionRequestId: '00000000-0000-4000-8000-000000000111',
        deletionRequestStatus: 'PSEUDONYMIZATION_PENDING',
      },
    });
    await expect(deletionStore.load()).resolves.toMatchObject({
      state: 'READY', authority: { kind: 'RECEIPT', closureState: 'COMPLETE' },
    });
  });

  it('keeps a transient deletion-recovery open failure retry-owned for the public privacy retry', async () => {
    const slot = '10000000-0000-4000-8000-000000000116';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const fixture = dependencies({ secrets });
    const deletionStore = new DeletionReceiptStore(
      fixture.dependencies.secretStore,
      () => Date.parse('2026-08-05T00:00:00.000Z'),
    );
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-4000-8000-000000000115',
      slot,
    );
    await deletionStore.accept(intent, {
      deletionRequestId: '00000000-0000-4000-8000-000000000116',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-transient-open',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });
    const database = new RuntimeEvidenceDatabase();
    const lock = jest.fn(async () => undefined);
    const recoveredVault = {
      database,
      databaseName: 'neryth-transient-open-recovery.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock,
    } as PrincipalVaultSession;
    let openCalls = 0;
    fixture.dependencies.openVault.mockImplementation(async () => {
      openCalls += 1;
      if (openCalls === 1) throw new Error('PRIVATE_TRANSIENT_OPEN_FAILURE');
      return recoveredVault;
    });
    const statusGateway = fixture.dependencies.privacyStatusGateway!.currentDeletionRequest as jest.Mock;
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      deletionReceiptStore: deletionStore,
    });

    await runtime.start();

    expect(openCalls).toBe(1);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: { requestState: 'STATUS_RECOVERY_REQUIRED', stale: true },
      errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
    });
    expect((runtime as unknown as { vault: PrincipalVaultSession | null }).vault).toBeNull();
    expect((runtime as unknown as { deletionClosureRecoveryBlocked: boolean }).deletionClosureRecoveryBlocked)
      .toBe(true);

    await runtime.refreshPrivacyStatus();

    expect(statusGateway).not.toHaveBeenCalled();
    expect(openCalls).toBe(2);
    expect(lock).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: { requestState: 'READY', deletionRequestId: '00000000-0000-4000-8000-000000000116' },
    });
  });

  it('keeps an offline-denied deletion locator retry-owned until the deny is cleared', async () => {
    const slot = '10000000-0000-4000-8000-000000000119';
    const locatorKey = 'neryth.active-vault-slot.v1';
    const secrets = new Map([
      [locatorKey, JSON.stringify({
        version: 2,
        slot: null,
        slots: [slot],
        offlineDeny: {
          version: 1,
          reason: 'EXPLICIT_AUTH_REJECTION',
          nonce: '00000000-0000-4000-8000-000000000119',
        },
      })],
    ]);
    const fixture = dependencies({ secrets });
    const deletionStore = new DeletionReceiptStore(
      fixture.dependencies.secretStore,
      () => Date.parse('2026-08-05T00:00:00.000Z'),
    );
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-4000-8000-000000000119',
      slot,
    );
    await deletionStore.accept(intent, {
      deletionRequestId: '00000000-0000-4000-8000-000000000119',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-offline-deny',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });
    const database = new RuntimeEvidenceDatabase();
    const lock = jest.fn(async () => undefined);
    const recoveredVault = {
      database,
      databaseName: 'neryth-offline-deny-recovery.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock,
    } as PrincipalVaultSession;
    const openVault = fixture.dependencies.openVault;
    openVault.mockResolvedValue(recoveredVault);
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      deletionReceiptStore: deletionStore,
    });

    await runtime.start();

    expect(openVault).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: { requestState: 'STATUS_RECOVERY_REQUIRED', stale: true },
      errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
    });
    expect((runtime as unknown as { deletionClosureRecoveryBlocked: boolean }).deletionClosureRecoveryBlocked)
      .toBe(true);

    secrets.set(locatorKey, JSON.stringify({
      version: 2, slot, slots: [slot], offlineDeny: null,
    }));
    await runtime.refreshPrivacyStatus();

    expect(openVault).toHaveBeenCalledTimes(1);
    expect(lock).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: { requestState: 'READY', deletionRequestId: '00000000-0000-4000-8000-000000000119' },
    });
  });

  it('stages a deletion-recovery vault until armLocalClosure and fences it on background', async () => {
    const slot = '10000000-0000-4000-8000-000000000117';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const fixture = dependencies({ secrets });
    const deletionStore = new DeletionReceiptStore(
      fixture.dependencies.secretStore,
      () => Date.parse('2026-08-05T00:00:00.000Z'),
    );
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-4000-8000-000000000117',
      slot,
    );
    await deletionStore.accept(intent, {
      deletionRequestId: '00000000-0000-4000-8000-000000000117',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-arm-background',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });
    const database = new RuntimeEvidenceDatabase();
    let releaseArm!: () => void;
    let markArmStarted!: () => void;
    const armStarted = new Promise<void>((resolve) => { markArmStarted = resolve; });
    const armRelease = new Promise<void>((resolve) => { releaseArm = resolve; });
    const originalArmLocalClosure = deletionStore.armLocalClosure.bind(deletionStore);
    let armCalls = 0;
    jest.spyOn(deletionStore, 'armLocalClosure').mockImplementation(async (receipt, nonce) => {
      armCalls += 1;
      if (armCalls === 1) {
        markArmStarted();
        await armRelease;
      }
      return originalArmLocalClosure(receipt, nonce);
    });
    const closeOrder: string[] = [];
    const firstVaultLock = jest.fn(async () => { closeOrder.push('first-lock'); });
    const secondVaultLock = jest.fn(async () => { closeOrder.push('second-lock'); });
    const firstVault = {
      database,
      databaseName: 'neryth-arm-background-first.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: firstVaultLock,
    } as PrincipalVaultSession;
    const secondVault = {
      database,
      databaseName: 'neryth-arm-background-second.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: secondVaultLock,
    } as PrincipalVaultSession;
    let openCalls = 0;
    fixture.dependencies.openVault.mockImplementation(async () => {
      openCalls += 1;
      if (openCalls === 1) return firstVault;
      closeOrder.push('second-open');
      return secondVault;
    });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      deletionReceiptStore: deletionStore,
    });

    const start = runtime.start();
    await armStarted;
    runtime.setForeground(false);
    releaseArm();
    await waitForRuntimeCondition(
      () => firstVaultLock.mock.calls.length === 1,
      'staged deletion vault close after background arm',
    );

    expect((runtime as unknown as { vault: PrincipalVaultSession | null }).vault).toBeNull();
    expect((runtime as unknown as { pendingVaultLock: PrincipalVaultSession | null }).pendingVaultLock)
      .toBeNull();
    expect(runtime.getSnapshot().phase).toBe('STARTING');

    runtime.setForeground(true);
    await start;

    expect(armCalls).toBe(2);
    expect(openCalls).toBe(2);
    expect(firstVaultLock).toHaveBeenCalledTimes(1);
    expect(secondVaultLock).toHaveBeenCalledTimes(1);
    expect(closeOrder).toEqual(['first-lock', 'second-open', 'second-lock']);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: { requestState: 'READY', deletionRequestId: '00000000-0000-4000-8000-000000000117' },
    });
  });

  it('retains a deletion-recovery vault when armLocalClosure rejects for public retry', async () => {
    const slot = '10000000-0000-4000-8000-000000000118';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const fixture = dependencies({ secrets });
    const deletionStore = new DeletionReceiptStore(
      fixture.dependencies.secretStore,
      () => Date.parse('2026-08-05T00:00:00.000Z'),
    );
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-4000-8000-000000000118',
      slot,
    );
    await deletionStore.accept(intent, {
      deletionRequestId: '00000000-0000-4000-8000-000000000118',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-arm-retry',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });
    const database = new RuntimeEvidenceDatabase();
    let armCalls = 0;
    const originalArmLocalClosure = deletionStore.armLocalClosure.bind(deletionStore);
    jest.spyOn(deletionStore, 'armLocalClosure').mockImplementation(async (receipt, nonce) => {
      armCalls += 1;
      if (armCalls === 1) throw new Error('PRIVATE_ARM_FAILURE');
      return originalArmLocalClosure(receipt, nonce);
    });
    const firstVaultLock = jest.fn(async () => undefined);
    const secondVaultLock = jest.fn(async () => undefined);
    const firstVault = {
      database,
      databaseName: 'neryth-arm-retry-first.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: firstVaultLock,
    } as PrincipalVaultSession;
    const secondVault = {
      database,
      databaseName: 'neryth-arm-retry-second.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: secondVaultLock,
    } as PrincipalVaultSession;
    let openCalls = 0;
    fixture.dependencies.openVault.mockImplementation(async () => {
      openCalls += 1;
      return openCalls === 1 ? firstVault : secondVault;
    });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      deletionReceiptStore: deletionStore,
    });

    await runtime.start();

    expect(armCalls).toBe(1);
    expect(openCalls).toBe(1);
    expect(firstVaultLock).toHaveBeenCalledTimes(1);
    expect((runtime as unknown as { vault: PrincipalVaultSession | null }).vault).toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: { requestState: 'STATUS_RECOVERY_REQUIRED', stale: true },
      errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
    });

    await runtime.refreshPrivacyStatus();

    expect(armCalls).toBe(2);
    expect(openCalls).toBe(2);
    expect(secondVaultLock).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: { requestState: 'READY', deletionRequestId: '00000000-0000-4000-8000-000000000118' },
    });
  });

  it('closes a session deletion-recovery vault when INTENT arm rejects before public retry', async () => {
    const slot = '10000000-0000-4000-8000-000000000129';
    const deletionRequestId = '00000000-0000-0000-0000-000000000130';
    const secrets = new Map<string, string>([
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const fixture = dependencies({ secrets });
    const deletionStore = new DeletionReceiptStore(
      fixture.dependencies.secretStore,
      () => Date.parse('2026-08-05T00:00:00.000Z'),
    );
    await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-0000-0000-000000000131',
      slot,
    );
    const recoveredStatus = {
      deletionRequestId,
      status: 'PSEUDONYMIZATION_PENDING' as const,
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true as const,
    };
    const database = new RuntimeEvidenceDatabase();
    const firstLock = jest.fn(async () => undefined);
    const secondLock = jest.fn(async () => undefined);
    const firstVault = {
      database,
      databaseName: 'neryth-session-arm-reject-first.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: firstLock,
    } as PrincipalVaultSession;
    const secondVault = {
      database: new RuntimeEvidenceDatabase(),
      databaseName: 'neryth-session-arm-reject-second.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: secondLock,
    } as PrincipalVaultSession;
    const openVault = jest.fn(async () => secondVault);
    let armCalls = 0;
    const originalArmLocalClosure = deletionStore.armLocalClosure.bind(deletionStore);
    jest.spyOn(deletionStore, 'armLocalClosure').mockImplementation(async (receipt, nonce) => {
      armCalls += 1;
      if (armCalls === 1) throw new Error('PRIVATE_SESSION_ARM_FAILURE');
      return originalArmLocalClosure(receipt, nonce);
    });
    const recoverCurrentDeletionRequest = jest.fn(async () => ({ deletionRequest: recoveredStatus }));
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      deletionReceiptStore: deletionStore,
      openVault,
    });
    const session = {
      currentState: () => 'AUTHENTICATED' as const,
      currentAccessToken: () => 'access-session',
    };
    const api = { recoverCurrentDeletionRequest };
    Object.assign(runtime as unknown as Record<string, unknown>, {
      api,
      session,
      bootstrap,
      vault: firstVault,
      snapshot: {
        ...runtime.getSnapshot(),
        phase: 'PRIVACY_STATUS_ONLY',
        privacyStatus: {
          access: 'PRIVACY_STATUS_ONLY',
          receiptSource: 'DURABLE',
          expiresAt: '2026-08-05T00:00:00.000Z',
          requestState: 'STATUS_RECOVERY_REQUIRED',
          deletionRequestStatus: null,
          deletionRequestId: null,
          requestedAt: null,
          lastVerifiedAt: null,
          stale: true,
        },
        errorCode: 'MOBILE_DELETION_STATUS_RECOVERY_REQUIRED',
      },
    });

    await runtime.refreshPrivacyStatus();

    expect(recoverCurrentDeletionRequest).toHaveBeenCalledTimes(1);
    expect(armCalls).toBe(1);
    expect(firstLock).toHaveBeenCalledTimes(1);
    expect((runtime as unknown as { vault: PrincipalVaultSession | null }).vault).toBeNull();
    expect((runtime as unknown as { pendingVaultLock: PrincipalVaultSession | null }).pendingVaultLock)
      .toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: {
        requestState: 'STATUS_RECOVERY_REQUIRED',
        deletionRequestId,
        stale: true,
      },
    });

    await runtime.refreshPrivacyStatus();

    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: {
        requestState: 'STATUS_RECOVERY_REQUIRED',
        deletionRequestId,
        stale: false,
      },
    });
    expect(armCalls).toBe(2);
    expect(openVault).toHaveBeenCalledTimes(1);
    expect(secondLock).toHaveBeenCalledTimes(1);
  });

  it('bounds a normal deletion-recovery close and retries the exact handle before reopening', async () => {
    const slot = '10000000-0000-4000-8000-000000000123';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const fixture = dependencies({ secrets });
    const deletionStore = new DeletionReceiptStore(
      fixture.dependencies.secretStore,
      () => Date.parse('2026-08-05T00:00:00.000Z'),
    );
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-4000-8000-000000000123',
      slot,
    );
    await deletionStore.accept(intent, {
      deletionRequestId: '00000000-0000-4000-8000-000000000123',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-normal-close-timeout',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });
    const database = new RuntimeEvidenceDatabase();
    let releaseFirstLock!: () => void;
    const firstLockPending = new Promise<void>((resolve) => { releaseFirstLock = resolve; });
    const firstVaultLock = jest.fn(() => firstLockPending);
    const secondVaultLock = jest.fn(async () => undefined);
    const firstVault = {
      database,
      databaseName: 'neryth-normal-close-timeout-first.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: firstVaultLock,
    } as PrincipalVaultSession;
    const secondVault = {
      database,
      databaseName: 'neryth-normal-close-timeout-second.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: secondVaultLock,
    } as PrincipalVaultSession;
    const originalArmLocalClosure = deletionStore.armLocalClosure.bind(deletionStore);
    let armCalls = 0;
    jest.spyOn(deletionStore, 'armLocalClosure').mockImplementation(async (receipt, nonce) => {
      armCalls += 1;
      if (armCalls === 1) throw new Error('PRIVATE_ARM_FAILURE');
      return originalArmLocalClosure(receipt, nonce);
    });
    let openCalls = 0;
    fixture.dependencies.openVault.mockImplementation(async () => {
      openCalls += 1;
      return openCalls === 1 ? firstVault : secondVault;
    });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      deletionReceiptStore: deletionStore,
      logoutQuiescenceTimeoutMs: 20,
    });

    await runtime.start();

    expect(armCalls).toBe(1);
    expect(openCalls).toBe(1);
    expect(firstVaultLock).toHaveBeenCalledTimes(1);
    expect((runtime as unknown as { pendingVaultLock: PrincipalVaultSession | null }).pendingVaultLock)
      .toBe(firstVault);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: { requestState: 'STATUS_RECOVERY_REQUIRED', stale: true },
      errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
    });

    await runtime.refreshPrivacyStatus();

    expect(openCalls).toBe(1);
    expect(firstVaultLock).toHaveBeenCalledTimes(1);
    expect((runtime as unknown as { pendingVaultLock: PrincipalVaultSession | null }).pendingVaultLock)
      .toBe(firstVault);

    releaseFirstLock();
    await waitForRuntimeCondition(
      () => (runtime as unknown as { pendingVaultLock: PrincipalVaultSession | null }).pendingVaultLock === null,
      'normal deletion recovery close after timeout',
    );

    await runtime.refreshPrivacyStatus();

    expect(armCalls).toBe(2);
    expect(openCalls).toBe(2);
    expect(firstVaultLock).toHaveBeenCalledTimes(1);
    expect(secondVaultLock).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: { requestState: 'READY', deletionRequestId: '00000000-0000-4000-8000-000000000123' },
    });
  });

  it('bounds a normal deletion-recovery open and keeps the late handle single-flight', async () => {
    jest.useFakeTimers();
    try {
      const slot = '00000000-0000-4000-8000-000000000124';
      const secrets = new Map([
        [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
        ['neryth.active-vault-slot.v1', JSON.stringify({
          version: 2, slot, slots: [slot], offlineDeny: null,
        })],
      ]);
      const fixture = dependencies({ secrets });
      const deletionStore = new DeletionReceiptStore(
        fixture.dependencies.secretStore,
        () => Date.parse('2026-08-05T00:00:00.000Z'),
      );
      const intent = await deletionStore.beginIntent(
        { companyId: ids.companyId, principalId: ids.principalId },
        '00000000-0000-4000-8000-000000000124',
        slot,
      );
      await deletionStore.accept(intent, {
        deletionRequestId: '00000000-0000-4000-8000-000000000124',
        status: 'PSEUDONYMIZATION_PENDING',
        requestedAt: '2026-08-05T00:00:00.000Z',
        pseudonymizationComplete: false,
        legalAuditReferencesPreserved: true,
        replayed: false,
        privacyStatusToken: 'privacy-normal-open-timeout',
        tokenType: 'Bearer',
        expiresInSeconds: 900,
        access: 'PRIVACY_STATUS_ONLY',
      });
      const database = new RuntimeEvidenceDatabase();
      let releaseFirstOpen!: (vault: PrincipalVaultSession) => void;
      const firstOpen = new Promise<PrincipalVaultSession>((resolve) => { releaseFirstOpen = resolve; });
      const firstLock = jest.fn(async () => undefined);
      const secondLock = jest.fn(async () => undefined);
      const firstVault = {
        database,
        databaseName: 'neryth-normal-open-timeout-first.db',
        vaultId: slot,
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock: firstLock,
      } as PrincipalVaultSession;
      const secondVault = {
        database,
        databaseName: 'neryth-normal-open-timeout-second.db',
        vaultId: slot,
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock: secondLock,
      } as PrincipalVaultSession;
      let openCalls = 0;
      fixture.dependencies.openVault.mockImplementation(async () => {
        openCalls += 1;
        if (openCalls === 1) return firstOpen;
        return secondVault;
      });
      const runtime = new ProductionMobileRuntime({
        ...fixture.dependencies,
        deletionReceiptStore: deletionStore,
        logoutQuiescenceTimeoutMs: 20,
      });

      const start = runtime.start();
      for (let attempt = 0; attempt < 50 && openCalls === 0; attempt += 1) await Promise.resolve();
      await jest.advanceTimersByTimeAsync(0);
      expect(openCalls).toBe(1);
      await jest.advanceTimersByTimeAsync(20);
      await start;

      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'PRIVACY_STATUS_ONLY',
        privacyStatus: { requestState: 'STATUS_RECOVERY_REQUIRED', stale: true },
        errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
      });
      expect((runtime as unknown as { pendingDeletionRecoveryFlight: Promise<void> | null })
        .pendingDeletionRecoveryFlight).not.toBeNull();

      const blockedRetry = runtime.refreshPrivacyStatus();
      await jest.advanceTimersByTimeAsync(20);
      await blockedRetry;
      expect(openCalls).toBe(1);

      releaseFirstOpen(firstVault);
      for (let attempt = 0; attempt < 30 && firstLock.mock.calls.length === 0; attempt += 1) {
        await Promise.resolve();
        await jest.advanceTimersByTimeAsync(0);
      }
      expect(firstLock).toHaveBeenCalledTimes(1);
      expect((runtime as unknown as { pendingVaultLock: PrincipalVaultSession | null }).pendingVaultLock)
        .toBeNull();

      await runtime.refreshPrivacyStatus();
      expect(openCalls).toBe(2);
      expect(secondLock).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'PRIVACY_STATUS_ONLY',
        privacyStatus: { requestState: 'READY', deletionRequestId: '00000000-0000-4000-8000-000000000124' },
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('bounds a normal deletion-recovery arm and closes its staged vault on background', async () => {
    jest.useFakeTimers();
    try {
      const slot = '00000000-0000-4000-8000-000000000128';
      const secrets = new Map([
        [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
        ['neryth.active-vault-slot.v1', JSON.stringify({
          version: 2, slot, slots: [slot], offlineDeny: null,
        })],
      ]);
      const fixture = dependencies({ secrets });
      const deletionStore = new DeletionReceiptStore(
        fixture.dependencies.secretStore,
        () => Date.parse('2026-08-05T00:00:00.000Z'),
      );
      const intent = await deletionStore.beginIntent(
        { companyId: ids.companyId, principalId: ids.principalId },
        '00000000-0000-4000-8000-000000000128',
        slot,
      );
      await deletionStore.accept(intent, {
        deletionRequestId: '00000000-0000-4000-8000-000000000128',
        status: 'PSEUDONYMIZATION_PENDING',
        requestedAt: '2026-08-05T00:00:00.000Z',
        pseudonymizationComplete: false,
        legalAuditReferencesPreserved: true,
        replayed: false,
        privacyStatusToken: 'privacy-normal-arm-timeout',
        tokenType: 'Bearer',
        expiresInSeconds: 900,
        access: 'PRIVACY_STATUS_ONLY',
      });
      const database = new RuntimeEvidenceDatabase();
      let releaseArm!: () => void;
      const armRelease = new Promise<void>((resolve) => { releaseArm = resolve; });
      const originalArmLocalClosure = deletionStore.armLocalClosure.bind(deletionStore);
      let armCalls = 0;
      jest.spyOn(deletionStore, 'armLocalClosure').mockImplementation(async (receipt, nonce) => {
        armCalls += 1;
        if (armCalls === 1) await armRelease;
        return originalArmLocalClosure(receipt, nonce);
      });
      const firstLock = jest.fn(async () => undefined);
      const secondLock = jest.fn(async () => undefined);
      const firstVault = {
        database,
        databaseName: 'neryth-normal-arm-timeout-first.db',
        vaultId: slot,
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock: firstLock,
      } as PrincipalVaultSession;
      const secondVault = {
        database,
        databaseName: 'neryth-normal-arm-timeout-second.db',
        vaultId: slot,
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock: secondLock,
      } as PrincipalVaultSession;
      let openCalls = 0;
      fixture.dependencies.openVault.mockImplementation(async () => {
        openCalls += 1;
        return openCalls === 1 ? firstVault : secondVault;
      });
      const runtime = new ProductionMobileRuntime({
        ...fixture.dependencies,
        deletionReceiptStore: deletionStore,
        logoutQuiescenceTimeoutMs: 20,
      });

      const start = runtime.start();
      for (let attempt = 0; attempt < 50 && armCalls === 0; attempt += 1) await Promise.resolve();
      await jest.advanceTimersByTimeAsync(0);
      expect(armCalls).toBe(1);
      expect((runtime as unknown as { pendingVaultLock: PrincipalVaultSession | null }).pendingVaultLock)
        .toBe(firstVault);
      await jest.advanceTimersByTimeAsync(20);
      runtime.setForeground(false);
      await jest.advanceTimersByTimeAsync(0);
      expect(firstLock).toHaveBeenCalledTimes(1);
      expect((runtime as unknown as { pendingDeletionRecoveryFlight: Promise<void> | null })
        .pendingDeletionRecoveryFlight).not.toBeNull();
      runtime.setForeground(true);
      await jest.advanceTimersByTimeAsync(20);
      await start;

      expect(openCalls).toBe(1);
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'PRIVACY_STATUS_ONLY',
        privacyStatus: { requestState: 'STATUS_RECOVERY_REQUIRED', stale: true },
        errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
      });

      releaseArm();
      for (let attempt = 0; attempt < 50
        && (runtime as unknown as { pendingDeletionRecoveryFlight: Promise<void> | null })
          .pendingDeletionRecoveryFlight !== null; attempt += 1) await Promise.resolve();
      await jest.advanceTimersByTimeAsync(0);
      expect(firstLock).toHaveBeenCalledTimes(1);
      await runtime.refreshPrivacyStatus();

      expect(armCalls).toBe(2);
      expect(openCalls).toBe(2);
      expect(secondLock).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'PRIVACY_STATUS_ONLY',
        privacyStatus: { requestState: 'READY', deletionRequestId: '00000000-0000-4000-8000-000000000128' },
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('single-flights a timed-out cold-start deletion open until its late handle is closed', async () => {
    jest.useFakeTimers();
    try {
      const slot = '10000000-0000-4000-8000-000000000121';
      const secrets = new Map([
        [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
        ['neryth.active-vault-slot.v1', JSON.stringify({
          version: 2, slot, slots: [slot], offlineDeny: null,
        })],
      ]);
      const nativeFence = logoutIntentFenceFixture();
      const fixture = dependencies({ secrets, logoutIntentFence: nativeFence });
      const deletionStore = new DeletionReceiptStore(
        fixture.dependencies.secretStore,
        () => Date.parse('2026-08-05T00:00:00.000Z'),
      );
      const intent = await deletionStore.beginIntent(
        { companyId: ids.companyId, principalId: ids.principalId },
        '00000000-0000-4000-8000-000000000120',
        slot,
      );
      const { receipt } = await deletionStore.accept(intent, {
        deletionRequestId: '00000000-0000-4000-8000-000000000121',
        status: 'PSEUDONYMIZATION_PENDING',
        requestedAt: '2026-08-05T00:00:00.000Z',
        pseudonymizationComplete: false,
        legalAuditReferencesPreserved: true,
        replayed: false,
        privacyStatusToken: 'privacy-cold-start-timeout',
        tokenType: 'Bearer',
        expiresInSeconds: 900,
        access: 'PRIVACY_STATUS_ONLY',
      });
      await deletionStore.armLocalClosure(
        receipt,
        '00000000-0000-4000-8000-000000000122',
      );
      await nativeFence.begin();

      const database = new RuntimeEvidenceDatabase();
      let resolveFirstOpen!: (vault: PrincipalVaultSession) => void;
      const firstOpen = new Promise<PrincipalVaultSession>((resolve) => { resolveFirstOpen = resolve; });
      const closeOrder: string[] = [];
      const firstVaultLock = jest.fn(async () => {
        closeOrder.push('first-lock');
        if (firstVaultLock.mock.calls.length === 1) throw new Error('PRIVATE_FIRST_LOCK_FAILURE');
      });
      const secondVaultLock = jest.fn(async () => { closeOrder.push('second-lock'); });
      const firstVault = {
        database,
        databaseName: 'neryth-cold-start-timeout-first.db',
        vaultId: slot,
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock: firstVaultLock,
      } as PrincipalVaultSession;
      const secondVault = {
        database,
        databaseName: 'neryth-cold-start-timeout-second.db',
        vaultId: slot,
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock: secondVaultLock,
      } as PrincipalVaultSession;
      let openCalls = 0;
      fixture.dependencies.openVault.mockImplementation(async () => {
        openCalls += 1;
        if (openCalls === 1) return firstOpen;
        closeOrder.push('second-open');
        return secondVault;
      });
      const runtime = new ProductionMobileRuntime({
        ...fixture.dependencies,
        logoutIntentFence: nativeFence,
        deletionReceiptStore: deletionStore,
        logoutQuiescenceTimeoutMs: 20,
      });

      await runtime.start();
      expect(runtime.getSnapshot().phase).toBe('LOGOUT_RECOVERY_REQUIRED');

      const firstRetry = runtime.retryLogoutRecovery();
      await jest.advanceTimersByTimeAsync(20);
      await firstRetry;
      expect(openCalls).toBe(1);
      expect(firstVaultLock).not.toHaveBeenCalled();

      const blockedRetry = runtime.retryLogoutRecovery();
      await jest.advanceTimersByTimeAsync(20);
      await blockedRetry;
      expect(openCalls).toBe(1);
      expect(firstVaultLock).not.toHaveBeenCalled();

      resolveFirstOpen(firstVault);
      for (let attempt = 0; attempt < 20; attempt += 1) {
        await Promise.resolve();
        const pendingVaultLock = (runtime as unknown as {
          pendingVaultLock: PrincipalVaultSession | null;
        }).pendingVaultLock;
        if (pendingVaultLock === firstVault && firstVaultLock.mock.calls.length === 1) break;
      }
      expect(firstVaultLock).toHaveBeenCalledTimes(1);
      expect((runtime as unknown as { pendingVaultLock: PrincipalVaultSession | null }).pendingVaultLock)
        .toBe(firstVault);

      await runtime.retryLogoutRecovery();

      expect(firstVaultLock).toHaveBeenCalledTimes(2);
      expect(secondVaultLock).toHaveBeenCalledTimes(1);
      expect(openCalls).toBe(2);
      expect(closeOrder).toEqual(['first-lock', 'first-lock', 'second-open', 'second-lock']);
      expect((runtime as unknown as { pendingVaultLock: PrincipalVaultSession | null }).pendingVaultLock)
        .toBeNull();
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'PRIVACY_STATUS_ONLY',
        privacyStatus: { requestState: 'READY', deletionRequestId: '00000000-0000-4000-8000-000000000121' },
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('retains a scope-mismatched cold-start vault for the bounded closure retry', async () => {
    const slot = '10000000-0000-4000-8000-000000000126';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const logoutIntentFence = logoutIntentFenceFixture();
    const fixture = dependencies({ secrets, logoutIntentFence });
    const deletionStore = new DeletionReceiptStore(
      fixture.dependencies.secretStore,
      () => Date.parse('2026-08-05T00:00:00.000Z'),
    );
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-4000-8000-000000000125',
      slot,
    );
    const { receipt } = await deletionStore.accept(intent, {
      deletionRequestId: '00000000-0000-4000-8000-000000000126',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-cold-start-scope',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });
    await deletionStore.armLocalClosure(
      receipt,
      '00000000-0000-4000-8000-000000000127',
    );
    await logoutIntentFence.begin();

    const database = new RuntimeEvidenceDatabase();
    const closeOrder: string[] = [];
    const firstVaultLock = jest.fn(async () => {
      closeOrder.push('first-lock');
      if (firstVaultLock.mock.calls.length === 1) throw new Error('PRIVATE_FIRST_LOCK_FAILURE');
    });
    const secondVaultLock = jest.fn(async () => { closeOrder.push('second-lock'); });
    const firstVault = {
      database,
      databaseName: 'neryth-cold-start-scope-first.db',
      vaultId: slot,
      scope: {
        companyId: '00000000-0000-0000-0000-000000000199',
        principalId: ids.principalId,
      },
      lock: firstVaultLock,
    } as PrincipalVaultSession;
    const secondVault = {
      database,
      databaseName: 'neryth-cold-start-scope-second.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: secondVaultLock,
    } as PrincipalVaultSession;
    let openCalls = 0;
    fixture.dependencies.openVault.mockImplementation(async () => {
      openCalls += 1;
      if (openCalls === 1) return firstVault;
      closeOrder.push('second-open');
      return secondVault;
    });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      logoutIntentFence,
      deletionReceiptStore: deletionStore,
      logoutQuiescenceTimeoutMs: 20,
    });

    await runtime.start();
    expect(runtime.getSnapshot().phase).toBe('LOGOUT_RECOVERY_REQUIRED');

    await runtime.retryLogoutRecovery();
    expect(openCalls).toBe(1);
    expect(firstVaultLock).toHaveBeenCalledTimes(1);
    expect((runtime as unknown as { pendingVaultLock: PrincipalVaultSession | null }).pendingVaultLock)
      .toBe(firstVault);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNING_OUT',
      errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
    });

    await runtime.refreshPrivacyStatus();

    expect(firstVaultLock).toHaveBeenCalledTimes(2);
    expect(secondVaultLock).toHaveBeenCalledTimes(1);
    expect(openCalls).toBe(2);
    expect(closeOrder).toEqual(['first-lock', 'first-lock', 'second-open', 'second-lock']);
    expect((runtime as unknown as { pendingVaultLock: PrincipalVaultSession | null }).pendingVaultLock)
      .toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: { requestState: 'READY', deletionRequestId: '00000000-0000-4000-8000-000000000126' },
    });
  });

  it('normalizes a cold-start deletion open rejection into a visible retry', async () => {
    const slot = '10000000-0000-4000-8000-000000000136';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const logoutIntentFence = logoutIntentFenceFixture();
    const fixture = dependencies({ secrets, logoutIntentFence });
    const deletionStore = new DeletionReceiptStore(
      fixture.dependencies.secretStore,
      () => Date.parse('2026-08-05T00:00:00.000Z'),
    );
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-4000-8000-000000000135',
      slot,
    );
    const { receipt } = await deletionStore.accept(intent, {
      deletionRequestId: '00000000-0000-4000-8000-000000000136',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-cold-start-open-rejection',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });
    await deletionStore.armLocalClosure(
      receipt,
      '00000000-0000-4000-8000-000000000137',
    );
    await logoutIntentFence.begin();

    const database = new RuntimeEvidenceDatabase();
    const lock = jest.fn(async () => undefined);
    const recoveredVault = {
      database,
      databaseName: 'neryth-cold-start-open-rejection.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock,
    } as PrincipalVaultSession;
    let openCalls = 0;
    fixture.dependencies.openVault.mockImplementation(async () => {
      openCalls += 1;
      if (openCalls === 1) throw new Error('PRIVATE_COLD_START_OPEN_FAILURE');
      return recoveredVault;
    });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      logoutIntentFence,
      deletionReceiptStore: deletionStore,
    });

    await runtime.start();
    expect(runtime.getSnapshot().phase).toBe('LOGOUT_RECOVERY_REQUIRED');

    await runtime.retryLogoutRecovery();
    expect(openCalls).toBe(1);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNING_OUT',
      logout: { state: 'LOCAL_RECOVERY_REQUIRED' },
      errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
    });
    expect(runtime.getSnapshot().logout?.state).not.toBe('IN_PROGRESS');

    await runtime.retryLogoutRecovery();

    expect(openCalls).toBe(2);
    expect(lock).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: { requestState: 'READY', deletionRequestId: '00000000-0000-4000-8000-000000000136' },
    });
  });

  it('keeps a scope-mismatched deletion vault retry-owned when its first lock fails', async () => {
    const slot = '10000000-0000-4000-8000-000000000131';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const fixture = dependencies({ secrets });
    const deletionStore = new DeletionReceiptStore(
      fixture.dependencies.secretStore,
      () => Date.parse('2026-08-05T00:00:00.000Z'),
    );
    const intent = await deletionStore.beginIntent(
      { companyId: ids.companyId, principalId: ids.principalId },
      '00000000-0000-0000-0000-000000000130',
      slot,
    );
    const { receipt } = await deletionStore.accept(intent, {
      deletionRequestId: '00000000-0000-0000-0000-000000000131',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-scope-mismatch',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });
    await deletionStore.armLocalClosure(
      receipt,
      '00000000-0000-0000-0000-000000000132',
    );

    const database = new RuntimeEvidenceDatabase();
    const closeOrder: string[] = [];
    const firstVaultLock = jest.fn(async () => {
      closeOrder.push('first-lock');
      if (firstVaultLock.mock.calls.length === 1) throw new Error('PRIVATE_FIRST_LOCK_FAILURE');
    });
    const secondVaultLock = jest.fn(async () => { closeOrder.push('second-lock'); });
    const firstVault = {
      database,
      databaseName: 'neryth-scope-mismatch-first.db',
      vaultId: slot,
      scope: {
        companyId: '00000000-0000-0000-0000-000000000199',
        principalId: ids.principalId,
      },
      lock: firstVaultLock,
    } as PrincipalVaultSession;
    const secondVault = {
      database,
      databaseName: 'neryth-scope-mismatch-second.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: secondVaultLock,
    } as PrincipalVaultSession;
    let openCalls = 0;
    fixture.dependencies.openVault.mockImplementation(async () => {
      openCalls += 1;
      if (openCalls === 1) return firstVault;
      closeOrder.push('second-open');
      return secondVault;
    });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      deletionReceiptStore: deletionStore,
    });

    await runtime.start();

    expect(openCalls).toBe(1);
    expect(firstVaultLock).toHaveBeenCalledTimes(1);
    expect((runtime as unknown as { pendingVaultLock: PrincipalVaultSession | null }).pendingVaultLock)
      .toBe(firstVault);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: { requestState: 'STATUS_RECOVERY_REQUIRED', stale: true },
      errorCode: 'MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE',
    });
    expect(runtime.getSnapshot().privacyStatus?.requestState).not.toBe('READY');

    await runtime.refreshPrivacyStatus();

    expect(firstVaultLock).toHaveBeenCalledTimes(2);
    expect(secondVaultLock).toHaveBeenCalledTimes(1);
    expect(openCalls).toBe(2);
    expect(closeOrder).toEqual(['first-lock', 'first-lock', 'second-open', 'second-lock']);
    expect((runtime as unknown as { pendingVaultLock: PrincipalVaultSession | null }).pendingVaultLock)
      .toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: { requestState: 'READY', deletionRequestId: '00000000-0000-0000-0000-000000000131' },
    });
  });

  it('retains a late accepted receipt without publishing over a newer runtime generation', async () => {
    const secrets = new Map([[ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old']]);
    const fixture = dependencies({ secrets });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    const armed = armScopedLogoutRuntime(runtime);
    let releaseCreate!: (value: unknown) => void;
    const createDeletionRequest = jest.fn(() => new Promise((resolve) => { releaseCreate = resolve; }));
    Object.assign(runtime as unknown as Record<string, unknown>, {
      api: { createDeletionRequest, logout: jest.fn() },
    });
    const flight = runtime.requestAccountDeletion('password');
    while (createDeletionRequest.mock.calls.length === 0) await Promise.resolve();
    const generation = (runtime as unknown as { runtimeGeneration: number }).runtimeGeneration;
    Object.assign(runtime as unknown as Record<string, unknown>, {
      runtimeGeneration: generation + 1,
      snapshot: { ...runtime.getSnapshot(), phase: 'SIGNING_OUT', writeAuthority: 'FROZEN' },
    });

    releaseCreate({
      deletionRequestId: '00000000-0000-4000-8000-000000000093',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-05T00:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-after-race',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    });

    await expect(flight).rejects.toThrow('MOBILE_LOGOUT_LOCAL_CLOSURE_INCOMPLETE');
    expect(armed.lock).toHaveBeenCalledTimes(1);
    expect((runtime as unknown as { vault: PrincipalVaultSession | null }).vault).toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'PRIVACY_STATUS_ONLY',
      writeAuthority: 'FROZEN',
      privacyStatus: { requestState: 'STATUS_RECOVERY_REQUIRED', stale: true },
    });
    const durable = new DeletionReceiptStore(fixture.dependencies.secretStore, fixture.dependencies.wallNow);
    await expect(durable.load()).resolves.toMatchObject({
      state: 'READY', authority: { kind: 'RECEIPT', deletionRequest: {
        deletionRequestId: '00000000-0000-4000-8000-000000000093',
      } },
    });
  });

  it.each([
    ['role downgrade', 'READY', 'VIEWER', true, 'WORK_EXECUTION_ROLE_FORBIDDEN'],
    ['stale phase', 'STALE_AUTHORIZATION', 'TECHNICIAN', true, 'WORK_EXECUTION_AUTHORIZATION_STALE'],
    ['missing authorization context', 'READY', 'TECHNICIAN', false, 'WORK_EXECUTION_AUTHORIZATION_STALE'],
  ] as const)('rejects a stale mounted draft after %s without touching its durable row', async (
    _scenario,
    phase,
    role,
    hasAuthorization,
    expectedError,
  ) => {
    const database = new RuntimeEvidenceDatabase();
    const draft = { ...pendingEvidenceDraft(), status: 'LOCAL_DRAFT' as const };
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime, { phase, principal: { ...me.principal, role }, draft }),
      vault: {
        database,
        databaseName: 'neryth-test.db',
        vaultId: '10000000-0000-4000-8000-000000000001',
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock: jest.fn(),
      },
      bootstrap: {
        ...bootstrap,
        principal: { ...bootstrap.principal, role },
      },
      authorization: hasAuthorization ? {
        principal: { ...bootstrap.principal, role },
        lease: bootstrap.leases[0]!.lease,
        leaseToken: 'signed-lease',
        deviceId: ids.deviceId,
        clock: { permits: () => true, trustedNowMs: () => Date.parse('2026-08-06T00:00:00.000Z') },
        killSwitches: bootstrap.killSwitches,
      } : null,
    });

    await expect(runtime.persistDraft(draft, draft)).rejects.toThrow(expectedError);
    expect(database.runs.some(({ sql }) => sql.includes('work_item'))).toBe(false);
  });

  it.each(['REJECTED', 'QUARANTINED'] as const)(
    'rehydrates a durable evidence retry after process loss and publishes terminal %s only after its timer fires',
    async (terminalState) => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-08-05T00:00:00.000Z'));
      try {
        const database = new RuntimeEvidenceDatabase();
        const draft = pendingEvidenceDraft();
        await persistWorkDraft(database, draft);
        const readProtected = jest.mocked(evidenceRuntime.readProtectedEvidence);
        const upload = jest.mocked(evidenceRuntime.uploadSanitizedEvidence);
        readProtected.mockResolvedValue(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
        upload
          .mockImplementationOnce(async (input) => {
            await evidenceRuntime.scheduleEvidenceUploadRetry({
              database: input.database,
              evidence: input.evidence,
              errorCode: 'ATTACHMENT_SCAN_PENDING',
            });
            return {
              attachmentId: '00000000-0000-4000-8000-000000000024',
              state: 'PENDING_SCAN',
              scannerStatus: 'PENDING',
              available: false,
            };
          })
          .mockResolvedValueOnce({
            attachmentId: '00000000-0000-4000-8000-000000000024',
            state: terminalState,
            scannerStatus: terminalState === 'REJECTED' ? 'MALICIOUS' : 'UNAVAILABLE',
            available: false,
          });

        const first = new ProductionMobileRuntime({
          ...dependencies({}).dependencies,
          createAttachmentTransport: () => ({}) as never,
          wallNow: Date.now,
        });
        const firstVault = armEvidenceRuntime(first, database, draft);
        await (first as unknown as { resumePendingEvidence(): Promise<void> }).resumePendingEvidence();
        expect(upload).toHaveBeenCalledTimes(1);
        expect(database.evidenceRetryAt).toBe('2026-08-05T00:00:30.000Z');
        expect(first.getSnapshot().draft?.status).toBe('PENDING_EVIDENCE');
        await first.lockVault(firstVault);

        const cached = await loadCachedAssignedWork({
          database,
          companyId: ids.companyId,
          principalId: ids.principalId,
          authzVersion: ids.authzVersion,
          facilityId: ids.facilityId,
        });
        const restored = await restoreWorkDraft({
          database,
          companyId: ids.companyId,
          principalId: ids.principalId,
          authzVersion: ids.authzVersion,
          facilityId: ids.facilityId,
          localId: cached[0]!.localId,
        });
        expect(restored?.status).toBe('PENDING_EVIDENCE');

        const relaunched = new ProductionMobileRuntime({
          ...dependencies({}).dependencies,
          createAttachmentTransport: () => ({}) as never,
          wallNow: Date.now,
        });
        armEvidenceRuntime(relaunched, database, restored!);
        await (relaunched as unknown as { resumePendingEvidence(): Promise<void> }).resumePendingEvidence();
        expect(upload).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(29_999);
        expect(upload).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(1);
        expect(upload).toHaveBeenCalledTimes(2);
        expect(relaunched.getSnapshot()).toMatchObject({
          draft: { status: terminalState },
          errorCode: `ATTACHMENT_${terminalState}`,
        });
        expect(database.workSyncState).toBe(terminalState);
        expect(database.workQuarantineReason).toBe(terminalState === 'QUARANTINED' ? 'WORK_TERMINAL' : null);
      } finally {
        jest.useRealTimers();
        jest.resetAllMocks();
      }
    },
  );

  it('uploads every typed evidence item before publishing a terminal item result', async () => {
    const database = new RuntimeEvidenceDatabase();
    const legacy = pendingEvidenceDraft();
    const photo = legacy.evidence!;
    const fileLocalId = '00000000-0000-4000-8000-000000000028';
    const file = {
      ...photo,
      localId: fileLocalId,
      clientEvidenceId: fileLocalId,
      idempotencyKey: fileLocalId,
      opaqueFileName: `${fileLocalId}.bin`,
      kind: 'FILE' as const,
      mimeType: 'application/pdf' as const,
      displayName: 'manual.pdf',
      protectionVersion: 2 as const,
      metadataProtection: 'PDF_EXACT_BYTES_NO_METADATA_CLEAN_CLAIM' as const,
    };
    const draft: WorkExecutionDraft = { ...legacy, evidence: null, evidenceItems: [photo, file] };
    await persistWorkDraft(database, draft);
    const runtime = new ProductionMobileRuntime({
      ...dependencies({}).dependencies,
      createAttachmentTransport: () => ({}) as never,
    });
    armEvidenceRuntime(runtime, database, draft);
    jest.mocked(evidenceRuntime.readProtectedEvidence).mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
    jest.mocked(evidenceRuntime.uploadSanitizedEvidence)
      .mockResolvedValueOnce(evidenceRuntime.parseAttachmentCompletionReceipt({
        attachmentId: '00000000-0000-4000-8000-000000000029',
        state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true,
      }) as never)
      .mockResolvedValueOnce({
        attachmentId: '00000000-0000-4000-8000-000000000030',
        state: 'REJECTED', scannerStatus: 'MALICIOUS', available: false,
      });

    await (runtime as unknown as { resumePendingEvidence(): Promise<void> }).resumePendingEvidence();

    expect(evidenceRuntime.readProtectedEvidence).toHaveBeenCalledTimes(2);
    expect(jest.mocked(evidenceRuntime.uploadSanitizedEvidence).mock.calls.map(([input]) => input.evidence.localId))
      .toEqual([photo.localId, file.localId]);
    expect(runtime.getSnapshot()).toMatchObject({ draft: { status: 'REJECTED' }, errorCode: 'ATTACHMENT_REJECTED' });
    jest.resetAllMocks();
  });

  it('resumes every scoped durable evidence draft without publishing a sibling terminal error over the selection', async () => {
    const database = new RuntimeEvidenceDatabase();
    const selected = pendingEvidenceDraft();
    const siblingLocalId = '00000000-0000-4000-8000-000000000025';
    const siblingEvidenceId = '00000000-0000-4000-8000-000000000026';
    const sibling: WorkExecutionDraft = {
      ...selected,
      localId: siblingLocalId,
      workOrderId: siblingLocalId,
      title: 'Sibling durable evidence work',
      evidence: {
        ...selected.evidence!,
        workOrderId: siblingLocalId,
        localId: siblingEvidenceId,
        clientEvidenceId: siblingEvidenceId,
        idempotencyKey: siblingEvidenceId,
        opaqueFileName: `${siblingEvidenceId}.bin`,
      },
    };
    await persistWorkDraft(database, selected);
    await persistWorkDraft(database, sibling);
    const runtime = new ProductionMobileRuntime({
      ...dependencies({}).dependencies,
      createAttachmentTransport: () => ({}) as never,
    });
    armEvidenceRuntime(runtime, database, selected);
    Object.assign(runtime as unknown as { snapshot: Record<string, unknown> }, {
      snapshot: { ...runtime.getSnapshot(), workItems: [selected, sibling] },
    });
    jest.mocked(evidenceRuntime.readProtectedEvidence)
      .mockResolvedValue(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
    let markSiblingStarted!: () => void;
    let releaseSibling!: () => void;
    const siblingStarted = new Promise<void>((resolve) => { markSiblingStarted = resolve; });
    const siblingReleased = new Promise<void>((resolve) => { releaseSibling = resolve; });
    jest.mocked(evidenceRuntime.uploadSanitizedEvidence).mockImplementation(async (input) => {
      if (input.evidence.localId === sibling.evidence!.localId) {
        markSiblingStarted();
        await siblingReleased;
        return {
          attachmentId: '00000000-0000-4000-8000-000000000027',
          state: 'QUARANTINED',
          scannerStatus: 'UNAVAILABLE',
          available: false,
        };
      }
      return {
        attachmentId: '00000000-0000-4000-8000-000000000027',
        state: 'REJECTED',
        scannerStatus: 'MALICIOUS',
        available: false,
      };
    });

    try {
      const first = (runtime as unknown as { resumePendingEvidence(): Promise<void> }).resumePendingEvidence();
      await siblingStarted;
      for (let attempt = 0; attempt < 20 && runtime.getSnapshot().errorCode === null; attempt += 1) {
        await Promise.resolve();
      }
      expect(runtime.getSnapshot().errorCode).toBe('ATTACHMENT_REJECTED');
      const concurrent = (runtime as unknown as { resumePendingEvidence(): Promise<void> }).resumePendingEvidence();
      releaseSibling();
      await Promise.all([first, concurrent]);

      expect(evidenceRuntime.uploadSanitizedEvidence).toHaveBeenCalledTimes(2);
      expect(runtime.getSnapshot()).toMatchObject({
        selectedWorkLocalId: selected.localId,
        draft: { localId: selected.localId, status: 'REJECTED' },
        errorCode: 'ATTACHMENT_REJECTED',
      });
      await expect(restoreWorkDraft({
        database, companyId: ids.companyId, principalId: ids.principalId,
        authzVersion: ids.authzVersion, facilityId: ids.facilityId, localId: sibling.localId,
      })).resolves.toMatchObject({ localId: sibling.localId, status: 'QUARANTINED' });
    } finally {
      jest.resetAllMocks();
    }
  });

  it('quarantines a corrupt sibling evidence draft without revoking the selected work runtime', async () => {
    const database = new RuntimeEvidenceDatabase();
    const selected = pendingEvidenceDraft();
    const siblingLocalId = '00000000-0000-4000-8000-000000000035';
    const siblingEvidenceId = '00000000-0000-4000-8000-000000000036';
    const sibling: WorkExecutionDraft = {
      ...selected,
      localId: siblingLocalId,
      workOrderId: siblingLocalId,
      title: 'Corrupt sibling evidence work',
      evidence: {
        ...selected.evidence!,
        workOrderId: siblingLocalId,
        localId: siblingEvidenceId,
        clientEvidenceId: siblingEvidenceId,
        idempotencyKey: siblingEvidenceId,
        opaqueFileName: `${siblingEvidenceId}.bin`,
      },
    };
    await persistWorkDraft(database, selected);
    await persistWorkDraft(database, sibling);
    const runtime = new ProductionMobileRuntime({
      ...dependencies({}).dependencies,
      createAttachmentTransport: () => ({}) as never,
    });
    armEvidenceRuntime(runtime, database, selected);
    Object.assign(runtime as unknown as { snapshot: Record<string, unknown> }, {
      snapshot: { ...runtime.getSnapshot(), workItems: [selected, sibling] },
    });
    jest.mocked(evidenceRuntime.readProtectedEvidence)
      .mockResolvedValue(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
    jest.mocked(evidenceRuntime.uploadSanitizedEvidence).mockImplementation(async (input) => {
      if (input.evidence.localId === siblingEvidenceId) {
        throw new Error('ATTACHMENT_MULTIPART_MANIFEST_INVALID');
      }
      return {
        attachmentId: '00000000-0000-4000-8000-000000000037',
        state: 'REJECTED',
        scannerStatus: 'MALICIOUS',
        available: false,
      };
    });

    try {
      await (runtime as unknown as { resumePendingEvidence(): Promise<void> }).resumePendingEvidence();

      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'READY',
        selectedWorkLocalId: selected.localId,
        draft: { localId: selected.localId, status: 'REJECTED' },
        errorCode: 'ATTACHMENT_REJECTED',
      });
      await expect(restoreWorkDraft({
        database, companyId: ids.companyId, principalId: ids.principalId,
        authzVersion: ids.authzVersion, facilityId: ids.facilityId, localId: sibling.localId,
      })).resolves.toMatchObject({ localId: sibling.localId, status: 'QUARANTINED' });
    } finally {
      jest.resetAllMocks();
    }
  });

  it('refreshes every scoped durable receipt once per local flight and publishes only the selection', async () => {
    const database = new RuntimeEvidenceDatabase();
    const selectedBatchId = '00000000-0000-4000-8000-000000000030';
    const siblingBatchId = '00000000-0000-4000-8000-000000000031';
    const selected: WorkExecutionDraft = {
      ...pendingEvidenceDraft(),
      status: 'QUEUED',
      batchId: selectedBatchId,
      submissionOperationIds: ['00000000-0000-4000-8000-000000000032'],
      submissionBatchIds: [selectedBatchId],
      submissionStage: 1,
    };
    const siblingLocalId = '00000000-0000-4000-8000-000000000033';
    const sibling: WorkExecutionDraft = {
      ...selected,
      localId: siblingLocalId,
      workOrderId: siblingLocalId,
      title: 'Sibling durable receipt work',
      batchId: siblingBatchId,
      submissionOperationIds: ['00000000-0000-4000-8000-000000000034'],
      submissionBatchIds: [siblingBatchId],
      evidence: selected.evidence ? { ...selected.evidence, workOrderId: siblingLocalId } : null,
    };
    await persistWorkDraft(database, selected);
    await persistWorkDraft(database, sibling);
    database.syncReceipts.set(selectedBatchId, { state: 'ACCEPTED', change_state: null });
    database.syncReceipts.set(siblingBatchId, { state: 'RETRYABLE', change_state: null });
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    armEvidenceRuntime(runtime, database, selected);
    Object.assign(runtime as unknown as { snapshot: Record<string, unknown> }, {
      snapshot: { ...runtime.getSnapshot(), workItems: [selected, sibling] },
    });
    const gate = database.deferReceiptReads();

    const first = (runtime as unknown as { refreshDraftReceipt(): Promise<void> }).refreshDraftReceipt();
    await gate.started;
    for (let attempt = 0; attempt < 20 && database.syncReceiptReads.length < 2; attempt += 1) {
      await Promise.resolve();
    }
    expect(database.syncReceiptReads).toHaveLength(2);
    const concurrent = (runtime as unknown as { refreshDraftReceipt(): Promise<void> }).refreshDraftReceipt();
    await Promise.resolve();
    expect(database.syncReceiptReads).toHaveLength(2);
    gate.release();
    await Promise.all([first, concurrent]);

    expect(database.syncReceiptReads.sort()).toEqual([selectedBatchId, siblingBatchId].sort());
    expect(runtime.getSnapshot()).toMatchObject({
      selectedWorkLocalId: selected.localId,
      draft: { localId: selected.localId, status: 'ACCEPTED' },
    });
    await expect(restoreWorkDraft({
      database, companyId: ids.companyId, principalId: ids.principalId,
      authzVersion: ids.authzVersion, facilityId: ids.facilityId, localId: sibling.localId,
    })).resolves.toMatchObject({ localId: sibling.localId, status: 'RETRYABLE' });
  });

  it('reloads the terminal receipt after the real final seal creates its binding', async () => {
    const { database, runtime, draft, penultimateBatchId, operationIds, kick } =
      await armFinalSealReceiptRuntime();

    expect(runtime.getSnapshot()).toMatchObject({
      cachedWork: { localId: draft.localId, status: 'ACCEPTED' },
      selectedWorkLocalId: draft.localId,
      workItems: [expect.objectContaining({ localId: draft.localId })],
      terminalWorkReceipt: null,
    });
    expect(database.terminalReceiptFixture).toBeNull();

    await (runtime as unknown as { refreshDraftReceipt(): Promise<void> }).refreshDraftReceipt();

    const finalBatchId = database.terminalReceiptFixture?.batch_id as string | undefined;
    expect(finalBatchId).toEqual(expect.any(String));
    expect(finalBatchId).not.toBe(penultimateBatchId);
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO terminal_work_receipt('))).toBe(true);
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO sync_batch('))).toBe(true);
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO sync_batch_runtime('))).toBe(true);
    expect(database.journalRows.get(finalBatchId!)).toHaveLength(3);
    expect(database.journalRows.get(finalBatchId!)!.map((row) => row.status))
      .toEqual(['APPLIED', 'APPLIED', 'APPLIED']);
    expect(database.syncReceiptReads).toContain(finalBatchId);
    expect(database.submissionStages.get(1)).toMatchObject({ state: 'APPLIED', batch_id: penultimateBatchId });
    expect(database.submissionStages.get(2)).toMatchObject({ state: 'APPLIED', batch_id: finalBatchId });
    expect(database.runs.some(({ sql, params }) => sql.includes('INSERT INTO operation_envelope(')
      && params[0] === operationIds[4])).toBe(true);
    expect(kick).toHaveBeenCalledWith(finalBatchId);
    expect(runtime.getSnapshot()).toMatchObject({
      draft: { localId: draft.localId, status: 'APPLIED' },
      terminalWorkReceipt: {
        companyId: draft.companyId,
        principalId: draft.principalId,
        authzVersion: draft.authzVersion,
        authorizationRevision: bootstrap.authorizationRevision,
        facilityId: draft.facilityId,
        localId: draft.localId,
        workOrderId: draft.workOrderId,
        batchId: finalBatchId,
      },
    });
  });

  it.each([
    ['read failure', (database: RuntimeEvidenceDatabase) => {
      database.failTerminalReceiptRead(2, new Error('SIMULATED_SECOND_TERMINAL_RECEIPT_READ_FAILURE'));
    }, 'MOBILE_TERMINAL_WORK_RECEIPT_READ_FAILED'] as const,
    ['corrupt binding', (database: RuntimeEvidenceDatabase) => {
      database.corruptTerminalReceiptRead(2);
    }, 'MOBILE_TERMINAL_WORK_RECEIPT_BINDING_MISSING'] as const,
  ])('fails closed when the final-seal second receipt read has %s', async (_label, inject, expectedError) => {
    const { database, runtime } = await armFinalSealReceiptRuntime();
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = runtime.subscribe(() => observed.push(runtime.getSnapshot()));
    try {
      inject(database);
      const refresh = (runtime as unknown as { refreshDraftReceipt(): Promise<void> }).refreshDraftReceipt();
      await expect(refresh).rejects.toThrow(expectedError);
      expect(database.terminalReceiptReadsCount).toBe(2);
      expect(database.syncCheckpoint).toBeNull();
      expect(runtime.getSnapshot().terminalWorkReceipt).toBeNull();
      expect(runtime.getSnapshot().onlineSyncState).not.toBe('COMPLETE');
      expect(observed.some((snapshot) => snapshot.onlineSyncState === 'COMPLETE')).toBe(false);
    } finally {
      unsubscribe();
    }
  });

  it('does not publish the final receipt when its second read is fenced by lifecycle change', async () => {
    const { database, runtime } = await armFinalSealReceiptRuntime();
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = runtime.subscribe(() => observed.push(runtime.getSnapshot()));
    const secondRead = database.deferTerminalReceiptRead(2);
    const refresh = (runtime as unknown as { refreshDraftReceipt(): Promise<void> }).refreshDraftReceipt();
    try {
      await secondRead.started;
      runtime.setForeground(false);
      secondRead.release();
      await expect(refresh).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
      expect(database.terminalReceiptReadsCount).toBe(2);
      expect(database.syncCheckpoint).toBeNull();
      expect(runtime.getSnapshot().terminalWorkReceipt).toBeNull();
      expect(observed.every((snapshot) => snapshot.terminalWorkReceipt === null)).toBe(true);
      expect(observed.some((snapshot) => snapshot.onlineSyncState === 'COMPLETE')).toBe(false);
    } finally {
      secondRead.release();
      unsubscribe();
    }
  });

  it('keeps an accepted durable batch moving to applied while foreground and never double-submits', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-08-05T00:00:00.000Z'));
    try {
      const runtime = new ProductionMobileRuntime({ ...dependencies({}).dependencies, wallNow: Date.now });
      const vault = {
        database: new RuntimeEvidenceDatabase(), databaseName: 'neryth-test.db', vaultId: 'vault',
        scope: { companyId: ids.companyId, principalId: ids.principalId }, lock: jest.fn(),
      };
      const drainReady = jest.fn().mockResolvedValue([]);
      const nextProgressAt = jest.fn()
        .mockResolvedValueOnce(Date.parse('2026-08-05T00:00:02.250Z'))
        .mockResolvedValueOnce(null);
      const refreshDraftReceipt = jest.spyOn(runtime as never, 'refreshDraftReceipt' as never).mockResolvedValue(undefined as never);
      Object.assign(runtime as unknown as Record<string, unknown>, {
        snapshot: readySnapshot(runtime),
        vault,
        syncEngine: { drainReady, nextProgressAt },
      });

      const scheduler = runtime as unknown as { scheduleSyncProgress(): void };
      scheduler.scheduleSyncProgress();
      scheduler.scheduleSyncProgress();
      await jest.advanceTimersByTimeAsync(250);
      expect(drainReady).toHaveBeenCalledTimes(1);
      expect(refreshDraftReceipt).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1_999);
      expect(drainReady).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(drainReady).toHaveBeenCalledTimes(2);
      expect(refreshDraftReceipt).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not let periodic progress drain while a registered online flight owns reconciliation', async () => {
    jest.useFakeTimers();
    try {
      const runtime = new ProductionMobileRuntime({ ...dependencies({}).dependencies, wallNow: Date.now });
      const vault = {
        database: new RuntimeEvidenceDatabase(), databaseName: 'neryth-test.db', vaultId: 'vault',
        scope: { companyId: ids.companyId, principalId: ids.principalId }, lock: jest.fn(),
      };
      const drainReady = jest.fn().mockResolvedValue([]);
      const nextProgressAt = jest.fn().mockResolvedValue(null);
      const refreshDraftReceipt = jest.spyOn(runtime as never, 'refreshDraftReceipt' as never)
        .mockResolvedValue(undefined as never);
      let releaseOnlineFlight!: () => void;
      const onlineFlight = new Promise<void>((resolve) => { releaseOnlineFlight = resolve; });
      Object.assign(runtime as unknown as Record<string, unknown>, {
        snapshot: readySnapshot(runtime),
        vault,
        syncEngine: { drainReady, nextProgressAt },
        onlineFlight,
      });

      (runtime as unknown as { scheduleSyncProgress(): void }).scheduleSyncProgress();
      await jest.advanceTimersByTimeAsync(250);

      expect(drainReady).not.toHaveBeenCalled();
      expect(refreshDraftReceipt).not.toHaveBeenCalled();

      releaseOnlineFlight();
      (runtime as unknown as Record<string, unknown>).onlineFlight = null;
    } finally {
      jest.useRealTimers();
    }
  });

  it('waits for an already-running periodic progress flight before registering online reconciliation', async () => {
    const armed = await armOnlinePipelineRuntime();
    let releaseProgress!: () => void;
    const progressFlight = new Promise<number | null>((resolve) => {
      releaseProgress = () => {
        (armed.runtime as unknown as Record<string, unknown>).syncProgressFlight = null;
        resolve(null);
      };
    });
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      syncProgressFlight: progressFlight,
    });

    const online = armed.runtime.resumeOnline();
    try {
      await Promise.resolve();
      expect(armed.authoritativeMe).not.toHaveBeenCalled();
      expect((armed.runtime as unknown as { onlineFlight: Promise<void> | null }).onlineFlight).toBeNull();

      releaseProgress();
      await expect(online).resolves.toBeUndefined();
      expect(armed.authoritativeMe).toHaveBeenCalledTimes(1);
    } finally {
      releaseProgress();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('keeps the selected accepted draft through pull, hydrate, drain, and receipt without scheduler interleave', async () => {
    jest.useFakeTimers();
    const batchId = '00000000-0000-4000-8000-000000000024';
    const operationIds = [
      '00000000-0000-4000-8000-000000000025',
      '00000000-0000-4000-8000-000000000026',
      '00000000-0000-4000-8000-000000000027',
    ];
    const draft: WorkExecutionDraft = {
      ...pendingEvidenceDraft(),
      evidence: null,
      evidenceItems: [],
      status: 'ACCEPTED',
      batchId,
      submissionOperationIds: operationIds,
      submissionBatchIds: [batchId],
      submissionStage: 2,
    };
    const database = new RuntimeEvidenceDatabase();
    database.workPayload = JSON.stringify(draft);
    database.workSyncState = 'ACCEPTED';
    database.workSelection = {
      company_id: draft.companyId,
      principal_id: draft.principalId,
      authz_version: draft.authzVersion,
      facility_id: draft.facilityId,
      selected_work_local_id: draft.localId,
      revision: 1,
      updated_at: draft.updatedAt,
    };
    database.syncReceipt = { state: 'TERMINAL', change_state: 'CONVERGED' };

    let markPullStarted!: () => void;
    let releasePull!: () => void;
    const pullStarted = new Promise<void>((resolve) => { markPullStarted = resolve; });
    const pullRelease = new Promise<void>((resolve) => { releasePull = resolve; });
    let drainReady: jest.Mock | undefined;
    const myWork = jest.fn(async (facilityId: string, cursor: string | null) => {
      if (facilityId === ids.facilityId) {
        markPullStarted();
        drainReady = jest.fn().mockResolvedValue([]);
        Object.assign(armedRuntime as unknown as Record<string, unknown>, {
          syncEngine: {
            drainReady,
            nextProgressAt: jest.fn().mockResolvedValue(null),
          },
        });
        await pullRelease;
      }
      return { protocolVersion: 2, schemaVersion: 1, cursor, nextCursor: null, changes: [] };
    });
    let armedRuntime!: ProductionMobileRuntime;
    let online: Promise<void> | undefined;

    try {
      const armed = await armOnlinePipelineRuntime({ database, myWork });
      armedRuntime = armed.runtime;
      Object.assign(armedRuntime as unknown as Record<string, unknown>, {
        snapshot: readySnapshot(armedRuntime, { draft }),
      });
      online = armedRuntime.resumeOnline();
      await pullStarted;

      await jest.advanceTimersByTimeAsync(250);
      expect(drainReady).toBeDefined();
      expect(drainReady).not.toHaveBeenCalled();

      releasePull();
      await expect(online).resolves.toBeUndefined();
      expect(drainReady).toHaveBeenCalledTimes(1);
      expect((armedRuntime as unknown as { syncProgressTimer: ReturnType<typeof setTimeout> | null })
        .syncProgressTimer).not.toBeNull();
      expect(armedRuntime.getSnapshot()).toMatchObject({
        selectedWorkLocalId: draft.localId,
        workItems: [{ localId: draft.localId }],
        draft: { localId: draft.localId, status: 'APPLIED' },
      });
    } finally {
      releasePull();
      if (armedRuntime) await stopOnlineTestRuntime(armedRuntime, online);
      jest.useRealTimers();
    }
  });

  it('fences a facility-created sync engine after deferred SQLite work crosses background', async () => {
    const batchId = '00000000-0000-4000-8000-000000000036';
    const operationId = '00000000-0000-4000-8000-000000000037';
    const clientTimestamp = '2026-08-05T00:00:00.000Z';
    const operation = {
      protocolVersion: MOBILE_CURRENT_PROTOCOL_VERSION,
      schemaVersion: 1,
      opId: operationId,
      batchId,
      deviceId: ids.deviceId,
      principalId: ids.principalId,
      companyId: ids.companyId,
      facilityId: ids.facilityId,
      authzVersion: ids.authzVersion,
      operationType: 'WORK_ORDER_START',
      entityType: 'WORK_ORDER',
      entityId: '00000000-0000-4000-8000-000000000038',
      baseVersion: '1',
      clientTimestamp,
      payloadHash: 'a'.repeat(64),
      dependencyIds: [],
      idempotencyKey: operationId,
      deviceSignature: 'A'.repeat(64),
      payload: {},
      state: 'QUEUED' as const,
    };
    const batch = {
      protocolVersion: MOBILE_CURRENT_PROTOCOL_VERSION,
      schemaVersion: 1,
      batchId,
      deviceId: ids.deviceId,
      principalId: ids.principalId,
      companyId: ids.companyId,
      facilityId: ids.facilityId,
      authzVersion: ids.authzVersion,
      offlineLeaseToken: 'signed-lease',
      clientTimestamp,
      operations: [operation],
    };
    const wireBatchJson = JSON.stringify(batch);
    const durableRow = {
      wire_batch_json: wireBatchJson,
      wire_sha256: computeUtf8Sha256(wireBatchJson),
      operation_order_json: JSON.stringify([operationId]),
      client_timestamp: clientTimestamp,
      state: 'ACCEPTED' as const,
      attempt_count: 0,
      retry_at: null,
      change_state: null,
      change_attempt_count: 0,
      change_retry_at: null,
    };
    let releaseRows!: () => void;
    let markRowsStarted!: () => void;
    const rowsRelease = new Promise<void>((resolve) => { releaseRows = resolve; });
    const rowsStarted = new Promise<void>((resolve) => { markRowsStarted = resolve; });
    const database: SqlDatabase = {
      execAsync: jest.fn(async () => undefined),
      runAsync: jest.fn(async () => ({ changes: 1, lastInsertRowId: 0 })),
      getFirstAsync: jest.fn(async <T>(sql: string) => (
        sql.includes('FROM sync_batch_wire') ? durableRow as T : null
      )) as SqlDatabase['getFirstAsync'],
      getAllAsync: jest.fn(async <T>(sql: string) => {
        if (sql.includes('FROM sync_batch_runtime')) {
          markRowsStarted();
          await rowsRelease;
          return [{ batch_id: batchId }] as T[];
        }
        if (sql.includes('FROM operation_status')) return [{ state: 'APPLIED' }] as T[];
        return [] as T[];
      }) as SqlDatabase['getAllAsync'],
      withExclusiveTransactionAsync: jest.fn(async (task) => task(database)),
      closeAsync: jest.fn(async () => undefined),
    };
    const pollBatch = jest.fn(async () => ({
      protocolVersion: MOBILE_CURRENT_PROTOCOL_VERSION,
      schemaVersion: 1,
      batchId,
      status: 'APPLIED',
      operations: [{
        protocolVersion: MOBILE_CURRENT_PROTOCOL_VERSION,
        schemaVersion: 1,
        opId: operationId,
        state: 'APPLIED',
        processedAt: clientTimestamp,
      }],
    }));
    const changes = jest.fn(async () => { throw new Error('SYNC_CHANGE_NETWORK_PROBE'); });
    const runtime = new ProductionMobileRuntime({
      ...dependencies({}).dependencies,
      createApi: () => ({ pollBatch, changes }) as never,
    });
    const vault = {
      database,
      databaseName: 'neryth-sync-guard.db',
      vaultId: '10000000-0000-4000-8000-000000000039',
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: jest.fn(async () => undefined),
    } as PrincipalVaultSession;
    const session = { currentState: () => 'AUTHENTICATED' as const };
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime),
      vault,
      bootstrap,
      session,
      api: { pollBatch, changes },
      signInInProgress: true,
    });
    const createSyncEngine = runtime as unknown as {
      createSyncEngine(
        generation: number,
        currentVault: PrincipalVaultSession,
        currentSession: typeof session,
      ): { drainReady(): Promise<unknown> };
    };
    const generation = (runtime as unknown as { runtimeGeneration: number }).runtimeGeneration;
    const staleEngine = createSyncEngine.createSyncEngine(generation, vault, session);
    const staleDrain = staleEngine.drainReady();
    await rowsStarted;
    runtime.setForeground(false);
    releaseRows();
    await staleDrain;
    expect(pollBatch).not.toHaveBeenCalled();
    expect(changes).not.toHaveBeenCalled();

    runtime.setForeground(true);
    Object.assign(runtime as unknown as Record<string, unknown>, { signInInProgress: false });
    const freshEngine = createSyncEngine.createSyncEngine(
      (runtime as unknown as { runtimeGeneration: number }).runtimeGeneration,
      vault,
      session,
    );
    await freshEngine.drainReady();
    expect(pollBatch).toHaveBeenCalledTimes(1);
    expect(changes).toHaveBeenCalledTimes(1);
  });

  it('fences a terminal change pull itself when the deferred cursor crosses background', async () => {
    const batchId = '00000000-0000-4000-8000-000000000040';
    const operationId = '00000000-0000-4000-8000-000000000041';
    const clientTimestamp = '2026-08-05T00:00:00.000Z';
    const operation = {
      protocolVersion: MOBILE_CURRENT_PROTOCOL_VERSION,
      schemaVersion: 1,
      opId: operationId,
      batchId,
      deviceId: ids.deviceId,
      principalId: ids.principalId,
      companyId: ids.companyId,
      facilityId: ids.facilityId,
      authzVersion: ids.authzVersion,
      operationType: 'WORK_ORDER_START',
      entityType: 'WORK_ORDER',
      entityId: '00000000-0000-4000-8000-000000000042',
      baseVersion: '1',
      clientTimestamp,
      payloadHash: 'a'.repeat(64),
      dependencyIds: [],
      idempotencyKey: operationId,
      deviceSignature: 'A'.repeat(64),
      payload: {},
      state: 'QUEUED' as const,
    };
    const batch = {
      protocolVersion: MOBILE_CURRENT_PROTOCOL_VERSION,
      schemaVersion: 1,
      batchId,
      deviceId: ids.deviceId,
      principalId: ids.principalId,
      companyId: ids.companyId,
      facilityId: ids.facilityId,
      authzVersion: ids.authzVersion,
      offlineLeaseToken: 'signed-lease',
      clientTimestamp,
      operations: [operation],
    };
    const wireBatchJson = JSON.stringify(batch);
    const durableRow = {
      wire_batch_json: wireBatchJson,
      wire_sha256: computeUtf8Sha256(wireBatchJson),
      operation_order_json: JSON.stringify([operationId]),
      client_timestamp: clientTimestamp,
      state: 'TERMINAL' as const,
      attempt_count: 0,
      retry_at: null,
      change_state: 'PENDING' as const,
      change_attempt_count: 0,
      change_retry_at: null,
    };
    let releaseCursor!: () => void;
    let markCursorStarted!: () => void;
    const cursorRelease = new Promise<void>((resolve) => { releaseCursor = resolve; });
    const cursorStarted = new Promise<void>((resolve) => { markCursorStarted = resolve; });
    const database: SqlDatabase = {
      execAsync: jest.fn(async () => undefined),
      runAsync: jest.fn(async () => ({ changes: 1, lastInsertRowId: 0 })),
      getFirstAsync: jest.fn(async <T>(sql: string) => {
        if (sql.includes('FROM sync_batch_wire')) return durableRow as T;
        if (sql.includes('FROM change_cursor')) {
          markCursorStarted();
          await cursorRelease;
          return { cursor: null } as T;
        }
        return null;
      }) as SqlDatabase['getFirstAsync'],
      getAllAsync: jest.fn(async <T>(sql: string) => (
        sql.includes('FROM sync_change_convergence')
          ? [{ batch_id: batchId }] as T[]
          : [] as T[]
      )) as SqlDatabase['getAllAsync'],
      withExclusiveTransactionAsync: jest.fn(async (task) => task(database)),
      closeAsync: jest.fn(async () => undefined),
    };
    const changes = jest.fn(async () => ({
      protocolVersion: MOBILE_CURRENT_PROTOCOL_VERSION,
      schemaVersion: 1,
      cursor: null,
      nextCursor: null,
      changes: [],
      hasMore: false,
    }));
    const runtime = new ProductionMobileRuntime({
      ...dependencies({}).dependencies,
      createApi: () => ({ changes }) as never,
    });
    const vault = {
      database,
      databaseName: 'neryth-terminal-change-guard.db',
      vaultId: '10000000-0000-4000-8000-000000000043',
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: jest.fn(async () => undefined),
    } as PrincipalVaultSession;
    const session = { currentState: () => 'AUTHENTICATED' as const };
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime),
      vault,
      bootstrap,
      session,
      api: { changes },
      // Suppress the provider-style foreground resume; this test drives the
      // real engine directly so the stale and fresh drains stay isolated.
      signInInProgress: true,
    });
    const createSyncEngine = runtime as unknown as {
      createSyncEngine(
        generation: number,
        currentVault: PrincipalVaultSession,
        currentSession: typeof session,
      ): { drainReady(): Promise<unknown> };
    };
    const generation = (runtime as unknown as { runtimeGeneration: number }).runtimeGeneration;
    const staleEngine = createSyncEngine.createSyncEngine(generation, vault, session);
    const staleDrain = staleEngine.drainReady();
    await cursorStarted;

    runtime.setForeground(false);
    releaseCursor();
    await staleDrain;
    // This assertion is on the direct terminal -> changes seam. Removing the
    // facade's changes guard must make it fail before the fresh drain below.
    expect(changes).not.toHaveBeenCalled();

    runtime.setForeground(true);
    Object.assign(runtime as unknown as Record<string, unknown>, { signInInProgress: false });
    const freshEngine = createSyncEngine.createSyncEngine(
      (runtime as unknown as { runtimeGeneration: number }).runtimeGeneration,
      vault,
      session,
    );
    await freshEngine.drainReady();
    expect(changes).toHaveBeenCalledTimes(1);
  });

  it('fences logout at intent and quiesces a started sync flight before cache purge and vault lock', async () => {
    jest.useFakeTimers();
    try {
      let resolveDrain!: (value: unknown[]) => void;
      let vaultClosed = false;
      const database = new RuntimeEvidenceDatabase();
      const drainReady = jest.fn(async () => {
        const result = await new Promise<unknown[]>((resolve) => { resolveDrain = resolve; });
        if (vaultClosed) throw new Error('STALE_VAULT_HANDLE');
        await database.runAsync('LATE_SYNC_WRITE');
        return result;
      });
      const nextProgressAt = jest.fn().mockResolvedValue(Date.now() + 2_000);
      const fixture = dependencies({});
      const runtime = new ProductionMobileRuntime(fixture.dependencies);
      const lock = jest.fn(async () => { vaultClosed = true; });
      const clearQueryScope = jest.fn(async () => undefined);
      const refreshDraftReceipt = jest.spyOn(runtime as never, 'refreshDraftReceipt' as never).mockResolvedValue(undefined as never);
      let sessionGeneration = 1;
      const session = {
        currentAccountAccess: () => fullAccess,
        currentAccountAccessRevision: () => ACCOUNT_REVISION_R1,
        captureGeneration: () => sessionGeneration,
        isGenerationCurrent: (generation: number) => generation === sessionGeneration,
        logoutIfGeneration: jest.fn(async (generation: number) => {
          if (generation !== sessionGeneration) return false;
          sessionGeneration += 1;
          return true;
        }),
      };
      const serverLogout = jest.fn(async () => undefined);
      Object.assign(runtime as unknown as Record<string, unknown>, {
        snapshot: readySnapshot(runtime, { principal: me.principal }),
        vault: {
          database, databaseName: 'neryth-test.db', vaultId: 'vault',
          scope: { companyId: ids.companyId, principalId: ids.principalId }, lock,
        },
        bootstrap,
        session,
        api: { logout: serverLogout },
        signer: { destroy: jest.fn() },
        syncEngine: { drainReady, nextProgressAt },
      });
      runtime.registerQueryScopeCleaner(clearQueryScope);

      const scheduler = runtime as unknown as { scheduleSyncProgress(): void };
      scheduler.scheduleSyncProgress();
      await jest.advanceTimersByTimeAsync(250);
      expect(drainReady).toHaveBeenCalledTimes(1);

      const logout = runtime.logout();
      expect(runtime.getSnapshot().writeAuthority).toBe('FROZEN');
      await Promise.resolve();
      scheduler.scheduleSyncProgress();
      await jest.advanceTimersByTimeAsync(10_000);
      expect(drainReady).toHaveBeenCalledTimes(1);
      expect(clearQueryScope).not.toHaveBeenCalled();
      expect(lock).not.toHaveBeenCalled();
      expect(serverLogout).toHaveBeenCalledTimes(1);

      resolveDrain([]);
      await logout;
      expect(refreshDraftReceipt).not.toHaveBeenCalled();
      expect(nextProgressAt).not.toHaveBeenCalled();
      expect(clearQueryScope).toHaveBeenCalledTimes(1);
      expect(lock).toHaveBeenCalledTimes(1);
      expect(serverLogout).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot().phase).toBe('SIGNED_OUT');
      await jest.advanceTimersByTimeAsync(300_000);
      expect(drainReady).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('bounds a never-resolving sync flight while revoking immediately and blocks all late effects', async () => {
    jest.useFakeTimers();
    try {
      let resolveDrain!: (value: unknown[]) => void;
      let vaultClosed = false;
      const database = new RuntimeEvidenceDatabase();
      let runtime!: ProductionMobileRuntime;
      const drainReady = jest.fn(async () => {
        const result = await new Promise<unknown[]>((resolve) => { resolveDrain = resolve; });
        if (vaultClosed) throw new Error('STALE_VAULT_HANDLE');
        if (runtime.getSnapshot().writeAuthority !== 'FULL') return result;
        await database.runAsync('LATE_SYNC_WRITE');
        return result;
      });
      const nextProgressAt = jest.fn().mockResolvedValue(Date.now() + 2_000);
      const slot = '10000000-0000-4000-8000-000000000001';
      const secrets = new Map([
        [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
        ['neryth.active-vault-slot.v1', JSON.stringify({ version: 2, slot, slots: [slot], offlineDeny: null })],
      ]);
      const fixture = dependencies({ secrets });
      runtime = new ProductionMobileRuntime({
        ...fixture.dependencies,
        logoutQuiescenceTimeoutMs: 1_000,
      });
      const lock = jest.fn(async () => { vaultClosed = true; });
      const clearQueryScope = jest.fn(async () => undefined);
      const refreshDraftReceipt = jest.spyOn(runtime as never, 'refreshDraftReceipt' as never).mockResolvedValue(undefined as never);
      const publish = jest.spyOn(runtime as never, 'publish' as never);
      let sessionGeneration = 1;
      const session = {
        currentAccountAccess: () => fullAccess,
        currentAccountAccessRevision: () => ACCOUNT_REVISION_R1,
        captureGeneration: () => sessionGeneration,
        isGenerationCurrent: (generation: number) => generation === sessionGeneration,
        logoutIfGeneration: jest.fn(async (generation: number) => {
          if (generation !== sessionGeneration) return false;
          sessionGeneration += 1;
          return true;
        }),
      };
      const serverLogout = jest.fn(async () => undefined);
      Object.assign(runtime as unknown as Record<string, unknown>, {
        snapshot: readySnapshot(runtime, { principal: me.principal }),
        vault: {
          database, databaseName: 'neryth-test.db', vaultId: slot,
          scope: { companyId: ids.companyId, principalId: ids.principalId }, lock,
        },
        bootstrap,
        session,
        api: { logout: serverLogout },
        signer: { destroy: jest.fn() },
        syncEngine: { drainReady, nextProgressAt },
      });
      runtime.registerQueryScopeCleaner(clearQueryScope);
      const scheduler = runtime as unknown as { scheduleSyncProgress(): void };
      scheduler.scheduleSyncProgress();
      await jest.advanceTimersByTimeAsync(250);
      expect(drainReady).toHaveBeenCalledTimes(1);

      const logout = runtime.logout();
      await jest.advanceTimersByTimeAsync(0);
      expect(serverLogout).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(999);
      expect(lock).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      await logout;
      expect(clearQueryScope).not.toHaveBeenCalled();
      expect(lock).not.toHaveBeenCalled();
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'LOGOUT_RECOVERY_REQUIRED',
        logout: { state: 'LOCAL_RECOVERY_REQUIRED' },
      });
      expect(await loadActiveVaultSlot(fixture.dependencies.secretStore)).toMatchObject({
        slot: null,
        offlineDeny: { reason: 'AUTHORITY_PERSISTENCE_FAILED' },
      });
      expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
      const relaunched = new ProductionMobileRuntime(fixture.dependencies);
      await relaunched.start();
      expect(relaunched.getSnapshot().phase).toBe('LOGOUT_RECOVERY_REQUIRED');

      resolveDrain([]);
      await Promise.resolve();
      await Promise.resolve();
      await runtime.retryLogoutRecovery();
      expect(clearQueryScope).toHaveBeenCalledTimes(1);
      expect(lock).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
      const publishCountAtLogout = publish.mock.calls.length;
      await jest.advanceTimersByTimeAsync(300_000);
      expect(refreshDraftReceipt).not.toHaveBeenCalled();
      expect(nextProgressAt).not.toHaveBeenCalled();
      expect(drainReady).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledTimes(publishCountAtLogout);
      expect(jest.getTimerCount()).toBe(0);
      expect(database.runs.some(({ sql }) => sql === 'LATE_SYNC_WRITE')).toBe(false);
      expect(database.runs.some(({ sql }) => /DELETE FROM (?:sync_batch|operation_envelope)/.test(sql))).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('times out logout and rolls back an APPLIED advancement that resolves after the vault is locked', async () => {
    jest.useFakeTimers();
    try {
      const database = new RuntimeEvidenceDatabase();
      const batchId = '00000000-0000-4000-8000-000000000030';
      const draft: WorkExecutionDraft = {
        ...pendingEvidenceDraft(),
        status: 'ACCEPTED',
        batchId,
        submissionOperationIds: ['00000000-0000-4000-8000-000000000031'],
        submissionBatchIds: [batchId],
        submissionStage: 2,
        remoteAttachmentId: '00000000-0000-4000-8000-000000000032',
      };
      database.workPayload = JSON.stringify(draft);
      database.workSyncState = 'ACCEPTED';
      database.syncReceipt = { state: 'TERMINAL', change_state: 'CONVERGED' };
      const gate = database.deferNextRun(/UPDATE work_submission_stage SET state='APPLIED'/);
      const runtime = new ProductionMobileRuntime({
        ...dependencies({}).dependencies,
        logoutQuiescenceTimeoutMs: 20,
      });
      let generation = 1;
      const session = {
        currentAccountAccess: () => fullAccess,
        currentAccountAccessRevision: () => ACCOUNT_REVISION_R1,
        captureGeneration: () => generation,
        isGenerationCurrent: (value: number) => value === generation,
        logoutIfGeneration: jest.fn(async (value: number) => {
          if (value !== generation) return false;
          generation += 1;
          return true;
        }),
      };
      const lock = jest.fn(async () => undefined);
      const kick = jest.fn(async () => undefined);
      Object.assign(runtime as unknown as Record<string, unknown>, {
        snapshot: readySnapshot(runtime, { principal: me.principal, draft }),
        vault: {
          database, databaseName: 'neryth-test.db', vaultId: 'vault',
          scope: { companyId: ids.companyId, principalId: ids.principalId }, lock,
        },
        bootstrap,
        authorization: {
          principal: bootstrap.principal,
          lease: bootstrap.leases[0]!.lease,
          leaseToken: 'signed-lease',
          deviceId: ids.deviceId,
          clock: { permits: () => true, trustedNowMs: () => Date.parse('2026-08-06T00:00:00.000Z') },
        },
        signer: { destroy: jest.fn() },
        session,
        api: { logout: jest.fn(async () => undefined) },
        syncEngine: { kick },
      });
      const publish = jest.spyOn(runtime as never, 'publish' as never);
      const refresh = (runtime as unknown as { refreshDraftReceipt(): Promise<void> }).refreshDraftReceipt();
      const observedRefresh = refresh.catch((error) => error);
      await gate.started;
      const trackedRefresh = refresh.finally(() => {
        const state = runtime as unknown as { syncProgressFlight: Promise<void> | null };
        if (state.syncProgressFlight === trackedRefresh) state.syncProgressFlight = null;
      });
      Object.assign(runtime as unknown as Record<string, unknown>, { syncProgressFlight: trackedRefresh });

      const logout = runtime.logout();
      await jest.advanceTimersByTimeAsync(20);
      await logout;
      expect(lock).not.toHaveBeenCalled();
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'LOGOUT_RECOVERY_REQUIRED', draft: null,
        logout: { state: 'LOCAL_RECOVERY_REQUIRED' },
      });

      gate.release();
      await expect(observedRefresh).resolves.toEqual(expect.objectContaining({
        message: 'MOBILE_RUNTIME_GENERATION_STALE',
      }));
      await Promise.resolve();
      expect(database.workStageState).toBe('SEALED');
      expect(database.workSyncState).toBe('ACCEPTED');
      expect(database.workPayload).toBe(JSON.stringify(draft));
      expect(kick).not.toHaveBeenCalled();
      await runtime.retryLogoutRecovery();
      expect(lock).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
      const publishCountAtLogout = publish.mock.calls.length;
      expect(publish).toHaveBeenCalledTimes(publishCountAtLogout);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('times out logout and rolls back a late evidence retry without publishing or rescheduling', async () => {
    jest.useFakeTimers();
    try {
      const database = new RuntimeEvidenceDatabase();
      const draft = pendingEvidenceDraft();
      database.workPayload = JSON.stringify(draft);
      database.workSyncState = 'PENDING_EVIDENCE';
      const gate = database.deferNextRun(/evidence_upload_attempt(?:_v12)? SET state='RETRYABLE'/);
      jest.mocked(evidenceRuntime.readProtectedEvidence).mockResolvedValue(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
      jest.mocked(evidenceRuntime.uploadSanitizedEvidence).mockRejectedValue(new MobileTransportError());
      const runtime = new ProductionMobileRuntime({
        ...dependencies({}).dependencies,
        createAttachmentTransport: () => ({}) as never,
        logoutQuiescenceTimeoutMs: 20,
      });
      let generation = 1;
      const session = {
        currentAccountAccess: () => fullAccess,
        currentAccountAccessRevision: () => ACCOUNT_REVISION_R1,
        captureGeneration: () => generation,
        isGenerationCurrent: (value: number) => value === generation,
        logoutIfGeneration: jest.fn(async (value: number) => {
          if (value !== generation) return false;
          generation += 1;
          return true;
        }),
      };
      const lock = jest.fn(async () => undefined);
      Object.assign(runtime as unknown as Record<string, unknown>, {
        snapshot: readySnapshot(runtime, { principal: me.principal, draft }),
        vault: {
          database, databaseName: 'neryth-test.db', vaultId: 'vault',
          scope: { companyId: ids.companyId, principalId: ids.principalId }, lock,
        },
        bootstrap,
        authorization: {
          principal: bootstrap.principal,
          lease: bootstrap.leases[0]!.lease,
          leaseToken: 'signed-lease',
          deviceId: ids.deviceId,
          clock: { permits: () => true, trustedNowMs: () => Date.parse('2026-08-06T00:00:00.000Z') },
        },
        signer: { destroy: jest.fn() },
        session,
        api: { logout: jest.fn(async () => undefined) },
      });
      const publish = jest.spyOn(runtime as never, 'publish' as never);
      const upload = (runtime as unknown as { resumePendingEvidence(): Promise<void> }).resumePendingEvidence();
      const observedUpload = upload.catch((error) => error);
      await gate.started;

      const logout = runtime.logout();
      await jest.advanceTimersByTimeAsync(20);
      await logout;
      expect(lock).not.toHaveBeenCalled();
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'LOGOUT_RECOVERY_REQUIRED', draft: null,
        logout: { state: 'LOCAL_RECOVERY_REQUIRED' },
      });

      gate.release();
      await expect(observedUpload).resolves.toBeUndefined();
      await Promise.resolve();
      expect(database.evidenceRetryState).toBeNull();
      expect(database.evidenceRetryAt).toBeNull();
      await runtime.retryLogoutRecovery();
      expect(lock).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
      const publishCountAtLogout = publish.mock.calls.length;
      expect(publish).toHaveBeenCalledTimes(publishCountAtLogout);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.resetAllMocks();
      jest.useRealTimers();
    }
  });

  it.each(['offline', 'background', 'lock'] as const)(
    'stops scheduled sync progress on %s',
    async (boundary) => {
      jest.useFakeTimers();
      try {
        const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
        const vault = {
          database: new RuntimeEvidenceDatabase(), databaseName: 'neryth-test.db', vaultId: 'vault',
          scope: { companyId: ids.companyId, principalId: ids.principalId }, lock: jest.fn(async () => undefined),
        };
        const drainReady = jest.fn().mockResolvedValue([]);
        Object.assign(runtime as unknown as Record<string, unknown>, {
          snapshot: readySnapshot(runtime),
          vault,
          syncEngine: { drainReady, nextProgressAt: jest.fn().mockResolvedValue(null) },
        });
        (runtime as unknown as { scheduleSyncProgress(): void }).scheduleSyncProgress();
        if (boundary === 'offline') runtime.setOnline(false);
        else if (boundary === 'background') runtime.setForeground(false);
        else await runtime.lockVault(vault);
        await jest.advanceTimersByTimeAsync(10_000);
        expect(drainReady).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('resumes a durable queue after a process-style runtime relaunch', async () => {
    jest.useFakeTimers();
    try {
      const drainReady = jest.fn().mockResolvedValue([]);
      const relaunched = new ProductionMobileRuntime(dependencies({}).dependencies);
      Object.assign(relaunched as unknown as Record<string, unknown>, {
        snapshot: readySnapshot(relaunched),
        vault: {
          database: new RuntimeEvidenceDatabase(), databaseName: 'neryth-test.db', vaultId: 'vault',
          scope: { companyId: ids.companyId, principalId: ids.principalId }, lock: jest.fn(),
        },
        syncEngine: { drainReady, nextProgressAt: jest.fn().mockResolvedValue(null) },
      });
      (relaunched as unknown as { scheduleSyncProgress(): void }).scheduleSyncProgress();
      await jest.advanceTimersByTimeAsync(250);
      expect(drainReady).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('single-flights an exact durable recovery command and keeps logout quiescence closed until it settles', async () => {
    const database = new RuntimeEvidenceDatabase();
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    await armWorkSelectionRuntime(runtime, database, [pendingEvidenceDraft()]);
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const executor = jest.spyOn(recoveryJournal, 'executeDurableSyncRecovery')
      .mockImplementation(async (input) => {
        markStarted();
        await gate;
        return durableRecoveryReceipt(input.candidateCommand);
      });

    try {
      const item = retryableSyncAttention();
      const first = runtime.recoverSyncAttention(item, 'DEFER');
      await started;
      const remountedDuplicate = runtime.recoverSyncAttention(item, 'DEFER');
      expect(remountedDuplicate).toBe(first);
      expect(executor).toHaveBeenCalledTimes(1);
      expect(executor.mock.calls[0]![0]).toMatchObject({
        database,
        scope: {
          companyId: ids.companyId,
          principalId: ids.principalId,
          authzVersion: bootstrap.principal.authzVersion,
          facilityId: ids.facilityId,
          deviceId: ids.deviceId,
        },
        candidateCommand: {
          operationId: item.recordId,
          action: 'DEFER',
          expectedState: item.state,
          expectedBaseVersion: item.baseVersion,
          facilityId: ids.facilityId,
          idempotencyKey: expect.stringMatching(/^recovery-/),
          deferUntil: expect.any(String),
        },
      });
      let quiesced = false;
      const settling = (runtime as unknown as { settleLogoutFlights(): Promise<void> })
        .settleLogoutFlights().then(() => { quiesced = true; });
      await Promise.resolve();
      expect(quiesced).toBe(false);

      release();
      await expect(first).resolves.toMatchObject({
        operationId: item.recordId,
        action: 'DEFER',
        outcome: 'DEFERRED',
      });
      await expect(remountedDuplicate).resolves.toEqual(await first);
      await settling;
      expect(quiesced).toBe(true);
    } finally {
      executor.mockRestore();
    }
  });

  it.each(['facility', 'authorization'] as const)(
    'rejects a durable recovery completion after its captured %s fence changes',
    async (boundary) => {
      const database = new RuntimeEvidenceDatabase();
      const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
      await armWorkSelectionRuntime(runtime, database, [pendingEvidenceDraft()]);
      let markStarted!: () => void;
      const started = new Promise<void>((resolve) => { markStarted = resolve; });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const executor = jest.spyOn(recoveryJournal, 'executeDurableSyncRecovery')
        .mockImplementation(async (input) => {
          markStarted();
          await gate;
          return durableRecoveryReceipt(input.candidateCommand);
        });

      try {
        const recovering = runtime.recoverSyncAttention(retryableSyncAttention(), 'RETRY');
        await started;
        const internal = runtime as unknown as {
          authorization: Record<string, unknown>;
          snapshot: Record<string, unknown>;
        };
        if (boundary === 'facility') {
          internal.snapshot = {
            ...runtime.getSnapshot(),
            activeFacility: { id: facilityBId, name: 'Hangar B' },
          };
        } else {
          internal.authorization = { ...internal.authorization };
        }
        release();
        await expect(recovering).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
      } finally {
        executor.mockRestore();
      }
    },
  );

  it('single-flights the same selected work target and publishes its exact durable draft once', async () => {
    const database = new RuntimeEvidenceDatabase();
    const draft = pendingEvidenceDraft();
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    await armWorkSelectionRuntime(runtime, database, [draft]);
    const gate = database.deferNextGetFirst(/SELECT payload_json FROM work_item/);
    const publish = jest.spyOn(runtime as never, 'publish' as never);

    const first = runtime.selectWork(draft.localId);
    await gate.started;
    const same = runtime.selectWork(draft.localId);
    expect(same).toBe(first);
    gate.release();
    await expect(first).resolves.toBeUndefined();

    expect(runtime.getSnapshot()).toMatchObject({
      selectedWorkLocalId: draft.localId,
      workSelectionRevision: 1,
      draft: { localId: draft.localId },
    });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('marks a cold restored draft as interrupted until its first successful local persist', async () => {
    const database = new RuntimeEvidenceDatabase();
    const draftA: WorkExecutionDraft = {
      ...pendingEvidenceDraft(),
      status: 'LOCAL_DRAFT',
    };
    const localB = '00000000-0000-4000-8000-000000000127';
    const draftB: WorkExecutionDraft = {
      ...draftA,
      localId: localB,
      workOrderId: localB,
      title: 'Restored work B',
      evidence: draftA.evidence ? { ...draftA.evidence, workOrderId: localB } : null,
    };
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    await armWorkSelectionRuntime(runtime, database, [draftA, draftB]);
    database.workSelection = {
      company_id: draftA.companyId,
      principal_id: draftA.principalId,
      authz_version: draftA.authzVersion,
      facility_id: draftA.facilityId,
      selected_work_local_id: draftA.localId,
      revision: 1,
      updated_at: draftA.updatedAt,
    };

    await (runtime as unknown as { hydrateWork(online: boolean): Promise<void> }).hydrateWork(true);

    expect(runtime.getSnapshot()).toMatchObject({
      selectedWorkLocalId: draftA.localId,
      draft: { localId: draftA.localId },
      draftOrigin: 'RESTORED',
    });

    const restored = runtime.getSnapshot().draft!;
    const edited = {
      ...restored,
      comment: 'Acknowledged after relaunch',
      updatedAt: new Date(Date.parse(restored.updatedAt) + 1).toISOString(),
    };
    await runtime.persistDraft(edited, restored);
    expect(runtime.getSnapshot()).toMatchObject({
      draft: { localId: draftA.localId, comment: 'Acknowledged after relaunch' },
      draftOrigin: 'CURRENT',
    });

    await runtime.selectWork(draftB.localId);
    expect(runtime.getSnapshot()).toMatchObject({
      draft: { localId: draftB.localId },
      draftOrigin: 'RESTORED',
    });
    await runtime.selectWork(draftA.localId);
    expect(runtime.getSnapshot()).toMatchObject({
      draft: { localId: draftA.localId },
      draftOrigin: 'CURRENT',
    });
  });

  it('marks a draft created in the current runtime as current on its first durable persist', async () => {
    const database = new RuntimeEvidenceDatabase();
    const draft: WorkExecutionDraft = {
      ...pendingEvidenceDraft(),
      status: 'LOCAL_DRAFT',
    };
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    const { workItems } = await armWorkSelectionRuntime(runtime, database, [draft]);
    const cachedWork = workItems[0]!;
    database.workPayload = JSON.stringify(cachedWork);
    database.workSyncState = 'CACHED';
    Object.assign(runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(runtime, {
        selectedWorkLocalId: cachedWork.localId,
        workSelectionRevision: 1,
        cachedWork,
        workItems,
        draft: null,
        draftOrigin: 'NONE',
      }),
    });

    await runtime.persistDraft(draft, null);

    expect(runtime.getSnapshot()).toMatchObject({
      draft: { localId: draft.localId },
      draftOrigin: 'CURRENT',
    });
  });

  it('clears interrupted draft provenance at authorization, facility, lock, and logout boundaries', async () => {
    const database = new RuntimeEvidenceDatabase();
    const draft: WorkExecutionDraft = {
      ...pendingEvidenceDraft(),
      status: 'LOCAL_DRAFT',
    };
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    const { vault } = await armWorkSelectionRuntime(runtime, database, [draft]);
    await runtime.selectWork(draft.localId);
    expect(runtime.getSnapshot().draftOrigin).toBe('RESTORED');

    (runtime as unknown as { fenceWriteRuntime(): number }).fenceWriteRuntime();
    expect(runtime.getSnapshot().draftOrigin).toBe('NONE');

    Object.assign(runtime as unknown as Record<string, unknown>, {
      vault,
      snapshot: {
        ...readySnapshot(runtime, { principal: me.principal, draft }),
        draftOrigin: 'RESTORED',
      },
    });
    await runtime.lockVault(vault);
    expect(runtime.getSnapshot()).toMatchObject({ draft: null, draftOrigin: 'NONE' });

    const facility = armFacilitySwitchRuntime();
    Object.assign(facility.runtime as unknown as Record<string, unknown>, {
      snapshot: {
        ...facility.runtime.getSnapshot(),
        cachedWork: draft,
        draft,
        draftOrigin: 'CURRENT',
      },
    });
    await facility.runtime.switchFacility(facilityBId);
    expect(facility.runtime.getSnapshot()).toMatchObject({
      activeFacility: { id: facilityBId },
      draft: null,
      draftOrigin: 'NONE',
    });

    const loggingOut = new ProductionMobileRuntime(dependencies({}).dependencies);
    armScopedLogoutRuntime(loggingOut);
    Object.assign(loggingOut as unknown as Record<string, unknown>, {
      snapshot: {
        ...loggingOut.getSnapshot(),
        cachedWork: draft,
        draft,
        draftOrigin: 'RESTORED',
      },
    });
    await loggingOut.logout();
    expect(loggingOut.getSnapshot()).toMatchObject({
      phase: 'SIGNED_OUT',
      draft: null,
      draftOrigin: 'NONE',
    });
  });

  it('keeps a newer work selection published when an older draft persistence completes late', async () => {
    const database = new RuntimeEvidenceDatabase();
    const draftA = { ...pendingEvidenceDraft(), status: 'LOCAL_DRAFT' as const, comment: 'Late A update' };
    const localB = '00000000-0000-4000-8000-000000000128';
    const draftB: WorkExecutionDraft = {
      ...draftA, localId: localB, workOrderId: localB, title: 'Selected work B', comment: '',
      evidence: draftA.evidence ? { ...draftA.evidence, workOrderId: localB } : null,
    };
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    await armWorkSelectionRuntime(runtime, database, [draftA, draftB]);
    await runtime.selectWork(draftA.localId);
    const lateWrite = database.deferNextRun(/UPDATE work_item SET base_version=/);

    const savingA = runtime.persistDraft(draftA, draftA);
    await lateWrite.started;
    await runtime.selectWork(draftB.localId);
    lateWrite.release();
    await savingA;

    expect(runtime.getSnapshot()).toMatchObject({
      selectedWorkLocalId: draftB.localId,
      cachedWork: { localId: draftB.localId },
      draft: { localId: draftB.localId },
      errorCode: null,
    });
    await expect(restoreWorkDraft({
      database, companyId: draftA.companyId, principalId: draftA.principalId,
      authzVersion: draftA.authzVersion, facilityId: draftA.facilityId, localId: draftA.localId,
    })).resolves.toMatchObject({ localId: draftA.localId, comment: 'Late A update' });
  });

  it('allows different draft queue flights while keeping the newer selection published', async () => {
    const database = new RuntimeEvidenceDatabase();
    const base = pendingEvidenceDraft();
    const draftA: WorkExecutionDraft = {
      ...base,
      status: 'LOCAL_DRAFT',
      checklist: base.checklist.map((item) => ({ ...item, answer: 'YES' as const })),
      meter: base.meter ? { ...base.meter, value: '12' } : null,
    };
    const localB = '00000000-0000-4000-8000-000000000129';
    const draftB: WorkExecutionDraft = {
      ...draftA, localId: localB, workOrderId: localB, title: 'Selected work B',
      evidence: draftA.evidence ? { ...draftA.evidence, workOrderId: localB } : null,
    };
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    await armWorkSelectionRuntime(runtime, database, [draftA, draftB]);
    await runtime.selectWork(draftA.localId);
    const currentA = runtime.getSnapshot().draft!;
    const lateWrite = database.deferNextTransaction();

    const queueingA = runtime.queueWork(currentA);
    await lateWrite.started;
    await runtime.selectWork(draftB.localId);
    const currentB = runtime.getSnapshot().draft!;
    const queueingB = runtime.queueWork(currentB);
    expect(queueingB).not.toBe(queueingA);
    await expect(queueingB).resolves.toMatchObject({ localId: draftB.localId, status: 'PENDING_EVIDENCE' });
    lateWrite.release();
    await expect(queueingA).resolves.toMatchObject({ localId: draftA.localId, status: 'PENDING_EVIDENCE' });

    expect(runtime.getSnapshot()).toMatchObject({
      selectedWorkLocalId: draftB.localId,
      cachedWork: { localId: draftB.localId },
      draft: { localId: draftB.localId },
      errorCode: null,
    });
  });

  it('single-flights an exact duplicate queue request across runner remounts', async () => {
    const base = pendingEvidenceDraft();
    const local: WorkExecutionDraft = {
      ...base,
      status: 'LOCAL_DRAFT',
      checklist: base.checklist.map((item) => ({ ...item, answer: 'YES' as const })),
      meter: base.meter ? { ...base.meter, value: '12' } : null,
    };
    const database = new RuntimeEvidenceDatabase();
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    await armWorkSelectionRuntime(runtime, database, [local]);
    await runtime.selectWork(local.localId);
    const current = runtime.getSnapshot().draft!;
    const gate = database.deferNextTransaction();

    const first = runtime.queueWork(current);
    await gate.started;
    const duplicate = runtime.queueWork(current);
    const sharesFlight = duplicate === first;
    gate.release();
    await Promise.allSettled([first, duplicate]);

    expect(sharesFlight).toBe(true);
    expect(database.runs.filter(({ sql }) => sql.includes('INSERT INTO work_submission_stage'))).toHaveLength(3);
  });

  it('prepares an exact durable correction once, then queues the edited successor through the protected flight', async () => {
    const sourceOperationId = '00000000-0000-4000-8000-000000000140';
    const sourceBatchId = '00000000-0000-4000-8000-000000000141';
    const base = pendingEvidenceDraft();
    const terminal: WorkExecutionDraft = {
      ...base,
      status: 'CONFLICT',
      batchId: sourceBatchId,
      submissionOperationIds: [sourceOperationId],
      submissionBatchIds: [sourceBatchId],
      submissionStage: 0,
      checklist: base.checklist.map((item) => ({ ...item, answer: 'YES' as const })),
      meter: base.meter ? { ...base.meter, value: '12' } : null,
    };
    const database = new RuntimeEvidenceDatabase();
    database.correctionSource = {
      op_id: sourceOperationId,
      batch_id: sourceBatchId,
      operation_type: 'WORK_ORDER_START',
      entity_type: 'WorkOrder',
      entity_id: terminal.workOrderId,
      base_version: '7',
      payload_json: JSON.stringify({ expectedVersion: 7 }),
      state: 'CONFLICT',
    };
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    await armWorkSelectionRuntime(runtime, database, [terminal]);
    const projection = {
      workOrder: {
        id: terminal.workOrderId,
        version: 8,
        facility: { id: terminal.facilityId, name: 'Vessel A' },
        asset: { id: terminal.meter!.partId, expectedVersion: 4 },
        checklistItems: terminal.checklist.map((item) => ({
          id: item.id, description: item.description, isCompleted: true, sortOrder: 0,
        })),
      },
      timer: null,
      inventoryItems: [],
    };
    let releaseProjection!: () => void;
    const getWorkOrder = jest.fn(() => new Promise<typeof projection>((resolve) => {
      releaseProjection = () => resolve(projection);
    }));
    Object.assign(runtime as unknown as Record<string, unknown>, {
      api: { getWorkOrder },
      signer: { destroy: jest.fn() },
      bootstrap: {
        ...bootstrap,
        facilities: [{
          ...bootstrap.facilities[0],
          manifest: {
            ...bootstrap.facilities[0]!.manifest,
            capabilities: { 'work-orders.read': true, 'work-orders.write': true },
          },
        }],
      },
      snapshot: {
        ...runtime.getSnapshot(),
        activeFacility: { id: terminal.facilityId, name: 'Vessel A', manifest: me.facilities[0]!.manifest },
      },
    });

    const first = runtime.prepareSyncCorrection(sourceOperationId, 'CONFLICT');
    const duplicate = runtime.prepareSyncCorrection(sourceOperationId, 'CONFLICT');
    expect(duplicate).toBe(first);
    for (let attempt = 0; attempt < 20 && !releaseProjection; attempt += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    expect(releaseProjection).toBeDefined();
    let quiesced = false;
    const settling = (runtime as unknown as { settleLogoutFlights(): Promise<void> })
      .settleLogoutFlights().then(() => { quiesced = true; });
    await Promise.resolve();
    expect(quiesced).toBe(false);
    releaseProjection();
    const editable = await first;
    await settling;
    expect(quiesced).toBe(true);
    expect(editable).toMatchObject({
      status: 'LOCAL_DRAFT',
      correctionForOpId: sourceOperationId,
      baseVersion: '8',
      batchId: null,
      submissionOperationIds: null,
      submissionBatchIds: null,
    });
    await expect(runtime.prepareSyncCorrection(sourceOperationId, 'CONFLICT')).resolves.toEqual(editable);
    expect(getWorkOrder).toHaveBeenCalledTimes(1);

    const edited: WorkExecutionDraft = {
      ...editable,
      checklist: editable.checklist.map((item) => ({ ...item, answer: 'NO' as const })),
      updatedAt: new Date(Date.parse(editable.updatedAt) + 1).toISOString(),
    };
    await runtime.persistDraft(edited, editable);
    Object.assign(runtime as unknown as { snapshot: Record<string, unknown> }, {
      snapshot: { ...runtime.getSnapshot(), online: false },
    });
    const queued = runtime.queueWork(edited);
    const duplicateQueue = runtime.queueWork(edited);
    expect(duplicateQueue).toBe(queued);
    await expect(queued).resolves.toMatchObject({
      status: 'PENDING_EVIDENCE',
      correctionForOpId: sourceOperationId,
      submissionOperationIds: [expect.any(String)],
    });
    expect(database.runs.filter(({ sql }) => sql.includes('INSERT INTO work_submission_stage'))).toHaveLength(1);
  });

  it('rejects a stale remounted queue request without replacing the winning plan', async () => {
    const base = pendingEvidenceDraft();
    const local: WorkExecutionDraft = {
      ...base,
      status: 'LOCAL_DRAFT',
      checklist: base.checklist.map((item) => ({ ...item, answer: 'YES' as const })),
      meter: base.meter ? { ...base.meter, value: '12' } : null,
    };
    const database = new RuntimeEvidenceDatabase();
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    await armWorkSelectionRuntime(runtime, database, [local]);
    await runtime.selectWork(local.localId);
    const stale = runtime.getSnapshot().draft!;
    const writesBeforeForgedRevision = database.runs.length;
    await expect(runtime.queueWork({ ...stale, comment: 'Forged same-token payload' }))
      .rejects.toThrow('WORK_DRAFT_MUTATION_STALE');
    expect(database.runs).toHaveLength(writesBeforeForgedRevision);
    const queued = await runtime.queueWork(stale);
    const writesAfterWinner = database.runs.length;

    await expect(runtime.queueWork(stale)).rejects.toThrow('WORK_DRAFT_MUTATION_STALE');
    expect(database.runs).toHaveLength(writesAfterWinner);
    expect(runtime.getSnapshot().draft).toEqual(queued);
  });

  it('rejects a queue source whose exact durable revision advanced outside this runtime', async () => {
    const base = pendingEvidenceDraft();
    const local: WorkExecutionDraft = {
      ...base,
      status: 'LOCAL_DRAFT',
      checklist: base.checklist.map((item) => ({ ...item, answer: 'YES' as const })),
      meter: base.meter ? { ...base.meter, value: '12' } : null,
    };
    const database = new RuntimeEvidenceDatabase();
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    await armWorkSelectionRuntime(runtime, database, [local]);
    await runtime.selectWork(local.localId);
    const stale = runtime.getSnapshot().draft!;
    database.workPayload = JSON.stringify({
      ...stale,
      comment: 'Newer durable edit',
      updatedAt: new Date(Date.parse(stale.updatedAt) + 1).toISOString(),
    });
    database.workSyncState = 'LOCAL_DRAFT';
    const writesBeforeQueue = database.runs.length;

    await expect(runtime.queueWork(stale)).rejects.toThrow('WORK_DRAFT_MUTATION_STALE');
    expect(database.runs).toHaveLength(writesBeforeQueue);
  });

  it('keeps a queue flight inside logout quiescence until its transaction settles', async () => {
    const base = pendingEvidenceDraft();
    const local: WorkExecutionDraft = {
      ...base,
      status: 'LOCAL_DRAFT',
      checklist: base.checklist.map((item) => ({ ...item, answer: 'YES' as const })),
      meter: base.meter ? { ...base.meter, value: '12' } : null,
    };
    const database = new RuntimeEvidenceDatabase();
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    await armWorkSelectionRuntime(runtime, database, [local]);
    await runtime.selectWork(local.localId);
    Object.assign(runtime as unknown as { snapshot: Record<string, unknown> }, {
      snapshot: { ...runtime.getSnapshot(), online: false },
    });
    const gate = database.deferNextTransaction();
    const queue = runtime.queueWork(runtime.getSnapshot().draft!);
    await gate.started;
    let settled = false;
    const settling = (runtime as unknown as { settleLogoutFlights(): Promise<void> })
      .settleLogoutFlights().then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);

    gate.release();
    await expect(queue).resolves.toMatchObject({ status: 'PENDING_EVIDENCE' });
    await settling;
    expect(settled).toBe(true);
  });

  it('keeps a selected work flight in logout quiescence and fences its late publication', async () => {
    const database = new RuntimeEvidenceDatabase();
    const draft = pendingEvidenceDraft();
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    await armWorkSelectionRuntime(runtime, database, [draft]);
    const gate = database.deferNextGetFirst(/SELECT payload_json FROM work_item/);
    const selection = runtime.selectWork(draft.localId);
    await gate.started;
    let settled = false;
    const settling = (runtime as unknown as { settleLogoutFlights(): Promise<void> })
      .settleLogoutFlights().then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);

    (runtime as unknown as { fenceWriteRuntime(): number }).fenceWriteRuntime();
    gate.release();
    await expect(selection).resolves.toBeUndefined();
    await settling;

    expect(settled).toBe(true);
    expect(runtime.getSnapshot().selectedWorkLocalId).toBeNull();
  });

  it.each(['document', 'signature'] as const)(
    'keeps a deferred %s capture/protection flight inside logout quiescence',
    async (kind) => {
      const database = new RuntimeEvidenceDatabase();
      const draft = pendingEvidenceDraft();
      const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
      const vault = armEvidenceRuntime(runtime, database, draft);
      const clearQueryScope = jest.fn(async () => undefined);
      let sessionGeneration = 1;
      let serverLogoutStarted!: () => void;
      const serverStarted = new Promise<void>((resolve) => { serverLogoutStarted = resolve; });
      Object.assign(runtime as unknown as Record<string, unknown>, {
        api: { logout: jest.fn(async () => { serverLogoutStarted(); }) },
        session: {
          currentAccountAccess: () => fullAccess,
          currentAccountAccessRevision: () => ACCOUNT_REVISION_R1,
          captureGeneration: () => sessionGeneration,
          isGenerationCurrent: (generation: number) => generation === sessionGeneration,
          logoutIfGeneration: jest.fn(async (generation: number) => {
            if (generation !== sessionGeneration) return false;
            sessionGeneration += 1;
            return true;
          }),
        },
      });
      runtime.registerQueryScopeCleaner(clearQueryScope);

      let captureStarted!: () => void;
      let releaseCapture!: () => void;
      const started = new Promise<void>((resolve) => { captureStarted = resolve; });
      const released = new Promise<void>((resolve) => { releaseCapture = resolve; });
      jest.mocked(evidenceRuntime.pickOwnedPdfDocument).mockImplementation(async () => {
        captureStarted();
        await released;
        return {
          ownedUri: '/owned/manual.pdf',
          mimeType: 'application/pdf',
          displayName: 'manual.pdf',
          byteSize: 64,
          sha256: 'a'.repeat(64),
          metadataProtection: 'PDF_EXACT_BYTES_NO_METADATA_CLEAN_CLAIM',
        };
      });
      jest.mocked(evidenceRuntime.captureOwnedSignaturePng).mockImplementation(async () => {
        captureStarted();
        await released;
        return '/owned/signature.png';
      });
      jest.mocked(evidenceRuntime.protectOwnedEvidence).mockImplementation(async (input) => {
        if (!input.isRuntimeCurrent?.()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
        throw new Error('TEST_EXPECTED_STALE_PROTECTION');
      });

      const protection = kind === 'document'
        ? runtime.protectDocument(draft.workOrderId, draft.facilityId)
        : runtime.protectSignature({} as never, draft.workOrderId, draft.facilityId);
      await started;
      const logout = runtime.logout();
      await serverStarted;
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(vault.lock).not.toHaveBeenCalled();
      expect(clearQueryScope).not.toHaveBeenCalled();

      releaseCapture();
      await expect(protection).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
      await logout;
      expect(vault.lock).toHaveBeenCalledTimes(1);
      expect(clearQueryScope).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot().phase).toBe('SIGNED_OUT');
      jest.resetAllMocks();
    },
  );

  it('contains a superseded selection CAS conflict so late A cannot reject or publish over B', async () => {
    const database = new RuntimeEvidenceDatabase();
    database.restoreTransactionSnapshotOnFailure = false;
    const draftA = pendingEvidenceDraft();
    const localB = '00000000-0000-4000-8000-000000000028';
    const draftB: WorkExecutionDraft = {
      ...draftA,
      localId: localB,
      workOrderId: localB,
      title: 'Newer work B',
      evidence: draftA.evidence ? { ...draftA.evidence, workOrderId: localB } : null,
      updatedAt: '2026-08-05T00:00:01.000Z',
    };
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    await armWorkSelectionRuntime(runtime, database, [draftA, draftB]);
    const lateA = database.deferNextRun(/INSERT INTO work_selection/);

    const selectA = runtime.selectWork(draftA.localId);
    await lateA.started;
    await expect(runtime.selectWork(draftB.localId)).resolves.toBeUndefined();
    expect(runtime.getSnapshot()).toMatchObject({
      selectedWorkLocalId: draftB.localId,
      draft: { localId: draftB.localId },
    });

    lateA.release();
    await expect(selectA).resolves.toBeUndefined();
    expect(database.workSelection).toMatchObject({
      selected_work_local_id: draftB.localId,
      revision: 1,
    });
    expect(runtime.getSnapshot()).toMatchObject({
      selectedWorkLocalId: draftB.localId,
      workSelectionRevision: 1,
      draft: { localId: draftB.localId },
    });
  });

  it('does not silently choose the first facility when current authority assigns more than one', async () => {
    const armed = armFacilitySwitchRuntime();
    armed.database.facilitySelection = null;
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(armed.runtime, {
        principal: multiFacilityBootstrap.principal,
        activeFacility: null,
        facilitySelection: {
          status: 'UNAVAILABLE', selectedFacilityId: null, pendingFacilityId: null, revision: null,
        },
      }),
    });

    await expect((armed.runtime as unknown as {
      resolveActiveFacility(): Promise<boolean>;
    }).resolveActiveFacility()).resolves.toBe(false);

    expect(armed.runtime.getSnapshot()).toMatchObject({
      phase: 'FACILITY_SELECTION_REQUIRED',
      activeFacility: null,
      writeAuthority: 'FROZEN',
      facilitySelection: { status: 'REQUIRED', selectedFacilityId: null },
    });
    expect(armed.database.facilitySelection).toBeNull();
  });

  it('single-flights the same facility target, rejects a different target as busy, and publishes B atomically', async () => {
    let releaseCleaner!: () => void;
    let cleanerStarted!: () => void;
    const cleanerStartedPromise = new Promise<void>((resolve) => { cleanerStarted = resolve; });
    const cleanerRelease = new Promise<void>((resolve) => { releaseCleaner = resolve; });
    const armed = armFacilitySwitchRuntime({
      queryCleaner: async () => { cleanerStarted(); await cleanerRelease; },
    });
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));

    const first = armed.runtime.switchFacility(facilityBId);
    const same = armed.runtime.switchFacility(facilityBId);
    expect(same).toBe(first);
    await expect(armed.runtime.switchFacility(ids.facilityId)).rejects.toThrow('MOBILE_FACILITY_SWITCH_BUSY');
    await cleanerStartedPromise;

    expect(armed.runtime.getSnapshot()).toMatchObject({
      activeFacility: { id: ids.facilityId },
      facilitySelection: { status: 'VERIFYING', pendingFacilityId: facilityBId },
      writeAuthority: 'VERIFYING',
    });
    expect(armed.database.runs.some(({ sql }) => sql.includes('UPDATE facility_selection'))).toBe(false);

    releaseCleaner();
    await expect(first).resolves.toEqual({
      outcome: 'SWITCHED', previousFacilityId: ids.facilityId, facilityId: facilityBId, revision: 2,
    });
    expect(armed.queryCleaner).toHaveBeenCalledTimes(1);
    expect(armed.database.facilitySelection).toMatchObject({ facility_id: facilityBId, revision: 2 });
    expect(armed.runtime.getSnapshot()).toMatchObject({
      phase: 'READY',
      activeFacility: { id: facilityBId, name: 'Hangar B' },
      facilitySelection: { status: 'SELECTED', selectedFacilityId: facilityBId, revision: 2 },
      writeAuthority: 'FULL',
    });
    expect(observed.some((snapshot) => snapshot.activeFacility?.id === facilityBId
      && snapshot.facilitySelection.status !== 'SELECTED')).toBe(false);
  });

  it('labels an offline switch to an uncached facility as OFFLINE_NO_CACHE and unavailable', async () => {
    const armed = armFacilitySwitchRuntime();
    armed.runtime.setOnline(false);

    await expect(armed.runtime.switchFacility(facilityBId)).resolves.toMatchObject({
      outcome: 'SWITCHED', facilityId: facilityBId,
    });
    expect(armed.runtime.getSnapshot()).toMatchObject({
      online: false,
      phase: 'OFFLINE_NO_CACHE',
      activeFacility: { id: facilityBId },
      facilitySelection: { status: 'SELECTED', selectedFacilityId: facilityBId },
      assignedProjectionState: 'UNAVAILABLE',
      lastSuccessfulSync: null,
    });
  });

  it('labels retained target-facility rows stale during an offline switch', async () => {
    const armed = armFacilitySwitchRuntime();
    const retainedWork: CachedAssignedWork = {
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: facilityBId,
      localId: '00000000-0000-4000-8000-000000000032',
      workOrderId: '00000000-0000-4000-8000-000000000033',
      baseVersion: '1',
      title: 'Retained hangar work',
      assetName: 'Aircraft component',
      checklistItems: [],
      meteredPartId: null,
      meterExpectedVersion: null,
      updatedAt: '2026-08-05T00:00:00.000Z',
    };
    armed.database.additionalWorkRows.set(retainedWork.localId, {
      payload: JSON.stringify(retainedWork),
      syncState: 'CACHED',
      quarantineReason: null,
      tombstone: false,
    });
    armed.runtime.setOnline(false);

    await expect(armed.runtime.switchFacility(facilityBId)).resolves.toMatchObject({
      outcome: 'SWITCHED', facilityId: facilityBId,
    });
    expect(armed.runtime.getSnapshot()).toMatchObject({
      online: false,
      phase: 'OFFLINE_READY',
      activeFacility: { id: facilityBId },
      facilitySelection: { status: 'SELECTED', selectedFacilityId: facilityBId },
      workItems: [{ localId: retainedWork.localId, facilityId: facilityBId }],
      assignedProjectionState: 'STALE',
      lastSuccessfulSync: null,
    });
  });

  it('clears facility A last-success marker immediately and after an offline switch to uncached B', async () => {
    const armed = armFacilitySwitchRuntime();
    const facilityALastSuccessfulSync = '2026-08-04T22:00:00.000Z';
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      snapshot: { ...armed.runtime.getSnapshot(), lastSuccessfulSync: facilityALastSuccessfulSync },
    });
    armed.runtime.setOnline(false);
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));

    try {
      const switching = armed.runtime.switchFacility(facilityBId);
      expect(armed.runtime.getSnapshot().lastSuccessfulSync).toBeNull();
      await expect(switching).resolves.toMatchObject({
        outcome: 'SWITCHED', facilityId: facilityBId,
      });
      expect(armed.runtime.getSnapshot()).toMatchObject({
        activeFacility: { id: facilityBId },
        lastSuccessfulSync: null,
      });
      expect(observed.some((snapshot) => snapshot.activeFacility?.id === facilityBId
        && snapshot.lastSuccessfulSync === facilityALastSuccessfulSync)).toBe(false);
    } finally {
      unsubscribe();
    }
  });

  it('hydrates the exact target-facility checkpoint after an offline switch instead of retaining A', async () => {
    const armed = armFacilitySwitchRuntime();
    const facilityALastSuccessfulSync = '2026-08-04T22:00:00.000Z';
    const facilityBLastSuccessfulSync = '2026-08-04T23:00:00.000Z';
    armed.database.syncCheckpoint = {
      company_id: ids.companyId,
      principal_id: ids.principalId,
      authz_version: multiFacilityBootstrap.principal.authzVersion,
      facility_id: facilityBId,
      authorization_revision: multiFacilityBootstrap.authorizationRevision,
      last_successful_sync: facilityBLastSuccessfulSync,
    };
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      snapshot: { ...armed.runtime.getSnapshot(), lastSuccessfulSync: facilityALastSuccessfulSync },
    });
    armed.runtime.setOnline(false);

    const switching = armed.runtime.switchFacility(facilityBId);
    expect(armed.runtime.getSnapshot().lastSuccessfulSync).toBeNull();
    await expect(switching).resolves.toMatchObject({
      outcome: 'SWITCHED', facilityId: facilityBId,
    });
    expect(armed.runtime.getSnapshot()).toMatchObject({
      activeFacility: { id: facilityBId },
      lastSuccessfulSync: facilityBLastSuccessfulSync,
    });
  });

  it.each([
    { label: 'without a target checkpoint', targetTimestamp: null },
    { label: 'with the exact target checkpoint', targetTimestamp: '2026-08-04T23:00:00.000Z' },
  ])('does not expose facility A marker during an online switch ($label)', async ({ targetTimestamp }) => {
    const database = new RuntimeEvidenceDatabase();
    const facilityALastSuccessfulSync = '2026-08-04T22:00:00.000Z';
    if (targetTimestamp) {
      database.syncCheckpoint = {
        company_id: ids.companyId,
        principal_id: ids.principalId,
        authz_version: multiFacilityBootstrap.principal.authzVersion,
        facility_id: facilityBId,
        authorization_revision: multiFacilityBootstrap.authorizationRevision,
        last_successful_sync: targetTimestamp,
      };
    }
    let releaseFacilityBPull!: () => void;
    let facilityBPullStarted!: () => void;
    const facilityBPullStartedPromise = new Promise<void>((resolve) => { facilityBPullStarted = resolve; });
    const facilityBPullRelease = new Promise<void>((resolve) => { releaseFacilityBPull = resolve; });
    const myWork = jest.fn(async (requestedFacilityId: string, cursor: string | null) => {
      if (requestedFacilityId === facilityBId) {
        facilityBPullStarted();
        await facilityBPullRelease;
      }
      return {
        protocolVersion: 2,
        schemaVersion: 1,
        cursor,
        nextCursor: null,
        changes: [],
      };
    });
    const armed = await armOnlinePipelineRuntime({ database, myWork });
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      snapshot: { ...armed.runtime.getSnapshot(), lastSuccessfulSync: facilityALastSuccessfulSync },
    });
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    const switching = armed.runtime.switchFacility(facilityBId);

    try {
      expect(armed.runtime.getSnapshot().lastSuccessfulSync).toBeNull();
      await expect(switching).resolves.toMatchObject({
        outcome: 'SWITCHED', facilityId: facilityBId,
      });
      await facilityBPullStartedPromise;
      expect(armed.runtime.getSnapshot()).toMatchObject({
        activeFacility: { id: facilityBId },
        lastSuccessfulSync: targetTimestamp,
      });
      expect(observed.some((snapshot) => snapshot.activeFacility?.id === facilityBId
        && snapshot.lastSuccessfulSync === facilityALastSuccessfulSync)).toBe(false);
    } finally {
      releaseFacilityBPull();
      const onlineFlight = (armed.runtime as unknown as { onlineFlight: Promise<void> | null }).onlineFlight;
      await stopOnlineTestRuntime(armed.runtime, onlineFlight ?? undefined);
      unsubscribe();
    }
  });

  it('pulls the selected facility after a fresh selection-required switch commits durable state', async () => {
    const signingKeyName = await scopedSecretName('SIGNING_KEY', ids.companyId, ids.principalId);
    const signingMarkerName = await scopedSecretName('PROVISIONING_MARKER', ids.companyId, ids.principalId);
    const refreshLease = jest.fn(async (requestedFacilityId: string) => ({
      ...multiFacilityBootstrap.leases.find(({ lease }) => lease.facilityId === requestedFacilityId)!,
      accountAccess: multiFacilityBootstrap.accountAccess,
      accountAccessRevision: multiFacilityBootstrap.accountAccessRevision,
      authorizationRevision: multiFacilityBootstrap.authorizationRevision,
    }));
    const armed = armFacilitySwitchRuntime({
      refreshLease,
      queryCleaner: async () => undefined,
      secrets: new Map([
        [signingKeyName, '01'.repeat(32)],
        [signingMarkerName, 'neryth-signing-v1'],
      ]),
    });
    await (armed.runtime as unknown as {
      bindBiometricSlot(input: {
        slot: string;
        scope: { companyId: string; principalId: string };
        prompt: null;
      }): Promise<void>;
    }).bindBiometricSlot({
      slot: armed.vault.vaultId,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      prompt: null,
    });
    Object.assign(armed.runtime as unknown as Record<string, unknown>, { signer: null });
    const workOrderId = '00000000-0000-4000-8000-000000000008';
    const changeId = '00000000-0000-4000-8000-000000000009';
    const changedAt = '2026-08-05T00:00:02.000Z';
    const projection = {
      snapshot: true as const,
      projection: 'ASSIGNED_WORK' as const,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: facilityBId,
      workOrderId,
      baseVersion: '1',
      title: 'Main engine inspection',
      assetName: 'Main engine',
      checklistItems: [],
      meteredPartId: null,
      expectedVersion: null,
      updatedAt: changedAt,
      authzVersion: ids.authzVersion,
    };
    const myWork = jest.fn(async (requestedFacilityId: string, cursor: string | null) => ({
      protocolVersion: 2,
      schemaVersion: 1,
      cursor,
      nextCursor: null,
      changes: requestedFacilityId === facilityBId ? [{
        sequence: '1',
        changeId,
        companyId: ids.companyId,
        facilityId: facilityBId,
        entityType: 'WorkOrder' as const,
        entityId: workOrderId,
        serverVersion: '1',
        tombstone: false,
        payload: projection,
        changedAt,
      }] : [],
    }));
    const onlineMe = multiFacilityBootstrap as unknown as MobileMeV2Response;
    const onlineBootstrap = multiFacilityBootstrap as unknown as MobileBootstrapV2Response;
    armed.authoritativeMe.mockResolvedValue(onlineMe);
    armed.authoritativeBootstrap.mockResolvedValue(onlineBootstrap);
    (armed.runtime as unknown as {
      dependencies: { createApi: (session: unknown) => unknown };
    }).dependencies.createApi = () => ({
      me: armed.authoritativeMe,
      bootstrap: armed.authoritativeBootstrap,
      myWork,
      logout: jest.fn(async () => undefined),
    });
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      api: {
        me: armed.authoritativeMe,
        bootstrap: armed.authoritativeBootstrap,
        myWork,
        logout: jest.fn(async () => undefined),
      },
      snapshot: {
        ...armed.runtime.getSnapshot(),
        phase: 'FACILITY_SELECTION_REQUIRED',
        online: true,
        principal: multiFacilityBootstrap.principal,
        activeFacility: null,
        facilitySelection: {
          status: 'REQUIRED', selectedFacilityId: null, pendingFacilityId: null, revision: null,
        },
        workItems: [],
        selectedWorkLocalId: null,
        workSelectionRevision: null,
        cachedWork: null,
        draft: null,
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        leaseExpiresAt: null,
        lastSuccessfulSync: null,
        errorCode: null,
      },
      authorization: null,
      signer: null,
      syncEngine: null,
      evidencePlaintextCleanupConfirmed: true,
    });
    armed.database.facilitySelection = null;

    try {
      await expect(armed.runtime.switchFacility(facilityBId)).resolves.toMatchObject({
        outcome: 'SWITCHED', facilityId: facilityBId, revision: 1,
      });
      await waitForRuntimeCondition(
        () => armed.runtime.getSnapshot().lastSuccessfulSync !== null,
        'facility switch assigned-work pull',
      );

      expect(myWork).toHaveBeenCalledWith(facilityBId, null, 50);
      expect(myWork.mock.calls.filter(([facilityId]) => facilityId === facilityBId)).toHaveLength(1);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        activeFacility: { id: facilityBId },
        facilitySelection: { status: 'SELECTED', selectedFacilityId: facilityBId, revision: 1 },
        workItems: [{ localId: workOrderId, facilityId: facilityBId, title: projection.title }],
      });
      expect(armed.runtime.getSnapshot().lastSuccessfulSync).not.toBeNull();
      expect(armed.database.workPayload).not.toBeNull();
    } finally {
      await stopOnlineTestRuntime(armed.runtime);
    }
  });

  it('pulls after selection through the production vault, API parser, and lease refresh graph', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const secrets = new Map<string, string>([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [`neryth.vault-slot.${slot}`, '11'.repeat(32)],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const processSecrets = freshProcessSecretStore(secrets);
    const database = new RuntimeEvidenceDatabase();
    database.authorizationFixture = true;
    database.authorizationPrincipal = cloneJson(multiFacilityBootstrap.principal);
    database.authorizationRevision = ACCOUNT_REVISION_R1;
    database.leaseFixtures.set(ids.facilityId, cloneJson(bootstrap.leases[0]!.lease));
    database.leaseFixtures.set(facilityBId, cloneJson(facilityBLease));
    database.facilitySelection = null;

    const login = {
      outcome: 'SESSION' as const,
      accessToken: 'password-access',
      refreshToken: 'password-refresh',
      tokenType: 'Bearer' as const,
      expiresInSeconds: 900,
      deviceId: ids.deviceId,
      deviceSessionId: '00000000-0000-4000-8000-000000000006',
      integrityVerification: 'METADATA_ONLY' as const,
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    };
    const { leases: _leases, ...multiMe } = multiFacilityBootstrap;
    void _leases;
    const workOrderId = '00000000-0000-4000-8000-000000000008';
    const changeId = '00000000-0000-4000-8000-000000000009';
    const changedAt = '2026-08-05T00:00:02.000Z';
    const projection = {
      snapshot: true as const,
      projection: 'ASSIGNED_WORK' as const,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: facilityBId,
      workOrderId,
      baseVersion: '1',
      title: 'Main engine inspection',
      assetName: 'Main engine',
      checklistItems: [],
      meteredPartId: null,
      expectedVersion: null,
      updatedAt: changedAt,
      authzVersion: ids.authzVersion,
    };
    const refreshedLease = {
      ...multiFacilityBootstrap.leases.find(({ lease }) => lease.facilityId === facilityBId)!,
      accountAccess: multiFacilityBootstrap.accountAccess,
      accountAccessRevision: multiFacilityBootstrap.accountAccessRevision,
      authorizationRevision: multiFacilityBootstrap.authorizationRevision,
    };
    const myWork = {
      protocolVersion: 2,
      schemaVersion: 1,
      cursor: null,
      nextCursor: null,
      changes: [{
        sequence: '1',
        changeId,
        companyId: ids.companyId,
        facilityId: facilityBId,
        entityType: 'WorkOrder' as const,
        entityId: workOrderId,
        serverVersion: '1',
        tombstone: false,
        payload: projection,
        changedAt,
      }],
    };
    const fetcher = jest.fn(async (inputUrl: string | URL | Request, init?: RequestInit) => {
      const requestUrl = new URL(inputUrl.toString());
      const requestFacilityId = requestUrl.searchParams.get('facilityId');
      const headerFacilityId = new Headers(init?.headers).get('x-neryth-facility-id');
      switch (requestUrl.pathname) {
        case '/api/v1/mobile/auth/workspace':
          return mobileResponse({ workspaceToken: 'workspace-token', expiresInSeconds: 60, next: 'CHALLENGE' });
        case '/api/v1/mobile/auth/challenge':
          return mobileResponse({
            challenge: 'challenge', challengeToken: 'challenge-token', expiresInSeconds: 60,
            integrityVerification: 'METADATA_ONLY',
          });
        case '/api/v1/mobile/auth/login':
          return mobileResponse(login);
        case '/api/v1/mobile/auth/refresh':
          return mobileResponse({
            accessToken: 'access-rotated', refreshToken: 'refresh-rotated', tokenType: 'Bearer',
            expiresInSeconds: 900, accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
          });
        case '/api/v1/mobile/me':
          return mobileResponse(multiMe);
        case '/api/v1/mobile/bootstrap':
          return mobileResponse(multiFacilityBootstrap);
        case '/api/v1/mobile/offline-lease/refresh':
          return mobileResponse(refreshedLease);
        case '/api/v1/mobile/field/my-work': {
          expect(requestFacilityId).toBe(headerFacilityId);
          return mobileResponse(requestFacilityId === facilityBId
            ? myWork
            : { ...myWork, changes: [] });
        }
        case '/api/v1/mobile/auth/logout':
          return mobileResponse({ revoked: true });
        default:
          throw new Error(`unexpected production graph path: ${inputUrl}`);
      }
    });
    const gateway = new MobilePublicAuthGateway('https://api.neryth.test', fetcher as typeof fetch);
    const authority = createVaultOpeningAuthority();
    const controller = new BiometricVaultController(
      processSecrets.store,
      undefined,
      undefined,
      { wallNow: () => Date.parse(changedAt), monotonicNow: () => 1_000, passwordProofTtlMs: 60_000 },
      { passwordSessionOwner: gateway, vaultOpeningAuthority: authority },
    );
    const databaseOpener = {
      exists: jest.fn(async () => true),
      open: jest.fn(async () => database),
    };
    const openVault = jest.fn((input: Parameters<typeof openOpaquePrincipalVault>[0]) =>
      openOpaquePrincipalVault({
        ...input,
        secretStore: controller,
        vaultOpeningAuthority: authority,
        databaseOpener,
      }));
    const runtime = new ProductionMobileRuntime({
      ...dependencies({ secretStore: processSecrets.store }).dependencies,
      authGateway: gateway,
      secretStore: processSecrets.store,
      biometricVault: controller,
      vaultOpeningAuthority: authority,
      openVault,
      createApi: (session) => new MobileApiClient('https://api.neryth.test', session, fetcher as typeof fetch),
      wallNow: () => Date.parse(changedAt),
      monotonicNow: () => 1_000,
    });

    try {
      await runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'password' });
      await expect(runtime.unlock()).resolves.toBeDefined();
      expect(runtime.getSnapshot().phase).toBe('FACILITY_SELECTION_REQUIRED');
      await expect(runtime.switchFacility(facilityBId)).resolves.toMatchObject({ outcome: 'SWITCHED' });
      await waitForRuntimeCondition(
        () => runtime.getSnapshot().lastSuccessfulSync !== null,
        'production graph assigned-work pull',
      );

      expect(fetcher.mock.calls.filter(([url]) => new URL(url.toString()).pathname
        === '/api/v1/mobile/offline-lease/refresh')).toHaveLength(1);
      const myWorkCalls = fetcher.mock.calls.filter(([url]) => new URL(url.toString()).pathname
        === '/api/v1/mobile/field/my-work');
      expect(myWorkCalls).toHaveLength(2);
      expect(myWorkCalls.filter(([url]) => new URL(url.toString()).searchParams.get('facilityId')
        === ids.facilityId)).toHaveLength(1);
      expect(myWorkCalls.filter(([url]) => new URL(url.toString()).searchParams.get('facilityId')
        === facilityBId)).toHaveLength(1);
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'READY',
        activeFacility: { id: facilityBId },
        workItems: [{ workOrderId, facilityId: facilityBId, title: projection.title }],
      });
    } finally {
      await stopOnlineTestRuntime(runtime);
    }
  });

  it('reports a post-lease cache rejection before any assigned-work pull', async () => {
    const armed = await armOnlinePipelineRuntime();
    const cachePattern = /INSERT INTO runtime_bootstrap_cache/;
    const preLease = armed.database.deferNextRun(cachePattern);
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await preLease.started;
      armed.database.failNextRun(cachePattern, new Error('POST_LEASE_CACHE_PERSIST_REJECTED'));
      preLease.release();

      await expect(online).resolves.toBeUndefined();
      expect(armed.refreshLease).toHaveBeenCalledWith(ids.facilityId);
      expect(armed.myWork).not.toHaveBeenCalled();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        onlineSyncState: 'FAILED',
        onlineStage: 'CACHE_POST_LEASE',
        assignedProjectionState: 'UNAVAILABLE',
        errorCode: 'POST_LEASE_CACHE_PERSIST_REJECTED',
        lastSuccessfulSync: null,
      });
    } finally {
      preLease.release();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it.each([
    ['after me', 'offline'],
    ['after me', 'background'],
    ['after bootstrap', 'offline'],
    ['after bootstrap', 'background'],
  ] as const)(
    'does not abandon an authoritative contraction when lifecycle drops %s (%s)',
    async (dropPoint, lifecycleDrop) => {
      const armed = await armOnlinePipelineRuntime();
      const oldDraft = {
        ...pendingEvidenceDraft(),
        title: 'F-old lifecycle title',
        assetName: 'F-old lifecycle asset',
        status: 'LOCAL_DRAFT' as const,
      };
      const oldWork: CachedAssignedWork = {
        companyId: oldDraft.companyId,
        principalId: oldDraft.principalId,
        authzVersion: oldDraft.authzVersion,
        facilityId: oldDraft.facilityId,
        localId: oldDraft.localId,
        workOrderId: oldDraft.workOrderId,
        baseVersion: oldDraft.baseVersion,
        title: oldDraft.title,
        assetName: oldDraft.assetName,
        checklistItems: oldDraft.checklist.map(({ id, description, expectedCompleted }) => ({
          id, description, expectedCompleted,
        })),
        meteredPartId: oldDraft.meter?.partId ?? null,
        meterExpectedVersion: oldDraft.meter?.expectedVersion ?? null,
        updatedAt: oldDraft.updatedAt,
      };
      Object.assign(armed.runtime as unknown as Record<string, unknown>, {
        snapshot: readySnapshot(armed.runtime, {
          principal: me.principal,
          activeFacility: { id: ids.facilityId, name: 'Vessel A' },
          facilitySelection: {
            status: 'SELECTED', selectedFacilityId: ids.facilityId, pendingFacilityId: null, revision: 3,
          },
          workItems: [oldWork],
          selectedWorkLocalId: oldWork.localId,
          workSelectionRevision: 4,
          cachedWork: oldWork,
          draft: oldDraft,
          draftOrigin: 'CURRENT',
          assignedProjectionState: 'CURRENT',
        }),
      });

      const contractedPrincipal = {
        ...multiFacilityBootstrap.principal,
        assignedFacilityIds: [facilityBId],
        authzVersion: ids.authzVersion + 1,
      };
      const contractedFacility = {
        ...facilityB,
        manifest: { ...facilityB.manifest, authzVersion: ids.authzVersion + 1 },
      };
      const contractedBootstrap = {
        ...multiFacilityBootstrap,
        principal: contractedPrincipal,
        facilities: [contractedFacility],
        leases: [{
          ...multiFacilityBootstrap.leases.find(({ lease }) => lease.facilityId === facilityBId)!,
          lease: { ...facilityBLease, authzVersion: ids.authzVersion + 1 },
          authorizationRevision: 'fingerprint-v2',
          accountAccess: fullAccess,
          accountAccessRevision: ACCOUNT_REVISION_R1,
        }],
        authorizationRevision: 'fingerprint-v2',
      };
      const contractedMe = {
        ...me,
        principal: contractedPrincipal,
        facilities: [contractedFacility],
        authorizationRevision: 'fingerprint-v2',
      };

      let releaseMe!: () => void;
      let markMeStarted!: () => void;
      const meGate = new Promise<void>((resolve) => { releaseMe = resolve; });
      const meStarted = new Promise<void>((resolve) => { markMeStarted = resolve; });
      let releaseBootstrap!: () => void;
      let markBootstrapStarted!: () => void;
      const bootstrapGate = new Promise<void>((resolve) => { releaseBootstrap = resolve; });
      const bootstrapStarted = new Promise<void>((resolve) => { markBootstrapStarted = resolve; });
      armed.authoritativeMe.mockImplementationOnce(async () => {
        markMeStarted();
        if (dropPoint === 'after me') await meGate;
        return contractedMe as unknown as MobileMeV2Response;
      });
      armed.authoritativeBootstrap.mockImplementationOnce(async () => {
        markBootstrapStarted();
        await bootstrapGate;
        return contractedBootstrap as unknown as MobileBootstrapV2Response;
      });

      let online: Promise<void> | undefined;
      try {
        online = armed.runtime.resumeOnline();
        await meStarted;
        if (dropPoint === 'after me') {
          releaseMe();
          if (lifecycleDrop === 'offline') armed.runtime.setOnline(false);
          else armed.runtime.setForeground(false);
          await waitForRuntimeCondition(
            () => armed.authoritativeBootstrap.mock.calls.length === 1,
            'bootstrap dispatch after lifecycle drop',
          );
        } else {
          await bootstrapStarted;
          if (lifecycleDrop === 'offline') armed.runtime.setOnline(false);
          else armed.runtime.setForeground(false);
        }
        releaseBootstrap();

        await expect(online).resolves.toBeUndefined();
        expect(armed.runtime.getSnapshot()).toMatchObject({
          phase: 'STALE_AUTHORIZATION',
          principal: { authzVersion: ids.authzVersion + 1, assignedFacilityIds: [facilityBId] },
          activeFacility: null,
          facilitySelection: {
            status: 'UNAVAILABLE', selectedFacilityId: null, pendingFacilityId: null, revision: null,
          },
          workItems: [],
          selectedWorkLocalId: null,
          cachedWork: null,
          draft: null,
          assignedProjectionState: 'UNAVAILABLE',
          lastSuccessfulSync: null,
          writeAuthority: 'FROZEN',
          leaseState: 'NO_LEASE',
        });
        expect(armed.database.bootstrapCacheFixture?.quarantined_at).not.toBeNull();
        expect(JSON.stringify(armed.runtime.getSnapshot())).not.toContain(oldDraft.title);
        expect(JSON.stringify(armed.runtime.getSnapshot())).not.toContain(oldDraft.assetName);
      } finally {
        releaseMe();
        releaseBootstrap();
        await stopOnlineTestRuntime(armed.runtime, online);
      }
    },
  );

  it('durably fences the old scope when a contracted me response is followed by a lifecycle transport failure', async () => {
    const database = new RuntimeEvidenceDatabase();
    const armed = await armOnlinePipelineRuntime({ database });
    const oldDraft = {
      ...pendingEvidenceDraft(),
      title: 'F-old partial-authority title',
      assetName: 'F-old partial-authority asset',
      status: 'LOCAL_DRAFT' as const,
    };
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(armed.runtime, {
        principal: me.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A' },
        facilitySelection: {
          status: 'SELECTED', selectedFacilityId: ids.facilityId, pendingFacilityId: null, revision: 3,
        },
        workItems: [],
        selectedWorkLocalId: oldDraft.localId,
        workSelectionRevision: 4,
        cachedWork: null,
        draft: oldDraft,
        draftOrigin: 'CURRENT',
        assignedProjectionState: 'CURRENT',
      }),
    });
    const contractedPrincipal = {
      ...multiFacilityBootstrap.principal,
      assignedFacilityIds: [facilityBId],
      authzVersion: ids.authzVersion + 1,
    };
    const contractedFacility = {
      ...facilityB,
      manifest: { ...facilityB.manifest, authzVersion: ids.authzVersion + 1 },
    };
    const contractedMe = {
      ...me,
      principal: contractedPrincipal,
      facilities: [contractedFacility],
      authorizationRevision: 'fingerprint-v2',
    };
    armed.authoritativeMe.mockResolvedValueOnce(contractedMe as unknown as MobileMeV2Response);
    let releaseBootstrap!: () => void;
    let markBootstrapStarted!: () => void;
    const bootstrapGate = new Promise<void>((resolve) => { releaseBootstrap = resolve; });
    const bootstrapStarted = new Promise<void>((resolve) => { markBootstrapStarted = resolve; });
    armed.authoritativeBootstrap.mockImplementationOnce(async () => {
      markBootstrapStarted();
      await bootstrapGate;
      throw new MobileTransportError();
    });

    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await bootstrapStarted;
      armed.runtime.setOnline(false);
      releaseBootstrap();

      await expect(online).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'STALE_AUTHORIZATION',
        activeFacility: null,
        workItems: [],
        cachedWork: null,
        draft: null,
        assignedProjectionState: 'UNAVAILABLE',
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        lastSuccessfulSync: null,
      });
      expect(armed.database.bootstrapCacheFixture?.quarantined_at).not.toBeNull();
      expect(JSON.stringify(armed.runtime.getSnapshot())).not.toContain(oldDraft.title);
      expect(JSON.stringify(armed.runtime.getSnapshot())).not.toContain(oldDraft.assetName);
    } finally {
      releaseBootstrap();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('fences a partial open-vault graph when contracted me is followed by a bootstrap failure', async () => {
    const database = new RuntimeEvidenceDatabase();
    const oldDraft = {
      ...pendingEvidenceDraft(),
      title: 'F-old partial-resource title',
      assetName: 'F-old partial-resource asset',
      status: 'LOCAL_DRAFT' as const,
    };
    database.authorizationFixture = true;
    database.authorizationPrincipal = cloneJson(multiFacilityBootstrap.principal);
    database.authorizationRevision = ACCOUNT_REVISION_R1;
    database.leaseFixtures.set(ids.facilityId, cloneJson(bootstrap.leases[0]!.lease));
    database.leaseFixtures.set(facilityBId, cloneJson(facilityBLease));
    database.bootstrapCacheFixture = {
      bootstrap_json: JSON.stringify(multiFacilityBootstrap),
      received_monotonic_ms: 900,
      cached_at: oldDraft.updatedAt,
      quarantined_at: null,
      account_access_mode: 'FULL',
      account_access_revision: ACCOUNT_REVISION_R1,
    };
    database.workPayload = JSON.stringify(oldDraft);
    database.workSyncState = 'LOCAL_DRAFT';

    const armed = await armOnlinePipelineRuntime({ database });
    const oldSigner = { destroy: jest.fn() };
    const oldSyncEngine = { drainReady: jest.fn(async () => undefined) };
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      // Simulate a resource graph that opened the vault but lost its in-memory
      // bootstrap before the next authoritative refresh began.
      bootstrap: null,
      signer: oldSigner,
      syncEngine: oldSyncEngine,
      snapshot: readySnapshot(armed.runtime, {
        principal: multiFacilityBootstrap.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A' },
        facilitySelection: {
          status: 'SELECTED', selectedFacilityId: ids.facilityId, pendingFacilityId: null, revision: 3,
        },
        workItems: [],
        selectedWorkLocalId: oldDraft.localId,
        workSelectionRevision: 4,
        cachedWork: null,
        draft: oldDraft,
        draftOrigin: 'CURRENT',
        assignedProjectionState: 'CURRENT',
      }),
    });

    const contractedPrincipal = {
      ...multiFacilityBootstrap.principal,
      assignedFacilityIds: [facilityBId],
      authzVersion: ids.authzVersion + 1,
    };
    armed.authoritativeMe.mockResolvedValueOnce({
      ...me,
      principal: contractedPrincipal,
      facilities: [{
        ...facilityB,
        manifest: { ...facilityB.manifest, authzVersion: ids.authzVersion + 1 },
      }],
    } as unknown as MobileMeV2Response);
    let releaseBootstrap!: () => void;
    let markBootstrapStarted!: () => void;
    let rejectBootstrap!: (error: Error) => void;
    const bootstrapGate = new Promise<void>((resolve, reject) => {
      releaseBootstrap = resolve;
      rejectBootstrap = reject;
    });
    const bootstrapStarted = new Promise<void>((resolve) => { markBootstrapStarted = resolve; });
    armed.authoritativeBootstrap.mockImplementationOnce(async () => {
      markBootstrapStarted();
      await bootstrapGate;
      throw new MobileTransportError();
    });

    const online = armed.runtime.resumeOnline();
    let replacement: ProductionMobileRuntime | null = null;
    try {
      await bootstrapStarted;
      armed.runtime.setForeground(false);
      rejectBootstrap(new MobileTransportError());

      await expect(online).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'STALE_AUTHORIZATION',
        activeFacility: null,
        workItems: [],
        selectedWorkLocalId: null,
        cachedWork: null,
        draft: null,
        assignedProjectionState: 'UNAVAILABLE',
        lastSuccessfulSync: null,
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
      });
      expect(JSON.stringify(armed.runtime.getSnapshot())).not.toContain(oldDraft.title);
      expect(JSON.stringify(armed.runtime.getSnapshot())).not.toContain(oldDraft.assetName);
      expect(armed.database.bootstrapCacheFixture?.quarantined_at).not.toBeNull();
      expect(armed.database.leaseQuarantineAt.size).toBeGreaterThan(0);
      expect((armed.runtime as unknown as { authorization: unknown }).authorization).toBeNull();
      expect((armed.runtime as unknown as { syncEngine: unknown }).syncEngine).toBeNull();
      expect((armed.runtime as unknown as { signer: unknown }).signer).toBeNull();
      expect(oldSigner.destroy).toHaveBeenCalledTimes(1);

      const replacementDatabase = cloneRuntimeEvidenceDatabase(armed.database);
      const slot = armed.vault.vaultId;
      const replacementSecrets = new Map([
        [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
        [`neryth.vault-slot.${slot}`, '11'.repeat(32)],
        ['neryth.active-vault-slot.v1', JSON.stringify({
          version: 2, slot, slots: [slot], offlineDeny: null,
        })],
      ]);
      const replacementFixture = dependencies({ secrets: replacementSecrets });
      const replacementVault = {
        database: replacementDatabase,
        databaseName: 'neryth-partial-resource-replacement.db',
        vaultId: slot,
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock: jest.fn(async () => undefined),
      };
      replacementFixture.dependencies.openVault.mockResolvedValue(replacementVault);
      replacement = new ProductionMobileRuntime(replacementFixture.dependencies);
      replacement.setOnline(false);
      await replacement.start();
      await expect(replacement.unlock()).resolves.toBe(replacementVault);
      expect(replacement.getSnapshot()).toMatchObject({
        phase: 'OFFLINE_NO_CACHE',
        activeFacility: null,
        workItems: [],
        cachedWork: null,
        draft: null,
        assignedProjectionState: 'UNAVAILABLE',
      });
      expect(JSON.stringify(replacement.getSnapshot())).not.toContain(oldDraft.title);
      expect(JSON.stringify(replacement.getSnapshot())).not.toContain(oldDraft.assetName);
    } finally {
      releaseBootstrap();
      await online.catch(() => undefined);
      replacement?.setForeground(false);
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('fences a partial open-vault graph before committing a coherent replacement bootstrap', async () => {
    const database = new RuntimeEvidenceDatabase();
    database.authorizationFixture = true;
    database.authorizationPrincipal = cloneJson(multiFacilityBootstrap.principal);
    database.authorizationRevision = ACCOUNT_REVISION_R1;
    database.leaseFixtures.set(ids.facilityId, cloneJson(bootstrap.leases[0]!.lease));
    database.leaseFixtures.set(facilityBId, cloneJson(facilityBLease));
    database.bootstrapCacheFixture = {
      bootstrap_json: JSON.stringify(multiFacilityBootstrap),
      received_monotonic_ms: 900,
      cached_at: '2026-08-27T09:00:00.000Z',
      quarantined_at: null,
      account_access_mode: 'FULL',
      account_access_revision: ACCOUNT_REVISION_R1,
    };
    const armed = await armOnlinePipelineRuntime({ database });
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      // The vault is live, but its in-memory graph is unavailable at the
      // authority boundary.  A successful response must still take the
      // contraction path before replacing the durable graph.
      bootstrap: null,
      snapshot: readySnapshot(armed.runtime, {
        principal: multiFacilityBootstrap.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A' },
        facilitySelection: {
          status: 'SELECTED', selectedFacilityId: ids.facilityId, pendingFacilityId: null, revision: 3,
        },
      }),
    });
    const contractedPrincipal = {
      ...multiFacilityBootstrap.principal,
      assignedFacilityIds: [facilityBId],
      authzVersion: ids.authzVersion + 1,
    };
    const contractedFacility = {
      ...facilityB,
      manifest: { ...facilityB.manifest, authzVersion: ids.authzVersion + 1 },
    };
    const contractedBootstrap = {
      ...multiFacilityBootstrap,
      principal: contractedPrincipal,
      facilities: [contractedFacility],
      leases: [{
        ...multiFacilityBootstrap.leases.find(({ lease }) => lease.facilityId === facilityBId)!,
        lease: {
          ...facilityBLease,
          leaseId: '00000000-0000-4000-8000-000000000008',
          authzVersion: ids.authzVersion + 1,
        },
        authorizationRevision: 'fingerprint-v2',
        accountAccess: fullAccess,
        accountAccessRevision: ACCOUNT_REVISION_R1,
      }],
      authorizationRevision: 'fingerprint-v2',
    };
    armed.authoritativeMe.mockResolvedValueOnce({
      ...me,
      principal: contractedPrincipal,
      facilities: [contractedFacility],
      authorizationRevision: 'fingerprint-v2',
    } as unknown as MobileMeV2Response);
    armed.authoritativeBootstrap.mockResolvedValueOnce(
      contractedBootstrap as unknown as MobileBootstrapV2Response,
    );
    const cacheWrite = database.deferNextRun(/INSERT INTO runtime_bootstrap_cache/);
    const online = armed.runtime.resumeOnline();
    try {
      await cacheWrite.started;
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'STALE_AUTHORIZATION',
        principal: { authzVersion: ids.authzVersion + 1, assignedFacilityIds: [facilityBId] },
        activeFacility: null,
        facilitySelection: {
          status: 'UNAVAILABLE', selectedFacilityId: null, pendingFacilityId: null, revision: null,
        },
        workItems: [],
        cachedWork: null,
        draft: null,
        assignedProjectionState: 'UNAVAILABLE',
        lastSuccessfulSync: null,
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
      });
      expect(database.bootstrapCacheFixture?.quarantined_at).not.toBeNull();
      expect(database.leaseQuarantineAt.size).toBe(2);

      cacheWrite.release();
      await expect(online).resolves.toBeUndefined();
      expect(JSON.parse(database.bootstrapCacheFixture?.bootstrap_json ?? '{}')).toMatchObject(contractedBootstrap);
      expect(database.bootstrapCacheFixture?.quarantined_at).toBeNull();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'FACILITY_SELECTION_REQUIRED',
        activeFacility: null,
        workItems: [],
        cachedWork: null,
        draft: null,
        assignedProjectionState: 'UNAVAILABLE',
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
      });
    } finally {
      cacheWrite.release();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('fences retained work before publishing an authoritative facility contraction', async () => {
    const database = new RuntimeEvidenceDatabase();
    const oldDraft = {
      ...pendingEvidenceDraft(),
      title: 'F-old private title',
      assetName: 'F-old private asset',
      status: 'LOCAL_DRAFT' as const,
    };
    const oldWork: CachedAssignedWork = {
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
      localId: oldDraft.localId,
      workOrderId: oldDraft.workOrderId,
      baseVersion: oldDraft.baseVersion,
      title: oldDraft.title,
      assetName: oldDraft.assetName,
      checklistItems: oldDraft.checklist.map(({ id, description, expectedCompleted }) => ({
        id, description, expectedCompleted,
      })),
      meteredPartId: oldDraft.meter?.partId ?? null,
      meterExpectedVersion: oldDraft.meter?.expectedVersion ?? null,
      updatedAt: oldDraft.updatedAt,
    };
    database.authorizationFixture = true;
    database.authorizationPrincipal = cloneJson(me.principal);
    database.authorizationRevision = ACCOUNT_REVISION_R1;
    database.leaseFixture = cloneJson(bootstrap.leases[0]!.lease);
    database.leaseFixtures = new Map([[ids.facilityId, cloneJson(bootstrap.leases[0]!.lease)]]);
    database.facilitySelection = {
      company_id: ids.companyId,
      principal_id: ids.principalId,
      authz_version: ids.authzVersion,
      facility_id: ids.facilityId,
      revision: 3,
      updated_at: '2026-08-27T09:00:00.000Z',
    };
    database.workPayload = JSON.stringify(oldDraft);
    database.workSyncState = 'LOCAL_DRAFT';
    database.bootstrapCacheFixture = {
      bootstrap_json: JSON.stringify(bootstrap),
      received_monotonic_ms: 900,
      cached_at: '2026-08-27T09:00:00.000Z',
      quarantined_at: null,
      account_access_mode: 'FULL',
      account_access_revision: ACCOUNT_REVISION_R1,
    };

    const armed = await armOnlinePipelineRuntime({ database });
    const oldSigner = { destroy: jest.fn() };
    const oldSyncEngine = { drainReady: jest.fn(async () => undefined) };
    const oldAuthorization = (armed.runtime as unknown as {
      authorization: unknown;
    }).authorization;
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      bootstrap,
      signer: oldSigner,
      syncEngine: oldSyncEngine,
      snapshot: readySnapshot(armed.runtime, {
        principal: me.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A' },
        facilitySelection: {
          status: 'SELECTED', selectedFacilityId: ids.facilityId, pendingFacilityId: null, revision: 3,
        },
        workItems: [oldWork],
        selectedWorkLocalId: oldWork.localId,
        workSelectionRevision: 4,
        cachedWork: oldWork,
        draft: oldDraft,
        draftOrigin: 'CURRENT',
        assignedProjectionState: 'CURRENT',
      }),
    });

    const contractedPrincipal = {
      ...multiFacilityBootstrap.principal,
      assignedFacilityIds: [facilityBId],
      authzVersion: ids.authzVersion + 1,
    };
    const contractedFacility = {
      ...facilityB,
      manifest: { ...facilityB.manifest, authzVersion: ids.authzVersion + 1 },
    };
    // A rotated authorization graph receives a new lease row. Reusing the
    // quarantined F-new lease ID would model a monotonic-conflict rejection,
    // not the successful retained-work contraction this test is exercising.
    const contractedLease = {
      ...facilityBLease,
      leaseId: '00000000-0000-4000-8000-000000000008',
      authzVersion: ids.authzVersion + 1,
    };
    const contractedBootstrap = {
      ...multiFacilityBootstrap,
      principal: contractedPrincipal,
      facilities: [contractedFacility],
      leases: [{
        ...multiFacilityBootstrap.leases.find(({ lease }) => lease.facilityId === facilityBId)!,
        lease: contractedLease,
        authorizationRevision: 'fingerprint-v2',
        accountAccess: fullAccess,
        accountAccessRevision: ACCOUNT_REVISION_R1,
      }],
      authorizationRevision: 'fingerprint-v2',
    };
    const contractedMe = {
      ...me,
      principal: contractedPrincipal,
      facilities: [contractedFacility],
      authorizationRevision: 'fingerprint-v2',
    };
    armed.authoritativeMe.mockResolvedValue(contractedMe as unknown as MobileMeV2Response);
    armed.authoritativeBootstrap.mockResolvedValue(
      contractedBootstrap as unknown as MobileBootstrapV2Response,
    );

    const cacheWrite = database.deferNextRun(/INSERT INTO runtime_bootstrap_cache/);
    const mutationTransaction = database.deferNextTransaction();
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    const generationBefore = (armed.runtime as unknown as { runtimeGeneration: number }).runtimeGeneration;
    const staleMutationDraft = {
      ...oldDraft,
      title: 'F-old stale mutation must not settle',
      updatedAt: '2026-08-27T09:00:01.000Z',
    };
    const staleMutation = armed.runtime.persistDraft(staleMutationDraft, oldDraft);
    let online: Promise<void> | undefined;
    try {
      await mutationTransaction.started;
      online = armed.runtime.resumeOnline();
      await waitForRuntimeCondition(
        () => observed.some((snapshot) => snapshot.principal?.authzVersion === ids.authzVersion + 1),
        'contracted authoritative identity publication',
      );
      await cacheWrite.started;

      const firstContractedIdentity = observed.find(
        (snapshot) => snapshot.principal?.authzVersion === ids.authzVersion + 1,
      );
      expect(firstContractedIdentity).toMatchObject({
        principal: { authzVersion: ids.authzVersion + 1, assignedFacilityIds: [facilityBId] },
        activeFacility: null,
        facilitySelection: {
          status: 'UNAVAILABLE', selectedFacilityId: null, pendingFacilityId: null, revision: null,
        },
        workItems: [],
        selectedWorkLocalId: null,
        cachedWork: null,
        draft: null,
        assignedProjectionState: 'UNAVAILABLE',
        lastSuccessfulSync: null,
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        leaseExpiresAt: null,
      });
      expect((armed.runtime as unknown as { runtimeGeneration: number }).runtimeGeneration)
        .toBe(generationBefore + 1);
      expect((armed.runtime as unknown as { authorization: unknown }).authorization).toBeNull();
      expect((armed.runtime as unknown as { signer: typeof oldSigner }).signer).toBeNull();
      expect((armed.runtime as unknown as { syncEngine: typeof oldSyncEngine }).syncEngine).toBeNull();
      expect(oldSigner.destroy).toHaveBeenCalledTimes(1);
      expect(oldAuthorization).not.toBeNull();
      expect(database.workPayload).toBe(JSON.stringify(oldDraft));
      expect(database.bootstrapCacheFixture?.bootstrap_json).toBe(JSON.stringify(bootstrap));

      mutationTransaction.release();
      await expect(staleMutation).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
      expect(database.workPayload).toBe(JSON.stringify(oldDraft));

      cacheWrite.release();
      await expect(online).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'FACILITY_SELECTION_REQUIRED',
        activeFacility: null,
        workItems: [],
        cachedWork: null,
        draft: null,
        assignedProjectionState: 'UNAVAILABLE',
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
      });
      expect(database.workPayload).toBe(JSON.stringify(oldDraft));
      expect(database.facilitySelection).toMatchObject({ facility_id: ids.facilityId, authz_version: ids.authzVersion });
    } finally {
      mutationTransaction.release();
      cacheWrite.release();
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('does not republish contracted identity after a synchronous listener lock', async () => {
    const armed = await armOnlinePipelineRuntime();
    const contractedPrincipal = {
      ...multiFacilityBootstrap.principal,
      assignedFacilityIds: [facilityBId],
      authzVersion: ids.authzVersion + 1,
    };
    const contractedFacility = {
      ...facilityB,
      manifest: { ...facilityB.manifest, authzVersion: ids.authzVersion + 1 },
    };
    const contractedBootstrap = {
      ...multiFacilityBootstrap,
      principal: contractedPrincipal,
      facilities: [contractedFacility],
      leases: [{
        ...multiFacilityBootstrap.leases.find(({ lease }) => lease.facilityId === facilityBId)!,
        lease: { ...facilityBLease, authzVersion: ids.authzVersion + 1 },
        authorizationRevision: 'fingerprint-v2',
        accountAccess: fullAccess,
        accountAccessRevision: ACCOUNT_REVISION_R1,
      }],
      authorizationRevision: 'fingerprint-v2',
    };
    armed.authoritativeMe.mockResolvedValue({
      ...contractedBootstrap,
    } as unknown as MobileMeV2Response);
    armed.authoritativeBootstrap.mockResolvedValue(
      contractedBootstrap as unknown as MobileBootstrapV2Response,
    );

    let lockTriggered = false;
    let lockFlight: Promise<void> | null = null;
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => {
      const snapshot = armed.runtime.getSnapshot();
      observed.push(snapshot);
      if (!lockTriggered && snapshot.phase === 'STALE_AUTHORIZATION') {
        lockTriggered = true;
        lockFlight = armed.runtime.lockVault(armed.vault);
      }
    });
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await expect(online).resolves.toBeUndefined();
      await expect(lockFlight).resolves.toBeUndefined();

      const contractedSafeSnapshot = observed.find(
        (snapshot) => snapshot.phase === 'STALE_AUTHORIZATION',
      );
      expect(contractedSafeSnapshot).toMatchObject({
        principal: { authzVersion: ids.authzVersion + 1, assignedFacilityIds: [facilityBId] },
        activeFacility: null,
        workItems: [],
        cachedWork: null,
        draft: null,
        assignedProjectionState: 'UNAVAILABLE',
        lastSuccessfulSync: null,
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
      });
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'LOCKED',
        principal: { authzVersion: ids.authzVersion + 1 },
        activeFacility: null,
        leaseState: 'NO_LEASE',
      });
      expect(armed.runtime.getSnapshot().writeAuthority).not.toBe('FULL');
      expect((armed.runtime as unknown as { authorization: unknown }).authorization).toBeNull();
      expect((armed.runtime as unknown as { syncEngine: unknown }).syncEngine).toBeNull();
    } finally {
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it.each(['lock', 'offline', 'background'] as const)(
    'does not reopen old durable authority after a reentrant contraction %s and offline replacement restart',
    async (reentrantAction) => {
    const database = new RuntimeEvidenceDatabase();
    const oldDraft = {
      ...pendingEvidenceDraft(),
      title: 'F-old restart-only title',
      assetName: 'F-old restart-only asset',
      status: 'LOCAL_DRAFT' as const,
    };
    const oldWork: CachedAssignedWork = {
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
      localId: oldDraft.localId,
      workOrderId: oldDraft.workOrderId,
      baseVersion: oldDraft.baseVersion,
      title: oldDraft.title,
      assetName: oldDraft.assetName,
      checklistItems: oldDraft.checklist.map(({ id, description, expectedCompleted }) => ({
        id, description, expectedCompleted,
      })),
      meteredPartId: oldDraft.meter?.partId ?? null,
      meterExpectedVersion: oldDraft.meter?.expectedVersion ?? null,
      updatedAt: oldDraft.updatedAt,
    };
    database.authorizationFixture = true;
    database.authorizationPrincipal = cloneJson(me.principal);
    database.authorizationRevision = ACCOUNT_REVISION_R1;
    database.authorizationMode = 'FULL';
    database.leaseFixture = cloneJson(bootstrap.leases[0]!.lease);
    database.leaseFixtures = new Map([[ids.facilityId, cloneJson(bootstrap.leases[0]!.lease)]]);
    database.facilitySelection = {
      company_id: ids.companyId,
      principal_id: ids.principalId,
      authz_version: ids.authzVersion,
      facility_id: ids.facilityId,
      revision: 3,
      updated_at: '2026-08-27T09:00:00.000Z',
    };
    database.workPayload = JSON.stringify(oldDraft);
    database.workSyncState = 'LOCAL_DRAFT';
    database.bootstrapCacheFixture = {
      bootstrap_json: JSON.stringify(bootstrap),
      received_monotonic_ms: 900,
      cached_at: '2026-08-27T09:00:00.000Z',
      quarantined_at: null,
      account_access_mode: 'FULL',
      account_access_revision: ACCOUNT_REVISION_R1,
    };

    const armed = await armOnlinePipelineRuntime({ database });
    const oldSigner = { destroy: jest.fn() };
    const oldSyncEngine = { drainReady: jest.fn(async () => undefined) };
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      bootstrap,
      signer: oldSigner,
      syncEngine: oldSyncEngine,
      snapshot: readySnapshot(armed.runtime, {
        principal: me.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A' },
        facilitySelection: {
          status: 'SELECTED', selectedFacilityId: ids.facilityId, pendingFacilityId: null, revision: 3,
        },
        workItems: [oldWork],
        selectedWorkLocalId: oldWork.localId,
        workSelectionRevision: 4,
        cachedWork: oldWork,
        draft: oldDraft,
        draftOrigin: 'CURRENT',
        assignedProjectionState: 'CURRENT',
      }),
    });

    const contractedPrincipal = {
      ...multiFacilityBootstrap.principal,
      assignedFacilityIds: [facilityBId],
      authzVersion: ids.authzVersion + 1,
    };
    const contractedFacility = {
      ...facilityB,
      manifest: { ...facilityB.manifest, authzVersion: ids.authzVersion + 1 },
    };
    const contractedBootstrap = {
      ...multiFacilityBootstrap,
      principal: contractedPrincipal,
      facilities: [contractedFacility],
      leases: [{
        ...multiFacilityBootstrap.leases.find(({ lease }) => lease.facilityId === facilityBId)!,
        lease: { ...facilityBLease, authzVersion: ids.authzVersion + 1 },
        authorizationRevision: 'fingerprint-v2',
        accountAccess: fullAccess,
        accountAccessRevision: ACCOUNT_REVISION_R1,
      }],
      authorizationRevision: 'fingerprint-v2',
    };
    armed.authoritativeMe.mockResolvedValue({
      ...me,
      principal: contractedPrincipal,
      facilities: [contractedFacility],
      authorizationRevision: 'fingerprint-v2',
    } as unknown as MobileMeV2Response);
    armed.authoritativeBootstrap.mockResolvedValue(
      contractedBootstrap as unknown as MobileBootstrapV2Response,
    );

    let releaseLock!: () => void;
    const lockGate = new Promise<void>((resolve) => { releaseLock = resolve; });
    armed.vault.lock.mockImplementation(async () => {
      await lockGate;
      return undefined;
    });
    const firstTransitionRun = database.deferNextRun(
      /UPDATE runtime_bootstrap_cache SET quarantined_at=|INSERT INTO runtime_bootstrap_cache/,
    );
    let firstTransitionStarted = false;
    void firstTransitionRun.started.then(() => { firstTransitionStarted = true; });
    let lockFlight: Promise<void> | null = null;
    let lockTriggered = false;
    const unsubscribe = armed.runtime.subscribe(() => {
      const snapshot = armed.runtime.getSnapshot();
      if (!lockTriggered && snapshot.phase === 'STALE_AUTHORIZATION') {
        lockTriggered = true;
        if (reentrantAction === 'lock') lockFlight = armed.runtime.lockVault(armed.vault);
        else if (reentrantAction === 'offline') armed.runtime.setOnline(false);
        else armed.runtime.setForeground(false);
      }
    });
    let online: Promise<void> | undefined;
    let replacement: ProductionMobileRuntime | null = null;
    let secondTransitionRun: ReturnType<RuntimeEvidenceDatabase['deferNextRun']> | null = null;
    try {
      online = armed.runtime.resumeOnline();
      await waitForRuntimeCondition(() => lockTriggered, 'reentrant contraction lock');

      // One of the two durable transition paths must start before a simulated
      // process death: either the new graph cache write or old-scope quarantine.
      await waitForRuntimeCondition(() => firstTransitionStarted, 'first transition durable run');
      secondTransitionRun = database.deferNextRun(
        firstTransitionRun.sql?.includes('INSERT INTO runtime_bootstrap_cache')
          ? /UPDATE runtime_bootstrap_cache SET quarantined_at=/
          : /INSERT INTO runtime_bootstrap_cache/,
      );
      let secondTransitionStarted = false;
      void secondTransitionRun!.started.then(() => { secondTransitionStarted = true; });
      firstTransitionRun.release();
      await waitForRuntimeCondition(
        () => secondTransitionStarted,
        'second transition durable run',
      );
      const transitionReadback = cloneRuntimeEvidenceDatabase(database);
      expect(
        transitionReadback.bootstrapCacheFixture?.quarantined_at !== null
          || transitionReadback.bootstrapCacheFixture?.bootstrap_json === JSON.stringify(contractedBootstrap),
      ).toBe(true);

      const replacementDatabase = transitionReadback;
      const slot = armed.vault.vaultId;
      const replacementSecrets = new Map([
        [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
        [`neryth.vault-slot.${slot}`, '11'.repeat(32)],
        ['neryth.active-vault-slot.v1', JSON.stringify({
          version: 2, slot, slots: [slot], offlineDeny: null,
        })],
      ]);
      const replacementFixture = dependencies({ secrets: replacementSecrets });
      const provisionedSigner = await DeviceSigningKey.loadOrCreate({
        companyId: ids.companyId,
        principalId: ids.principalId,
        secretStore: replacementFixture.dependencies.secretStore,
        allowCreate: true,
      });
      provisionedSigner.destroy();
      const replacementVault = {
        database: replacementDatabase,
        databaseName: 'neryth-contraction-replacement.db',
        vaultId: slot,
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock: jest.fn(async () => undefined),
      };
      replacementFixture.dependencies.openVault.mockResolvedValue(replacementVault);
      replacement = new ProductionMobileRuntime(replacementFixture.dependencies);
      replacement.setOnline(false);
      await replacement.start();
      expect(replacement.getSnapshot()).toMatchObject({
        phase: 'LOCKED_OFFLINE',
        principal: null,
        writeAuthority: 'UNKNOWN',
      });

      await expect(replacement.unlock()).resolves.toBe(replacementVault);
      expect(replacement.getSnapshot()).toMatchObject({
        phase: 'OFFLINE_NO_CACHE',
        activeFacility: null,
        workItems: [],
        cachedWork: null,
        draft: null,
        assignedProjectionState: 'UNAVAILABLE',
      });
      expect(JSON.stringify(replacement.getSnapshot())).not.toContain(oldDraft.title);
      expect(JSON.stringify(replacement.getSnapshot())).not.toContain(oldDraft.assetName);
      expect((replacement as unknown as { authorization: unknown }).authorization).toBeNull();
      expect((replacement as unknown as { signer: unknown }).signer).toBeNull();
      expect((replacement as unknown as { syncEngine: unknown }).syncEngine).toBeNull();
      expect(replacementDatabase.workPayload).toBe(JSON.stringify(oldDraft));
      expect(replacementDatabase.bootstrapCacheFixture?.quarantined_at).not.toBeNull();

      secondTransitionRun!.release();
      if (reentrantAction !== 'lock') releaseLock();
      await expect(online).resolves.toBeUndefined();
      if (reentrantAction === 'lock') {
        releaseLock();
        await expect(lockFlight).resolves.toBeUndefined();
      }
    } finally {
      firstTransitionRun.release();
      secondTransitionRun?.release();
      releaseLock();
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
      replacement?.setForeground(false);
    }
    },
  );

  it('preserves the exact projection and private authority on an equivalent scope refresh', async () => {
    const database = new RuntimeEvidenceDatabase();
    const draft = { ...pendingEvidenceDraft(), status: 'LOCAL_DRAFT' as const };
    const work: CachedAssignedWork = {
      companyId: draft.companyId,
      principalId: draft.principalId,
      authzVersion: draft.authzVersion,
      facilityId: draft.facilityId,
      localId: draft.localId,
      workOrderId: draft.workOrderId,
      baseVersion: draft.baseVersion,
      title: draft.title,
      assetName: draft.assetName,
      checklistItems: draft.checklist.map(({ id, description, expectedCompleted }) => ({
        id, description, expectedCompleted,
      })),
      meteredPartId: draft.meter?.partId ?? null,
      meterExpectedVersion: draft.meter?.expectedVersion ?? null,
      updatedAt: draft.updatedAt,
    };
    database.authorizationFixture = true;
    database.authorizationPrincipal = cloneJson(multiFacilityBootstrap.principal);
    database.authorizationRevision = ACCOUNT_REVISION_R1;
    database.leaseFixtures.set(ids.facilityId, cloneJson(bootstrap.leases[0]!.lease));
    database.leaseFixtures.set(facilityBId, cloneJson(facilityBLease));
    database.facilitySelection = {
      company_id: ids.companyId,
      principal_id: ids.principalId,
      authz_version: ids.authzVersion,
      facility_id: ids.facilityId,
      revision: 3,
      updated_at: draft.updatedAt,
    };
    database.workPayload = JSON.stringify(draft);
    database.workSyncState = 'LOCAL_DRAFT';

    const armed = await armOnlinePipelineRuntime({ database });
    const oldAuthorization = (armed.runtime as unknown as { authorization: unknown }).authorization;
    const oldSigner = { destroy: jest.fn() };
    const oldSyncEngine = { drainReady: jest.fn(async () => undefined) };
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      signer: oldSigner,
      syncEngine: oldSyncEngine,
      snapshot: readySnapshot(armed.runtime, {
        principal: multiFacilityBootstrap.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A' },
        facilitySelection: {
          status: 'SELECTED', selectedFacilityId: ids.facilityId, pendingFacilityId: null, revision: 3,
        },
        workItems: [work],
        selectedWorkLocalId: work.localId,
        workSelectionRevision: 4,
        cachedWork: work,
        draft,
        draftOrigin: 'CURRENT',
        assignedProjectionState: 'CURRENT',
      }),
    });

    const cacheWrite = database.deferNextRun(/INSERT INTO runtime_bootstrap_cache/);
    const generationBefore = (armed.runtime as unknown as { runtimeGeneration: number }).runtimeGeneration;
    const online = armed.runtime.resumeOnline();
    try {
      await cacheWrite.started;
      expect((armed.runtime as unknown as { runtimeGeneration: number }).runtimeGeneration)
        .toBe(generationBefore);
      expect((armed.runtime as unknown as { authorization: unknown }).authorization).toBe(oldAuthorization);
      expect((armed.runtime as unknown as { signer: typeof oldSigner }).signer).toBe(oldSigner);
      expect((armed.runtime as unknown as { syncEngine: typeof oldSyncEngine }).syncEngine).toBe(oldSyncEngine);
      expect(oldSigner.destroy).not.toHaveBeenCalled();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        principal: { authzVersion: ids.authzVersion, assignedFacilityIds: [ids.facilityId, facilityBId] },
        activeFacility: { id: ids.facilityId },
        facilitySelection: { status: 'SELECTED', selectedFacilityId: ids.facilityId, revision: 3 },
        workItems: [work],
        selectedWorkLocalId: work.localId,
        cachedWork: work,
        draft,
        assignedProjectionState: 'LOADING',
      });
    } finally {
      cacheWrite.release();
      await expect(online).resolves.toBeUndefined();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it.each([
    {
      label: 'FULL to READ_ONLY',
      accountAccess: readOnlyAccess,
      accountAccessRevision: ACCOUNT_REVISION_R2,
      killSwitches: multiFacilityBootstrap.killSwitches,
      leases: [] as typeof multiFacilityBootstrap.leases,
    },
    {
      label: 'FULL revision change',
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R2,
      killSwitches: multiFacilityBootstrap.killSwitches,
      leases: multiFacilityBootstrap.leases.map((entry, index) => ({
        ...entry,
        lease: {
          ...entry.lease,
          leaseId: index === 0
            ? '00000000-0000-4000-8000-000000000008'
            : '00000000-0000-4000-8000-000000000009',
        },
        accountAccessRevision: ACCOUNT_REVISION_R2,
      })),
    },
    {
      label: 'offline writes disabled',
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
      killSwitches: {
        ...multiFacilityBootstrap.killSwitches,
        offlineWritesDisabled: true,
      },
      leases: multiFacilityBootstrap.leases,
    },
  ] as const)('fences private authority synchronously for $label while retaining projection', async ({
    accountAccess, accountAccessRevision, killSwitches, leases,
  }) => {
    const database = new RuntimeEvidenceDatabase();
    const armed = armFacilitySwitchRuntime({ database });
    armed.setSessionAuthority(accountAccess, accountAccessRevision);
    const oldDraft = { ...pendingEvidenceDraft(), status: 'LOCAL_DRAFT' as const };
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(armed.runtime, {
        principal: multiFacilityBootstrap.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A' },
        facilitySelection: {
          status: 'SELECTED', selectedFacilityId: ids.facilityId, pendingFacilityId: null, revision: 3,
        },
        cachedWork: oldDraft,
        draft: oldDraft,
        draftOrigin: 'CURRENT',
        assignedProjectionState: 'CURRENT',
      }),
    });
    const oldSigner = (armed.runtime as unknown as { signer: unknown }).signer;
    const oldAuthorization = (armed.runtime as unknown as { authorization: unknown }).authorization;
    const oldSyncEngine = (armed.runtime as unknown as { syncEngine: unknown }).syncEngine;
    const candidate = {
      ...multiFacilityBootstrap,
      accountAccess,
      accountAccessRevision,
      killSwitches,
      leases,
    } as unknown as MobileBootstrapV2Response;
    armed.authoritativeMe.mockResolvedValueOnce(candidate as unknown as MobileMeV2Response);
    let releaseBootstrap!: () => void;
    let markBootstrapStarted!: () => void;
    const bootstrapGate = new Promise<void>((resolve) => { releaseBootstrap = resolve; });
    const bootstrapStarted = new Promise<void>((resolve) => { markBootstrapStarted = resolve; });
    armed.authoritativeBootstrap.mockImplementationOnce(async () => {
      markBootstrapStarted();
      await bootstrapGate;
      return candidate;
    });

    const online = armed.runtime.resumeOnline();
    try {
      await bootstrapStarted;
      const markerStore = (armed.runtime as unknown as {
        credentialSecretStore: RuntimeTestSecretStore;
      }).credentialSecretStore;
      const encodedMarker = await markerStore.get('neryth.pending-authority.v1', 'PROVISIONING_MARKER');
      expect(encodedMarker).toEqual(expect.any(String));
      expect(JSON.parse(encodedMarker!)).toMatchObject({
        version: 1,
        vaultSlot: armed.vault.vaultId,
        companyId: ids.companyId,
        principalId: ids.principalId,
        accountAccessRevision,
      });
      expect((armed.runtime as unknown as { signer: unknown }).signer).toBeNull();
      expect((armed.runtime as unknown as { authorization: unknown }).authorization).toBeNull();
      expect((armed.runtime as unknown as { syncEngine: unknown }).syncEngine).toBeNull();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        activeFacility: { id: ids.facilityId },
        facilitySelection: { status: 'SELECTED', selectedFacilityId: ids.facilityId },
        cachedWork: oldDraft,
        draft: oldDraft,
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
      });
      expect(oldSigner).not.toBeNull();
      expect(oldAuthorization).not.toBeNull();
      expect(oldSyncEngine).not.toBeNull();

      // Simulate process death before bootstrap/old-scope durable work. The
      // marker must make the old unquarantined cache ineligible for offline
      // unlock, even though its encrypted rows are intentionally retained.
      const replacementDatabase = cloneRuntimeEvidenceDatabase(database);
      const replacementSecrets = new Map([
        [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
        [`neryth.vault-slot.${armed.vault.vaultId}`, '11'.repeat(32)],
        ['neryth.active-vault-slot.v1', JSON.stringify({
          version: 2, slot: armed.vault.vaultId, slots: [armed.vault.vaultId], offlineDeny: null,
        })],
        ['neryth.pending-authority.v1', encodedMarker!],
      ]);
      const replacementFixture = dependencies({ secrets: replacementSecrets });
      const replacementVault = {
        database: replacementDatabase,
        databaseName: 'neryth-fence-only-replacement.db',
        vaultId: armed.vault.vaultId,
        scope: { companyId: ids.companyId, principalId: ids.principalId },
        lock: jest.fn(async () => undefined),
      };
      replacementFixture.dependencies.openVault.mockResolvedValue(replacementVault);
      const replacement = new ProductionMobileRuntime(replacementFixture.dependencies);
      replacement.setOnline(false);
      await replacement.start();
      expect(replacement.getSnapshot()).toMatchObject({
        phase: 'LOCKED_OFFLINE',
        principal: null,
        activeFacility: null,
        workItems: [],
        cachedWork: null,
        draft: null,
        writeAuthority: 'UNKNOWN',
        errorCode: 'MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED',
      });
      await expect(replacement.unlock()).rejects.toThrow('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED');
      expect(replacementFixture.dependencies.openVault).not.toHaveBeenCalled();
      replacement.setForeground(false);
    } finally {
      releaseBootstrap();
      await online.catch(() => undefined);
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it.each([
    ['different vault slot', '10000000-0000-4000-8000-000000000012'],
    ['same vault slot', '10000000-0000-4000-8000-000000000011'],
  ] as const)('keeps one live owner for a pending authority marker across %s runtimes', async (_label, slotB) => {
    const slotA = '10000000-0000-4000-8000-000000000011';
    const state = new Map<string, string>([
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot: slotA, slots: [slotA], offlineDeny: null,
      })],
    ]);
    const wrapSharedStore = (): RuntimeTestSecretStore => ({
      get: async (key: string) => state.get(key) ?? null,
      set: async (key: string, value: string) => { state.set(key, value); },
      remove: async (key: string) => { state.delete(key); },
    });
    const storeA = wrapSharedStore();
    const storeB = wrapSharedStore();
    const candidate = {
      ...multiFacilityBootstrap,
      killSwitches: { ...multiFacilityBootstrap.killSwitches, offlineWritesDisabled: true },
    } as unknown as MobileBootstrapV2Response;
    const runtimeA = armFacilitySwitchRuntime({
      secretStore: storeA,
      credentialStoreProcessScope: state,
      vaultId: slotA,
    });
    runtimeA.authoritativeMe.mockResolvedValueOnce(candidate as unknown as MobileMeV2Response);
    let releaseBootstrap!: () => void;
    let markBootstrapStarted!: () => void;
    const bootstrapGate = new Promise<void>((resolve) => { releaseBootstrap = resolve; });
    const bootstrapStarted = new Promise<void>((resolve) => { markBootstrapStarted = resolve; });
    runtimeA.authoritativeBootstrap.mockImplementationOnce(async () => {
      markBootstrapStarted();
      await bootstrapGate;
      return candidate;
    });
    const onlineA = runtimeA.runtime.resumeOnline();
    const runtimeB = armFacilitySwitchRuntime({
      secretStore: storeB,
      credentialStoreProcessScope: state,
      vaultId: slotB,
    });
    runtimeB.authoritativeMe.mockResolvedValueOnce(candidate as unknown as MobileMeV2Response);
    runtimeB.authoritativeBootstrap.mockResolvedValueOnce(candidate);
    try {
      await bootstrapStarted;
      const markerA = state.get('neryth.pending-authority.v1');
      expect(markerA).toEqual(expect.any(String));
      expect(JSON.parse(markerA!)).toMatchObject({ vaultSlot: slotA });

      // The second live graph has the same wire authority but a different
      // encrypted target. It must fail closed instead of reusing A's nonce
      // and later clearing A's receipt after writing B's database.
      await expect(runtimeB.runtime.resumeOnline()).resolves.toBeUndefined();
      expect(runtimeB.authoritativeBootstrap).not.toHaveBeenCalled();
      expect(state.get('neryth.pending-authority.v1')).toBe(markerA);
      expect(runtimeB.database.bootstrapCacheFixture?.bootstrap_json)
        .toBe(JSON.stringify(multiFacilityBootstrap));

      releaseBootstrap();
      await expect(onlineA).resolves.toBeUndefined();
      expect(state.get('neryth.pending-authority.v1')).toBeUndefined();
    } finally {
      releaseBootstrap();
      await onlineA.catch(() => undefined);
      await stopOnlineTestRuntime(runtimeA.runtime, onlineA);
      await stopOnlineTestRuntime(runtimeB.runtime);
    }
  });

  it('keeps the pending authority marker when the active vault target changes before clear', async () => {
    const slotA = '10000000-0000-4000-8000-000000000011';
    const slotB = '10000000-0000-4000-8000-000000000012';
    const state = new Map<string, string>([
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot: slotA, slots: [slotA], offlineDeny: null,
      })],
    ]);
    const sharedStore: RuntimeTestSecretStore = {
      get: async (key: string) => state.get(key) ?? null,
      set: async (key: string, value: string) => { state.set(key, value); },
      remove: async (key: string) => { state.delete(key); },
    };
    const candidate = {
      ...multiFacilityBootstrap,
      killSwitches: { ...multiFacilityBootstrap.killSwitches, offlineWritesDisabled: true },
    } as unknown as MobileBootstrapV2Response;
    const armed = armFacilitySwitchRuntime({ secretStore: sharedStore, vaultId: slotA });
    armed.authoritativeMe.mockResolvedValueOnce(candidate as unknown as MobileMeV2Response);
    let releaseBootstrap!: () => void;
    let markBootstrapStarted!: () => void;
    const bootstrapGate = new Promise<void>((resolve) => { releaseBootstrap = resolve; });
    const bootstrapStarted = new Promise<void>((resolve) => { markBootstrapStarted = resolve; });
    armed.authoritativeBootstrap.mockImplementationOnce(async () => {
      markBootstrapStarted();
      await bootstrapGate;
      return candidate;
    });
    const online = armed.runtime.resumeOnline();
    try {
      await bootstrapStarted;
      const marker = state.get('neryth.pending-authority.v1');
      expect(marker).toEqual(expect.any(String));

      // The encrypted database that was verified is no longer the active
      // locator target. The old owner must not erase its restart fence.
      state.set('neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot: slotB, slots: [slotA, slotB], offlineDeny: null,
      }));
      releaseBootstrap();
      await expect(online).resolves.toBeUndefined();

      expect(state.get('neryth.pending-authority.v1')).toBe(marker);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'STALE_AUTHORIZATION',
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        errorCode: 'MOBILE_PENDING_AUTHORITY_TARGET_MISMATCH',
      });
      expect(armed.database.bootstrapCacheFixture?.quarantined_at).not.toBeNull();
    } finally {
      releaseBootstrap();
      await online.catch(() => undefined);
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('reconciles an equivalent authority refresh through one combined durable graph transaction', async () => {
    const armed = await armOnlinePipelineRuntime();
    const reconcile = (armed.runtime as unknown as {
      reconcileSessionAuthority(
        session: MemoryAccessSession,
        generation: number,
        accountAccess: typeof fullAccess,
        accountAccessRevision: string,
        lifecycleGuard: () => boolean,
      ): Promise<void>;
    }).reconcileSessionAuthority.bind(armed.runtime);
    const transaction = armed.database.deferNextTransaction();
    let flight: Promise<void> | undefined;
    try {
      flight = reconcile(
        armed.session as unknown as MemoryAccessSession,
        (armed.runtime as unknown as { runtimeGeneration: number }).runtimeGeneration,
        fullAccess,
        ACCOUNT_REVISION_R1,
        () => true,
      );
      await transaction.started;

      // A split persistAuthorization -> persistBootstrapCache implementation
      // would have to commit the first transaction before reaching the cache
      // write.  The combined graph has not emitted any SQL while its one
      // exclusive transaction is held here.
      expect(armed.database.transactionCount).toBe(1);
      expect(armed.database.runs).toHaveLength(0);

      transaction.release();
      await expect(flight).resolves.toBeUndefined();
      const authorizationRun = armed.database.runs.find(({ sql }) => sql.includes('INSERT INTO authorization_snapshot'));
      const cacheRun = armed.database.runs.find(({ sql }) => sql.includes('INSERT INTO runtime_bootstrap_cache'));
      expect(authorizationRun).toBeDefined();
      expect(cacheRun).toBeDefined();
      expect(authorizationRun?.transactionId).toBe(cacheRun?.transactionId);
    } finally {
      transaction.release();
      await flight?.catch(() => undefined);
    }
  });

  it('quarantines the old durable authority when the contracted graph cache write fails', async () => {
    const database = new RuntimeEvidenceDatabase();
    const oldDraft = { ...pendingEvidenceDraft(), status: 'LOCAL_DRAFT' as const };
    database.authorizationFixture = true;
    database.authorizationPrincipal = cloneJson(multiFacilityBootstrap.principal);
    database.authorizationRevision = ACCOUNT_REVISION_R1;
    database.leaseFixtures.set(ids.facilityId, cloneJson(bootstrap.leases[0]!.lease));
    database.leaseFixtures.set(facilityBId, cloneJson(facilityBLease));
    database.facilitySelection = {
      company_id: ids.companyId,
      principal_id: ids.principalId,
      authz_version: ids.authzVersion,
      facility_id: ids.facilityId,
      revision: 3,
      updated_at: oldDraft.updatedAt,
    };
    database.workPayload = JSON.stringify(oldDraft);
    database.workSyncState = 'LOCAL_DRAFT';
    database.bootstrapCacheFixture = {
      bootstrap_json: JSON.stringify(multiFacilityBootstrap),
      received_monotonic_ms: 900,
      cached_at: oldDraft.updatedAt,
      quarantined_at: null,
      account_access_mode: 'FULL',
      account_access_revision: ACCOUNT_REVISION_R1,
    };

    const armed = await armOnlinePipelineRuntime({ database });
    const oldSigner = { destroy: jest.fn() };
    const oldSyncEngine = { drainReady: jest.fn(async () => undefined) };
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      signer: oldSigner,
      syncEngine: oldSyncEngine,
      snapshot: readySnapshot(armed.runtime, {
        principal: multiFacilityBootstrap.principal,
        activeFacility: { id: ids.facilityId, name: 'Vessel A' },
        facilitySelection: {
          status: 'SELECTED', selectedFacilityId: ids.facilityId, pendingFacilityId: null, revision: 3,
        },
        cachedWork: null,
        draft: oldDraft,
      }),
    });
    const contractedPrincipal = {
      ...multiFacilityBootstrap.principal,
      assignedFacilityIds: [facilityBId],
      authzVersion: ids.authzVersion + 1,
    };
    const contractedFacility = {
      ...facilityB,
      manifest: { ...facilityB.manifest, authzVersion: ids.authzVersion + 1 },
    };
    const contractedBootstrap = {
      ...multiFacilityBootstrap,
      principal: contractedPrincipal,
      facilities: [contractedFacility],
      leases: [{
        ...multiFacilityBootstrap.leases.find(({ lease }) => lease.facilityId === facilityBId)!,
        lease: { ...facilityBLease, authzVersion: ids.authzVersion + 1 },
        authorizationRevision: 'fingerprint-v2',
        accountAccess: fullAccess,
        accountAccessRevision: ACCOUNT_REVISION_R1,
      }],
      authorizationRevision: 'fingerprint-v2',
    };
    armed.authoritativeMe.mockResolvedValue(contractedBootstrap as unknown as MobileMeV2Response);
    armed.authoritativeBootstrap.mockResolvedValue(
      contractedBootstrap as unknown as MobileBootstrapV2Response,
    );
    database.failNextRun(/INSERT INTO runtime_bootstrap_cache/, new Error('NEW_GRAPH_PERSIST_FAILED'));

    const online = armed.runtime.resumeOnline();
    try {
      await expect(online).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'STALE_AUTHORIZATION',
        activeFacility: null,
        workItems: [],
        cachedWork: null,
        draft: null,
        assignedProjectionState: 'UNAVAILABLE',
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        lastSuccessfulSync: null,
        errorCode: 'MOBILE_AUTHORIZATION_SCOPE_MISMATCH',
      });
      expect((armed.runtime as unknown as { authorization: unknown }).authorization).toBeNull();
      expect((armed.runtime as unknown as { signer: unknown }).signer).toBeNull();
      expect((armed.runtime as unknown as { syncEngine: unknown }).syncEngine).toBeNull();
      expect(oldSigner.destroy).toHaveBeenCalledTimes(1);
      expect(database.workPayload).toBe(JSON.stringify(oldDraft));
      expect(database.bootstrapCacheFixture?.bootstrap_json).toBe(JSON.stringify(multiFacilityBootstrap));
      expect(database.bootstrapCacheFixture?.quarantined_at).not.toBeNull();
      const locator = await loadActiveVaultSlot(
        (armed.runtime as unknown as { secrets: SecureSecretStore }).secrets,
      );
      expect(locator).toMatchObject({ slot: null, offlineDeny: expect.any(Object) });
    } finally {
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('holds CACHE_POST_LEASE while the post-lease cache write is pending, then completes', async () => {
    const armed = await armOnlinePipelineRuntime();
    const cachePattern = /INSERT INTO runtime_bootstrap_cache/;
    const preLease = armed.database.deferNextRun(cachePattern);
    let postLease: ReturnType<RuntimeEvidenceDatabase['deferNextRun']> | null = null;
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await preLease.started;
      postLease = armed.database.deferNextRun(cachePattern);
      preLease.release();
      await postLease.started;

      expect(armed.runtime.getSnapshot()).toMatchObject({
        onlineSyncState: 'RUNNING',
        onlineStage: 'CACHE_POST_LEASE',
        assignedProjectionState: 'LOADING',
        lastSuccessfulSync: null,
      });
      expect(armed.myWork).not.toHaveBeenCalled();

      postLease.release();
      await expect(online).resolves.toBeUndefined();
      expect(armed.myWork).toHaveBeenCalled();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        onlineSyncState: 'COMPLETE',
        onlineStage: 'COMPLETE',
        assignedProjectionState: 'CURRENT',
      });
      expect(armed.runtime.getSnapshot().lastSuccessfulSync).not.toBeNull();
    } finally {
      preLease.release();
      postLease?.release();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('reports a stale guard return without allowing the pending write to pull or stamp success', async () => {
    const armed = await armOnlinePipelineRuntime();
    const retainedWork: CachedAssignedWork = {
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
      localId: '00000000-0000-4000-8000-000000000034',
      workOrderId: '00000000-0000-4000-8000-000000000035',
      baseVersion: '1',
      title: 'Retained vessel work',
      assetName: 'Bilge pump',
      checklistItems: [],
      meteredPartId: null,
      meterExpectedVersion: null,
      updatedAt: '2026-08-05T00:00:00.000Z',
    };
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(armed.runtime, {
        workItems: [retainedWork],
        cachedWork: retainedWork,
      }),
    });
    const cachePattern = /INSERT INTO runtime_bootstrap_cache/;
    const preLease = armed.database.deferNextRun(cachePattern);
    let postLease: ReturnType<RuntimeEvidenceDatabase['deferNextRun']> | null = null;
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await preLease.started;
      postLease = armed.database.deferNextRun(cachePattern);
      preLease.release();
      await postLease.started;
      expect(armed.runtime.getSnapshot().onlineStage).toBe('CACHE_POST_LEASE');

      armed.runtime.setForeground(false);
      postLease.release();
      await expect(online).resolves.toBeUndefined();

      expect(armed.myWork).not.toHaveBeenCalled();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        onlineSyncState: 'CANCELLED_STALE',
        onlineStage: 'CACHE_POST_LEASE',
        assignedProjectionState: 'STALE',
        lastSuccessfulSync: null,
      });
    } finally {
      preLease.release();
      postLease?.release();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('fences local mutations before authorization cleanup and publishes one terminal outcome after the barrier', async () => {
    const draft = { ...pendingEvidenceDraft(), status: 'LOCAL_DRAFT' as const };
    const database = new RuntimeEvidenceDatabase();
    database.workPayload = JSON.stringify(draft);
    database.workSyncState = 'LOCAL_DRAFT';
    const armed = await armOnlinePipelineRuntime({
      database,
      myWork: jest.fn(async (_facilityId: string, _cursor: string | null) => {
        throw new MobileApiError(403, 'MOBILE_FACILITY_ACCESS_DENIED', 'private detail', null);
      }),
    });
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(armed.runtime, {
        draft,
        draftOrigin: 'RESTORED',
        devices: [{ deviceId: ids.deviceId }],
        deviceListState: 'READY',
        deviceActionDeviceId: ids.deviceId,
      }),
    });
    const originalPayload = database.workPayload;
    const mutationGate = database.deferNextRun(/UPDATE work_item SET base_version=/);
    const mutation = armed.runtime.persistDraft(draft, draft);
    await mutationGate.started;

    // Match only the quarantine transaction, leaving the pre-lease and
    // post-lease bootstrap writes free to complete before my-work rejects.
    const quarantineGate = database.deferNextRun(/UPDATE runtime_bootstrap_cache SET quarantined_at=/);
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await quarantineGate.started;

      // The synchronous fence is visible while durable deny/quarantine is
      // still blocked; no terminal failure may leak through this window.
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'READY',
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        onlineSyncState: 'RUNNING',
        onlineStage: 'ASSIGNED_PULL',
        draftOrigin: 'NONE',
        devices: [],
        deviceListState: 'IDLE',
        deviceActionDeviceId: null,
      });
      expect((armed.runtime as unknown as { authorization: unknown }).authorization).toBeNull();
      expect((armed.runtime as unknown as { signer: unknown }).signer).toBeNull();
      expect((armed.runtime as unknown as { syncEngine: unknown }).syncEngine).toBeNull();
      expect(observed.some((snapshot) => snapshot.onlineSyncState === 'FAILED')).toBe(false);
      expect(observed.some((snapshot) => snapshot.phase === 'STALE_AUTHORIZATION')).toBe(false);

      // A mutation that was already inside SQLite is fenced by the new
      // generation and rolls back when its deferred write resumes.
      mutationGate.release();
      await expect(mutation).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
      expect(database.workPayload).toBe(originalPayload);
      expect(observed.some((snapshot) => snapshot.onlineSyncState === 'FAILED')).toBe(false);
      expect(observed.some((snapshot) => snapshot.phase === 'STALE_AUTHORIZATION')).toBe(false);

      quarantineGate.release();
      await expect(online).resolves.toBeUndefined();
      expect(observed.filter((snapshot) => snapshot.onlineSyncState === 'FAILED')).toHaveLength(1);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'STALE_AUTHORIZATION',
        onlineSyncState: 'FAILED',
        onlineStage: 'ASSIGNED_PULL',
        assignedProjectionState: 'STALE',
        errorCode: 'MOBILE_FACILITY_ACCESS_DENIED',
      });
    } finally {
      mutationGate.release();
      quarantineGate.release();
      await mutation.catch(() => undefined);
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('cancels CACHE_POST_LEASE when connectivity drops before the pending write returns', async () => {
    const armed = await armOnlinePipelineRuntime();
    const cachePattern = /INSERT INTO runtime_bootstrap_cache/;
    const preLease = armed.database.deferNextRun(cachePattern);
    let postLease: ReturnType<RuntimeEvidenceDatabase['deferNextRun']> | null = null;
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await preLease.started;
      postLease = armed.database.deferNextRun(cachePattern);
      preLease.release();
      await postLease.started;

      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: true,
        onlineSyncState: 'RUNNING',
        onlineStage: 'CACHE_POST_LEASE',
        assignedProjectionState: 'LOADING',
        lastSuccessfulSync: null,
      });
      armed.runtime.setOnline(false);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: false,
        phase: 'OFFLINE_NO_CACHE',
        assignedProjectionState: 'UNAVAILABLE',
        errorCode: 'OFFLINE_NO_CACHE',
        lastSuccessfulSync: null,
      });

      postLease.release();
      await expect(online).resolves.toBeUndefined();
      expect(armed.myWork).not.toHaveBeenCalled();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: false,
        phase: 'OFFLINE_NO_CACHE',
        onlineSyncState: 'CANCELLED_STALE',
        onlineStage: 'CACHE_POST_LEASE',
        assignedProjectionState: 'UNAVAILABLE',
        errorCode: 'OFFLINE_NO_CACHE',
        lastSuccessfulSync: null,
      });
      expect(armed.runtime.getSnapshot().onlineSyncState).not.toBe('COMPLETE');
    } finally {
      preLease.release();
      postLease?.release();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it.each([
    {
      label: 'explicit authorization rejection',
      failure: () => new MobileApiError(403, 'MOBILE_FACILITY_ACCESS_DENIED', 'private detail', null),
      expectedCode: 'MOBILE_FACILITY_ACCESS_DENIED',
    },
    {
      label: 'generic authorization scope rejection',
      failure: () => new Error('MOBILE_AUTHORIZATION_SCOPE_MISMATCH'),
      expectedCode: 'MOBILE_AUTHORIZATION_SCOPE_MISMATCH',
    },
  ])('does not swallow a deferred $label after connectivity drops', async ({ failure, expectedCode }) => {
    let releasePull!: () => void;
    let markPullStarted!: () => void;
    const pullStarted = new Promise<void>((resolve) => { markPullStarted = resolve; });
    const pullRelease = new Promise<void>((resolve) => { releasePull = resolve; });
    const myWork = jest.fn(async (_facilityId: string, _cursor: string | null) => {
      markPullStarted();
      await pullRelease;
      throw failure();
    });
    const armed = await armOnlinePipelineRuntime({ myWork });
    const quarantine = armed.database.deferNextRun(/UPDATE runtime_bootstrap_cache SET quarantined_at=/);
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await pullStarted;
      armed.runtime.setOnline(false);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: false,
        phase: 'OFFLINE_NO_CACHE',
        assignedProjectionState: 'UNAVAILABLE',
        onlineSyncState: 'CANCELLED_STALE',
      });

      releasePull();
      await quarantine.started;
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: false,
        phase: 'OFFLINE_NO_CACHE',
        writeAuthority: 'FROZEN',
        onlineSyncState: 'CANCELLED_STALE',
      });
      expect(observed.some((snapshot) => snapshot.phase === 'STALE_AUTHORIZATION')).toBe(false);

      quarantine.release();
      await expect(online).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: false,
        phase: 'STALE_AUTHORIZATION',
        onlineSyncState: 'FAILED',
        assignedProjectionState: 'UNAVAILABLE',
        errorCode: expectedCode,
      });
      expect(observed.filter((snapshot) => snapshot.phase === 'STALE_AUTHORIZATION')).toHaveLength(1);
      expect(armed.database.bootstrapCacheFixture?.quarantined_at).not.toBeNull();
    } finally {
      releasePull();
      quarantine.release();
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('publishes one authorization terminal after connectivity drops during the durable barrier', async () => {
    const myWork = jest.fn(async (_facilityId: string, _cursor: string | null) => {
      throw new MobileApiError(403, 'MOBILE_FACILITY_ACCESS_DENIED', 'private detail', null);
    });
    const armed = await armOnlinePipelineRuntime({ myWork });
    const quarantine = armed.database.deferNextRun(/UPDATE runtime_bootstrap_cache SET quarantined_at=/);
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await quarantine.started;
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: true,
        phase: 'READY',
        writeAuthority: 'FROZEN',
        onlineSyncState: 'RUNNING',
      });

      armed.runtime.setOnline(false);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: false,
        phase: 'OFFLINE_NO_CACHE',
        assignedProjectionState: 'UNAVAILABLE',
        onlineSyncState: 'CANCELLED_STALE',
      });
      expect(observed.some((snapshot) => snapshot.phase === 'STALE_AUTHORIZATION')).toBe(false);

      quarantine.release();
      await expect(online).resolves.toBeUndefined();
      expect(observed.filter((snapshot) => snapshot.phase === 'STALE_AUTHORIZATION')).toHaveLength(1);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: false,
        phase: 'STALE_AUTHORIZATION',
        onlineSyncState: 'FAILED',
        errorCode: 'MOBILE_FACILITY_ACCESS_DENIED',
      });
    } finally {
      quarantine.release();
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it.each([
    {
      label: 'explicit 403',
      failure: () => new MobileApiError(403, 'MOBILE_FACILITY_ACCESS_DENIED', 'private detail', null),
      expectedCode: 'MOBILE_FACILITY_ACCESS_DENIED',
    },
    {
      label: 'generic authorization scope failure',
      failure: () => new Error('MOBILE_AUTHORIZATION_SCOPE_MISMATCH'),
      expectedCode: 'MOBILE_AUTHORIZATION_SCOPE_MISMATCH',
    },
  ])('does not resurrect facility authority while authorization barriers are pending ($label)', async ({
    failure,
    expectedCode,
  }) => {
    let releasePull!: () => void;
    let markPullStarted!: () => void;
    const pullStarted = new Promise<void>((resolve) => { markPullStarted = resolve; });
    const pullRelease = new Promise<void>((resolve) => { releasePull = resolve; });
    const myWork = jest.fn(async (_facilityId: string, _cursor: string | null) => {
      markPullStarted();
      await pullRelease;
      throw failure();
    });
    const armed = await armOnlinePipelineRuntime({ myWork });
    const quarantine = armed.database.deferNextRun(/UPDATE runtime_bootstrap_cache SET quarantined_at=/);
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    let notifyAuthority: () => void = () => undefined;
    const session = armed.session as unknown as {
      subscribeAuthority: (listener: () => void) => () => void;
    };
    session.subscribeAuthority = (listener) => {
      notifyAuthority = listener;
      return () => undefined;
    };
    (armed.runtime as unknown as { bindAuthoritySession(value: unknown): void })
      .bindAuthoritySession(session);
    let online: Promise<void> | undefined;
    let lifecycleJoiner: Promise<void> | undefined;
    let switching: Promise<unknown> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await pullStarted;
      releasePull();
      await quarantine.started;

      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'READY',
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        onlineSyncState: 'RUNNING',
      });
      expect((armed.runtime as unknown as { authorization: unknown }).authorization).toBeNull();
      expect((armed.runtime as unknown as { signer: unknown }).signer).toBeNull();
      expect((armed.runtime as unknown as { syncEngine: unknown }).syncEngine).toBeNull();

      const generationBeforeAuthorityCallback = (armed.runtime as unknown as {
        runtimeGeneration: number;
      }).runtimeGeneration;
      armed.runtime.requireAuthorityRefresh('AUTHORIZATION_CHANGED');
      Object.assign(armed.runtime as unknown as Record<string, unknown>, {
        snapshot: { ...armed.runtime.getSnapshot(), biometricState: 'ENABLED' },
      });
      armed.runtime.requestBiometricPasswordFallback();
      notifyAuthority();
      expect((armed.runtime as unknown as { runtimeGeneration: number }).runtimeGeneration)
        .toBe(generationBeforeAuthorityCallback);
      await expect(armed.runtime.lockVault()).rejects
        .toThrow('MOBILE_SECURITY_TRANSITION_IN_PROGRESS');
      await expect(armed.runtime.unlock()).rejects
        .toThrow('MOBILE_SECURITY_TRANSITION_IN_PROGRESS');
      expect(armed.vault.lock).not.toHaveBeenCalled();

      // A background/foreground joiner may attach to the old flight before
      // its security catch establishes the terminal latch.  It must not
      // restart reconciliation after the deferred 403 publishes its terminal
      // state.
      armed.runtime.setForeground(false);
      lifecycleJoiner = armed.runtime.resumeOnline();
      armed.runtime.setForeground(true);

      const selectionBefore = armed.database.facilitySelection;
      switching = armed.runtime.switchFacility(facilityBId).then(
        () => undefined,
        () => undefined,
      );
      await switching;

      // A security transition owns the runtime until its durable outcome is
      // terminal; facility switching must not install a target lease/signer,
      // publish FULL/VALID, or commit the target selection in this window.
      expect(armed.runtime.getSnapshot()).not.toMatchObject({
        activeFacility: { id: facilityBId },
        writeAuthority: 'FULL',
        leaseState: 'VALID',
      });
      expect((armed.runtime as unknown as { authorization: unknown }).authorization).toBeNull();
      expect((armed.runtime as unknown as { signer: unknown }).signer).toBeNull();
      expect((armed.runtime as unknown as { syncEngine: unknown }).syncEngine).toBeNull();
      expect(armed.database.facilitySelection).toEqual(selectionBefore);
      expect(armed.myWork).toHaveBeenCalledTimes(1);

      quarantine.release();
      await expect(Promise.all([online, lifecycleJoiner])).resolves.toEqual([undefined, undefined]);
      expect(observed.filter((snapshot) => snapshot.phase === 'STALE_AUTHORIZATION')).toHaveLength(1);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'STALE_AUTHORIZATION',
        onlineSyncState: 'FAILED',
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        errorCode: expectedCode,
      });
    } finally {
      releasePull();
      quarantine.release();
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
      await switching?.catch(() => undefined);
    }
  });

  it('does not let a superseded online attempt fence a newer attempt identity', async () => {
    let releasePull!: () => void;
    let markPullStarted!: () => void;
    const pullStarted = new Promise<void>((resolve) => { markPullStarted = resolve; });
    const pullRelease = new Promise<void>((resolve) => { releasePull = resolve; });
    const myWork = jest.fn(async (_facilityId: string, _cursor: string | null) => {
      markPullStarted();
      await pullRelease;
      throw new MobileApiError(403, 'MOBILE_FACILITY_ACCESS_DENIED', 'private detail', null);
    });
    const armed = await armOnlinePipelineRuntime({ myWork });
    const deny = jest.spyOn(
      armed.runtime as unknown as { persistOfflineDeny: (reason: string) => Promise<unknown> },
      'persistOfflineDeny',
    );
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await pullStarted;
      const internal = armed.runtime as unknown as {
        onlineAttempt: unknown;
        snapshot: ReturnType<ProductionMobileRuntime['getSnapshot']>;
      };
      internal.onlineAttempt = { id: 'online-newer', stage: 'ASSIGNED_PULL' };
      internal.snapshot = { ...armed.runtime.getSnapshot(), onlineAttemptId: 'online-newer' };

      releasePull();
      await expect(online).resolves.toBeUndefined();
      expect(deny).not.toHaveBeenCalled();
      expect(armed.runtime.getSnapshot().phase).not.toBe('STALE_AUTHORIZATION');
    } finally {
      releasePull();
      deny.mockRestore();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('does not let a deferred authorization response fence a newer runtime generation', async () => {
    let releasePull!: () => void;
    let markPullStarted!: () => void;
    const pullStarted = new Promise<void>((resolve) => { markPullStarted = resolve; });
    const pullRelease = new Promise<void>((resolve) => { releasePull = resolve; });
    const myWork = jest.fn(async (_facilityId: string, _cursor: string | null) => {
      markPullStarted();
      await pullRelease;
      throw new MobileApiError(403, 'MOBILE_FACILITY_ACCESS_DENIED', 'private detail', null);
    });
    const armed = await armOnlinePipelineRuntime({ myWork });
    const deny = jest.spyOn(
      armed.runtime as unknown as { persistOfflineDeny: (reason: string) => Promise<unknown> },
      'persistOfflineDeny',
    );
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await pullStarted;
      (armed.runtime as unknown as { fenceWriteRuntime(publishState?: boolean): number })
        .fenceWriteRuntime(false);
      releasePull();
      await expect(online).resolves.toBeUndefined();

      expect(deny).not.toHaveBeenCalled();
      expect(armed.database.runs.some(({ sql }) => sql.includes('UPDATE runtime_bootstrap_cache SET quarantined_at='))).toBe(false);
      expect(armed.runtime.getSnapshot()).toMatchObject({ onlineSyncState: 'CANCELLED_STALE' });
      expect(armed.runtime.getSnapshot().phase).not.toBe('STALE_AUTHORIZATION');
    } finally {
      releasePull();
      deny.mockRestore();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('does not swallow a deferred 401 after connectivity drops', async () => {
    let releasePull!: () => void;
    let markPullStarted!: () => void;
    const pullStarted = new Promise<void>((resolve) => { markPullStarted = resolve; });
    const pullRelease = new Promise<void>((resolve) => { releasePull = resolve; });
    const myWork = jest.fn(async (_facilityId: string, _cursor: string | null) => {
      markPullStarted();
      await pullRelease;
      throw new MobileApiError(401, 'MOBILE_AUTHENTICATION_REQUIRED', 'private detail', null);
    });
    const armed = await armOnlinePipelineRuntime({ myWork });
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await pullStarted;
      armed.runtime.setOnline(false);
      releasePull();
      await expect(online).resolves.toBeUndefined();

      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: false,
        phase: 'REAUTHENTICATION_REQUIRED',
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        errorCode: 'REAUTHENTICATION_REQUIRED',
      });
    } finally {
      releasePull();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('keeps facility switching fenced while a 401 terminal refresh barrier is pending', async () => {
    let releasePull!: () => void;
    let markPullStarted!: () => void;
    const pullStarted = new Promise<void>((resolve) => { markPullStarted = resolve; });
    const pullRelease = new Promise<void>((resolve) => { releasePull = resolve; });
    const myWork = jest.fn(async (_facilityId: string, _cursor: string | null) => {
      markPullStarted();
      await pullRelease;
      throw new MobileApiError(401, 'MOBILE_AUTHENTICATION_REQUIRED', 'private detail', null);
    });
    const armed = await armOnlinePipelineRuntime({ myWork });
    const quarantine = armed.database.deferNextRun(/UPDATE runtime_bootstrap_cache SET quarantined_at=/);
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await pullStarted;
      releasePull();
      await quarantine.started;

      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'READY',
        writeAuthority: 'VERIFYING',
        onlineSyncState: 'RUNNING',
      });
      expect((armed.runtime as unknown as { authorization: unknown }).authorization).toBeNull();
      expect((armed.runtime as unknown as { signer: unknown }).signer).toBeNull();
      expect((armed.runtime as unknown as { syncEngine: unknown }).syncEngine).toBeNull();
      const selectionBefore = armed.database.facilitySelection;
      await expect(armed.runtime.switchFacility(facilityBId))
        .rejects.toThrow('MOBILE_SECURITY_TRANSITION_IN_PROGRESS');
      expect(armed.database.facilitySelection).toEqual(selectionBefore);

      quarantine.release();
      await expect(online).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'REAUTHENTICATION_REQUIRED',
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
      });
    } finally {
      releasePull();
      quarantine.release();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it.each([
    {
      label: '403 authorization rejection',
      failure: () => new MobileApiError(403, 'MOBILE_FACILITY_ACCESS_DENIED', 'private detail', null),
      expectedPhase: 'STALE_AUTHORIZATION' as const,
      expectedSyncState: 'FAILED' as const,
      expectedCode: 'MOBILE_FACILITY_ACCESS_DENIED',
    },
    {
      label: '401 authentication rejection',
      failure: () => new MobileApiError(401, 'MOBILE_AUTHENTICATION_REQUIRED', 'private detail', null),
      expectedPhase: 'REAUTHENTICATION_REQUIRED' as const,
      expectedSyncState: 'IDLE' as const,
      expectedCode: 'REAUTHENTICATION_REQUIRED',
    },
  ])('rebinds a deferred $label after cold facility resolution', async ({
    failure,
    expectedPhase,
    expectedSyncState,
    expectedCode,
  }) => {
    let releasePull!: () => void;
    let markPullStarted!: () => void;
    const pullStarted = new Promise<void>((resolve) => { markPullStarted = resolve; });
    const pullRelease = new Promise<void>((resolve) => { releasePull = resolve; });
    const myWork = jest.fn(async (_facilityId: string, _cursor: string | null) => {
      markPullStarted();
      await pullRelease;
      throw failure();
    });
    const armed = await armOnlinePipelineRuntime({ myWork });
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      snapshot: {
        ...armed.runtime.getSnapshot(),
        phase: 'READY',
        activeFacility: null,
        facilitySelection: {
          status: 'REQUIRED', selectedFacilityId: null, pendingFacilityId: null, revision: null,
        },
      },
    });
    const quarantine = armed.database.deferNextRun(/UPDATE runtime_bootstrap_cache SET quarantined_at=/);
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await pullStarted;
      expect(armed.myWork).toHaveBeenCalledWith(ids.facilityId, null, 50);
      expect(armed.runtime.getSnapshot().activeFacility?.id).toBe(ids.facilityId);

      armed.runtime.setOnline(false);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: false,
        phase: 'OFFLINE_NO_CACHE',
        onlineSyncState: 'CANCELLED_STALE',
      });

      releasePull();
      if (expectedPhase === 'STALE_AUTHORIZATION') await quarantine.started;
      quarantine.release();
      await expect(online).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: false,
        phase: expectedPhase,
        onlineSyncState: expectedSyncState,
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        errorCode: expectedCode,
      });
      if (expectedPhase === 'STALE_AUTHORIZATION') {
        expect(armed.database.bootstrapCacheFixture?.quarantined_at).not.toBeNull();
      }
    } finally {
      releasePull();
      quarantine.release();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('keeps an active-facility cached projection stale when connectivity drops', async () => {
    const armed = await armOnlinePipelineRuntime();
    const retainedWork: CachedAssignedWork = {
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
      localId: '00000000-0000-4000-8000-000000000036',
      workOrderId: '00000000-0000-4000-8000-000000000037',
      baseVersion: '1',
      title: 'Cached connectivity boundary',
      assetName: 'Auxiliary pump',
      checklistItems: [],
      meteredPartId: null,
      meterExpectedVersion: null,
      updatedAt: '2026-08-05T00:00:00.000Z',
    };
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(armed.runtime, {
        workItems: [retainedWork],
        cachedWork: retainedWork,
      }),
    });
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));

    try {
      armed.runtime.setOnline(false);

      expect(observed).toHaveLength(1);
      expect(observed[0]).toMatchObject({
        online: false,
        phase: 'OFFLINE_READY',
        assignedProjectionState: 'STALE',
        workItems: [retainedWork],
        cachedWork: retainedWork,
        lastSuccessfulSync: null,
      });
    } finally {
      unsubscribe();
    }
  });

  it('cancels an OFFLINE_NO_CACHE reconnect before its first cache write returns', async () => {
    const armed = await armOnlinePipelineRuntime();
    const cacheWrite = armed.database.deferNextRun(/INSERT INTO runtime_bootstrap_cache/);
    let online: Promise<void> | undefined;
    try {
      armed.runtime.setOnline(false);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'OFFLINE_NO_CACHE',
        assignedProjectionState: 'UNAVAILABLE',
        errorCode: 'OFFLINE_NO_CACHE',
      });

      armed.runtime.setOnline(true);
      online = armed.runtime.resumeOnline();
      await cacheWrite.started;
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: true,
        phase: 'OFFLINE_NO_CACHE',
        onlineSyncState: 'RUNNING',
        assignedProjectionState: 'LOADING',
      });

      armed.runtime.setOnline(false);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: false,
        phase: 'OFFLINE_NO_CACHE',
        onlineSyncState: 'CANCELLED_STALE',
        assignedProjectionState: 'UNAVAILABLE',
        errorCode: 'OFFLINE_NO_CACHE',
        lastSuccessfulSync: null,
      });

      cacheWrite.release();
      await expect(online).resolves.toBeUndefined();
      expect(armed.myWork).not.toHaveBeenCalled();
      expect(armed.runtime.getSnapshot().onlineSyncState).toBe('CANCELLED_STALE');
      expect(armed.runtime.getSnapshot().onlineSyncState).not.toBe('COMPLETE');
      expect(armed.runtime.getSnapshot().lastSuccessfulSync).toBeNull();
    } finally {
      cacheWrite.release();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('cancels an OFFLINE_READY reconnect while retaining the exact facility projection as stale', async () => {
    const armed = await armOnlinePipelineRuntime();
    const retainedWork: CachedAssignedWork = {
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
      localId: '00000000-0000-4000-8000-000000000038',
      workOrderId: '00000000-0000-4000-8000-000000000039',
      baseVersion: '1',
      title: 'Retained reconnect work',
      assetName: 'Emergency pump',
      checklistItems: [],
      meteredPartId: null,
      meterExpectedVersion: null,
      updatedAt: '2026-08-05T00:00:00.000Z',
    };
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      snapshot: readySnapshot(armed.runtime, {
        workItems: [retainedWork],
        cachedWork: retainedWork,
      }),
    });
    const cacheWrite = armed.database.deferNextRun(/INSERT INTO runtime_bootstrap_cache/);
    let online: Promise<void> | undefined;
    try {
      armed.runtime.setOnline(false);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'OFFLINE_READY',
        assignedProjectionState: 'STALE',
      });

      armed.runtime.setOnline(true);
      online = armed.runtime.resumeOnline();
      await cacheWrite.started;
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: true,
        phase: 'OFFLINE_READY',
        onlineSyncState: 'RUNNING',
        assignedProjectionState: 'LOADING',
      });

      armed.runtime.setOnline(false);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: false,
        phase: 'OFFLINE_READY',
        onlineSyncState: 'CANCELLED_STALE',
        assignedProjectionState: 'STALE',
        workItems: [retainedWork],
        cachedWork: retainedWork,
        lastSuccessfulSync: null,
      });

      cacheWrite.release();
      await expect(online).resolves.toBeUndefined();
      expect(armed.myWork).not.toHaveBeenCalled();
      expect(armed.runtime.getSnapshot().onlineSyncState).toBe('CANCELLED_STALE');
      expect(armed.runtime.getSnapshot().onlineSyncState).not.toBe('COMPLETE');
      expect(armed.runtime.getSnapshot().lastSuccessfulSync).toBeNull();
    } finally {
      cacheWrite.release();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it.each([
    ['OFFLINE_NO_CACHE', false] as const,
    ['OFFLINE_READY', true] as const,
  ])('replaces a cancelled %s reconnect after the old flight settles', async (initialPhase, retained) => {
    const database = new RuntimeEvidenceDatabase();
    const retainedWork: CachedAssignedWork = {
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
      localId: '00000000-0000-4000-8000-000000000040',
      workOrderId: '00000000-0000-4000-8000-000000000041',
      baseVersion: '1',
      title: 'Reconnect retained work',
      assetName: 'Generator',
      checklistItems: [],
      meteredPartId: null,
      meterExpectedVersion: null,
      updatedAt: '2026-08-05T00:00:00.000Z',
    };
    if (retained) {
      database.additionalWorkRows.set(retainedWork.localId, {
        payload: JSON.stringify(retainedWork),
        syncState: 'CACHED',
        quarantineReason: null,
        tombstone: false,
      });
    }
    let releaseFirstPull!: () => void;
    let markFirstPullStarted!: () => void;
    const firstPullStarted = new Promise<void>((resolve) => { markFirstPullStarted = resolve; });
    const firstPullRelease = new Promise<void>((resolve) => { releaseFirstPull = resolve; });
    const myWork = jest.fn(async (facilityId: string, cursor: string | null) => {
      if (myWork.mock.calls.length === 1 && facilityId === ids.facilityId) {
        markFirstPullStarted();
        await firstPullRelease;
      }
      return { protocolVersion: 2, schemaVersion: 1, cursor, nextCursor: null, changes: [] };
    });
    const armed = await armOnlinePipelineRuntime({ database, myWork });
    if (retained) {
      Object.assign(armed.runtime as unknown as Record<string, unknown>, {
        snapshot: readySnapshot(armed.runtime, {
          workItems: [retainedWork],
          cachedWork: retainedWork,
        }),
      });
    }
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    let online: Promise<void> | undefined;
    try {
      armed.runtime.setOnline(false);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: initialPhase,
        assignedProjectionState: retained ? 'STALE' : 'UNAVAILABLE',
      });

      armed.runtime.setOnline(true);
      online = armed.runtime.resumeOnline();
      await firstPullStarted;
      const firstAttemptId = armed.runtime.getSnapshot().onlineAttemptId;
      expect(firstAttemptId).not.toBeNull();

      armed.runtime.setOnline(false);
      armed.runtime.setOnline(true);
      releaseFirstPull();
      await waitForRuntimeCondition(
        () => armed.myWork.mock.calls.filter(([facilityId]) => facilityId === ids.facilityId).length === 2,
        'replacement active-facility pull',
      );
      expect(armed.runtime.getSnapshot().onlineAttemptId).not.toBe(firstAttemptId);

      await expect(online).resolves.toBeUndefined();
      expect(armed.myWork.mock.calls.filter(([facilityId]) => facilityId === ids.facilityId)).toHaveLength(2);
      expect(armed.myWork.mock.calls.filter(([facilityId]) => facilityId === facilityBId)).toHaveLength(1);
      expect(observed.filter((snapshot) => snapshot.onlineSyncState === 'COMPLETE')).toHaveLength(1);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: true,
        phase: 'READY',
        onlineSyncState: 'COMPLETE',
        assignedProjectionState: 'CURRENT',
      });
      expect(armed.runtime.getSnapshot().lastSuccessfulSync).not.toBeNull();
    } finally {
      releaseFirstPull();
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it.each([
    ['empty', false, 'OFFLINE_NO_CACHE', 'UNAVAILABLE'] as const,
    ['retained', true, 'OFFLINE_READY', 'STALE'] as const,
  ])('hydrates exact %s assigned projection state during offline unlock', async (
    _label,
    retained,
    expectedPhase,
    expectedProjection,
  ) => {
    const database = new RuntimeEvidenceDatabase();
    const retainedWork: CachedAssignedWork = {
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
      localId: '00000000-0000-4000-8000-000000000042',
      workOrderId: '00000000-0000-4000-8000-000000000043',
      baseVersion: '1',
      title: 'Offline unlock work',
      assetName: 'Main pump',
      checklistItems: [],
      meteredPartId: null,
      meterExpectedVersion: null,
      updatedAt: '2026-08-05T00:00:00.000Z',
    };
    if (retained) {
      database.additionalWorkRows.set(retainedWork.localId, {
        payload: JSON.stringify(retainedWork),
        syncState: 'CACHED',
        quarantineReason: null,
        tombstone: false,
      });
    }
    const armed = await armOnlinePipelineRuntime({ database });
    try {
      armed.runtime.setOnline(false);
      await armed.runtime.lockVault();
      await expect(armed.runtime.unlock()).resolves.toBe(armed.vault);

      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: false,
        phase: expectedPhase,
        assignedProjectionState: expectedProjection,
        ...(retained ? { workItems: [{ localId: retainedWork.localId }] } : { workItems: [] }),
      });
      if (!retained) expect(armed.runtime.getSnapshot().errorCode).toBe('OFFLINE_NO_CACHE');
    } finally {
      await stopOnlineTestRuntime(armed.runtime);
    }
  });

  it('persists full-sync completion and hydrates the exact timestamp after offline relaunch', async () => {
    const database = new RuntimeEvidenceDatabase();
    const armed = await armOnlinePipelineRuntime({ database });
    const expectedTimestamp = '2026-08-05T00:00:00.000Z';
    let online: Promise<void> | undefined;
    let replacement: Awaited<ReturnType<typeof armOnlinePipelineRuntime>> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await expect(online).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        onlineSyncState: 'COMPLETE',
        assignedProjectionState: 'CURRENT',
        lastSuccessfulSync: expectedTimestamp,
      });
      expect(database.syncCheckpoint).toMatchObject({
        company_id: ids.companyId,
        principal_id: ids.principalId,
        authz_version: ids.authzVersion,
        facility_id: ids.facilityId,
        authorization_revision: multiFacilityBootstrap.authorizationRevision,
        last_successful_sync: expectedTimestamp,
      });

      replacement = await armOnlinePipelineRuntime({
        database: cloneRuntimeEvidenceDatabase(database),
      });
      replacement.runtime.setOnline(false);
      await replacement.runtime.lockVault();
      await expect(replacement.runtime.unlock()).resolves.toBe(replacement.vault);
      expect(replacement.runtime.getSnapshot()).toMatchObject({
        online: false,
        lastSuccessfulSync: expectedTimestamp,
      });
    } finally {
      await stopOnlineTestRuntime(armed.runtime, online);
      if (replacement) await stopOnlineTestRuntime(replacement.runtime);
    }
  });

  it('keeps a terminal receipt after assigned-work tombstoning, cold relaunch, and a second reconnect', async () => {
    const database = new RuntimeEvidenceDatabase();
    const receipt = terminalReceiptFor();
    armTerminalReceiptFixture(database, receipt);
    database.workPayload = JSON.stringify({
      companyId: receipt.companyId,
      principalId: receipt.principalId,
      authzVersion: receipt.authzVersion,
      facilityId: receipt.facilityId,
      localId: receipt.localId,
      workOrderId: receipt.workOrderId,
      baseVersion: '1',
      title: 'Completed work',
      assetName: 'Main pump',
      checklistItems: [],
      meteredPartId: null,
      meterExpectedVersion: null,
      updatedAt: receipt.createdAt,
    });
    database.workSyncState = 'APPLIED';
    database.workTombstone = false;
    let tombstoneSent = false;
    const tombstonePage = {
      protocolVersion: 2,
      schemaVersion: 1,
      cursor: null,
      nextCursor: null,
      changes: [{
        sequence: '1',
        changeId: '00000000-0000-4000-8000-000000000025',
        companyId: receipt.companyId,
        facilityId: receipt.facilityId,
        entityType: 'WorkOrder',
        entityId: receipt.workOrderId,
        serverVersion: '2',
        tombstone: true,
        payload: {},
        changedAt: '2026-08-05T00:00:00.000Z',
      }],
    };
    const myWork = jest.fn(async (facilityId: string, cursor: string | null) => {
      if (facilityId === receipt.facilityId && !tombstoneSent) {
        tombstoneSent = true;
        return tombstonePage;
      }
      return { protocolVersion: 2, schemaVersion: 1, cursor, nextCursor: null, changes: [] };
    });
    const armed = await armOnlinePipelineRuntime({ database, myWork });
    let replacement: Awaited<ReturnType<typeof armOnlinePipelineRuntime>> | undefined;
    let reconnect: Promise<void> | undefined;
    try {
      // The durable row starts as a visible assigned projection. The real
      // reconnect pull, rather than a fixture flip, must write its tombstone.
      expect(database.workTombstone).toBe(false);
      armed.runtime.setOnline(false);
      await armed.runtime.lockVault();
      await expect(armed.runtime.unlock()).resolves.toBe(armed.vault);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: false,
        phase: 'OFFLINE_READY',
        workItems: [{ localId: receipt.localId }],
        selectedWorkLocalId: null,
        cachedWork: null,
        terminalWorkReceipt: receipt,
      });

      armed.runtime.setOnline(true);
      const firstReconnect = armed.runtime.resumeOnline();
      await expect(firstReconnect).resolves.toBeUndefined();
      expect(myWork).toHaveBeenCalled();
      expect(database.workTombstone).toBe(true);
      expect(database.runs.some(({ sql }) => sql.includes('UPDATE work_item SET tombstone=1'))).toBe(true);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: true,
        phase: 'READY',
        onlineSyncState: 'COMPLETE',
        workItems: [],
        selectedWorkLocalId: null,
        cachedWork: null,
        draft: null,
        terminalWorkReceipt: receipt,
        lastSuccessfulSync: '2026-08-05T00:00:00.000Z',
      });
      expect(database.syncCheckpoint).toMatchObject({
        company_id: receipt.companyId,
        principal_id: receipt.principalId,
        authz_version: receipt.authzVersion,
        facility_id: receipt.facilityId,
        authorization_revision: receipt.authorizationRevision,
        last_successful_sync: '2026-08-05T00:00:00.000Z',
      });

      // Lock and relaunch against a durable clone after the tombstone has
      // committed. Both offline hydration and a later reconnect must retain
      // only the immutable terminal projection.
      const coldDatabase = cloneRuntimeEvidenceDatabase(database);
      replacement = await armOnlinePipelineRuntime({ database: coldDatabase });
      armed.runtime.setOnline(false);
      await armed.runtime.lockVault();
      await expect(armed.runtime.unlock()).resolves.toBe(armed.vault);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: false,
        phase: 'OFFLINE_READY',
        workItems: [],
        selectedWorkLocalId: null,
        cachedWork: null,
        draft: null,
        terminalWorkReceipt: receipt,
      });

      replacement.runtime.setOnline(false);
      await replacement.runtime.lockVault();
      await expect(replacement.runtime.unlock()).resolves.toBe(replacement.vault);
      expect(replacement.runtime.getSnapshot()).toMatchObject({
        online: false,
        phase: 'OFFLINE_READY',
        workItems: [],
        selectedWorkLocalId: null,
        cachedWork: null,
        draft: null,
        terminalWorkReceipt: receipt,
      });

      replacement.runtime.setOnline(true);
      reconnect = replacement.runtime.resumeOnline();
      await expect(reconnect).resolves.toBeUndefined();
      expect(replacement.runtime.getSnapshot()).toMatchObject({
        online: true,
        phase: 'READY',
        onlineSyncState: 'COMPLETE',
        workItems: [],
        selectedWorkLocalId: null,
        cachedWork: null,
        draft: null,
        terminalWorkReceipt: receipt,
      });
    } finally {
      await stopOnlineTestRuntime(armed.runtime);
      if (replacement) await stopOnlineTestRuntime(replacement.runtime, reconnect);
    }
  });

  it.each([
    ['read failure', (database: RuntimeEvidenceDatabase, _receipt: TerminalWorkReceipt) => {
      database.failNextGetFirst(
        /FROM terminal_work_receipt/,
        new Error('SIMULATED_TERMINAL_RECEIPT_READ_FAILURE'),
      );
    }],
    ['corrupt binding', (database: RuntimeEvidenceDatabase, _receipt: TerminalWorkReceipt) => {
      database.terminalReceiptFixture = {
        ...database.terminalReceiptFixture,
        // Keep the indexed authority scope exact; corrupt the immutable
        // producer binding so journal validation must fail closed.
        work_order_id: '00000000-0000-4000-8000-000000000099',
      };
    }],
  ] as const)('does not publish a fresh checkpoint or COMPLETE when terminal receipt %s', async (
    _label,
    corrupt,
  ) => {
    const database = new RuntimeEvidenceDatabase();
    const receipt = terminalReceiptFor();
    armTerminalReceiptFixture(database, receipt);
    corrupt(database, receipt);
    const armed = await armOnlinePipelineRuntime({ database });
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await expect(online).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        onlineSyncState: 'FAILED',
        phase: 'ERROR',
        lastSuccessfulSync: null,
        terminalWorkReceipt: null,
      });
      expect(armed.runtime.getSnapshot().onlineSyncState).not.toBe('COMPLETE');
      expect(observed.some((snapshot) => snapshot.onlineSyncState === 'COMPLETE')).toBe(false);
      expect(database.syncCheckpoint).toBeNull();
    } finally {
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('fences an online A receipt read before a public A-to-B switch and never re-publishes A', async () => {
    const database = new RuntimeEvidenceDatabase();
    const receipt = terminalReceiptFor();
    armTerminalReceiptFixture(database, receipt);
    const armed = await armOnlinePipelineRuntime({ database });
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    let online: Promise<void> | undefined;
    let switching: Promise<unknown> | undefined;
    let receiptRead: ReturnType<RuntimeEvidenceDatabase['deferNextGetFirst']> | undefined;
    try {
      armed.runtime.setOnline(false);
      await armed.runtime.lockVault();
      await expect(armed.runtime.unlock()).resolves.toBe(armed.vault);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'OFFLINE_READY',
        activeFacility: { id: ids.facilityId },
        terminalWorkReceipt: receipt,
        lastSuccessfulSync: null,
      });
      expect(database.syncCheckpoint).toBeNull();

      // Start the old facility's online pipeline first. Its exact terminal
      // receipt read remains in flight while the public switch fences A.
      receiptRead = database.deferNextGetFirst(/FROM terminal_work_receipt/);
      armed.runtime.setOnline(true);
      online = armed.runtime.resumeOnline();
      await receiptRead.started;

      const switchStart = observed.length;
      switching = armed.runtime.switchFacility(facilityBId);
      // The switch is public and fences A synchronously. Drop connectivity
      // before its independent completion can schedule a detached B pull.
      armed.runtime.setOnline(false);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        facilitySelection: { status: 'SWITCHING', pendingFacilityId: facilityBId },
        terminalWorkReceipt: null,
        lastSuccessfulSync: null,
      });
      expect(database.syncCheckpoint).toBeNull();

      receiptRead.release();
      await expect(online).resolves.toBeUndefined();
      await expect(switching).resolves.toMatchObject({
        outcome: 'SWITCHED',
        facilityId: facilityBId,
      });
      const postSwitchSnapshots = observed.slice(switchStart);
      expect(postSwitchSnapshots.every((snapshot) => snapshot.terminalWorkReceipt === null)).toBe(true);
      expect(postSwitchSnapshots.some((snapshot) => snapshot.onlineSyncState === 'COMPLETE')).toBe(false);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        activeFacility: { id: facilityBId },
        terminalWorkReceipt: null,
        lastSuccessfulSync: null,
      });
      expect(database.syncCheckpoint).toBeNull();
    } finally {
      receiptRead?.release();
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
      await switching?.catch(() => undefined);
    }
  });

  it.each([
    ['lockVault', (runtime: ProductionMobileRuntime) => runtime.lockVault()],
    ['logout', (runtime: ProductionMobileRuntime) => runtime.logout()],
    ['authorization refresh', (runtime: ProductionMobileRuntime) => {
      runtime.requireAuthorityRefresh('AUTHORIZATION_CHANGED');
    }],
    ['device revoke', (runtime: ProductionMobileRuntime) => runtime.handleAuthorityEvent('DEVICE_REVOKED')],
  ] as const)('public %s synchronously clears a terminal receipt and fences a late refresh', async (
    _label,
    trigger,
  ) => {
    const database = new RuntimeEvidenceDatabase();
    const receipt = terminalReceiptFor();
    armTerminalReceiptFixture(database, receipt);
    const armed = await armOnlinePipelineRuntime({ database });
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    let receiptRead: ReturnType<RuntimeEvidenceDatabase['deferNextGetFirst']> | undefined;
    let online: Promise<void> | undefined;
    let securityFlight: Promise<unknown> | undefined;
    try {
      // Establish the exact A receipt through the public offline hydration
      // path; no private snapshot publication is used as a precondition.
      armed.runtime.setOnline(false);
      await armed.runtime.lockVault();
      await expect(armed.runtime.unlock()).resolves.toBe(armed.vault);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'OFFLINE_READY',
        activeFacility: { id: ids.facilityId },
        terminalWorkReceipt: receipt,
      });

      // The old A online attempt owns a deferred receipt read. Each public
      // security path below must fence it before the read can resolve.
      receiptRead = database.deferNextGetFirst(/FROM terminal_work_receipt/);
      armed.runtime.setOnline(true);
      online = armed.runtime.resumeOnline();
      await receiptRead.started;

      const fenceStart = observed.length;
      securityFlight = Promise.resolve(trigger(armed.runtime));
      expect(armed.runtime.getSnapshot().terminalWorkReceipt).toBeNull();

      receiptRead.release();
      await expect(securityFlight).resolves.toBeUndefined();
      await expect(online).resolves.toBeUndefined();

      const postFenceSnapshots = observed.slice(fenceStart);
      expect(postFenceSnapshots.every((snapshot) => snapshot.terminalWorkReceipt === null)).toBe(true);
      expect(postFenceSnapshots.some((snapshot) => snapshot.onlineSyncState === 'COMPLETE')).toBe(false);
      expect(armed.runtime.getSnapshot().terminalWorkReceipt).toBeNull();
      expect(database.syncCheckpoint).toBeNull();
    } finally {
      receiptRead?.release();
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
      await securityFlight?.catch(() => undefined);
    }
  });

  it('does not hydrate a checkpoint from another authority partition', async () => {
    const scope: {
      company_id: string;
      principal_id: string;
      authz_version: number;
      facility_id: string;
      authorization_revision: string;
      last_successful_sync: string;
    } = {
      company_id: ids.companyId,
      principal_id: ids.principalId,
      authz_version: ids.authzVersion,
      facility_id: ids.facilityId,
      authorization_revision: multiFacilityBootstrap.authorizationRevision,
      last_successful_sync: '2026-08-05T00:00:00.000Z',
    };
    const mismatches: [string, Partial<typeof scope>][] = [
      ['company', { company_id: 'foreign-company' }],
      ['principal', { principal_id: 'foreign-principal' }],
      ['future authz version', { authz_version: ids.authzVersion + 1 }],
      ['facility', { facility_id: facilityBId }],
      ['authorization revision', { authorization_revision: 'future-authorization-revision' }],
      ['future timestamp', { last_successful_sync: '2026-08-06T00:00:00.000Z' }],
      ['malformed timestamp', { last_successful_sync: 'not-an-iso-timestamp' }],
    ];

    for (const [label, mismatch] of mismatches) {
      const database = new RuntimeEvidenceDatabase();
      database.syncCheckpoint = { ...scope, ...mismatch };
      const armed = await armOnlinePipelineRuntime({ database });
      try {
        armed.runtime.setOnline(false);
        await armed.runtime.lockVault();
        await expect(armed.runtime.unlock()).resolves.toBe(armed.vault);
        expect(armed.runtime.getSnapshot().lastSuccessfulSync).toBeNull();
      } finally {
        await stopOnlineTestRuntime(armed.runtime);
      }
      expect(label).toBeTruthy();
    }
  });

  it('fails closed when the checkpoint readback does not expose the committed row', async () => {
    const database = new RuntimeEvidenceDatabase();
    database.syncCheckpointPersistenceVisible = false;
    const armed = await armOnlinePipelineRuntime({ database });
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await expect(online).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        onlineSyncState: 'FAILED',
        phase: 'ERROR',
        errorCode: 'MOBILE_LAST_SUCCESSFUL_SYNC_PERSISTENCE_FAILED',
        lastSuccessfulSync: null,
      });
      expect(armed.runtime.getSnapshot().onlineSyncState).not.toBe('COMPLETE');
    } finally {
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('does not publish COMPLETE when ownership changes after checkpoint persistence starts', async () => {
    const database = new RuntimeEvidenceDatabase();
    const checkpointWrite = database.deferNextRun(/INSERT INTO runtime_sync_checkpoint/);
    const armed = await armOnlinePipelineRuntime({ database });
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await checkpointWrite.started;
      armed.runtime.setOnline(false);
      checkpointWrite.release();
      await expect(online).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot().onlineSyncState).not.toBe('COMPLETE');
      expect(armed.runtime.getSnapshot().lastSuccessfulSync).toBeNull();
      expect(database.syncCheckpoint).toBeNull();
    } finally {
      checkpointWrite.release();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('keeps retained work unavailable rather than CURRENT when the online projection is unusable', async () => {
    const database = new RuntimeEvidenceDatabase();
    const retainedWork: CachedAssignedWork = {
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
      localId: '00000000-0000-4000-8000-000000000044',
      workOrderId: '00000000-0000-4000-8000-000000000045',
      baseVersion: '1',
      title: 'Retained unavailable work',
      assetName: 'Auxiliary generator',
      checklistItems: [],
      meteredPartId: null,
      meterExpectedVersion: null,
      updatedAt: '2026-08-05T00:00:00.000Z',
    };
    database.additionalWorkRows.set(retainedWork.localId, {
      payload: JSON.stringify(retainedWork),
      syncState: 'CACHED',
      quarantineReason: null,
      tombstone: false,
    });
    const unusableProjection = {
      snapshot: true as const,
      projection: 'OWN_REQUEST' as const,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      workOrderId: retainedWork.workOrderId,
      baseVersion: '2',
      title: retainedWork.title,
      assetName: retainedWork.assetName,
      checklistItems: [],
      meteredPartId: null,
      expectedVersion: null,
      updatedAt: '2026-08-05T00:00:01.000Z',
      authzVersion: ids.authzVersion,
    };
    const myWork = jest.fn(async (facilityId: string, cursor: string | null) => ({
      protocolVersion: 2,
      schemaVersion: 1,
      cursor,
      nextCursor: null,
      changes: facilityId === ids.facilityId ? [{
        sequence: '1',
        changeId: '00000000-0000-4000-8000-000000000046',
        companyId: ids.companyId,
        facilityId,
        entityType: 'WorkOrder' as const,
        entityId: retainedWork.workOrderId,
        serverVersion: '2',
        tombstone: false,
        payload: unusableProjection,
        changedAt: '2026-08-05T00:00:01.000Z',
      }] : [],
    }));
    const armed = await armOnlinePipelineRuntime({ database, myWork });
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await expect(online).resolves.toBeUndefined();

      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'ASSIGNED_WORK_UNAVAILABLE',
        onlineSyncState: 'COMPLETE',
        assignedProjectionState: 'STALE',
        errorCode: 'ASSIGNED_WORK_PROJECTION_UNAVAILABLE',
        workItems: [{ localId: retainedWork.localId }],
      });
      expect(armed.runtime.getSnapshot().lastSuccessfulSync).toBeNull();
      expect(armed.runtime.getSnapshot().assignedProjectionState).not.toBe('CURRENT');
    } finally {
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('allows an explicit online retry from an ordinary recoverable ERROR snapshot', async () => {
    const armed = await armOnlinePipelineRuntime();
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      snapshot: {
        ...armed.runtime.getSnapshot(),
        phase: 'ERROR',
        online: true,
        onlineSyncState: 'FAILED',
        assignedProjectionState: 'UNAVAILABLE',
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        errorCode: 'MOBILE_TRANSPORT_ERROR',
      },
    });
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await expect(online).resolves.toBeUndefined();

      expect(armed.myWork).toHaveBeenCalled();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: true,
        phase: 'READY',
        onlineSyncState: 'COMPLETE',
        assignedProjectionState: 'CURRENT',
        errorCode: null,
      });
    } finally {
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('blocks selection-required online reconciliation without claiming completion', async () => {
    const armed = await armOnlinePipelineRuntime();
    armed.database.facilitySelection = null;
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await expect(online).resolves.toBeUndefined();

      expect(armed.myWork).not.toHaveBeenCalled();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        onlineSyncState: 'BLOCKED',
        onlineStage: 'FACILITY_RESOLVE',
        assignedProjectionState: 'UNAVAILABLE',
        lastSuccessfulSync: null,
      });
      expect(armed.runtime.getSnapshot().onlineSyncState).not.toBe('COMPLETE');
    } finally {
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('blocks ACCESS_DISABLED reconciliation after publishing its terminal authorization state', async () => {
    const armed = await armOnlinePipelineRuntime();
    const disabledMe = {
      ...multiFacilityBootstrap,
      killSwitches: { ...multiFacilityBootstrap.killSwitches, mobileAccessDisabled: true },
    };
    const disabledBootstrap = {
      ...multiFacilityBootstrap,
      killSwitches: { ...multiFacilityBootstrap.killSwitches, mobileAccessDisabled: true },
    };
    armed.authoritativeMe.mockResolvedValue(disabledMe as unknown as MobileMeV2Response);
    armed.authoritativeBootstrap.mockResolvedValue(
      disabledBootstrap as unknown as MobileBootstrapV2Response,
    );
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await expect(online).resolves.toBeUndefined();

      expect(armed.myWork).not.toHaveBeenCalled();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'ACCESS_DISABLED',
        onlineSyncState: 'BLOCKED',
        onlineStage: 'AUTHORIZATION_LOAD',
        assignedProjectionState: 'UNAVAILABLE',
        errorCode: 'MOBILE_ACCESS_DISABLED',
        lastSuccessfulSync: null,
      });
      expect(armed.runtime.getSnapshot().onlineSyncState).not.toBe('COMPLETE');
    } finally {
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('blocks an incomplete authority refresh without pulling assigned work', async () => {
    const armed = await armOnlinePipelineRuntime();
    armed.setSessionAuthority(readOnlyAccess, ACCOUNT_REVISION_R2);
    armed.authoritativeMe.mockResolvedValue({
      ...multiFacilityBootstrap,
      accountAccess: readOnlyAccess,
      accountAccessRevision: ACCOUNT_REVISION_R2,
    } as unknown as MobileMeV2Response);
    armed.authoritativeBootstrap.mockResolvedValue({
      ...multiFacilityBootstrap,
      accountAccess: readOnlyAccess,
      accountAccessRevision: ACCOUNT_REVISION_R2,
      leases: [],
    } as unknown as MobileBootstrapV2Response);
    armed.runtime.requireAuthorityRefresh('AUTHORIZATION_CHANGED');
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await expect(online).resolves.toBeUndefined();

      expect(armed.myWork).not.toHaveBeenCalled();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        onlineSyncState: 'BLOCKED',
        onlineStage: 'AUTHORIZATION_LOAD',
        assignedProjectionState: 'UNAVAILABLE',
        writeAuthority: 'FROZEN',
        lastSuccessfulSync: null,
      });
      expect(armed.runtime.getSnapshot().onlineSyncState).not.toBe('COMPLETE');
    } finally {
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('blocks an incomplete authority refresh while retaining cached assigned work as stale', async () => {
    const armed = await armOnlinePipelineRuntime();
    const retainedWork: CachedAssignedWork = {
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
      localId: '00000000-0000-4000-8000-000000000030',
      workOrderId: '00000000-0000-4000-8000-000000000031',
      baseVersion: '1',
      title: 'Retained authority view',
      assetName: 'Main engine',
      checklistItems: [],
      meteredPartId: null,
      meterExpectedVersion: null,
      updatedAt: '2026-08-05T00:00:00.000Z',
    };
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      snapshot: {
        ...armed.runtime.getSnapshot(),
        workItems: [retainedWork],
        cachedWork: retainedWork,
        selectedWorkLocalId: retainedWork.localId,
      },
    });
    armed.setSessionAuthority(readOnlyAccess, ACCOUNT_REVISION_R2);
    armed.authoritativeMe.mockResolvedValue({
      ...multiFacilityBootstrap,
      accountAccess: readOnlyAccess,
      accountAccessRevision: ACCOUNT_REVISION_R2,
    } as unknown as MobileMeV2Response);
    armed.authoritativeBootstrap.mockResolvedValue({
      ...multiFacilityBootstrap,
      accountAccess: readOnlyAccess,
      accountAccessRevision: ACCOUNT_REVISION_R2,
      leases: [],
    } as unknown as MobileBootstrapV2Response);
    armed.runtime.requireAuthorityRefresh('AUTHORIZATION_CHANGED');
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await expect(online).resolves.toBeUndefined();

      expect(armed.myWork).not.toHaveBeenCalled();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        onlineSyncState: 'BLOCKED',
        onlineStage: 'AUTHORIZATION_LOAD',
        assignedProjectionState: 'STALE',
        workItems: [retainedWork],
        cachedWork: retainedWork,
        lastSuccessfulSync: null,
      });
      expect(armed.runtime.getSnapshot().onlineSyncState).not.toBe('COMPLETE');
    } finally {
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('fails a missing API at authoritative-session load instead of leaving an online attempt running', async () => {
    const armed = await armOnlinePipelineRuntime();
    (armed.runtime as unknown as {
      dependencies: { createApi: (session: unknown) => unknown };
    }).dependencies.createApi = () => null;
    Object.assign(armed.runtime as unknown as Record<string, unknown>, { api: null });
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await expect(online).resolves.toBeUndefined();

      expect(armed.myWork).not.toHaveBeenCalled();
      expect(observed.filter((snapshot) => snapshot.onlineSyncState === 'FAILED')).toHaveLength(1);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'ERROR',
        onlineSyncState: 'FAILED',
        onlineStage: 'AUTHORITATIVE_SESSION',
        assignedProjectionState: 'UNAVAILABLE',
        errorCode: 'MOBILE_RUNTIME_NOT_BOOTSTRAPPED',
        lastSuccessfulSync: null,
      });
      expect(armed.runtime.getSnapshot().onlineSyncState).not.toBe('RUNNING');
    } finally {
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('publishes explicit authorization failure only after durable quarantine releases', async () => {
    const myWork = jest.fn(async (_facilityId: string, _cursor: string | null) => {
      throw new MobileApiError(403, 'MOBILE_FACILITY_ACCESS_DENIED', 'private detail', null);
    });
    const armed = await armOnlinePipelineRuntime({ myWork });
    const quarantine = armed.database.deferNextRun(/UPDATE runtime_bootstrap_cache SET quarantined_at=/);
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await quarantine.started;

      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'READY', writeAuthority: 'FROZEN', leaseState: 'NO_LEASE', onlineSyncState: 'RUNNING',
      });
      expect((armed.runtime as unknown as { authorization: unknown }).authorization).toBeNull();
      expect((armed.runtime as unknown as { signer: unknown }).signer).toBeNull();
      expect((armed.runtime as unknown as { syncEngine: unknown }).syncEngine).toBeNull();
      expect(observed.some((snapshot) => snapshot.onlineSyncState === 'FAILED')).toBe(false);
      expect(observed.some((snapshot) => snapshot.phase === 'STALE_AUTHORIZATION')).toBe(false);

      quarantine.release();
      await expect(online).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'STALE_AUTHORIZATION',
        onlineSyncState: 'FAILED',
        onlineStage: 'ASSIGNED_PULL',
        assignedProjectionState: 'UNAVAILABLE',
        errorCode: 'MOBILE_FACILITY_ACCESS_DENIED',
      });
    } finally {
      quarantine.release();
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('publishes assigned-work unavailability as one terminal failed outcome', async () => {
    const myWork = jest.fn(async (_facilityId: string, _cursor: string | null) => {
      throw new MobileApiError(404, 'MOBILE_ASSIGNED_WORK_NOT_FOUND', 'private detail', null);
    });
    const armed = await armOnlinePipelineRuntime({ myWork });
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await expect(online).resolves.toBeUndefined();

      expect(observed.filter((snapshot) => snapshot.onlineSyncState === 'FAILED')).toHaveLength(1);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'ASSIGNED_WORK_UNAVAILABLE',
        onlineSyncState: 'FAILED',
        onlineStage: 'ASSIGNED_PULL',
        assignedProjectionState: 'UNAVAILABLE',
        errorCode: 'ASSIGNED_WORK_PROJECTION_UNAVAILABLE',
      });
    } finally {
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('publishes authorization-scope failure only after quarantine releases', async () => {
    const myWork = jest.fn(async (_facilityId: string, _cursor: string | null) => {
      throw new Error('MOBILE_AUTHORIZATION_SCOPE_MISMATCH');
    });
    const armed = await armOnlinePipelineRuntime({ myWork });
    const quarantine = armed.database.deferNextRun(/UPDATE runtime_bootstrap_cache SET quarantined_at=/);
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await quarantine.started;

      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'READY', writeAuthority: 'FROZEN', leaseState: 'NO_LEASE', onlineSyncState: 'RUNNING',
      });
      expect((armed.runtime as unknown as { authorization: unknown }).authorization).toBeNull();
      expect((armed.runtime as unknown as { signer: unknown }).signer).toBeNull();
      expect((armed.runtime as unknown as { syncEngine: unknown }).syncEngine).toBeNull();
      expect(observed.some((snapshot) => snapshot.onlineSyncState === 'FAILED')).toBe(false);
      expect(observed.some((snapshot) => snapshot.phase === 'STALE_AUTHORIZATION')).toBe(false);

      quarantine.release();
      await expect(online).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'STALE_AUTHORIZATION',
        onlineSyncState: 'FAILED',
        onlineStage: 'ASSIGNED_PULL',
        assignedProjectionState: 'UNAVAILABLE',
        errorCode: 'MOBILE_AUTHORIZATION_SCOPE_MISMATCH',
      });
    } finally {
      quarantine.release();
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('attempts and confirms SQLite quarantine when explicit deny persistence fails', async () => {
    const myWork = jest.fn(async (_facilityId: string, _cursor: string | null) => {
      throw new MobileApiError(403, 'MOBILE_FACILITY_ACCESS_DENIED', 'private detail', null);
    });
    const armed = await armOnlinePipelineRuntime({ myWork });
    const deny = jest.spyOn(
      armed.runtime as unknown as { persistOfflineDeny: (reason: string) => Promise<unknown> },
      'persistOfflineDeny',
    ).mockRejectedValue(new Error('private deny token detail'));
    const quarantine = armed.database.deferNextRun(/UPDATE runtime_bootstrap_cache SET quarantined_at=/);
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await quarantine.started;

      expect(deny).toHaveBeenCalledWith('EXPLICIT_AUTH_REJECTION');
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'READY', writeAuthority: 'FROZEN', leaseState: 'NO_LEASE', onlineSyncState: 'RUNNING',
      });
      expect(observed.some((snapshot) => snapshot.onlineSyncState === 'FAILED')).toBe(false);

      quarantine.release();
      await expect(online).resolves.toBeUndefined();
      expect(armed.database.bootstrapCacheFixture?.quarantined_at).not.toBeNull();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'STALE_AUTHORIZATION',
        onlineSyncState: 'FAILED',
        assignedProjectionState: 'UNAVAILABLE',
        errorCode: 'MOBILE_FACILITY_ACCESS_DENIED',
      });
      expect(JSON.stringify(armed.runtime.getSnapshot())).not.toContain('private deny token detail');
    } finally {
      quarantine.release();
      deny.mockRestore();
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('keeps explicit authorization terminal safe when quarantine fails but deny readback succeeds', async () => {
    const myWork = jest.fn(async (_facilityId: string, _cursor: string | null) => {
      throw new MobileApiError(403, 'MOBILE_FACILITY_ACCESS_DENIED', 'private detail', null);
    });
    const armed = await armOnlinePipelineRuntime({ myWork });
    armed.database.failNextRun(
      /UPDATE runtime_bootstrap_cache SET quarantined_at=/,
      new Error('private SQLite detail'),
    );
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await expect(online).resolves.toBeUndefined();

      const secretStore = (armed.runtime as unknown as {
        dependencies: { secretStore: RuntimeTestSecretStore };
      }).dependencies.secretStore;
      expect(await loadActiveVaultSlot(secretStore)).toMatchObject({
        slot: null,
        offlineDeny: { reason: 'EXPLICIT_AUTH_REJECTION' },
      });
      expect(armed.database.bootstrapCacheFixture?.quarantined_at).toBeNull();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'STALE_AUTHORIZATION',
        onlineSyncState: 'FAILED',
        assignedProjectionState: 'UNAVAILABLE',
        errorCode: 'MOBILE_FACILITY_ACCESS_DENIED',
      });
    } finally {
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it.each([
    {
      label: 'explicit rejection',
      failure: () => new MobileApiError(403, 'MOBILE_FACILITY_ACCESS_DENIED', 'private detail', null),
    },
    {
      label: 'generic authorization scope failure',
      failure: () => new Error('MOBILE_AUTHORIZATION_SCOPE_MISMATCH'),
    },
  ])('enters bounded recovery instead of false stale authorization when both barriers fail ($label)', async ({ failure }) => {
    const myWork = jest.fn(async (_facilityId: string, _cursor: string | null) => {
      throw failure();
    });
    const armed = await armOnlinePipelineRuntime({ myWork });
    const deny = jest.spyOn(
      armed.runtime as unknown as { persistOfflineDeny: (reason: string) => Promise<unknown> },
      'persistOfflineDeny',
    ).mockRejectedValue(new Error('private deny token detail'));
    armed.database.failNextRun(
      /UPDATE runtime_bootstrap_cache SET quarantined_at=/,
      new Error('private SQLite detail'),
    );
    const nativeFence = (armed.runtime as unknown as {
      dependencies: { logoutIntentFence: RuntimeTestLogoutIntentFence };
    }).dependencies.logoutIntentFence as unknown as {
      begin: jest.Mock;
      read: jest.Mock;
    };
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await expect(online).resolves.toBeUndefined();

      expect(deny).toHaveBeenCalled();
      expect(nativeFence.begin).toHaveBeenCalledTimes(1);
      expect(nativeFence.read).toHaveBeenCalled();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'LOGOUT_RECOVERY_REQUIRED',
        onlineSyncState: 'IDLE',
        writeAuthority: 'FROZEN',
        leaseState: 'NO_LEASE',
        errorCode: 'MOBILE_AUTHORITY_PERSISTENCE_FAILED',
      });
      expect((armed.runtime as unknown as { logoutFenced: boolean }).logoutFenced).toBe(true);
      expect((armed.runtime as unknown as { authorization: unknown }).authorization).toBeNull();
      expect((armed.runtime as unknown as { signer: unknown }).signer).toBeNull();
      expect((armed.runtime as unknown as { syncEngine: unknown }).syncEngine).toBeNull();
      expect(observed.some((snapshot) => snapshot.phase === 'STALE_AUTHORIZATION')).toBe(false);
      expect(JSON.stringify(armed.runtime.getSnapshot())).not.toContain('private deny token detail');
      expect(JSON.stringify(armed.runtime.getSnapshot())).not.toContain('private SQLite detail');
      await expect(armed.runtime.signIn({
        workspace: 'acme',
        identifier: 'tech@example.com',
        password: 'secret',
      })).rejects.toThrow('MOBILE_LOGOUT_RECOVERY_REQUIRED');

      const capturedReceipt = await nativeFence.read.mock.results[0]!.value;
      expect(capturedReceipt).toEqual(expect.objectContaining({
        version: 1,
        nonce: expect.any(String),
      }));
      const replacement = new ProductionMobileRuntime(
        (armed.runtime as unknown as { dependencies: MobileRuntimeDependencies }).dependencies,
      );
      await replacement.start();
      expect(replacement.getSnapshot()).toMatchObject({
        phase: 'LOGOUT_RECOVERY_REQUIRED',
        writeAuthority: 'FROZEN',
      });
      expect((replacement as unknown as {
        logoutIntentReceipt: { version: number; nonce: string } | null;
      }).logoutIntentReceipt).toEqual(capturedReceipt);
      replacement.setForeground(false);
    } finally {
      deny.mockRestore();
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('publishes ordinary transport failure after offline hydration instead of before it', async () => {
    const armed = await armOnlinePipelineRuntime();
    armed.authoritativeMe.mockRejectedValueOnce(new MobileTransportError());
    const hydration = armed.database.deferNextGetAll(/FROM work_item/);
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    let online: Promise<void> | undefined;
    try {
      online = armed.runtime.resumeOnline();
      await hydration.started;

      expect(armed.runtime.getSnapshot().onlineSyncState).toBe('RUNNING');
      expect(observed.some((snapshot) => snapshot.onlineSyncState === 'FAILED')).toBe(false);

      hydration.release();
      await expect(online).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        online: false,
        onlineSyncState: 'FAILED',
        onlineStage: 'AUTHORITATIVE_SESSION',
        errorCode: 'MOBILE_TRANSPORT_UNAVAILABLE',
      });
    } finally {
      hydration.release();
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
    }
  });

  it('pulls assigned work when selection confirm races a refreshed lease authorization load', async () => {
    const refreshedIssuedAt = '2026-08-05T00:01:00.000Z';
    const refreshedExpiresAt = '2026-08-05T00:10:00.000Z';
    const refreshedLeaseIds = new Map([
      [ids.facilityId, '00000000-0000-4000-8000-000000000008'],
      [facilityBId, '00000000-0000-4000-8000-000000000009'],
    ]);
    const refreshedLeaseFor = (requestedFacilityId: string) => {
      const entry = multiFacilityBootstrap.leases.find(({ lease }) => lease.facilityId === requestedFacilityId)!;
      return {
        ...entry,
        lease: {
          ...entry.lease,
          leaseId: refreshedLeaseIds.get(requestedFacilityId)!,
          issuedAt: refreshedIssuedAt,
          expiresAt: refreshedExpiresAt,
        },
      };
    };
    let firstRefresh = true;
    let releasePriorRefresh!: () => void;
    const priorRefresh = new Promise<void>((resolve) => { releasePriorRefresh = resolve; });
    let priorRefreshStarted!: () => void;
    const priorRefreshStartedPromise = new Promise<void>((resolve) => { priorRefreshStarted = resolve; });
    const refreshLease = jest.fn(async (requestedFacilityId: string) => {
      if (firstRefresh && requestedFacilityId === ids.facilityId) {
        firstRefresh = false;
        priorRefreshStarted();
        await priorRefresh;
      }
      return refreshedLeaseFor(requestedFacilityId);
    });
    const armed = await armOnlinePipelineRuntime({ refreshLease });
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    const priorOnline = armed.runtime.resumeOnline();
    await priorRefreshStartedPromise;

    // The switch is confirmed against the still-valid cached B lease while
    // the prior A online flight is in its refreshLease await. Its detached
    // replacement then receives the rotated B lease whose issuedAt is newer
    // than the cached principal. This is the native select-confirm ordering.
    const switching = armed.runtime.switchFacility(facilityBId);

    try {
      await expect(switching).resolves.toMatchObject({
        outcome: 'SWITCHED', facilityId: facilityBId, revision: 2,
      });
      releasePriorRefresh();
      await expect(priorOnline).resolves.toBeUndefined();
      await waitForRuntimeCondition(
        () => armed.myWork.mock.calls.some(([facilityId]) => facilityId === facilityBId),
        'refreshed lease replacement assigned-work pull',
      );

      expect(observed.some((snapshot) => snapshot.onlineStage === 'ASSIGNED_PULL')).toBe(true);
      expect(armed.myWork).toHaveBeenCalledWith(facilityBId, null, 50);
      expect(armed.myWork).toHaveBeenCalledTimes(2);
      expect(armed.myWork.mock.calls.filter(([facilityId]) => facilityId === facilityBId)).toHaveLength(1);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        activeFacility: { id: facilityBId },
        facilitySelection: { status: 'SELECTED', selectedFacilityId: facilityBId, revision: 2 },
        onlineSyncState: 'COMPLETE',
        assignedProjectionState: 'CURRENT',
      });
      expect(armed.runtime.getSnapshot().lastSuccessfulSync).not.toBeNull();
    } finally {
      releasePriorRefresh();
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, priorOnline);
      await switching.catch(() => undefined);
    }
  });

  it.each(['offline', 'stale-generation'] as const)(
    'does not pull after a successful switch when the detached resume guard is %s',
    async (guard) => {
      const armed = armFacilitySwitchRuntime();
      const myWork = jest.fn(async (_facilityId: string, cursor: string | null) => ({
        protocolVersion: 2, schemaVersion: 1, cursor, nextCursor: null, changes: [],
      }));
      const loadedSigner = { destroy: jest.fn() };
      const signerLoad = jest.spyOn(DeviceSigningKey, 'loadOrCreate').mockResolvedValue(loadedSigner as never);
      const onlineMe = multiFacilityBootstrap as unknown as MobileMeV2Response;
      const onlineBootstrap = multiFacilityBootstrap as unknown as MobileBootstrapV2Response;
      armed.authoritativeMe.mockResolvedValue(onlineMe);
      armed.authoritativeBootstrap.mockResolvedValue(onlineBootstrap);
      (armed.runtime as unknown as {
        dependencies: { createApi: (session: unknown) => unknown };
      }).dependencies.createApi = () => ({
        me: armed.authoritativeMe,
        bootstrap: armed.authoritativeBootstrap,
        myWork,
        logout: jest.fn(async () => undefined),
      });
      Object.assign(armed.runtime as unknown as Record<string, unknown>, {
        api: {
          me: armed.authoritativeMe,
          bootstrap: armed.authoritativeBootstrap,
          myWork,
          logout: jest.fn(async () => undefined),
        },
        snapshot: {
          ...armed.runtime.getSnapshot(),
          phase: 'FACILITY_SELECTION_REQUIRED',
          online: guard !== 'offline',
          principal: multiFacilityBootstrap.principal,
          activeFacility: null,
          facilitySelection: {
            status: 'REQUIRED', selectedFacilityId: null, pendingFacilityId: null, revision: null,
          },
          workItems: [], selectedWorkLocalId: null, workSelectionRevision: null,
          cachedWork: null, draft: null, writeAuthority: 'FROZEN', leaseState: 'NO_LEASE',
          leaseExpiresAt: null, lastSuccessfulSync: null, errorCode: null,
        },
        authorization: null,
        signer: null,
        syncEngine: null,
        evidencePlaintextCleanupConfirmed: true,
      });
      armed.database.facilitySelection = null;
      let generationFenced = false;
      const unsubscribe = guard === 'stale-generation'
        ? armed.runtime.subscribe(() => {
          const snapshot = armed.runtime.getSnapshot();
          if (!generationFenced && snapshot.activeFacility?.id === facilityBId
            && snapshot.facilitySelection.status === 'SELECTED') {
            generationFenced = true;
            (armed.runtime as unknown as { fenceWriteRuntime(): number }).fenceWriteRuntime();
          }
        })
        : () => undefined;

      try {
        await expect(armed.runtime.switchFacility(facilityBId)).resolves.toMatchObject({
          outcome: 'SWITCHED', facilityId: facilityBId, revision: 1,
        });
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(myWork).not.toHaveBeenCalled();
        expect(armed.runtime.getSnapshot().lastSuccessfulSync).toBeNull();
      } finally {
        unsubscribe();
        signerLoad.mockRestore();
      }
    },
  );

  it('fails closed when an external resume waits through a switch that goes offline', async () => {
    let releaseCleaner!: () => void;
    let cleanerStarted!: () => void;
    const cleanerStartedPromise = new Promise<void>((resolve) => { cleanerStarted = resolve; });
    const cleanerRelease = new Promise<void>((resolve) => { releaseCleaner = resolve; });
    const armed = armFacilitySwitchRuntime({
      queryCleaner: async () => { cleanerStarted(); await cleanerRelease; },
    });
    const myWork = jest.fn(async (_facilityId: string, cursor: string | null) => ({
      protocolVersion: 2, schemaVersion: 1, cursor, nextCursor: null, changes: [],
    }));
    (armed.runtime as unknown as {
      dependencies: { createApi: (session: unknown) => unknown };
    }).dependencies.createApi = () => ({
      me: armed.authoritativeMe,
      bootstrap: armed.authoritativeBootstrap,
      myWork,
      logout: jest.fn(async () => undefined),
    });
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      api: {
        me: armed.authoritativeMe,
        bootstrap: armed.authoritativeBootstrap,
        myWork,
        logout: jest.fn(async () => undefined),
      },
    });

    const switching = armed.runtime.switchFacility(facilityBId);
    await cleanerStartedPromise;
    const waitingResume = armed.runtime.resumeOnline();
    armed.runtime.setOnline(false);
    releaseCleaner();

    await expect(Promise.all([switching, waitingResume])).resolves.toBeDefined();
    expect(armed.authoritativeMe).not.toHaveBeenCalled();
    expect(armed.authoritativeBootstrap).not.toHaveBeenCalled();
    expect(myWork).not.toHaveBeenCalled();
    expect(armed.runtime.getSnapshot().lastSuccessfulSync).toBeNull();
  });

  it.each(['target authorization', 'query cleanup', 'selection CAS'] as const)(
    'restores the prior facility runtime after a %s failure',
    async (failure) => {
      const database = new RuntimeEvidenceDatabase();
      const armed = armFacilitySwitchRuntime({
        database,
        ...(failure === 'query cleanup'
          ? { queryCleaner: async () => { throw new Error('SIMULATED_QUERY_CLEANUP_FAILURE'); } }
          : {}),
      });
      const draft = pendingEvidenceDraft();
      Object.assign(armed.runtime as unknown as Record<string, unknown>, {
        snapshot: { ...armed.runtime.getSnapshot(), cachedWork: draft, draft },
      });
      if (failure === 'target authorization') database.unavailableLeaseFacilities.add(facilityBId);
      if (failure === 'selection CAS') database.facilitySelectionFail = true;

      await expect(armed.runtime.switchFacility(facilityBId)).rejects.toThrow();

      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'READY',
        activeFacility: { id: ids.facilityId },
        facilitySelection: { status: 'SELECTED', selectedFacilityId: ids.facilityId, revision: 1 },
        cachedWork: { facilityId: ids.facilityId },
        draft: { facilityId: ids.facilityId },
        writeAuthority: 'FULL',
      });
      expect(database.facilitySelection).toMatchObject({ facility_id: ids.facilityId, revision: 1 });
    },
  );

  it('never restores the old view over a newer revoke while target verification is in flight', async () => {
    let releaseCleaner!: () => void;
    let cleanerStarted!: () => void;
    const cleanerStartedPromise = new Promise<void>((resolve) => { cleanerStarted = resolve; });
    const cleanerRelease = new Promise<void>((resolve) => { releaseCleaner = resolve; });
    const armed = armFacilitySwitchRuntime({
      queryCleaner: async () => { cleanerStarted(); await cleanerRelease; },
    });
    const switching = armed.runtime.switchFacility(facilityBId);
    await cleanerStartedPromise;
    (armed.runtime as unknown as { fenceWriteRuntime(): number }).fenceWriteRuntime();
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      bootstrap: {
        ...multiFacilityBootstrap,
        principal: { ...multiFacilityBootstrap.principal, assignedFacilityIds: [ids.facilityId], authzVersion: 8 },
      },
    });
    (armed.runtime as unknown as { publish(value: unknown): void }).publish({
      phase: 'STALE_AUTHORIZATION', activeFacility: null, cachedWork: null, draft: null,
      writeAuthority: 'FROZEN', errorCode: 'MOBILE_AUTHORIZATION_CHANGED',
    });
    releaseCleaner();

    await expect(switching).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    expect(armed.runtime.getSnapshot()).toMatchObject({
      phase: 'STALE_AUTHORIZATION', activeFacility: null, writeAuthority: 'FROZEN',
    });
    expect(armed.database.facilitySelection).toMatchObject({ facility_id: ids.facilityId, revision: 1 });
  });

  it('does not publish or restore stale state when authority changes during the selection transaction', async () => {
    const database = new RuntimeEvidenceDatabase();
    // Facility switching now loads the exact terminal receipt in its own
    // exclusive read before the selection CAS. Release that read first, then
    // arm the gate for the transaction whose stale result must be fenced.
    const receiptRead = database.deferNextTransaction();
    const armed = armFacilitySwitchRuntime({ database });
    const switching = armed.runtime.switchFacility(facilityBId);
    await receiptRead.started;
    receiptRead.release();
    const transaction = database.deferNextTransaction();
    await transaction.started;
    (armed.runtime as unknown as { fenceWriteRuntime(): number }).fenceWriteRuntime();
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      bootstrap: {
        ...multiFacilityBootstrap,
        principal: { ...multiFacilityBootstrap.principal, assignedFacilityIds: [ids.facilityId], authzVersion: 8 },
      },
    });
    (armed.runtime as unknown as { publish(value: unknown): void }).publish({
      phase: 'STALE_AUTHORIZATION', activeFacility: null, cachedWork: null, draft: null,
      writeAuthority: 'FROZEN', errorCode: 'MOBILE_AUTHORIZATION_CHANGED',
    });
    transaction.release();

    await expect(switching).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    expect(armed.runtime.getSnapshot()).toMatchObject({ phase: 'STALE_AUTHORIZATION', activeFacility: null });
    expect(database.facilitySelection).toMatchObject({
      authz_version: 7, facility_id: facilityBId, revision: 2,
    });
  });

  it.each([
    'AUTHORIZATION_CHANGED',
    'DEVICE_REVOKED',
    'KILL_SWITCH_CHANGED',
  ] as const)('defers %s during a switch and requires a real authority refresh before FULL returns', async (eventType) => {
    let releaseCleaner!: () => void;
    let cleanerStarted!: () => void;
    const cleanerStartedPromise = new Promise<void>((resolve) => { cleanerStarted = resolve; });
    const cleanerRelease = new Promise<void>((resolve) => { releaseCleaner = resolve; });
    const armed = armFacilitySwitchRuntime({
      queryCleaner: async () => { cleanerStarted(); await cleanerRelease; },
    });
    const loadedSigner = { destroy: jest.fn() };
    const signerLoad = jest.spyOn(DeviceSigningKey, 'loadOrCreate').mockResolvedValue(loadedSigner as never);
    const observedWriteAuthority: string[] = [];
    armed.runtime.subscribe(() => observedWriteAuthority.push(armed.runtime.getSnapshot().writeAuthority));

    const switching = armed.runtime.switchFacility(facilityBId);
    await cleanerStartedPromise;
    armed.runtime.requireAuthorityRefresh(eventType);
    const refresh = armed.runtime.resumeOnline();
    releaseCleaner();

    await expect(switching).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    expect(armed.runtime.getSnapshot().writeAuthority).not.toBe('FULL');
    await expect(refresh).resolves.toBeUndefined();
    expect(armed.authoritativeMe).toHaveBeenCalledTimes(1);
    expect(armed.authoritativeBootstrap).toHaveBeenCalledTimes(1);
    expect(armed.runtime.getSnapshot()).toMatchObject({
      phase: 'READY',
      activeFacility: { id: ids.facilityId },
      facilitySelection: { status: 'SELECTED', selectedFacilityId: ids.facilityId },
      writeAuthority: 'FULL',
    });
    expect(observedWriteAuthority.at(-1)).toBe('FULL');
    signerLoad.mockRestore();
  });

  it.each(['transport failure', 'READ_ONLY', 'revoked kill switch'] as const)(
    'keeps authority frozen when a deferred security refresh ends in %s',
    async (outcome) => {
      const armed = armFacilitySwitchRuntime();
      if (outcome === 'transport failure') {
        armed.authoritativeMe.mockRejectedValueOnce(new MobileTransportError());
      } else if (outcome === 'READ_ONLY') {
        armed.authoritativeMe.mockResolvedValueOnce({
          ...multiFacilityBootstrap,
          accountAccess: readOnlyAccess, accountAccessRevision: ACCOUNT_REVISION_R2,
        });
        armed.authoritativeBootstrap.mockResolvedValueOnce({
          ...multiFacilityBootstrap,
          accountAccess: readOnlyAccess,
          accountAccessRevision: ACCOUNT_REVISION_R2,
          leases: [],
        });
      } else {
        armed.authoritativeMe.mockResolvedValueOnce({
          ...multiFacilityBootstrap,
          killSwitches: { ...me.killSwitches, mobileAccessDisabled: true },
        });
        armed.authoritativeBootstrap.mockResolvedValueOnce({
          ...multiFacilityBootstrap,
          killSwitches: { ...bootstrap.killSwitches, mobileAccessDisabled: true },
        });
      }

      armed.runtime.requireAuthorityRefresh('AUTHORIZATION_CHANGED');
      await armed.runtime.resumeOnline();

      expect(armed.authoritativeMe).toHaveBeenCalledTimes(1);
      if (outcome !== 'transport failure') expect(armed.authoritativeBootstrap).toHaveBeenCalledTimes(1);
      expect(armed.runtime.getSnapshot().writeAuthority).not.toBe('FULL');
      if (outcome === 'READ_ONLY') {
        expect(armed.runtime.getSnapshot()).toMatchObject({ writeAuthority: 'FROZEN' });
      } else if (outcome === 'revoked kill switch') {
        expect(armed.runtime.getSnapshot()).toMatchObject({ phase: 'ACCESS_DISABLED' });
      } else {
        expect(armed.runtime.getSnapshot()).toMatchObject({ online: false });
      }
    },
  );

  it.each([
    'AUTHORIZATION_CHANGED',
    'DEVICE_REVOKED',
    'KILL_SWITCH_CHANGED',
  ] as const)('preserves %s across background lock and refreshes authority before unlock can publish FULL', async (eventType) => {
    const armed = armFacilitySwitchRuntime();
    const loadedSigner = { destroy: jest.fn() };
    const signerLoad = jest.spyOn(DeviceSigningKey, 'loadOrCreate').mockResolvedValue(loadedSigner as never);
    const meCallsAtFullPublish: number[] = [];
    armed.runtime.subscribe(() => {
      if (armed.runtime.getSnapshot().writeAuthority === 'FULL') {
        meCallsAtFullPublish.push(armed.authoritativeMe.mock.calls.length);
      }
    });

    armed.runtime.requireAuthorityRefresh(eventType);
    armed.runtime.setForeground(false);
    await armed.runtime.lockVault(armed.vault);
    expect(armed.runtime.getSnapshot().writeAuthority).toBe('VERIFYING');
    armed.runtime.setForeground(true);
    await expect(armed.runtime.unlock()).resolves.toBe(armed.vault);

    expect(armed.authoritativeMe).toHaveBeenCalledTimes(1);
    expect(armed.authoritativeBootstrap).toHaveBeenCalledTimes(1);
    expect(meCallsAtFullPublish.length).toBeGreaterThan(0);
    expect(new Set(meCallsAtFullPublish)).toEqual(new Set([1]));
    expect(armed.runtime.getSnapshot()).toMatchObject({ phase: 'READY', writeAuthority: 'FULL' });
    signerLoad.mockRestore();
  });

  it.each(['READ_ONLY', 'revoked kill switch'] as const)(
    'never restores stale FULL after a locked pending refresh resolves to %s',
    async (outcome) => {
      const armed = armFacilitySwitchRuntime();
      const loadedSigner = { destroy: jest.fn() };
      const signerLoad = jest.spyOn(DeviceSigningKey, 'loadOrCreate').mockResolvedValue(loadedSigner as never);
      const fullPublications: string[] = [];
      armed.runtime.subscribe(() => {
        if (armed.runtime.getSnapshot().writeAuthority === 'FULL') fullPublications.push('FULL');
      });
      if (outcome === 'READ_ONLY') {
        armed.setSessionAuthority(readOnlyAccess, ACCOUNT_REVISION_R2);
        armed.authoritativeMe.mockResolvedValueOnce({
          ...multiFacilityBootstrap,
          accountAccess: readOnlyAccess, accountAccessRevision: ACCOUNT_REVISION_R2,
        });
        armed.authoritativeBootstrap.mockResolvedValueOnce({
          ...multiFacilityBootstrap,
          accountAccess: readOnlyAccess,
          accountAccessRevision: ACCOUNT_REVISION_R2,
          leases: [],
        });
      } else {
        armed.authoritativeMe.mockResolvedValueOnce({
          ...multiFacilityBootstrap,
          killSwitches: { ...me.killSwitches, mobileAccessDisabled: true },
        });
        armed.authoritativeBootstrap.mockResolvedValueOnce({
          ...multiFacilityBootstrap,
          killSwitches: { ...bootstrap.killSwitches, mobileAccessDisabled: true },
        });
      }

      armed.runtime.requireAuthorityRefresh('AUTHORIZATION_CHANGED');
      armed.runtime.setForeground(false);
      await armed.runtime.lockVault(armed.vault);
      armed.runtime.setForeground(true);
      await armed.runtime.unlock();

      expect(armed.authoritativeMe).toHaveBeenCalledTimes(1);
      expect(armed.authoritativeBootstrap).toHaveBeenCalledTimes(1);
      expect(fullPublications).toEqual([]);
      if (outcome === 'READ_ONLY') {
        expect(armed.runtime.getSnapshot()).toMatchObject({ writeAuthority: 'FROZEN' });
      } else {
        expect(armed.runtime.getSnapshot()).toMatchObject({ phase: 'ACCESS_DISABLED', writeAuthority: 'FROZEN' });
      }
      signerLoad.mockRestore();
    },
  );

  it('does not consume a newer authority event when an older refresh completes late', async () => {
    const armed = armFacilitySwitchRuntime();
    const loadedSigner = { destroy: jest.fn() };
    const signerLoad = jest.spyOn(DeviceSigningKey, 'loadOrCreate').mockResolvedValue(loadedSigner as never);
    let releaseFirstMe!: () => void;
    let markFirstMeStarted!: () => void;
    const firstMeStarted = new Promise<void>((resolve) => { markFirstMeStarted = resolve; });
    const firstMeRelease = new Promise<void>((resolve) => { releaseFirstMe = resolve; });
    armed.authoritativeMe.mockImplementationOnce(async () => {
      markFirstMeStarted();
      await firstMeRelease;
      return multiFacilityBootstrap;
    });

    armed.runtime.requireAuthorityRefresh('AUTHORIZATION_CHANGED');
    const firstPending = (armed.runtime as unknown as {
      authorityRefreshRequired: { epoch: number };
    }).authorityRefreshRequired;
    const firstRefresh = armed.runtime.resumeOnline();
    await firstMeStarted;
    armed.runtime.requireAuthorityRefresh('DEVICE_REVOKED');
    const newerPending = (armed.runtime as unknown as {
      authorityRefreshRequired: { epoch: number };
    }).authorityRefreshRequired;
    const newerRefresh = armed.runtime.resumeOnline();
    expect(newerPending.epoch).toBeGreaterThan(firstPending.epoch);
    releaseFirstMe();

    await expect(Promise.all([firstRefresh, newerRefresh])).resolves.toEqual([undefined, undefined]);
    expect(armed.authoritativeMe).toHaveBeenCalledTimes(2);
    expect(armed.authoritativeBootstrap).toHaveBeenCalledTimes(1);
    expect((armed.runtime as unknown as { authorityRefreshRequired: unknown }).authorityRefreshRequired).toBeNull();
    expect(armed.runtime.getSnapshot().writeAuthority).toBe('FULL');
    signerLoad.mockRestore();
  });
});

describe('production device and lease lifecycle', () => {
  const currentDevice = {
    deviceId: ids.deviceId,
    deviceName: 'Bridge iPhone',
    platform: 'IOS' as const,
    osVersion: '18.0',
    appVersion: '2.0.0',
    registeredAt: '2026-08-20T10:00:00.000Z',
    lastSeenAt: '2026-08-27T10:00:00.000Z',
    isCurrent: true,
    status: 'ACTIVE' as const,
  };
  const otherDevice = {
    ...currentDevice,
    deviceId: '00000000-0000-4000-8000-000000000099',
    deviceName: 'Engine Room iPad',
    isCurrent: false,
  };

  it('freezes an expired or ambiguous lease synchronously on foreground before any write', async () => {
    const armed = armFacilitySwitchRuntime();
    const createRequest = jest.fn();
    const expiredAt = Date.parse(bootstrap.leases[0]!.lease.expiresAt);
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      api: { createRequest },
      authorization: {
        principal: bootstrap.principal,
        lease: bootstrap.leases[0]!.lease,
        leaseToken: 'signed-lease',
        deviceId: ids.deviceId,
        clock: new TrustedClock(expiredAt, 1_000, () => 1_000, () => expiredAt),
        killSwitches: bootstrap.killSwitches,
      },
    });

    armed.runtime.setForeground(false);
    armed.runtime.setForeground(true);

    expect(armed.runtime.getSnapshot()).toMatchObject({
      leaseState: 'EXPIRED', writeAuthority: 'FROZEN',
    });
    await expect(armed.runtime.field.createRequest({} as never))
      .rejects.toThrow('MOBILE_WRITE_AUTHORITY_REQUIRED');
    expect(createRequest).not.toHaveBeenCalled();
  });

  it('refreshes the exact active-facility lease with authority on reconnect before FULL returns', async () => {
    const refreshedLease = {
      ...bootstrap.leases[0]!,
      lease: {
        ...bootstrap.leases[0]!.lease,
        leaseId: '00000000-0000-4000-8000-000000000088',
        expiresAt: '2026-08-13T00:00:00.000Z',
      },
    };
    const refreshLease = jest.fn(async () => refreshedLease);
    const armed = armFacilitySwitchRuntime({ refreshLease });
    const loadedSigner = { destroy: jest.fn() };
    const signerLoad = jest.spyOn(DeviceSigningKey, 'loadOrCreate').mockResolvedValue(loadedSigner as never);

    armed.runtime.requireAuthorityRefresh('AUTHORIZATION_CHANGED');
    await armed.runtime.resumeOnline();

    expect(refreshLease).toHaveBeenCalledTimes(1);
    expect(refreshLease).toHaveBeenCalledWith(ids.facilityId);
    expect(armed.runtime.getSnapshot()).toMatchObject({
      leaseState: 'VALID',
      leaseExpiresAt: refreshedLease.lease.expiresAt,
      writeAuthority: 'FULL',
    });
    signerLoad.mockRestore();
  });

  it.each([
    {
      label: 'explicit 403',
      failure: () => new MobileApiError(403, 'MOBILE_FACILITY_ACCESS_DENIED', 'private detail', null),
    },
    {
      label: 'generic authorization scope failure',
      failure: () => new Error('MOBILE_AUTHORIZATION_SCOPE_MISMATCH'),
    },
  ])('fails device and delivery authority closed during a deferred $label barrier', async ({ failure }) => {
    let releasePull!: () => void;
    let markPullStarted!: () => void;
    const pullStarted = new Promise<void>((resolve) => { markPullStarted = resolve; });
    const pullRelease = new Promise<void>((resolve) => { releasePull = resolve; });
    let releaseRevoke!: () => void;
    let markRevokeStarted!: () => void;
    const revokeStarted = new Promise<void>((resolve) => { markRevokeStarted = resolve; });
    const revokeRelease = new Promise<void>((resolve) => { releaseRevoke = resolve; });
    const myWork = jest.fn(async (_facilityId: string, _cursor: string | null) => {
      markPullStarted();
      await pullRelease;
      throw failure();
    });
    const armed = await armOnlinePipelineRuntime({ myWork });
    const thirdDevice = {
      ...otherDevice,
      deviceId: '00000000-0000-4000-8000-000000000101',
    };
    const listDevices = jest.fn(async () => ({ devices: [currentDevice, otherDevice, thirdDevice] }));
    const revokeDevice = jest.fn(async (_deviceId: string) => {
      markRevokeStarted();
      await revokeRelease;
      return { revoked: true as const };
    });
    let releaseRefresh!: () => void;
    let markRefreshStarted!: () => void;
    const refreshStarted = new Promise<void>((resolve) => { markRefreshStarted = resolve; });
    const refreshRelease = new Promise<void>((resolve) => { releaseRefresh = resolve; });
    const refresh = jest.fn(async () => {
      markRefreshStarted();
      await refreshRelease;
      return 'refreshed-token';
    });
    Object.assign(armed.api, { listDevices, revokeDevice });
    Object.assign(armed.session as unknown as Record<string, unknown>, { refresh });
    (armed.runtime as unknown as { publish(value: unknown): void }).publish({
      devices: [currentDevice, otherDevice, thirdDevice], deviceListState: 'READY',
    });
    const observed: ReturnType<ProductionMobileRuntime['getSnapshot']>[] = [];
    const unsubscribe = armed.runtime.subscribe(() => observed.push(armed.runtime.getSnapshot()));
    const quarantine = armed.database.deferNextRun(/UPDATE runtime_bootstrap_cache SET quarantined_at=/);
    let online: Promise<void> | undefined;
    let capturedRevoke: Promise<void> | undefined;
    let capturedDelivery: Promise<string> | undefined;
    try {
      // A delivery refresh captured before the fence must not return a token
      // after the security transition takes ownership of the runtime.
      capturedDelivery = armed.runtime.deliveryAccessToken(true);
      await refreshStarted;

      // Capture a device operation before the security fence; its late result
      // must become stale and never publish after the barrier owns the runtime.
      capturedRevoke = armed.runtime.revokeDevice(thirdDevice.deviceId);
      await revokeStarted;

      online = armed.runtime.resumeOnline();
      await pullStarted;
      releasePull();
      await quarantine.started;

      const beforeBarrierDeviceCalls = revokeDevice.mock.calls.length;
      const beforeBarrierListCalls = listDevices.mock.calls.length;
      const snapshotAtBarrier = armed.runtime.getSnapshot();
      const privateRuntime = armed.runtime as unknown as { snapshot: typeof snapshotAtBarrier };
      // The exact no-facility recovery shape must not bypass an active
      // authorization-transition latch.
      const oldDeviceView = {
        ...snapshotAtBarrier,
        phase: 'STALE_AUTHORIZATION' as const,
        activeFacility: null,
        facilitySelection: {
          status: 'UNAVAILABLE' as const,
          selectedFacilityId: null,
          pendingFacilityId: null,
          revision: null,
        },
        devices: [currentDevice, otherDevice, thirdDevice],
        deviceListState: 'READY' as const,
        writeAuthority: 'FROZEN' as const,
        leaseState: 'NO_LEASE' as const,
        leaseExpiresAt: null,
        errorCode: 'MOBILE_NO_FACILITY_ACCESS',
      };
      privateRuntime.snapshot = oldDeviceView;
      const barrierList = armed.runtime.listDevices();
      const barrierRevoke = armed.runtime.revokeDevice(otherDevice.deviceId);
      privateRuntime.snapshot = snapshotAtBarrier;

      await expect(barrierList).rejects.toThrow('MOBILE_SECURITY_TRANSITION_IN_PROGRESS');
      await expect(barrierRevoke).rejects.toThrow('MOBILE_SECURITY_TRANSITION_IN_PROGRESS');
      await expect(armed.runtime.deliveryAccessToken()).rejects
        .toThrow('MOBILE_SECURITY_TRANSITION_IN_PROGRESS');
      await expect(armed.runtime.deliveryAccessToken(true)).rejects
        .toThrow('MOBILE_SECURITY_TRANSITION_IN_PROGRESS');
      expect(listDevices).toHaveBeenCalledTimes(beforeBarrierListCalls);
      expect(revokeDevice).toHaveBeenCalledTimes(beforeBarrierDeviceCalls);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(observed.slice(observed.length - 1)[0]).toMatchObject({
        writeAuthority: 'FROZEN',
        deviceListState: 'IDLE',
      });

      releaseRefresh();
      await expect(capturedDelivery).rejects.toThrow('MOBILE_SECURITY_TRANSITION_IN_PROGRESS');

      releaseRevoke();
      await expect(capturedRevoke).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
      expect(armed.runtime.getSnapshot().deviceListState).toBe('IDLE');

      quarantine.release();
      await expect(online).resolves.toBeUndefined();
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'STALE_AUTHORIZATION',
        writeAuthority: 'FROZEN',
        devices: [],
        deviceListState: 'IDLE',
      });
      await expect(armed.runtime.listDevices()).rejects
        .toThrow('MOBILE_DEVICE_MANAGEMENT_UNAVAILABLE');
      await expect(armed.runtime.revokeDevice(otherDevice.deviceId)).rejects
        .toThrow('MOBILE_DEVICE_MANAGEMENT_UNAVAILABLE');
      await expect(armed.runtime.deliveryAccessToken()).rejects
        .toThrow('MOBILE_DELIVERY_UNAVAILABLE');
      await expect(armed.runtime.deliveryAccessToken(true)).rejects
        .toThrow('MOBILE_DELIVERY_UNAVAILABLE');
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      releasePull();
      releaseRevoke();
      releaseRefresh();
      quarantine.release();
      unsubscribe();
      await stopOnlineTestRuntime(armed.runtime, online);
      await capturedRevoke?.catch(() => undefined);
      await capturedDelivery?.catch(() => undefined);
    }
  });

  it('keeps exact no-facility recovery device management available without restoring authority', async () => {
    const armed = armFacilitySwitchRuntime();
    // The wire principal still has assigned ids (the shared schema requires
    // at least one); the authoritative facility catalog has no matching
    // entries, which is the real NO_ASSIGNED_FACILITY resolution.
    const noFacilityPrincipal = multiFacilityBootstrap.principal;
    const noFacilityBootstrap = {
      ...multiFacilityBootstrap,
      principal: noFacilityPrincipal,
      facilities: [],
      leases: [],
    };
    const listDevices = jest.fn()
      .mockResolvedValueOnce({ devices: [currentDevice, otherDevice] })
      .mockResolvedValueOnce({ devices: [currentDevice] });
    const revokeDevice = jest.fn(async () => ({ revoked: true as const }));
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      bootstrap: noFacilityBootstrap,
      api: { listDevices, revokeDevice },
      snapshot: {
        ...armed.runtime.getSnapshot(),
        principal: noFacilityPrincipal,
        devices: [currentDevice, otherDevice],
        deviceListState: 'READY',
      },
    });
    armed.database.facilitySelection = null;

    await expect((armed.runtime as unknown as {
      resolveActiveFacility(): Promise<boolean>;
    }).resolveActiveFacility()).resolves.toBe(false);
    expect(armed.runtime.getSnapshot()).toMatchObject({
      phase: 'STALE_AUTHORIZATION',
      errorCode: 'MOBILE_NO_FACILITY_ACCESS',
      activeFacility: null,
      facilitySelection: {
        status: 'UNAVAILABLE', selectedFacilityId: null, pendingFacilityId: null, revision: null,
      },
      writeAuthority: 'FROZEN',
      leaseState: 'NO_LEASE',
    });

    await expect(armed.runtime.listDevices()).resolves.toEqual([currentDevice, otherDevice]);
    await expect(armed.runtime.revokeDevice(otherDevice.deviceId)).resolves.toBeUndefined();
    expect(listDevices).toHaveBeenCalledTimes(2);
    expect(revokeDevice).toHaveBeenCalledWith(otherDevice.deviceId);
    expect(armed.runtime.getSnapshot()).toMatchObject({
      phase: 'STALE_AUTHORIZATION',
      errorCode: 'MOBILE_NO_FACILITY_ACCESS',
      activeFacility: null,
      facilitySelection: {
        status: 'UNAVAILABLE', selectedFacilityId: null, pendingFacilityId: null, revision: null,
      },
      devices: [currentDevice],
      deviceListState: 'READY',
      writeAuthority: 'FROZEN',
      leaseState: 'NO_LEASE',
    });
    const privateState = armed.runtime as unknown as {
      authorization: unknown;
      signer: unknown;
      syncEngine: unknown;
    };
    expect(privateState.authorization).toBeNull();
    expect(privateState.signer).toBeNull();
    expect(privateState.syncEngine).toBeNull();
    await expect(armed.runtime.deliveryAccessToken()).rejects
      .toThrow('MOBILE_DELIVERY_UNAVAILABLE');
  });

  it('lists strict current-principal devices and same-flights a remote revoke through refresh', async () => {
    const armed = armFacilitySwitchRuntime();
    const listDevices = jest.fn()
      .mockResolvedValueOnce({ devices: [currentDevice, otherDevice] })
      .mockResolvedValueOnce({ devices: [currentDevice] });
    let release!: () => void;
    const revokeDevice = jest.fn(() => new Promise<{ revoked: true }>((resolve) => {
      release = () => resolve({ revoked: true });
    }));
    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      api: { listDevices, revokeDevice },
    });

    await expect(armed.runtime.listDevices()).resolves.toEqual([currentDevice, otherDevice]);
    const first = armed.runtime.revokeDevice(otherDevice.deviceId);
    const duplicate = armed.runtime.revokeDevice(otherDevice.deviceId);
    expect(duplicate).toBe(first);
    for (let attempt = 0; attempt < 20 && !release; attempt += 1) await Promise.resolve();
    expect(revokeDevice).toHaveBeenCalledTimes(1);
    release();
    await expect(first).resolves.toBeUndefined();

    expect(listDevices).toHaveBeenCalledTimes(2);
    expect(armed.runtime.getSnapshot()).toMatchObject({
      devices: [currentDevice], deviceListState: 'READY', deviceActionDeviceId: null,
    });
  });

  it.each([
    ['READ_ONLY', { accountAccess: readOnlyAccess, writeAuthority: 'FROZEN', leaseState: 'NO_LEASE' }],
    ['EXPIRED', { accountAccess: fullAccess, writeAuthority: 'FROZEN', leaseState: 'EXPIRED' }],
    ['AMBIGUOUS', { accountAccess: fullAccess, writeAuthority: 'FROZEN', leaseState: 'AMBIGUOUS' }],
    ['ACCESS_DISABLED', { accountAccess: fullAccess, writeAuthority: 'FROZEN', leaseState: 'NO_LEASE' }],
  ] as const)('keeps online principal-scoped device recovery available in %s state', async (phase, patch) => {
    const armed = armFacilitySwitchRuntime();
    const listDevices = jest.fn(async () => ({ devices: [currentDevice] }));
    Object.assign(armed.runtime as unknown as Record<string, unknown>, { api: { listDevices } });
    (armed.runtime as unknown as { publish(value: unknown): void }).publish({
      ...patch,
      phase: phase === 'READ_ONLY'
        ? 'ACCOUNT_ACTION_REQUIRED'
        : phase === 'ACCESS_DISABLED' ? 'ACCESS_DISABLED' : 'READY',
      activeFacility: null,
      facilitySelection: {
        status: 'REQUIRED', selectedFacilityId: null, pendingFacilityId: null, revision: 1,
      },
    });

    await expect(armed.runtime.listDevices()).resolves.toEqual([currentDevice]);

    expect(listDevices).toHaveBeenCalledTimes(1);
    expect(armed.runtime.getSnapshot()).toMatchObject({
      devices: [currentDevice], deviceListState: 'READY',
    });
  });

  it('allows remote revocation while account writes are read-only and current revocation while the lease is expired', async () => {
    const remote = armFacilitySwitchRuntime();
    const revokeRemote = jest.fn(async () => ({ revoked: true }));
    const listDevices = jest.fn(async () => ({ devices: [currentDevice] }));
    Object.assign(remote.runtime as unknown as Record<string, unknown>, {
      api: { revokeDevice: revokeRemote, listDevices },
    });
    (remote.runtime as unknown as { publish(value: unknown): void }).publish({
      accountAccess: readOnlyAccess,
      writeAuthority: 'FROZEN',
      leaseState: 'NO_LEASE',
      devices: [currentDevice, otherDevice],
    });

    await expect(remote.runtime.revokeDevice(otherDevice.deviceId)).resolves.toBeUndefined();
    expect(revokeRemote).toHaveBeenCalledWith(otherDevice.deviceId);

    const current = new ProductionMobileRuntime(dependencies({}).dependencies);
    const { serverLogout } = armScopedLogoutRuntime(current);
    const directRevoke = jest.fn(async () => ({ revoked: true }));
    Object.assign((current as unknown as { api: object }).api, { revokeDevice: directRevoke });
    (current as unknown as { publish(value: unknown): void }).publish({
      devices: [currentDevice], writeAuthority: 'FROZEN', leaseState: 'EXPIRED',
    });

    await current.revokeDevice(currentDevice.deviceId);
    expect(directRevoke).toHaveBeenCalledTimes(1);
    expect(serverLogout).not.toHaveBeenCalled();
  });

  it('rejects offline or stale-principal device operations before any API call or publication', async () => {
    const offline = armFacilitySwitchRuntime();
    const offlineList = jest.fn();
    const offlineRevoke = jest.fn();
    Object.assign(offline.runtime as unknown as Record<string, unknown>, {
      api: { listDevices: offlineList, revokeDevice: offlineRevoke },
    });
    (offline.runtime as unknown as { publish(value: unknown): void }).publish({
      devices: [currentDevice, otherDevice], deviceListState: 'READY',
    });
    offline.runtime.setOnline(false);

    await expect(offline.runtime.listDevices()).rejects.toThrow('MOBILE_DEVICE_MANAGEMENT_UNAVAILABLE');
    await expect(offline.runtime.revokeDevice(otherDevice.deviceId))
      .rejects.toThrow('MOBILE_DEVICE_MANAGEMENT_UNAVAILABLE');
    expect(offlineList).not.toHaveBeenCalled();
    expect(offlineRevoke).not.toHaveBeenCalled();

    const stale = armFacilitySwitchRuntime();
    const staleList = jest.fn();
    Object.assign(stale.runtime as unknown as Record<string, unknown>, { api: { listDevices: staleList } });
    (stale.runtime as unknown as { publish(value: unknown): void }).publish({
      principal: { ...me.principal, authzVersion: me.principal.authzVersion + 1 },
      devices: [currentDevice], deviceListState: 'READY',
    });

    await expect(stale.runtime.listDevices()).rejects.toThrow('MOBILE_DEVICE_MANAGEMENT_UNAVAILABLE');
    expect(staleList).not.toHaveBeenCalled();
    expect(stale.runtime.getSnapshot()).toMatchObject({ devices: [currentDevice], deviceListState: 'READY' });
  });

  it('same-flights current-device DELETE under a kill switch, then closes locally without a second revoke', async () => {
    const fixture = dependencies({});
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    const { serverLogout } = armScopedLogoutRuntime(runtime);
    let release!: () => void;
    const directRevoke = jest.fn(() => new Promise<{ revoked: true }>((resolve) => {
      release = () => resolve({ revoked: true });
    }));
    Object.assign(runtime as unknown as Record<string, unknown>, {
      bootstrap: {
        ...bootstrap,
        killSwitches: { ...bootstrap.killSwitches, mobileAccessDisabled: true },
      },
      api: { logout: serverLogout, revokeDevice: directRevoke },
    });
    (runtime as unknown as { publish(value: unknown): void }).publish({
      phase: 'ACCESS_DISABLED',
      devices: [currentDevice], deviceListState: 'READY', writeAuthority: 'FROZEN', leaseState: 'NO_LEASE',
    });

    const first = runtime.revokeDevice(currentDevice.deviceId);
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNING_OUT', writeAuthority: 'FROZEN' });
    expect(fixture.dependencies.logoutIntentFence.begin).toHaveBeenCalledTimes(1);
    const duplicate = runtime.revokeDevice(currentDevice.deviceId);
    expect(duplicate).toBe(first);
    for (let attempt = 0; attempt < 20 && !release; attempt += 1) await Promise.resolve();
    release();
    await first;

    expect(directRevoke).toHaveBeenCalledTimes(1);
    const nativeBegin = fixture.dependencies.logoutIntentFence.begin as jest.Mock;
    expect(nativeBegin).toHaveBeenCalledTimes(1);
    expect(nativeBegin.mock.invocationCallOrder[0]).toBeLessThan(directRevoke.mock.invocationCallOrder[0]!);
    expect(serverLogout).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNED_OUT', devices: [], leaseState: 'NO_LEASE', writeAuthority: 'FROZEN',
    });
  });

  it('durably closes on ambiguous current DELETE and retries the exact DELETE until 404 confirms revocation', async () => {
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    const { database, lock, serverLogout } = armScopedLogoutRuntime(runtime);
    const directRevoke = jest.fn()
      .mockRejectedValueOnce(new MobileTransportError())
      .mockRejectedValueOnce(new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'not found detail', null));
    Object.assign((runtime as unknown as { api: object }).api, { revokeDevice: directRevoke });
    (runtime as unknown as { publish(value: unknown): void }).publish({
      devices: [currentDevice], deviceListState: 'READY',
    });

    await expect(runtime.revokeDevice(currentDevice.deviceId)).resolves.toBeUndefined();

    expect(directRevoke).toHaveBeenCalledTimes(1);
    expect(serverLogout).not.toHaveBeenCalled();
    expect(lock).toHaveBeenCalledTimes(1);
    expect(database.runs.some(({ sql }) => sql.includes("sync_batch_runtime SET state='FROZEN'"))).toBe(true);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SERVER_REVOKE_UNCONFIRMED', writeAuthority: 'FROZEN',
      errorCode: 'MOBILE_SERVER_REVOKE_UNCONFIRMED',
      logout: { state: 'SERVER_UNCONFIRMED', pendingPreserved: true, serverStatus: 'REJECTED' },
    });
    expect(runtime.getSnapshot().errorCode).not.toContain('transport is unavailable');

    await runtime.retryLogoutRecovery();
    expect(directRevoke).toHaveBeenCalledTimes(2);
    expect(serverLogout).not.toHaveBeenCalled();
    expect(lock).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot().phase).toBe('SIGNED_OUT');
  });

  it('terminally closes on a current-device revoked 401 even without a realtime event', async () => {
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    const { clearQueryScope, lock, serverLogout } = armScopedLogoutRuntime(runtime);
    const directRevoke = jest.fn(async () => {
      throw new MobileApiError(401, 'MOBILE_DEVICE_REVOKED', 'raw backend detail', null);
    });
    Object.assign((runtime as unknown as { api: object }).api, { revokeDevice: directRevoke });
    (runtime as unknown as { publish(value: unknown): void }).publish({
      devices: [currentDevice], deviceListState: 'READY',
    });

    await expect(runtime.revokeDevice(currentDevice.deviceId)).resolves.toBeUndefined();

    expect(directRevoke).toHaveBeenCalledTimes(1);
    expect(serverLogout).not.toHaveBeenCalled();
    expect(clearQueryScope).toHaveBeenCalledTimes(1);
    expect(lock).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNED_OUT', errorCode: null, leaseState: 'NO_LEASE', writeAuthority: 'FROZEN',
    });
    expect(runtime.getSnapshot().errorCode).toBeNull();
  });

  it('keeps server-confirmed current revocation across local-closure recovery without repeating DELETE', async () => {
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    const { lock, serverLogout } = armScopedLogoutRuntime(runtime);
    lock.mockRejectedValueOnce(new Error('native lock diagnostic')).mockResolvedValueOnce(undefined);
    const directRevoke = jest.fn(async () => ({ revoked: true }));
    Object.assign((runtime as unknown as { api: object }).api, { revokeDevice: directRevoke });
    (runtime as unknown as { publish(value: unknown): void }).publish({
      devices: [currentDevice], deviceListState: 'READY',
    });

    await runtime.revokeDevice(currentDevice.deviceId);
    expect(runtime.getSnapshot().phase).toBe('LOGOUT_RECOVERY_REQUIRED');
    expect(directRevoke).toHaveBeenCalledTimes(1);
    expect(serverLogout).not.toHaveBeenCalled();

    await runtime.retryLogoutRecovery();
    expect(directRevoke).toHaveBeenCalledTimes(1);
    expect(serverLogout).not.toHaveBeenCalled();
    expect(lock).toHaveBeenCalledTimes(2);
    expect(runtime.getSnapshot().phase).toBe('SIGNED_OUT');
  });

  it('coalesces a realtime revoke racing current DELETE into one local terminal closure', async () => {
    const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
    const { clearQueryScope, lock, serverLogout } = armScopedLogoutRuntime(runtime);
    let release!: () => void;
    const directRevoke = jest.fn(() => new Promise<{ revoked: true }>((resolve) => {
      release = () => resolve({ revoked: true });
    }));
    Object.assign((runtime as unknown as { api: object }).api, { revokeDevice: directRevoke });
    (runtime as unknown as { publish(value: unknown): void }).publish({
      devices: [currentDevice], deviceListState: 'READY',
    });

    const currentRevoke = runtime.revokeDevice(currentDevice.deviceId);
    for (let attempt = 0; attempt < 20 && !release; attempt += 1) await Promise.resolve();
    const realtime = runtime.handleAuthorityEvent('DEVICE_REVOKED');
    release();
    await Promise.all([currentRevoke, realtime]);

    expect(directRevoke).toHaveBeenCalledTimes(1);
    expect(serverLogout).not.toHaveBeenCalled();
    expect(clearQueryScope).toHaveBeenCalledTimes(1);
    expect(lock).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNED_OUT', leaseState: 'NO_LEASE', writeAuthority: 'FROZEN',
    });
  });

  it('rejects a late list after an authority generation fence without publishing it', async () => {
    const armed = armFacilitySwitchRuntime();
    let release!: () => void;
    const listDevices = jest.fn(() => new Promise<{ devices: typeof currentDevice[] }>((resolve) => {
      release = () => resolve({ devices: [currentDevice] });
    }));
    Object.assign(armed.runtime as unknown as Record<string, unknown>, { api: { listDevices } });

    const pending = armed.runtime.listDevices();
    for (let attempt = 0; attempt < 20 && !release; attempt += 1) await Promise.resolve();
    armed.runtime.requireAuthorityRefresh('AUTHORIZATION_CHANGED');
    release();

    await expect(pending).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    expect(armed.runtime.getSnapshot().devices).toEqual([]);
  });

  it('drops a late principal device result across a facility-switch generation fence', async () => {
    const armed = armFacilitySwitchRuntime();
    let release!: () => void;
    const listDevices = jest.fn(() => new Promise<{ devices: typeof currentDevice[] }>((resolve) => {
      release = () => resolve({ devices: [currentDevice] });
    }));
    Object.assign(armed.runtime as unknown as Record<string, unknown>, { api: { listDevices } });

    const pending = armed.runtime.listDevices();
    for (let attempt = 0; attempt < 20 && !release; attempt += 1) await Promise.resolve();
    const switching = armed.runtime.switchFacility(facilityBId);
    release();

    await expect(pending).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await switching;
    expect(armed.runtime.getSnapshot()).toMatchObject({ devices: [], deviceListState: 'IDLE' });
  });

  it('turns a revoked-device 401 into durable queue freeze, cache clearing, and vault lock', async () => {
    const armed = armFacilitySwitchRuntime();
    const listDevices = jest.fn(async () => {
      throw new MobileApiError(401, 'MOBILE_DEVICE_REVOKED', 'safe', null);
    });
    Object.assign(armed.runtime as unknown as Record<string, unknown>, { api: { listDevices } });

    await expect(armed.runtime.listDevices()).rejects.toMatchObject({ code: 'MOBILE_DEVICE_REVOKED' });
    await settleAuthorityFlights(armed.runtime);

    expect(armed.vault.lock).toHaveBeenCalledTimes(1);
    expect(armed.queryCleaner).toHaveBeenCalledTimes(1);
    expect(armed.runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      devices: [],
      leaseState: 'REVOKED',
      writeAuthority: 'FROZEN',
    });
    expect(armed.database.runs.some(({ sql }) => (
      sql.includes("UPDATE operation_status SET state='QUARANTINED'")
    ))).toBe(true);
  });

  it('fails a generic device-operation 401 closed without claiming the device was revoked', async () => {
    const armed = armFacilitySwitchRuntime();
    const listDevices = jest.fn(async () => {
      throw new MobileApiError(401, 'MOBILE_TOKEN_INVALID', 'private backend detail', null);
    });
    Object.assign(armed.runtime as unknown as Record<string, unknown>, { api: { listDevices } });

    await expect(armed.runtime.listDevices()).rejects.toMatchObject({ code: 'MOBILE_TOKEN_INVALID' });
    await settleAuthorityFlights(armed.runtime);

    expect(armed.vault.lock).toHaveBeenCalledTimes(1);
    expect(armed.queryCleaner).toHaveBeenCalledTimes(1);
    expect(armed.runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      devices: [],
      leaseState: 'NO_LEASE',
      writeAuthority: 'FROZEN',
      errorCode: 'REAUTHENTICATION_REQUIRED',
    });
    expect(armed.runtime.getSnapshot().errorCode).not.toContain('private backend detail');
    expect(armed.database.runs.some(({ sql }) => (
      sql.includes("UPDATE operation_status SET state='QUARANTINED'")
    ))).toBe(true);
  });

  it('fails a generic executeOnline 401 closed without claiming the device was revoked', async () => {
    const armed = armFacilitySwitchRuntime();
    armed.authoritativeMe.mockRejectedValueOnce(
      new MobileApiError(401, 'MOBILE_AUTH_FAILED', 'private online detail', null),
    );

    armed.runtime.requireAuthorityRefresh('AUTHORIZATION_CHANGED');
    await expect(armed.runtime.resumeOnline()).resolves.toBeUndefined();
    await settleAuthorityFlights(armed.runtime);

    expect(armed.authoritativeMe).toHaveBeenCalledTimes(1);
    expect(armed.vault.lock).toHaveBeenCalledTimes(1);
    expect(armed.queryCleaner).toHaveBeenCalledTimes(1);
    expect(armed.runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      devices: [],
      leaseState: 'NO_LEASE',
      writeAuthority: 'FROZEN',
      errorCode: 'REAUTHENTICATION_REQUIRED',
    });
    expect(armed.runtime.getSnapshot().errorCode).not.toContain('private online detail');
    expect(armed.database.runs.some(({ sql }) => (
      sql.includes("UPDATE operation_status SET state='QUARANTINED'")
    ))).toBe(true);
  });

  it.each(['DEVICE_REVOKED', 'SESSION_REVOKED'] as const)(
    'same-flights %s into local terminal closure without another server revoke',
    async (eventType) => {
      const armed = armFacilitySwitchRuntime();
      const logout = jest.fn();
      const revokeDevice = jest.fn();
      Object.assign(armed.runtime as unknown as Record<string, unknown>, { api: { logout, revokeDevice } });
      const generationBefore = (armed.runtime as unknown as { runtimeGeneration: number }).runtimeGeneration;

      const first = armed.runtime.handleAuthorityEvent(eventType);
      const duplicate = armed.runtime.handleAuthorityEvent(eventType);

      expect(duplicate).toBe(first);
      expect((armed.runtime as unknown as { runtimeGeneration: number }).runtimeGeneration)
        .toBe(generationBefore + 1);
      expect(armed.runtime.getSnapshot().writeAuthority).toBe('VERIFYING');
      await expect(first).resolves.toBeUndefined();
      expect(logout).not.toHaveBeenCalled();
      expect(revokeDevice).not.toHaveBeenCalled();
      expect(armed.queryCleaner).toHaveBeenCalledTimes(1);
      expect(armed.vault.lock).toHaveBeenCalledTimes(1);
      expect(armed.runtime.getSnapshot()).toMatchObject({
        phase: 'REAUTHENTICATION_REQUIRED', leaseState: 'REVOKED', writeAuthority: 'FROZEN',
      });
    },
  );

  it('same-flights repeated authorization events through one generation-fenced refresh', async () => {
    const armed = armFacilitySwitchRuntime();
    const loadedSigner = { destroy: jest.fn() };
    const signerLoad = jest.spyOn(DeviceSigningKey, 'loadOrCreate').mockResolvedValue(loadedSigner as never);
    let release!: () => void;
    let started!: () => void;
    const observed = new Promise<void>((resolve) => { started = resolve; });
    armed.authoritativeMe.mockImplementationOnce(async () => {
      started();
      await new Promise<void>((resolve) => { release = resolve; });
      return multiFacilityBootstrap;
    });

    const first = armed.runtime.handleAuthorityEvent('AUTHORIZATION_CHANGED');
    const duplicate = armed.runtime.handleAuthorityEvent('AUTHORIZATION_CHANGED');
    expect(duplicate).toBe(first);
    await observed;
    expect(armed.authoritativeMe).toHaveBeenCalledTimes(1);
    release();
    await first;

    expect(armed.runtime.getSnapshot().writeAuthority).toBe('FULL');
    signerLoad.mockRestore();
  });

  it('routes token expiry to bounded terminal reauthentication and ignores late authority events after logout fencing', async () => {
    const expired = armFacilitySwitchRuntime();
    await expired.runtime.handleAuthorityEvent('TOKEN_EXPIRED');
    expect(expired.runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED', leaseState: 'NO_LEASE', writeAuthority: 'FROZEN',
    });

    const loggingOut = new ProductionMobileRuntime(dependencies({}).dependencies);
    const { serverLogout } = armScopedLogoutRuntime(loggingOut);
    let release!: () => void;
    serverLogout.mockImplementationOnce(() => new Promise<undefined>((resolve) => {
      release = () => resolve(undefined);
    }));
    const logout = loggingOut.logout();
    for (let attempt = 0; attempt < 20 && !release; attempt += 1) await Promise.resolve();
    const event = loggingOut.handleAuthorityEvent('DEVICE_REVOKED');
    release();

    await expect(Promise.all([logout, event])).resolves.toEqual([undefined, undefined]);
    expect(serverLogout).toHaveBeenCalledTimes(1);
    expect(loggingOut.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', leaseState: 'NO_LEASE' });
  });
});

describe('deterministic runtime composition regression matrix', () => {
  it('A: waits for an external TOKEN_EXPIRED fence to quiesce authoritative me and database work before vault lock', async () => {
    const armed = armFacilitySwitchRuntime();
    let releaseMe!: () => void;
    const meGate = new Promise<void>((resolve) => { releaseMe = resolve; });
    armed.authoritativeMe.mockImplementationOnce(async () => {
      await meGate;
      return me;
    });
    const databaseGate = armed.database.deferNextTransaction();

    const online = armed.runtime.resumeOnline();
    await waitForRuntimeCondition(
      () => armed.authoritativeMe.mock.calls.length === 1,
      'A authoritative me started',
    );
    const terminal = armed.runtime.handleAuthorityEvent('TOKEN_EXPIRED');
    await Promise.resolve();
    expect(armed.vault.lock).not.toHaveBeenCalled();

    releaseMe();
    await databaseGate.started;
    expect(armed.vault.lock).not.toHaveBeenCalled();

    databaseGate.release();
    await expect(Promise.all([online, terminal])).resolves.toEqual([undefined, undefined]);
    expect(armed.vault.lock).toHaveBeenCalledTimes(1);
    expect(armed.runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      writeAuthority: 'FROZEN',
      leaseState: 'NO_LEASE',
    });
  });

  it('B: settles an external terminal fence when the already-started online gate later throws 401', async () => {
    const armed = armFacilitySwitchRuntime();
    let releaseMe!: () => void;
    const meGate = new Promise<void>((resolve) => { releaseMe = resolve; });
    armed.authoritativeMe.mockImplementationOnce(async () => {
      await meGate;
      throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', 'redacted', null);
    });

    const online = armed.runtime.resumeOnline();
    await waitForRuntimeCondition(
      () => armed.authoritativeMe.mock.calls.length === 1,
      'B online gate started',
    );
    const terminal = armed.runtime.handleAuthorityEvent('TOKEN_EXPIRED');
    releaseMe();

    await expect(Promise.all([online, terminal])).resolves.toEqual([undefined, undefined]);
    expect(armed.vault.lock).toHaveBeenCalledTimes(1);
    expect(armed.queryCleaner).toHaveBeenCalledTimes(1);
    expect(armed.runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      writeAuthority: 'FROZEN',
      leaseState: 'NO_LEASE',
    });
    const tracked = armed.runtime as unknown as {
      onlineFlight: Promise<void> | null;
      terminalRefreshFlight: Promise<void> | null;
      authorityFlights: Set<Promise<void>>;
      credentialPublicationCoordinator: { pendingFlights(): readonly Promise<unknown>[] };
    };
    expect(tracked.onlineFlight).toBeNull();
    expect(tracked.terminalRefreshFlight).toBeNull();
    expect(tracked.authorityFlights.size).toBe(0);
    expect(tracked.credentialPublicationCoordinator.pendingFlights()).toHaveLength(0);
  });

  it('C: lets an internal executeOnline 401 self-origin terminal flight finish in order without a deadlock', async () => {
    const armed = armFacilitySwitchRuntime();
    armed.authoritativeMe.mockRejectedValueOnce(
      new MobileApiError(401, 'MOBILE_AUTH_FAILED', 'redacted', null),
    );

    const online = armed.runtime.resumeOnline();
    await expect(online).resolves.toBeUndefined();
    const queryCall = armed.queryCleaner.mock.invocationCallOrder[0];
    const lockCall = armed.vault.lock.mock.invocationCallOrder[0];
    expect(queryCall).toBeDefined();
    expect(lockCall).toBeDefined();
    expect(queryCall).toBeLessThan(lockCall!);
    expect(armed.vault.lock).toHaveBeenCalledTimes(1);
    expect(armed.runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      writeAuthority: 'FROZEN',
      leaseState: 'NO_LEASE',
    });
    const tracked = armed.runtime as unknown as {
      onlineFlight: Promise<void> | null;
      terminalRefreshFlight: Promise<void> | null;
      authorityFlights: Set<Promise<void>>;
      credentialPublicationCoordinator: { pendingFlights(): readonly Promise<unknown>[] };
    };
    expect(tracked.onlineFlight).toBeNull();
    expect(tracked.terminalRefreshFlight).toBeNull();
    expect(tracked.authorityFlights.size).toBe(0);
    expect(tracked.credentialPublicationCoordinator.pendingFlights()).toHaveLength(0);
  });

  it('C1: publishes a loaded terminal receipt only for the merged current scope and safe phase', () => {
    const armed = armFacilitySwitchRuntime();
    const publisher = armed.runtime as unknown as {
      publish(patch: Record<string, unknown>, options?: { allowLoadedTerminalWorkReceipt?: boolean }): void;
    };
    const receipt = terminalReceiptFor();

    expect(armed.runtime.getSnapshot().terminalWorkReceipt).toBeNull();
    publisher.publish({ terminalWorkReceipt: receipt }, { allowLoadedTerminalWorkReceipt: true });
    expect(armed.runtime.getSnapshot().terminalWorkReceipt).toEqual(receipt);

    // A receipt may be read during the RECEIPT stage. The UI still hides it
    // while RUNNING, but the runtime must not erase the exact loaded value
    // before COMPLETE can publish.
    publisher.publish({ onlineSyncState: 'RUNNING', onlineStage: 'RECEIPT' });
    expect(armed.runtime.getSnapshot().terminalWorkReceipt).toEqual(receipt);

    publisher.publish({ phase: 'STARTING' });
    expect(armed.runtime.getSnapshot().terminalWorkReceipt).toBeNull();
  });

  it.each([
    ['company', { principal: { ...multiFacilityBootstrap.principal, companyId: 'foreign-company' } }],
    ['principal', { principal: { ...multiFacilityBootstrap.principal, principalId: 'foreign-principal' } }],
    ['authz', { principal: { ...multiFacilityBootstrap.principal, authzVersion: 8 } }],
    ['facility', { activeFacility: { id: facilityBId, name: 'Hangar B' } }],
  ] as const)('C1: clears a terminal receipt on merged %s scope change', (_dimension, patch) => {
    const armed = armFacilitySwitchRuntime();
    const publisher = armed.runtime as unknown as {
      publish(patch: Record<string, unknown>, options?: { allowLoadedTerminalWorkReceipt?: boolean }): void;
    };
    publisher.publish({ terminalWorkReceipt: terminalReceiptFor() }, { allowLoadedTerminalWorkReceipt: true });
    expect(armed.runtime.getSnapshot().terminalWorkReceipt).not.toBeNull();

    publisher.publish(patch);
    expect(armed.runtime.getSnapshot().terminalWorkReceipt).toBeNull();
  });

  it('C1: rejects a foreign authorization revision and an unsafe blocked publication', () => {
    const armed = armFacilitySwitchRuntime();
    const publisher = armed.runtime as unknown as {
      publish(patch: Record<string, unknown>, options?: { allowLoadedTerminalWorkReceipt?: boolean }): void;
    };
    publisher.publish({ terminalWorkReceipt: terminalReceiptFor() }, { allowLoadedTerminalWorkReceipt: true });

    Object.assign(armed.runtime as unknown as Record<string, unknown>, {
      bootstrap: { ...multiFacilityBootstrap, authorizationRevision: 'fingerprint-v2' },
    });
    publisher.publish({ phase: 'STALE_AUTHORIZATION', writeAuthority: 'FROZEN' });
    expect(armed.runtime.getSnapshot().terminalWorkReceipt).toBeNull();
  });

  it('C1: does not allow an explicit receipt patch to bypass the load guard', () => {
    const armed = armFacilitySwitchRuntime();
    const publisher = armed.runtime as unknown as {
      publish(patch: Record<string, unknown>, options?: { allowLoadedTerminalWorkReceipt?: boolean }): void;
    };

    publisher.publish({ terminalWorkReceipt: terminalReceiptFor() });
    expect(armed.runtime.getSnapshot().terminalWorkReceipt).toBeNull();
  });

  it('I1: keeps an external session terminal fence behind an active vault operation', async () => {
    const database = new RuntimeEvidenceDatabase();
    const draft = { ...pendingEvidenceDraft(), status: 'LOCAL_DRAFT' as const };
    const secrets = new Map([[ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old']]);
    const fixture = dependencies({ secrets });
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      credentialPublicationCoordinator: coordinator,
    });
    const vault = armEvidenceRuntime(runtime, database, draft);
    const refresh = jest.fn(async () => {
      throw new MobileApiError(401, 'MOBILE_REFRESH_REJECTED', 'redacted', null);
    });
    const session = new MemoryAccessSession(
      { companyId: ids.companyId, principalId: ids.principalId },
      fixture.dependencies.secretStore,
      refresh,
      ACTIVE_REFRESH_TOKEN_KEY,
      coordinator,
    );
    await session.publishLogin({
      outcome: 'SESSION',
      accessToken: 'access-old',
      refreshToken: 'refresh-old',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      deviceId: ids.deviceId,
      deviceSessionId: '00000000-0000-0000-0000-000000000109',
      integrityVerification: 'METADATA_ONLY',
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    });
    Object.assign(runtime as unknown as Record<string, unknown>, { session });
    (runtime as unknown as { bindAuthoritySession(value: MemoryAccessSession): void })
      .bindAuthoritySession(session);

    const databaseGate = database.deferNextTransaction();
    const operation = runtime.persistDraft(draft, draft);
    await databaseGate.started;

    const refreshConsumer = runtime.deliveryAccessToken(true);
    await expect(refreshConsumer).rejects.toMatchObject({
      status: 401,
      code: 'MOBILE_REFRESH_REJECTED',
    });
    const tracked = runtime as unknown as { terminalRefreshFlight: Promise<void> | null };
    expect(tracked.terminalRefreshFlight).not.toBeNull();
    const terminal = tracked.terminalRefreshFlight!;
    expect(vault.lock).not.toHaveBeenCalled();

    databaseGate.release();
    await expect(operation).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await expect(terminal).resolves.toBeUndefined();
    expect(vault.lock).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      writeAuthority: 'FROZEN',
      errorCode: 'REAUTHENTICATION_REQUIRED',
    });
  });

  it('keeps a generic session-subscriber terminal behind an independent active online flight', async () => {
    const armed = armFacilitySwitchRuntime();
    const tracked = armed.runtime as unknown as {
      credentialPublicationCoordinator: ActiveRefreshCredentialCoordinator;
      credentialSecretStore: RuntimeTestSecretStore;
      terminalRefreshFlight: Promise<void> | null;
      bindAuthoritySession(value: MemoryAccessSession): void;
    };
    const refresh = jest.fn(async () => {
      throw new MobileApiError(401, 'MOBILE_REFRESH_REJECTED', 'redacted', null);
    });
    const session = new MemoryAccessSession(
      { companyId: ids.companyId, principalId: ids.principalId },
      tracked.credentialSecretStore,
      refresh,
      ACTIVE_REFRESH_TOKEN_KEY,
      tracked.credentialPublicationCoordinator,
    );
    await session.publishLogin({
      outcome: 'SESSION',
      accessToken: 'access-old',
      refreshToken: 'refresh-old',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      deviceId: ids.deviceId,
      deviceSessionId: '00000000-0000-0000-0000-000000000110',
      integrityVerification: 'METADATA_ONLY',
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    });
    Object.assign(armed.runtime as unknown as Record<string, unknown>, { session });
    tracked.bindAuthoritySession(session);

    let releaseMe!: () => void;
    let markMeStarted!: () => void;
    const meStarted = new Promise<void>((resolve) => { markMeStarted = resolve; });
    const meGate = new Promise<void>((resolve) => { releaseMe = resolve; });
    armed.authoritativeMe.mockImplementationOnce(async () => {
      markMeStarted();
      await meGate;
      return me;
    });
    armed.runtime.requireAuthorityRefresh('AUTHORIZATION_CHANGED');
    const online = armed.runtime.resumeOnline();
    await meStarted;

    await expect(armed.runtime.deliveryAccessToken(true)).rejects.toMatchObject({
      status: 401,
      code: 'MOBILE_REFRESH_REJECTED',
    });
    const terminal = tracked.terminalRefreshFlight;
    expect(terminal).not.toBeNull();
    expect(armed.vault.lock).not.toHaveBeenCalled();
    let terminalSettled = false;
    void terminal!.then(() => { terminalSettled = true; });
    await Promise.resolve();
    expect(terminalSettled).toBe(false);

    releaseMe();
    await expect(Promise.all([online, terminal!])).resolves.toEqual([undefined, undefined]);
    expect(armed.authoritativeBootstrap).not.toHaveBeenCalled();
    expect(armed.vault.lock).toHaveBeenCalledTimes(1);
    expect(armed.runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      writeAuthority: 'FROZEN',
      errorCode: 'REAUTHENTICATION_REQUIRED',
    });
  });

  it('D: keeps a scheduled evidence retry-read and quarantine flight inside vault-lock quiescence', async () => {
    const baseNow = Date.parse('2026-08-05T00:00:00.000Z');
    let wallNow = baseNow;
    const database = new RuntimeEvidenceDatabase();
    const draft = pendingEvidenceDraft();
    await persistWorkDraft(database, draft);
    database.evidenceRetryState = 'RETRYABLE';
    database.evidenceRetryAt = new Date(baseNow + 50).toISOString();
    const runtime = new ProductionMobileRuntime({
      ...dependencies({}).dependencies,
      wallNow: () => wallNow,
      createAttachmentTransport: () => ({}) as never,
    });
    const vault = armEvidenceRuntime(runtime, database, draft);
    const upload = jest.mocked(evidenceRuntime.uploadSanitizedEvidence);
    upload.mockReset().mockRejectedValue(new Error('ATTACHMENT_MULTIPART_MANIFEST_INVALID'));
    jest.useFakeTimers();

    try {
      await (runtime as unknown as { resumePendingEvidence(): Promise<void> }).resumePendingEvidence();
      const retryRead = database.deferNextGetFirst(/FROM evidence_upload_attempt/);
      wallNow = baseNow + 50;
      const timerTick = jest.advanceTimersByTimeAsync(50);
      await retryRead.started;
      const quarantine = database.deferNextTransaction();
      retryRead.release();
      await quarantine.started;

      const beforeLock = runtime.getSnapshot();
      const locking = runtime.lockVault(vault);
      await Promise.resolve();
      expect(vault.lock).not.toHaveBeenCalled();
      quarantine.release();
      await expect(Promise.all([locking, timerTick])).resolves.toEqual([undefined, undefined]);

      expect(vault.lock).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'LOCKED',
        writeAuthority: 'UNKNOWN',
        draft: null,
      });
      expect(runtime.getSnapshot()).not.toEqual(expect.objectContaining({
        errorCode: 'WORK_EVIDENCE_INVALID',
      }));
      const afterLock = runtime.getSnapshot();
      await Promise.resolve();
      expect(runtime.getSnapshot()).toEqual(afterLock);
      expect(database.workSyncState).toBe('PENDING_EVIDENCE');
      expect(beforeLock.phase).toBe('READY');
    } finally {
      jest.useRealTimers();
      upload.mockReset();
    }
  });

  it.each(['persistDraft', 'syncRecoveryReceipts', 'protectPhoto', 'discardEvidence'] as const)(
    'E: fences a real %s operation on the old vault and waits without late publication',
    async (operationName) => {
      const database = new RuntimeEvidenceDatabase();
      const draft = { ...pendingEvidenceDraft(), status: 'LOCAL_DRAFT' as const };
      let runtime: ProductionMobileRuntime;
      let vault: PrincipalVaultSession;
      let operation: Promise<unknown>;
      let started: Promise<void>;
      let release!: () => void;
      let startedResolver!: () => void;
      const startedPromise = new Promise<void>((resolve) => { startedResolver = resolve; });
      const gate = new Promise<void>((resolve) => { release = resolve; });

      if (operationName === 'persistDraft') {
        runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
        await armWorkSelectionRuntime(runtime, database, [draft]);
        await runtime.selectWork(draft.localId);
        vault = (runtime as unknown as { vault: PrincipalVaultSession }).vault;
        const transaction = database.deferNextTransaction();
        operation = runtime.persistDraft(draft, draft);
        started = transaction.started;
        release = transaction.release;
      } else if (operationName === 'syncRecoveryReceipts') {
        const armed = armFacilitySwitchRuntime({ database });
        runtime = armed.runtime;
        vault = armed.vault;
        const read = database.deferNextGetAll(/FROM sync_recovery_receipt/);
        operation = runtime.syncRecoveryReceipts();
        started = read.started;
        release = read.release;
      } else if (operationName === 'protectPhoto') {
        runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
        vault = armEvidenceRuntime(runtime, database, draft);
        const protectCapturedEvidence = jest.mocked(evidenceRuntime.protectCapturedEvidence);
        protectCapturedEvidence.mockReset().mockImplementation(async () => {
          startedResolver();
          await gate;
          return draft.evidence!;
        });
        operation = runtime.protectPhoto('/old-camera-cache.jpg', draft.workOrderId, draft.facilityId);
        started = startedPromise;
      } else {
        runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
        vault = armEvidenceRuntime(runtime, database, draft);
        const discardOwnedReadyEvidence = jest.mocked(evidenceRuntime.discardOwnedReadyEvidence);
        discardOwnedReadyEvidence.mockReset().mockImplementation(async () => {
          startedResolver();
          await gate;
          return { state: 'DELETED' as const };
        });
        operation = runtime.discardEvidence(draft.evidence!);
        started = startedPromise;
      }

      await started;
      const snapshotBeforeLock = runtime.getSnapshot();
      const locking = runtime.lockVault(vault!);
      await Promise.resolve();
      expect(vault!.lock).not.toHaveBeenCalled();
      release();
      await expect(operation).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
      await expect(locking).resolves.toBeUndefined();
      expect(vault!.lock).toHaveBeenCalledTimes(1);
      const snapshotAfterLock = runtime.getSnapshot();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(runtime.getSnapshot()).toEqual(snapshotAfterLock);
      expect(snapshotBeforeLock.phase).toBe('READY');
      expect(snapshotAfterLock.phase).toBe('LOCKED');
      if (operationName === 'protectPhoto') jest.mocked(evidenceRuntime.protectCapturedEvidence).mockReset();
      if (operationName === 'discardEvidence') jest.mocked(evidenceRuntime.discardOwnedReadyEvidence).mockReset();
    },
  );

  it.each([
    ['paramless lock', false],
    ['expected-session lock', true],
  ] as const)('F: fences a vault-null pending real unlock through the %s path', async (
    _label,
    withExpectedSession,
  ) => {
    const slot = '00000000-0000-4000-8000-000000000001';
    const secrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot, slots: [slot], offlineDeny: null,
      })],
    ]);
    const fixture = dependencies({ secrets });
    let releaseOpen!: (vault: PrincipalVaultSession) => void;
    let markOpenStarted!: () => void;
    const openStarted = new Promise<void>((resolve) => { markOpenStarted = resolve; });
    const delayedOpen = new Promise<PrincipalVaultSession>((resolve) => { releaseOpen = resolve; });
    fixture.dependencies.openVault.mockImplementation(async () => {
      markOpenStarted();
      return delayedOpen;
    });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    await runtime.start();
    expect(runtime.getSnapshot().phase).toBe('LOCKED');

    const unlock = runtime.unlock();
    await openStarted;
    const lateVault = {
      database: new RuntimeEvidenceDatabase(),
      databaseName: 'neryth-late-open.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: jest.fn(async () => undefined),
    };
    const expectedVault = {
      database: new RuntimeEvidenceDatabase(),
      databaseName: 'neryth-expected-lock.db',
      vaultId: '00000000-0000-4000-8000-000000000002',
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: jest.fn(async () => undefined),
    };
    const locking = withExpectedSession
      ? runtime.lockVault(expectedVault)
      : runtime.lockVault();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'LOCKED',
      writeAuthority: 'FROZEN',
    });
    releaseOpen(lateVault);

    await expect(unlock).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await expect(locking).resolves.toBeUndefined();
    expect(lateVault.lock).toHaveBeenCalledTimes(1);
    if (withExpectedSession) expect(expectedVault.lock).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot().phase).toBe('LOCKED');
    expect(runtime.getSnapshot().phase).not.toBe('READY');
    expect((runtime as unknown as { vault: PrincipalVaultSession | null }).vault).toBeNull();
  });

  it('waits past quiescence timeout for a vault-null delayed unlock handle before resolving terminal', async () => {
    const quiescenceTimeoutMs = 25;
    const slot = '00000000-0000-4000-8000-000000000001';
    const fixture = dependencies({
      secrets: new Map([
        [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
        ['neryth.active-vault-slot.v1', JSON.stringify({
          version: 2, slot, slots: [slot], offlineDeny: null,
        })],
      ]),
    });
    Object.assign(fixture.dependencies, { logoutQuiescenceTimeoutMs: quiescenceTimeoutMs });
    let releaseOpen!: (vault: PrincipalVaultSession) => void;
    let markOpenStarted!: () => void;
    const openStarted = new Promise<void>((resolve) => { markOpenStarted = resolve; });
    const delayedOpen = new Promise<PrincipalVaultSession>((resolve) => { releaseOpen = resolve; });
    fixture.dependencies.openVault.mockImplementation(async () => {
      markOpenStarted();
      return delayedOpen;
    });
    const runtime = new ProductionMobileRuntime(fixture.dependencies);
    await runtime.start();
    const unlock = runtime.unlock();
    await openStarted;
    expect((runtime as unknown as { vault: PrincipalVaultSession | null }).vault).toBeNull();

    const order: string[] = [];
    const phasesAfterFence: string[] = [];
    const unsubscribe = runtime.subscribe(() => phasesAfterFence.push(runtime.getSnapshot().phase));
    const lateVault: PrincipalVaultSession = {
      database: new RuntimeEvidenceDatabase(),
      databaseName: 'neryth-late-terminal-open.db',
      vaultId: slot,
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: jest.fn(async () => { order.push('vault-locked'); }),
    };
    jest.useFakeTimers();
    try {
      let terminalSettled = false;
      const terminal = runtime.handleAuthorityEvent('TOKEN_EXPIRED');
      void terminal.then(() => {
        terminalSettled = true;
        order.push('terminal-resolved');
      });
      for (let attempt = 0; attempt < 50 && jest.getTimerCount() === 0; attempt += 1) {
        await Promise.resolve();
      }
      expect(jest.getTimerCount()).toBe(1);

      await jest.advanceTimersByTimeAsync(quiescenceTimeoutMs - 1);
      expect(terminalSettled).toBe(false);
      expect(lateVault.lock).not.toHaveBeenCalled();
      expect(phasesAfterFence).not.toContain('READY');

      await jest.advanceTimersByTimeAsync(1);
      expect(jest.getTimerCount()).toBe(0);
      expect(terminalSettled).toBe(false);
      expect(order).toEqual([]);
      expect(lateVault.lock).not.toHaveBeenCalled();
      expect(phasesAfterFence).not.toContain('READY');

      releaseOpen(lateVault);
      await expect(unlock).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
      await expect(terminal).resolves.toBeUndefined();

      expect(lateVault.lock).toHaveBeenCalledTimes(1);
      expect(order).toEqual(['vault-locked', 'terminal-resolved']);
      expect(phasesAfterFence).not.toContain('READY');
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'REAUTHENTICATION_REQUIRED',
        writeAuthority: 'FROZEN',
        errorCode: 'REAUTHENTICATION_REQUIRED',
      });
      expect((runtime as unknown as { vault: PrincipalVaultSession | null }).vault).toBeNull();
    } finally {
      unsubscribe();
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  it.each(['logout', 'lockVault', 'terminal'] as const)(
    'I2: waits for detached queueWork resume before %s closure and fences its late publish',
    async (boundary) => {
      const base = pendingEvidenceDraft();
      const draft: WorkExecutionDraft = {
        ...base,
        status: 'LOCAL_DRAFT',
        checklist: base.checklist.map((item) => ({ ...item, answer: 'YES' as const })),
        meter: base.meter ? { ...base.meter, value: '12' } : null,
      };
      const database = new RuntimeEvidenceDatabase();
      const runtime = new ProductionMobileRuntime(dependencies({}).dependencies);
      const armed = await armWorkSelectionRuntime(runtime, database, [draft]);
      await runtime.selectWork(draft.localId);
      const vault = armed.vault;
      const session = armed.session;
      const queryCleaner = jest.fn(async () => undefined);
      const serverLogout = jest.fn(async () => undefined);
      Object.assign(session, {
        currentState: () => 'AUTHENTICATED',
        currentAccessToken: () => 'mobile-access-token',
        captureGeneration: () => 1,
        isGenerationCurrent: () => true,
        logoutIfGeneration: jest.fn(async () => true),
      });
      Object.assign(runtime as unknown as Record<string, unknown>, {
        api: boundary === 'logout' ? { logout: serverLogout } : {},
        signer: { destroy: jest.fn() },
      });
      if (boundary === 'logout') runtime.registerQueryScopeCleaner(queryCleaner);

      const durableRead = database.deferNextGetAll(/FROM work_item/);
      const queue = runtime.queueWork(runtime.getSnapshot().draft!);
      await durableRead.started;
      await expect(queue).resolves.toMatchObject({
        localId: draft.localId,
        status: 'PENDING_EVIDENCE',
      });

      const closure = boundary === 'logout'
        ? runtime.logout()
        : boundary === 'lockVault'
          ? runtime.lockVault(vault)
          : runtime.handleAuthorityEvent('TOKEN_EXPIRED');
      await Promise.resolve();
      expect(vault.lock).not.toHaveBeenCalled();

      durableRead.release();
      await expect(closure).resolves.toBeUndefined();
      expect(vault.lock).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot().phase).toBe(
        boundary === 'logout' ? 'SIGNED_OUT'
          : boundary === 'lockVault' ? 'LOCKED' : 'REAUTHENTICATION_REQUIRED',
      );
      const closedSnapshot = runtime.getSnapshot();
      await Promise.resolve();
      expect(runtime.getSnapshot()).toEqual(closedSnapshot);
    },
  );

  it.each([
    ['TARGET_VERIFIED', 'SIGNING_ADOPTION_JOURNAL_TARGET_VERIFIED_READBACK', 'TARGET_VERIFIED'],
    ['ENROLLMENT_PUBLIC_ONLY', 'SIGNING_ADOPTION_JOURNAL_ENROLLMENT_PUBLIC_ONLY_READBACK', 'ENROLLMENT_PUBLIC_ONLY'],
    ['COMMITTED', 'SIGNING_ADOPTION_JOURNAL_COMMITTED_READBACK', 'COMMITTED'],
  ] as const)('G: recovers %s with a fresh runtime object graph over copied durable-state snapshots', async (
    _label,
    checkpointName,
    expectedJournalState,
  ) => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const initialSecrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [`neryth.vault-slot.${slot}`, '11'.repeat(32)],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot: null, slots: [slot], offlineDeny: null,
      })],
    ]);

    const createProcess = (input: {
      secretSnapshot: ReadonlyMap<string, string>;
      database: RuntimeEvidenceDatabase;
      checkpoint?: (name: string) => Promise<void>;
    }) => {
      const processSecrets = freshProcessSecretStore(input.secretSnapshot);
      const processFixture = dependencies({
        secrets: processSecrets.state,
        secretStore: processSecrets.store,
      });
      const wallNow = jest.fn(() => Date.parse('2026-08-05T00:00:00.000Z'));
      const monotonicNow = jest.fn(() => 1_000);
      const clock = { wallNow, monotonicNow, passwordProofTtlMs: 60_000 };
      const gateway = realSessionAuthGateway();
      const authority = createVaultOpeningAuthority();
      const databaseOpener = {
        exists: jest.fn(async () => true),
        open: jest.fn(async () => input.database),
      };
      const controller = new BiometricVaultController(
        processSecrets.store,
        undefined,
        input.checkpoint,
        clock,
        { passwordSessionOwner: gateway, vaultOpeningAuthority: authority },
      );
      const journalRead = jest.spyOn(controller, 'readSigningAdoptionJournal');
      const openVault = jest.fn((vaultInput: Parameters<typeof openOpaquePrincipalVault>[0]) =>
        openOpaquePrincipalVault({
          ...vaultInput,
          secretStore: controller,
          vaultOpeningAuthority: authority,
          databaseOpener,
        }));
      const createApi = jest.fn(() => ({
        me: async () => me,
        bootstrap: async () => bootstrap,
        myWork: async (_facilityId: string, cursor: string | null) => ({
          protocolVersion: 2, schemaVersion: 1, cursor, nextCursor: null, changes: [],
        }),
        logout: async () => undefined,
      }) as never);
      const runtime = new ProductionMobileRuntime({
        ...processFixture.dependencies,
        secretStore: processSecrets.store,
        authGateway: gateway,
        biometricVault: controller,
        vaultOpeningAuthority: authority,
        openVault,
        createApi,
        wallNow,
        monotonicNow,
      });
      return {
        fixture: processFixture,
        secrets: processSecrets,
        wallNow,
        monotonicNow,
        clock,
        gateway,
        authority,
        controller,
        journalRead,
        openVault,
        createApi,
        database: input.database,
        databaseOpener,
        runtime,
      };
    };

    // The first process has its own adapters and authority graph. Only its
    // durable SecureStore bytes and database fields cross the simulated crash
    // boundary below; no closure, gate, mock, or operational log is shared.
    const oldDatabase = new RuntimeEvidenceDatabase();
    oldDatabase.authorizationFixture = true;
    oldDatabase.authorizationPrincipal = cloneJson(me.principal);
    oldDatabase.authorizationRevision = ACCOUNT_REVISION_R1;
    oldDatabase.authorizationMode = 'FULL';
    oldDatabase.leaseFixture = cloneJson(bootstrap.leases[0]!.lease);
    oldDatabase.leaseFixtures.set(ids.facilityId, cloneJson(bootstrap.leases[0]!.lease));
    const oldDatabaseClose = jest.spyOn(oldDatabase, 'closeAsync');
    let failCheckpoint = true;
    const old = createProcess({
      secretSnapshot: initialSecrets,
      database: oldDatabase,
      checkpoint: async (name) => {
        if (name === checkpointName && failCheckpoint) {
          failCheckpoint = false;
          throw new Error(`SIMULATED_PROCESS_DEATH_${checkpointName}`);
        }
      },
    });
    const oldGatewaySpies = [
      jest.spyOn(old.gateway, 'discoverWorkspace'),
      jest.spyOn(old.gateway, 'challenge'),
      jest.spyOn(old.gateway, 'login'),
      jest.spyOn(old.gateway, 'refresh'),
      jest.spyOn(old.gateway, 'me'),
      jest.spyOn(old.gateway, 'bootstrap'),
    ];
    await old.runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'password' });
    await expect(old.runtime.unlock()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    const installationId = old.secrets.state.get('neryth.installation-id.v1');
    expect(installationId).toEqual(expect.any(String));
    const journalAlias = signingAdoptionJournalSecretName(ids.companyId, ids.principalId, installationId!);
    if (expectedJournalState === null) {
      expect(old.secrets.state.get(journalAlias)).toBeUndefined();
      expect(JSON.parse(old.secrets.state.get(signingEnrollmentSecretName('acme', 'tech@example.com'))!))
        .toMatchObject({ v: 1, state: 'ADOPTED_PUBLIC' });
    } else {
      expect(JSON.parse(old.secrets.state.get(journalAlias)!)).toMatchObject({
        v: 1,
        state: expectedJournalState,
      });
    }
    old.runtime.setForeground(false);

    const oldDurableSecretBytes = new Map(old.secrets.state);
    const oldGraphCounts = {
      storeGet: old.secrets.store.get.mock.calls.length,
      storeSet: old.secrets.store.set.mock.calls.length,
      storeRemove: old.secrets.store.remove.mock.calls.length,
      gateway: oldGatewaySpies.map((spy) => spy.mock.calls.length),
      journalRead: old.journalRead.mock.calls.length,
      openVault: old.openVault.mock.calls.length,
      databaseExists: old.databaseOpener.exists.mock.calls.length,
      databaseOpen: old.databaseOpener.open.mock.calls.length,
      databaseClose: oldDatabaseClose.mock.calls.length,
      databaseRuns: old.database.runs.length,
      createApi: old.createApi.mock.calls.length,
      wallNow: old.wallNow.mock.calls.length,
      monotonicNow: old.monotonicNow.mock.calls.length,
      logoutFence: [
        (old.fixture.dependencies.logoutIntentFence!.begin as jest.Mock).mock.calls.length,
        (old.fixture.dependencies.logoutIntentFence!.read as jest.Mock).mock.calls.length,
        (old.fixture.dependencies.logoutIntentFence!.clear as jest.Mock).mock.calls.length,
      ],
      privacy: (old.fixture.dependencies.privacyStatusGateway!.currentDeletionRequest as jest.Mock)
        .mock.calls.length,
    };

    const replacement = createProcess({
      secretSnapshot: oldDurableSecretBytes,
      database: cloneRuntimeEvidenceDatabase(old.database),
    });
    const newGatewayLogin = jest.spyOn(replacement.gateway, 'login');
    const newDurableJournalBytes = replacement.secrets.state.get(journalAlias);

    expect(replacement.secrets.store).not.toBe(old.secrets.store);
    expect(replacement.fixture.dependencies.logoutIntentFence)
      .not.toBe(old.fixture.dependencies.logoutIntentFence);
    expect(replacement.fixture.dependencies.privacyStatusGateway)
      .not.toBe(old.fixture.dependencies.privacyStatusGateway);
    expect(replacement.wallNow).not.toBe(old.wallNow);
    expect(replacement.monotonicNow).not.toBe(old.monotonicNow);
    expect(replacement.createApi).not.toBe(old.createApi);
    expect(replacement.gateway).not.toBe(old.gateway);
    expect(replacement.authority).not.toBe(old.authority);
    expect(replacement.controller).not.toBe(old.controller);
    expect(replacement.openVault).not.toBe(old.openVault);
    expect(replacement.databaseOpener).not.toBe(old.databaseOpener);
    expect(replacement.database).not.toBe(old.database);
    expect(replacement.database.authorizationPrincipal)
      .not.toBe(old.database.authorizationPrincipal);
    expect(replacement.database.leaseFixture).not.toBe(old.database.leaseFixture);
    expect([...replacement.database.leaseFixtures.values()][0])
      .not.toBe([...old.database.leaseFixtures.values()][0]);

    await replacement.runtime.start();
    expect(replacement.runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      writeAuthority: 'FROZEN',
      errorCode: 'REAUTHENTICATION_REQUIRED',
    });
    expect(replacement.secrets.state.get(journalAlias)).toBe(newDurableJournalBytes);
    expect(replacement.openVault).not.toHaveBeenCalled();
    expect(replacement.databaseOpener.exists).not.toHaveBeenCalled();
    expect(replacement.databaseOpener.open).not.toHaveBeenCalled();

    await replacement.runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'password' });
    expect(newGatewayLogin).toHaveBeenCalled();
    await replacement.runtime.unlock();
    expect(replacement.runtime.getSnapshot().phase).toBe('READY');
    expect(replacement.openVault).toHaveBeenCalledTimes(1);
    expect(replacement.databaseOpener.open).toHaveBeenCalledTimes(1);
    expect(replacement.database.runs.length).toBeGreaterThan(0);
    expect(replacement.journalRead).toHaveBeenCalled();
    expect(replacement.secrets.state.get(journalAlias)).toBeUndefined();

    expect([...old.secrets.state]).toEqual([...oldDurableSecretBytes]);
    expect(old.secrets.store.get.mock.calls.length).toBe(oldGraphCounts.storeGet);
    expect(old.secrets.store.set.mock.calls.length).toBe(oldGraphCounts.storeSet);
    expect(old.secrets.store.remove.mock.calls.length).toBe(oldGraphCounts.storeRemove);
    expect(oldGatewaySpies.map((spy) => spy.mock.calls.length)).toEqual(oldGraphCounts.gateway);
    expect(old.journalRead.mock.calls.length).toBe(oldGraphCounts.journalRead);
    expect(old.openVault.mock.calls.length).toBe(oldGraphCounts.openVault);
    expect(old.databaseOpener.exists.mock.calls.length).toBe(oldGraphCounts.databaseExists);
    expect(old.databaseOpener.open.mock.calls.length).toBe(oldGraphCounts.databaseOpen);
    expect(oldDatabaseClose.mock.calls.length).toBe(oldGraphCounts.databaseClose);
    expect(old.database.runs.length).toBe(oldGraphCounts.databaseRuns);
    expect(old.createApi.mock.calls.length).toBe(oldGraphCounts.createApi);
    expect(old.wallNow.mock.calls.length).toBe(oldGraphCounts.wallNow);
    expect(old.monotonicNow.mock.calls.length).toBe(oldGraphCounts.monotonicNow);
    expect([
      (old.fixture.dependencies.logoutIntentFence!.begin as jest.Mock).mock.calls.length,
      (old.fixture.dependencies.logoutIntentFence!.read as jest.Mock).mock.calls.length,
      (old.fixture.dependencies.logoutIntentFence!.clear as jest.Mock).mock.calls.length,
    ]).toEqual(oldGraphCounts.logoutFence);
    expect((old.fixture.dependencies.privacyStatusGateway!.currentDeletionRequest as jest.Mock)
      .mock.calls.length).toBe(oldGraphCounts.privacy);
    replacement.runtime.setForeground(false);
  });

  it('G: recovers a REMOVED terminal row with a fresh runtime object graph over copied durable-state snapshots', async () => {
    const slot = '10000000-0000-4000-8000-000000000001';
    const initialSecrets = new Map([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [`neryth.vault-slot.${slot}`, '11'.repeat(32)],
      ['neryth.active-vault-slot.v1', JSON.stringify({
        version: 2, slot: null, slots: [slot], offlineDeny: null,
      })],
    ]);
    const processGraph = (input: {
      secretSnapshot: ReadonlyMap<string, string>;
      database: RuntimeEvidenceDatabase;
      checkpoint?: (name: string) => Promise<void>;
    }) => {
      const processSecrets = freshProcessSecretStore(input.secretSnapshot);
      const processFixture = dependencies({ secrets: processSecrets.state, secretStore: processSecrets.store });
      const wallNow = jest.fn(() => Date.parse('2026-08-05T00:00:00.000Z'));
      const monotonicNow = jest.fn(() => 1_000);
      const gateway = realSessionAuthGateway();
      const authority = createVaultOpeningAuthority();
      const databaseOpener = {
        exists: jest.fn(async () => true),
        open: jest.fn(async () => input.database),
      };
      const controller = new BiometricVaultController(
        processSecrets.store,
        undefined,
        input.checkpoint,
        { wallNow, monotonicNow, passwordProofTtlMs: 60_000 },
        { passwordSessionOwner: gateway, vaultOpeningAuthority: authority },
      );
      const journalRead = jest.spyOn(controller, 'readSigningAdoptionJournal');
      const openVault = jest.fn((vaultInput: Parameters<typeof openOpaquePrincipalVault>[0]) =>
        openOpaquePrincipalVault({
          ...vaultInput,
          secretStore: controller,
          vaultOpeningAuthority: authority,
          databaseOpener,
        }));
      const createApi = jest.fn(() => ({
        me: async () => me,
        bootstrap: async () => bootstrap,
        myWork: async (_facilityId: string, cursor: string | null) => ({
          protocolVersion: 2, schemaVersion: 1, cursor, nextCursor: null, changes: [],
        }),
        logout: async () => undefined,
      }) as never);
      const runtime = new ProductionMobileRuntime({
        ...processFixture.dependencies,
        secretStore: processSecrets.store,
        authGateway: gateway,
        biometricVault: controller,
        vaultOpeningAuthority: authority,
        openVault,
        createApi,
        wallNow,
        monotonicNow,
      });
      return {
        fixture: processFixture,
        secrets: processSecrets,
        wallNow,
        monotonicNow,
        gateway,
        authority,
        controller,
        journalRead,
        openVault,
        createApi,
        database: input.database,
        databaseOpener,
        runtime,
      };
    };
    const oldDatabase = new RuntimeEvidenceDatabase();
    oldDatabase.authorizationFixture = true;
    oldDatabase.authorizationPrincipal = cloneJson(me.principal);
    oldDatabase.leaseFixture = cloneJson(bootstrap.leases[0]!.lease);
    oldDatabase.leaseFixtures.set(ids.facilityId, cloneJson(bootstrap.leases[0]!.lease));
    const oldDatabaseClose = jest.spyOn(oldDatabase, 'closeAsync');
    let failCheckpoint = true;
    const old = processGraph({
      secretSnapshot: initialSecrets,
      database: oldDatabase,
      checkpoint: async (name) => {
        if (name === 'SIGNING_ADOPTION_JOURNAL_REMOVED_READBACK' && failCheckpoint) {
          failCheckpoint = false;
          throw new Error('SIMULATED_PROCESS_DEATH_SIGNING_ADOPTION_JOURNAL_REMOVED_READBACK');
        }
      },
    });
    const oldGatewaySpies = [
      jest.spyOn(old.gateway, 'discoverWorkspace'),
      jest.spyOn(old.gateway, 'challenge'),
      jest.spyOn(old.gateway, 'login'),
      jest.spyOn(old.gateway, 'refresh'),
      jest.spyOn(old.gateway, 'me'),
      jest.spyOn(old.gateway, 'bootstrap'),
    ];
    await old.runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'password' });
    await expect(old.runtime.unlock()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    const installationId = old.secrets.state.get('neryth.installation-id.v1');
    expect(installationId).toEqual(expect.any(String));
    const journalAlias = signingAdoptionJournalSecretName(ids.companyId, ids.principalId, installationId!);
    expect(old.secrets.state.get(journalAlias)).toBeUndefined();
    expect(JSON.parse(old.secrets.state.get(signingEnrollmentSecretName('acme', 'tech@example.com'))!))
      .toMatchObject({ v: 1, state: 'ADOPTED_PUBLIC' });
    old.runtime.setForeground(false);
    const oldDurableSecretBytes = new Map(old.secrets.state);
    const oldGraphCounts = {
      storeGet: old.secrets.store.get.mock.calls.length,
      storeSet: old.secrets.store.set.mock.calls.length,
      storeRemove: old.secrets.store.remove.mock.calls.length,
      gateway: oldGatewaySpies.map((spy) => spy.mock.calls.length),
      journalRead: old.journalRead.mock.calls.length,
      openVault: old.openVault.mock.calls.length,
      databaseExists: old.databaseOpener.exists.mock.calls.length,
      databaseOpen: old.databaseOpener.open.mock.calls.length,
      databaseClose: oldDatabaseClose.mock.calls.length,
      databaseRuns: old.database.runs.length,
      createApi: old.createApi.mock.calls.length,
      wallNow: old.wallNow.mock.calls.length,
      monotonicNow: old.monotonicNow.mock.calls.length,
    };
    const replacement = processGraph({
      secretSnapshot: oldDurableSecretBytes,
      database: cloneRuntimeEvidenceDatabase(old.database),
    });
    const newGatewayLogin = jest.spyOn(replacement.gateway, 'login');
    const newJournalBytes = replacement.secrets.state.get(journalAlias);
    expect(newJournalBytes).toBeUndefined();
    expect(replacement.secrets.store).not.toBe(old.secrets.store);
    expect(replacement.gateway).not.toBe(old.gateway);
    expect(replacement.authority).not.toBe(old.authority);
    expect(replacement.controller).not.toBe(old.controller);
    expect(replacement.openVault).not.toBe(old.openVault);
    expect(replacement.databaseOpener).not.toBe(old.databaseOpener);
    expect(replacement.database).not.toBe(old.database);
    await replacement.runtime.start();
    expect(replacement.runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED', writeAuthority: 'FROZEN', errorCode: 'REAUTHENTICATION_REQUIRED',
    });
    expect(replacement.secrets.state.get(journalAlias)).toBe(newJournalBytes);
    expect(replacement.openVault).not.toHaveBeenCalled();
    expect(replacement.databaseOpener.exists).not.toHaveBeenCalled();
    expect(replacement.databaseOpener.open).not.toHaveBeenCalled();
    await replacement.runtime.signIn({ workspace: 'acme', identifier: 'tech@example.com', password: 'password' });
    expect(newGatewayLogin).toHaveBeenCalled();
    await replacement.runtime.unlock();
    expect(replacement.runtime.getSnapshot().phase).toBe('READY');
    expect(replacement.openVault).toHaveBeenCalledTimes(1);
    expect(replacement.databaseOpener.open).toHaveBeenCalledTimes(1);
    expect(replacement.database.runs.length).toBeGreaterThan(0);
    expect(replacement.journalRead).toHaveBeenCalled();
    expect(replacement.secrets.state.get(journalAlias)).toBeUndefined();
    expect([...old.secrets.state]).toEqual([...oldDurableSecretBytes]);
    expect(old.secrets.store.get.mock.calls.length).toBe(oldGraphCounts.storeGet);
    expect(old.secrets.store.set.mock.calls.length).toBe(oldGraphCounts.storeSet);
    expect(old.secrets.store.remove.mock.calls.length).toBe(oldGraphCounts.storeRemove);
    expect(oldGatewaySpies.map((spy) => spy.mock.calls.length)).toEqual(oldGraphCounts.gateway);
    expect(old.journalRead.mock.calls.length).toBe(oldGraphCounts.journalRead);
    expect(old.openVault.mock.calls.length).toBe(oldGraphCounts.openVault);
    expect(old.databaseOpener.exists.mock.calls.length).toBe(oldGraphCounts.databaseExists);
    expect(old.databaseOpener.open.mock.calls.length).toBe(oldGraphCounts.databaseOpen);
    expect(oldDatabaseClose.mock.calls.length).toBe(oldGraphCounts.databaseClose);
    expect(old.database.runs.length).toBe(oldGraphCounts.databaseRuns);
    expect(old.createApi.mock.calls.length).toBe(oldGraphCounts.createApi);
    expect(old.wallNow.mock.calls.length).toBe(oldGraphCounts.wallNow);
    expect(old.monotonicNow.mock.calls.length).toBe(oldGraphCounts.monotonicNow);
    replacement.runtime.setForeground(false);
  });

  it('production factory graphs share one credential topology across blocked publication and stale removal', async () => {
    const durableSecrets = new Map<string, string>();
    let releaseA!: () => void;
    let markAStarted!: () => void;
    const aSetStarted = new Promise<void>((resolve) => { markAStarted = resolve; });
    const aSetGate = new Promise<void>((resolve) => { releaseA = resolve; });
    const get = jest.fn(async (key: string) => durableSecrets.get(key) ?? null);
    const set = jest.fn(async (key: string, value: string) => {
      if (key === ACTIVE_REFRESH_TOKEN_KEY && value === 'refresh-a') {
        markAStarted();
        await aSetGate;
      }
      durableSecrets.set(key, value);
    });
    const remove = jest.fn(async (key: string) => { durableSecrets.delete(key); });
    const secretStore = { get, set, remove } satisfies RuntimeTestSecretStore;
    const factoryInput = {
      apiOrigin: undefined,
      openVault: async () => { throw new Error('unused'); },
      platform: 'IOS' as const,
      deviceName: 'Topology test device',
      secretStore,
    };
    const runtimeA = createProductionMobileRuntime(factoryInput);
    const runtimeB = createProductionMobileRuntime(factoryInput);
    const graphA = runtimeA as unknown as {
      credentialPublicationCoordinator: ActiveRefreshCredentialCoordinator;
      credentialSecretStore: RuntimeTestSecretStore;
      credentialStoreProcessScope: object;
    };
    const graphB = runtimeB as unknown as {
      credentialPublicationCoordinator: ActiveRefreshCredentialCoordinator;
      credentialSecretStore: RuntimeTestSecretStore;
      credentialStoreProcessScope: object;
    };

    expect(graphA.credentialPublicationCoordinator).toBe(graphB.credentialPublicationCoordinator);
    expect(graphA.credentialSecretStore).not.toBe(graphB.credentialSecretStore);
    expect(graphA.credentialStoreProcessScope).toBe(secretStore);
    expect(graphB.credentialStoreProcessScope).toBe(secretStore);
    const coordinator = graphA.credentialPublicationCoordinator;
    const oldOwner = coordinator.createOwner();
    const ownerA = coordinator.createOwner();
    const ownerB = coordinator.createOwner();
    const oldPublication = await coordinator.publish(
      oldOwner,
      graphA.credentialSecretStore,
      'refresh-old',
    );
    expect(durableSecrets.get(ACTIVE_REFRESH_TOKEN_KEY)).toBe('refresh-old');
    const publicationAFlight = coordinator.publish(
      ownerA,
      graphA.credentialSecretStore,
      'refresh-a',
    );
    await aSetStarted;
    const publicationBFlight = coordinator.publish(
      ownerB,
      graphB.credentialSecretStore,
      'refresh-b',
    );
    expect(coordinator.pendingFlights()).toHaveLength(2);
    expect(durableSecrets.get(ACTIVE_REFRESH_TOKEN_KEY)).toBe('refresh-old');

    const settlements = Promise.allSettled([publicationAFlight, publicationBFlight]);
    releaseA();
    const [publicationA, publicationB] = await settlements;
    expect(publicationA.status).toBe('rejected');
    if (publicationA.status !== 'rejected') throw new Error('TEST_EXPECTED_STALE_A_PUBLICATION');
    expect(publicationA.reason).toMatchObject({ message: 'SESSION_GENERATION_CHANGED' });
    expect(publicationB.status).toBe('fulfilled');
    if (publicationB.status !== 'fulfilled') throw publicationB.reason;
    expect(durableSecrets.get(ACTIVE_REFRESH_TOKEN_KEY)).toBe('refresh-b');
    expect(set.mock.calls.map(([key, value]) => [key, value])).toEqual([
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-a'],
      [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-b'],
    ]);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenLastCalledWith(ACTIVE_REFRESH_TOKEN_KEY);
    const readsBeforeStaleRemoval = get.mock.calls.length;
    const removalsBeforeStaleRemoval = remove.mock.calls.length;
    expect(readsBeforeStaleRemoval).toBe(4);
    expect(removalsBeforeStaleRemoval).toBe(1);
    await expect(coordinator.removePublication(oldPublication)).resolves.toBe(false);
    expect(get).toHaveBeenCalledTimes(readsBeforeStaleRemoval);
    expect(remove).toHaveBeenCalledTimes(removalsBeforeStaleRemoval);
    expect(durableSecrets.get(ACTIVE_REFRESH_TOKEN_KEY)).toBe('refresh-b');

    await expect(coordinator.removePublication(publicationB.value)).resolves.toBe(true);
    expect(durableSecrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect(remove.mock.calls.map(([key]) => key)).toEqual([
      ACTIVE_REFRESH_TOKEN_KEY,
      ACTIVE_REFRESH_TOKEN_KEY,
    ]);
    expect(get.mock.calls.map(([key]) => key)).toEqual(Array(7).fill(ACTIVE_REFRESH_TOKEN_KEY));
    expect(coordinator.pendingFlights()).toHaveLength(0);
  });

  it('credential race: logout fences a blocked A sign-in before A can publish a refresh token', async () => {
    const secrets = new Map<string, string>();
    const fixture = dependencies({ secrets });
    const baseStore = fixture.dependencies.secretStore!;
    const coordinator = new ActiveRefreshCredentialCoordinator();
    let releaseA!: () => void;
    let markAStarted!: () => void;
    const aSetStarted = new Promise<void>((resolve) => { markAStarted = resolve; });
    const aSetGate = new Promise<void>((resolve) => { releaseA = resolve; });
    let blockedA = true;
    const blockedStore: RuntimeTestSecretStore = {
      get: baseStore.get,
      set: async (key, value) => {
        if (blockedA && key === ACTIVE_REFRESH_TOKEN_KEY && value === 'refresh-a') {
          blockedA = false;
          markAStarted();
          await aSetGate;
        }
        await baseStore.set(key, value);
      },
      remove: baseStore.remove,
    };
    const loginA = {
      outcome: 'SESSION' as const,
      accessToken: 'access-a', refreshToken: 'refresh-a', tokenType: 'Bearer' as const,
      expiresInSeconds: 900, deviceId: ids.deviceId,
      deviceSessionId: '00000000-0000-4000-8000-000000000006', integrityVerification: 'METADATA_ONLY' as const,
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    };
    const gatewayA = realSessionAuthGateway({ login: loginA });
    const runtimeA = new ProductionMobileRuntime({
      ...fixture.dependencies,
      secretStore: blockedStore,
      credentialPublicationCoordinator: coordinator,
      authGateway: gatewayA,
    });

    const signInA = runtimeA.signIn({ workspace: 'acme', identifier: 'a@example.com', password: 'password' });
    await aSetStarted;
    expect(coordinator.pendingFlights()).toHaveLength(1);
    const logout = runtimeA.logout();
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    releaseA();

    await expect(Promise.all([signInA, logout])).resolves.toEqual([undefined, undefined]);
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect(runtimeA.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', principal: null });
    expect((runtimeA as unknown as { session: MemoryAccessSession | null }).session).toBeNull();
    expect(coordinator.pendingFlights()).toHaveLength(0);
  });

  it('compensates a SESSION accepted after logout fences the sign-in', async () => {
    const secrets = new Map<string, string>();
    const fixture = dependencies({ secrets });
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const loginA = {
      outcome: 'SESSION' as const,
      accessToken: 'access-a', refreshToken: 'refresh-a', tokenType: 'Bearer' as const,
      expiresInSeconds: 900, deviceId: ids.deviceId,
      deviceSessionId: '00000000-0000-4000-8000-000000000006', integrityVerification: 'METADATA_ONLY' as const,
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    };
    const gatewayA = realSessionAuthGateway({ login: loginA });
    type LoginResult = Awaited<ReturnType<MobilePublicAuthGateway['login']>>;
    let releaseLogin!: (result: LoginResult) => void;
    let markLoginStarted!: () => void;
    const loginStarted = new Promise<void>((resolve) => { markLoginStarted = resolve; });
    const loginResult = new Promise<LoginResult>((resolve) => { releaseLogin = resolve; });
    jest.spyOn(gatewayA, 'login').mockImplementation(async () => {
      markLoginStarted();
      return loginResult;
    });
    let releaseRevoke!: () => void;
    let markRevokeStarted!: () => void;
    const revokeStarted = new Promise<void>((resolve) => { markRevokeStarted = resolve; });
    const revokeResult = new Promise<void>((resolve) => { releaseRevoke = resolve; });
    const revoke = jest.spyOn(gatewayA, 'logout').mockImplementation(async (accessToken) => {
      expect(accessToken).toBe(loginA.accessToken);
      markRevokeStarted();
      await revokeResult;
      return { revoked: true };
    });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      credentialPublicationCoordinator: coordinator,
      authGateway: gatewayA,
    });

    const signIn = runtime.signIn({ workspace: 'acme', identifier: 'a@example.com', password: 'password' });
    await loginStarted;
    const logout = runtime.logout();
    releaseLogin(loginA as LoginResult);
    await revokeStarted;

    let logoutSettled = false;
    void logout.then(() => { logoutSettled = true; });
    await Promise.resolve();
    expect(logoutSettled).toBe(false);
    expect(revoke).toHaveBeenCalledTimes(1);

    releaseRevoke();
    await expect(Promise.all([signIn, logout])).resolves.toEqual([undefined, undefined]);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', principal: null });
    expect((runtime as unknown as { session: MemoryAccessSession | null }).session).toBeNull();
    expect(coordinator.pendingFlights()).toHaveLength(0);
  });

  it('revokes a SESSION that completes after sparse logout without re-adopting authority', async () => {
    const secrets = new Map<string, string>();
    const fixture = dependencies({ secrets });
    const loginA = {
      outcome: 'SESSION' as const,
      accessToken: 'access-late-a', refreshToken: 'refresh-late-a', tokenType: 'Bearer' as const,
      expiresInSeconds: 900, deviceId: ids.deviceId,
      deviceSessionId: '00000000-0000-4000-8000-000000000008', integrityVerification: 'METADATA_ONLY' as const,
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    };
    const gatewayA = realSessionAuthGateway({ login: loginA });
    type LoginResult = Awaited<ReturnType<MobilePublicAuthGateway['login']>>;
    let releaseLogin!: (result: LoginResult) => void;
    let markLoginStarted!: () => void;
    const loginStarted = new Promise<void>((resolve) => { markLoginStarted = resolve; });
    jest.spyOn(gatewayA, 'login').mockImplementation(async () => {
      markLoginStarted();
      return new Promise<LoginResult>((resolve) => { releaseLogin = resolve; });
    });
    const revoke = jest.spyOn(gatewayA, 'logout').mockResolvedValue({ revoked: true });
    const runtime = new ProductionMobileRuntime({ ...fixture.dependencies, authGateway: gatewayA });

    const signIn = runtime.signIn({ workspace: 'acme', identifier: 'a@example.com', password: 'password' });
    await loginStarted;
    await runtime.logout();
    expect(revoke).not.toHaveBeenCalled();

    releaseLogin(loginA as LoginResult);
    await signIn;
    await waitForRuntimeCondition(
      () => revoke.mock.calls.length === 1,
      'late accepted SESSION compensation',
    );
    expect(revoke).toHaveBeenCalledWith(loginA.accessToken, expect.any(AbortSignal));
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', principal: null });
    expect((runtime as unknown as { session: MemoryAccessSession | null }).session).toBeNull();
  });

  it('does not classify an unresolved login as a confirmed server logout', async () => {
    const secrets = new Map<string, string>();
    const fixture = dependencies({ secrets });
    const privacyLogin = {
      outcome: 'PRIVACY_ONLY' as const,
      privacyStatusToken: 'privacy-late-token', tokenType: 'Bearer' as const,
      expiresInSeconds: 300, access: 'PRIVACY_STATUS_ONLY' as const,
    };
    const gateway = realSessionAuthGateway({ login: privacyLogin });
    type LoginResult = Awaited<ReturnType<MobilePublicAuthGateway['login']>>;
    let releaseLogin!: (result: LoginResult) => void;
    let markLoginStarted!: () => void;
    const loginStarted = new Promise<void>((resolve) => { markLoginStarted = resolve; });
    jest.spyOn(gateway, 'login').mockImplementation(async () => {
      markLoginStarted();
      return new Promise<LoginResult>((resolve) => { releaseLogin = resolve; });
    });
    const revoke = jest.spyOn(gateway, 'logout').mockResolvedValue({ revoked: true });
    const runtime = new ProductionMobileRuntime({ ...fixture.dependencies, authGateway: gateway });

    const signIn = runtime.signIn({ workspace: 'acme', identifier: 'a@example.com', password: 'password' });
    await loginStarted;
    await runtime.logout();
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
    expect(revoke).not.toHaveBeenCalled();

    releaseLogin(privacyLogin as LoginResult);
    await signIn;
    expect(revoke).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', principal: null, logout: null });
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
  });

  it('keeps a late rejected SESSION compensation retryable without restoring authority', async () => {
    const secrets = new Map<string, string>();
    const nativeFence = logoutIntentFenceFixture();
    const refresh = jest.fn(async () => ({
      accessToken: 'should-not-run', refreshToken: 'should-not-run', tokenType: 'Bearer', expiresInSeconds: 900,
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    }));
    const fixture = dependencies({ secrets, logoutIntentFence: nativeFence, refresh });
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const loginA = {
      outcome: 'SESSION' as const,
      accessToken: 'access-a', refreshToken: 'refresh-a', tokenType: 'Bearer' as const,
      expiresInSeconds: 900, deviceId: ids.deviceId,
      deviceSessionId: '00000000-0000-4000-8000-000000000006', integrityVerification: 'METADATA_ONLY' as const,
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    };
    const gatewayA = realSessionAuthGateway({ login: loginA });
    type LoginResult = Awaited<ReturnType<MobilePublicAuthGateway['login']>>;
    let releaseLogin!: (result: LoginResult) => void;
    const loginStarted = new Promise<void>((resolve) => {
      jest.spyOn(gatewayA, 'login').mockImplementation(async () => {
        resolve();
        return new Promise<LoginResult>((resolveLogin) => { releaseLogin = resolveLogin; });
      });
    });
    const revoke = jest.spyOn(gatewayA, 'logout')
      .mockRejectedValueOnce(new Error('SERVER_REVOKE_PRIVATE_DETAIL'))
      .mockResolvedValue({ revoked: true });
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      credentialPublicationCoordinator: coordinator,
      authGateway: gatewayA,
    });

    const signIn = runtime.signIn({ workspace: 'acme', identifier: 'a@example.com', password: 'password' });
    await loginStarted;
    await runtime.logout();
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', principal: null });
    releaseLogin(loginA as LoginResult);
    await signIn;
    await waitForRuntimeCondition(
      () => runtime.getSnapshot().phase === 'SERVER_REVOKE_UNCONFIRMED',
      'late rejected SESSION recovery',
    );

    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenLastCalledWith(loginA.accessToken, expect.any(AbortSignal));
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SERVER_REVOKE_UNCONFIRMED',
      principal: null,
      writeAuthority: 'FROZEN',
      logout: { state: 'SERVER_UNCONFIRMED', pendingSteps: ['SERVER'], serverStatus: 'REJECTED' },
    });
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('SERVER_REVOKE_PRIVATE_DETAIL');
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain(loginA.accessToken);
    expect(nativeFence.begin).toHaveBeenCalledTimes(2);
    expect(nativeFence.read).toHaveBeenCalledTimes(1);

    const relaunched = new ProductionMobileRuntime({
      ...dependencies({ secrets, logoutIntentFence: nativeFence, refresh }).dependencies,
      logoutIntentFence: nativeFence,
    } as never);
    await relaunched.start();
    expect(relaunched.getSnapshot()).toMatchObject({
      phase: 'LOGOUT_RECOVERY_REQUIRED',
      logout: { state: 'LOCAL_RECOVERY_REQUIRED' },
    });
    expect((relaunched as unknown as { vault: PrincipalVaultSession | null }).vault).toBeNull();
    expect(refresh).not.toHaveBeenCalled();

    await runtime.retryLogoutRecovery();
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', principal: null, logout: null });
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
  });

  it('keeps late SESSION compensation local-recovery-owned when intent begin is rejected', async () => {
    const secrets = new Map<string, string>();
    const nativeFence = logoutIntentFenceFixture();
    const firstBegin = nativeFence.begin.getMockImplementation()!;
    nativeFence.begin.mockImplementationOnce(firstBegin);
    nativeFence.begin.mockRejectedValueOnce(new Error('PRIVATE_LATE_INTENT_BEGIN_FAILURE'));
    const fixture = dependencies({ secrets, logoutIntentFence: nativeFence });
    const loginA = {
      outcome: 'SESSION' as const,
      accessToken: 'access-late-intent-a', refreshToken: 'refresh-late-intent-a', tokenType: 'Bearer' as const,
      expiresInSeconds: 900, deviceId: ids.deviceId,
      deviceSessionId: '00000000-0000-4000-8000-000000000009', integrityVerification: 'METADATA_ONLY' as const,
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    };
    const gateway = realSessionAuthGateway({ login: loginA });
    type LoginResult = Awaited<ReturnType<MobilePublicAuthGateway['login']>>;
    let releaseLogin!: (result: LoginResult) => void;
    let markLoginStarted!: () => void;
    const loginStarted = new Promise<void>((resolve) => { markLoginStarted = resolve; });
    jest.spyOn(gateway, 'login').mockImplementation(async () => {
      markLoginStarted();
      return new Promise<LoginResult>((resolve) => { releaseLogin = resolve; });
    });
    const revoke = jest.spyOn(gateway, 'logout')
      .mockRejectedValueOnce(new Error('PRIVATE_LATE_REVOKE_FAILURE'))
      .mockResolvedValue({ revoked: true });
    const runtime = new ProductionMobileRuntime({ ...fixture.dependencies, authGateway: gateway });

    const signIn = runtime.signIn({ workspace: 'acme', identifier: 'a@example.com', password: 'password' });
    await loginStarted;
    await runtime.logout();
    releaseLogin(loginA as LoginResult);
    await signIn;
    await waitForRuntimeCondition(
      () => runtime.getSnapshot().phase === 'SIGNING_OUT',
      'late SESSION local intent recovery',
    );
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SIGNING_OUT',
      logout: { state: 'LOCAL_RECOVERY_REQUIRED' },
    });
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain(loginA.accessToken);

    await runtime.retryLogoutRecovery();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'SERVER_REVOKE_UNCONFIRMED',
      logout: { state: 'SERVER_UNCONFIRMED' },
    });
    await runtime.retryLogoutRecovery();
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
  });

  it('bounds late SESSION recovery when intent readback never settles', async () => {
    jest.useFakeTimers();
    try {
      const secrets = new Map<string, string>();
      const nativeFence = logoutIntentFenceFixture();
      nativeFence.read.mockImplementationOnce(async () => new Promise(() => undefined));
      const fixture = dependencies({ secrets, logoutIntentFence: nativeFence });
      const loginA = {
        outcome: 'SESSION' as const,
        accessToken: 'access-late-readback-a', refreshToken: 'refresh-late-readback-a', tokenType: 'Bearer' as const,
        expiresInSeconds: 900, deviceId: ids.deviceId,
        deviceSessionId: '00000000-0000-4000-8000-000000000010', integrityVerification: 'METADATA_ONLY' as const,
        accountAccess: fullAccess,
        accountAccessRevision: ACCOUNT_REVISION_R1,
      };
      const gateway = realSessionAuthGateway({ login: loginA });
      type LoginResult = Awaited<ReturnType<MobilePublicAuthGateway['login']>>;
      let releaseLogin!: (result: LoginResult) => void;
      let markLoginStarted!: () => void;
      const loginStarted = new Promise<void>((resolve) => { markLoginStarted = resolve; });
      jest.spyOn(gateway, 'login').mockImplementation(async () => {
        markLoginStarted();
        return new Promise<LoginResult>((resolve) => { releaseLogin = resolve; });
      });
      const revoke = jest.spyOn(gateway, 'logout').mockRejectedValue(new Error('PRIVATE_LATE_REVOKE_TIMEOUT'));
      const runtime = new ProductionMobileRuntime({
        ...fixture.dependencies,
        authGateway: gateway,
        logoutQuiescenceTimeoutMs: 1_000,
      });

      const signIn = runtime.signIn({ workspace: 'acme', identifier: 'a@example.com', password: 'password' });
      await loginStarted;
      await runtime.logout();
      expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', logout: null });
      releaseLogin(loginA as LoginResult);
      await signIn;
      await Promise.resolve();
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(1_000);
      await Promise.resolve();
      await Promise.resolve();

      expect(revoke).toHaveBeenCalledTimes(1);
      expect(nativeFence.read).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'SIGNING_OUT',
        logout: { state: 'LOCAL_RECOVERY_REQUIRED' },
      });
      expect(JSON.stringify(runtime.getSnapshot())).not.toContain(loginA.accessToken);
    } finally {
      jest.useRealTimers();
    }
  });

  it('bounds a pending SESSION compensation and reuses one late revoke on retry', async () => {
    jest.useFakeTimers();
    try {
      const secrets = new Map<string, string>();
      const fixture = dependencies({ secrets });
      const coordinator = new ActiveRefreshCredentialCoordinator();
      const loginA = {
        outcome: 'SESSION' as const,
        accessToken: 'access-a', refreshToken: 'refresh-a', tokenType: 'Bearer' as const,
        expiresInSeconds: 900, deviceId: ids.deviceId,
        deviceSessionId: '00000000-0000-4000-8000-000000000006', integrityVerification: 'METADATA_ONLY' as const,
        accountAccess: fullAccess,
        accountAccessRevision: ACCOUNT_REVISION_R1,
      };
      const gatewayA = realSessionAuthGateway({ login: loginA });
      type LoginResult = Awaited<ReturnType<MobilePublicAuthGateway['login']>>;
      let releaseLogin!: (result: LoginResult) => void;
      const loginStarted = new Promise<void>((resolve) => {
        jest.spyOn(gatewayA, 'login').mockImplementation(async () => {
          resolve();
          return new Promise<LoginResult>((resolveLogin) => { releaseLogin = resolveLogin; });
        });
      });
      let releaseRevoke!: () => void;
      let markRevokeStarted!: () => void;
      const revokeStarted = new Promise<void>((resolve) => { markRevokeStarted = resolve; });
      const revokeResult = new Promise<void>((resolve) => { releaseRevoke = resolve; });
      const revoke = jest.spyOn(gatewayA, 'logout').mockImplementation(async (accessToken) => {
        expect(accessToken).toBe(loginA.accessToken);
        markRevokeStarted();
        await revokeResult;
        return { revoked: true };
      });
      const runtime = new ProductionMobileRuntime({
        ...fixture.dependencies,
        credentialPublicationCoordinator: coordinator,
        authGateway: gatewayA,
      });

      const signIn = runtime.signIn({ workspace: 'acme', identifier: 'a@example.com', password: 'password' });
      await loginStarted;
      await runtime.logout();
      expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', principal: null });
      releaseLogin(loginA as LoginResult);
      await revokeStarted;
      await jest.advanceTimersByTimeAsync(2_999);
      expect(runtime.getSnapshot().phase).toBe('SIGNED_OUT');
      await jest.advanceTimersByTimeAsync(1);
      await signIn;
      await Promise.resolve();
      await Promise.resolve();
      expect(runtime.getSnapshot().phase).toBe('SERVER_REVOKE_UNCONFIRMED');

      expect(runtime.getSnapshot()).toMatchObject({
        phase: 'SERVER_REVOKE_UNCONFIRMED',
        principal: null,
        logout: { state: 'SERVER_UNCONFIRMED', pendingSteps: ['SERVER'], serverStatus: 'TIMED_OUT' },
      });
      expect(revoke).toHaveBeenCalledTimes(1);
      releaseRevoke();
      await Promise.resolve();
      await runtime.retryLogoutRecovery();
      expect(revoke).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot()).toMatchObject({ phase: 'SIGNED_OUT', principal: null, logout: null });
      expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('credential race: a blocked A sign-in cannot overwrite a later B sign-in token or principal', async () => {
    const companyB = '00000000-0000-0000-0000-000000000101';
    const principalB = '00000000-0000-0000-0000-000000000102';
    const facilityB = '00000000-0000-0000-0000-000000000103';
    const deviceB = '00000000-0000-0000-0000-000000000104';
    const meB: MobileMeV2Response = {
      ...me,
      principal: { ...me.principal, companyId: companyB, principalId: principalB, assignedFacilityIds: [facilityB] },
      facilities: [{
        id: facilityB,
        name: 'Vessel B',
        manifest: { ...me.facilities[0]!.manifest, companyId: companyB, facilityId: facilityB },
      }],
    };
    const bootstrapB: MobileBootstrapV2Response = {
      ...meB,
      leases: [{
        lease: {
          ...bootstrap.leases[0]!.lease,
          leaseId: '00000000-0000-0000-0000-000000000105',
          companyId: companyB,
          principalId: principalB,
          facilityId: facilityB,
          deviceId: deviceB,
        },
        leaseToken: 'signed-lease-b',
        authorizationRevision: meB.authorizationRevision,
        accountAccess: fullAccess,
        accountAccessRevision: ACCOUNT_REVISION_R1,
      }],
    };
    const secrets = new Map<string, string>();
    const fixture = dependencies({ secrets });
    const baseStore = fixture.dependencies.secretStore!;
    const coordinator = new ActiveRefreshCredentialCoordinator();
    let releaseA!: () => void;
    let markAStarted!: () => void;
    const aSetStarted = new Promise<void>((resolve) => { markAStarted = resolve; });
    const aSetGate = new Promise<void>((resolve) => { releaseA = resolve; });
    let blockedA = true;
    const blockedStore: RuntimeTestSecretStore = {
      get: baseStore.get,
      set: async (key, value) => {
        if (blockedA && key === ACTIVE_REFRESH_TOKEN_KEY && value === 'refresh-a') {
          blockedA = false;
          markAStarted();
          await aSetGate;
        }
        await baseStore.set(key, value);
      },
      remove: baseStore.remove,
    };
    const loginA = {
      outcome: 'SESSION' as const,
      accessToken: 'access-a', refreshToken: 'refresh-a', tokenType: 'Bearer' as const,
      expiresInSeconds: 900, deviceId: ids.deviceId,
      deviceSessionId: '00000000-0000-4000-8000-000000000106', integrityVerification: 'METADATA_ONLY' as const,
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    };
    const loginB = {
      outcome: 'SESSION' as const,
      accessToken: 'access-b', refreshToken: 'refresh-b', tokenType: 'Bearer' as const,
      expiresInSeconds: 900, deviceId: deviceB,
      deviceSessionId: '00000000-0000-4000-8000-000000000107', integrityVerification: 'METADATA_ONLY' as const,
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    };
    const runtimeA = new ProductionMobileRuntime({
      ...fixture.dependencies,
      secretStore: blockedStore,
      credentialPublicationCoordinator: coordinator,
      authGateway: realSessionAuthGateway({ login: loginA }),
      createApi: () => ({
        me: async () => me,
        bootstrap: async () => bootstrap,
        logout: async () => undefined,
      }) as never,
    });
    const gatewayB = realSessionAuthGateway({ login: loginB, me: meB, bootstrap: bootstrapB });
    const gatewayBAuthSpies = [
      jest.spyOn(gatewayB, 'login'),
      jest.spyOn(gatewayB, 'me'),
      jest.spyOn(gatewayB, 'bootstrap'),
    ];
    const runtimeB = new ProductionMobileRuntime({
      ...fixture.dependencies,
      secretStore: blockedStore,
      credentialPublicationCoordinator: coordinator,
      authGateway: gatewayB,
      createApi: () => ({
        me: async () => meB,
        bootstrap: async () => bootstrapB,
        logout: async () => undefined,
      }) as never,
    });

    const signInA = runtimeA.signIn({ workspace: 'acme', identifier: 'a@example.com', password: 'password' });
    await aSetStarted;
    const signInB = runtimeB.signIn({ workspace: 'company-b', identifier: 'b@example.com', password: 'password' });
    let signInBSettled = false;
    void signInB.then(() => { signInBSettled = true; }, () => { signInBSettled = true; });
    await waitForRuntimeCondition(
      () => gatewayBAuthSpies[0]!.mock.calls.length === 1
        && coordinator.pendingFlights().length === 1,
      'B authentication reaches its A-publication quiescence gate',
    );
    expect(signInBSettled).toBe(false);
    // B waits for A's already-started publication before its own runtime
    // transition; releasing the real SecureStore gate lets A become stale and
    // clean itself up, after which B can publish the winning credentials.
    releaseA();

    await expect(Promise.all([signInA, signInB])).resolves.toEqual([undefined, undefined]);
    expect(secrets.get(ACTIVE_REFRESH_TOKEN_KEY)).toBe('refresh-b');
    // B wins the shared durable credential race. A's separate runtime graph
    // may retain its already-hydrated locked view, but it must not overwrite
    // the durable token or B's principal/session.
    expect(runtimeA.getSnapshot().phase).toBe('LOCKED');
    expect(runtimeB.getSnapshot()).toMatchObject({
      phase: 'LOCKED',
      principal: { companyId: companyB, principalId: principalB },
    });
    const sessionB = (runtimeB as unknown as { session: MemoryAccessSession | null }).session;
    expect(sessionB?.currentState()).toBe('AUTHENTICATED');
    expect(sessionB?.currentAccessToken()).toBe('access-b');
    expect(coordinator.pendingFlights()).toHaveLength(0);
  });

  it('credential race: a terminal fence drains an active refresh rotation without reviving its late token', async () => {
    const secrets = new Map([[ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old']]);
    const fixture = dependencies({ secrets });
    const baseStore = fixture.dependencies.secretStore!;
    const coordinator = new ActiveRefreshCredentialCoordinator();
    let releaseRotation!: () => void;
    let markRotationStarted!: () => void;
    const rotationStarted = new Promise<void>((resolve) => { markRotationStarted = resolve; });
    const rotationGate = new Promise<void>((resolve) => { releaseRotation = resolve; });
    let blockRotation = true;
    const blockedStore: RuntimeTestSecretStore = {
      get: baseStore.get,
      set: async (key, value) => {
        if (blockRotation && key === ACTIVE_REFRESH_TOKEN_KEY && value === 'refresh-new') {
          blockRotation = false;
          markRotationStarted();
          await rotationGate;
        }
        await baseStore.set(key, value);
      },
      remove: baseStore.remove,
    };
    const refresh = jest.fn(async () => ({
      accessToken: 'access-new', refreshToken: 'refresh-new', tokenType: 'Bearer' as const,
      expiresInSeconds: 900, accountAccess: fullAccess, accountAccessRevision: ACCOUNT_REVISION_R1,
    }));
    const runtime = new ProductionMobileRuntime({
      ...fixture.dependencies,
      secretStore: blockedStore,
      credentialPublicationCoordinator: coordinator,
      authGateway: { refresh } as never,
    });
    const session = new MemoryAccessSession(
      null,
      blockedStore,
      refresh,
      ACTIVE_REFRESH_TOKEN_KEY,
      coordinator,
    );
    await session.publishLogin({
      outcome: 'SESSION',
      accessToken: 'access-old', refreshToken: 'refresh-old', tokenType: 'Bearer', expiresInSeconds: 900,
      deviceId: ids.deviceId, deviceSessionId: '00000000-0000-0000-0000-000000000108',
      integrityVerification: 'METADATA_ONLY', accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_REVISION_R1,
    });
    Object.assign(runtime as unknown as Record<string, unknown>, {
      session,
      snapshot: readySnapshot(runtime, { principal: me.principal }),
    });

    const rotation = session.refresh();
    await rotationStarted;
    const terminal = runtime.handleAuthorityEvent('TOKEN_EXPIRED');
    expect(secrets.get(ACTIVE_REFRESH_TOKEN_KEY)).toBe('refresh-old');
    releaseRotation();

    const [rotationResult, terminalResult] = await Promise.allSettled([rotation, terminal]);
    expect(rotationResult.status).toBe('rejected');
    expect(terminalResult.status).toBe('fulfilled');
    expect(secrets.has(ACTIVE_REFRESH_TOKEN_KEY)).toBe(false);
    expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
    expect(session.currentAccessToken()).toBeNull();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: 'REAUTHENTICATION_REQUIRED',
      writeAuthority: 'FROZEN',
      errorCode: 'REAUTHENTICATION_REQUIRED',
    });
    expect(coordinator.pendingFlights()).toHaveLength(0);
  });
});
