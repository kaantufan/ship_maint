import {
  MobileLoginV2ResponseSchema,
  MobileRefreshV2ResponseSchema,
  type MobileLoginV2Response,
  type MobileRefreshV2Response,
} from '@neryth/shared/mobile';
import { scopedSecretName, type SecureSecretStore } from '@/security/secureStore';
import { MobileApiError } from '@/api/client';
import { MobilePublicAuthTransportError, isRetryablePreDispatchTransportError } from '@/runtime/authGateway';

type MobileSessionLoginResponse = Extract<MobileLoginV2Response, { outcome: 'SESSION' }>;
type MobileSessionAccountAccess = MobileSessionLoginResponse['accountAccess'];

const ACTIVE_REFRESH_OWNER_BRAND = Symbol('neryth.active-refresh-owner');
const ACTIVE_REFRESH_FENCE_BRAND = Symbol('neryth.active-refresh-fence');
const ACTIVE_REFRESH_PUBLICATION_BRAND = Symbol('neryth.active-refresh-publication');
const DEFAULT_ACTIVE_REFRESH_TOKEN_KEY = 'neryth.refresh-token.active.v1';

export type ActiveRefreshCredentialOwner = {
  readonly [ACTIVE_REFRESH_OWNER_BRAND]: true;
};

export type ActiveRefreshCredentialFence = Readonly<{
  readonly [ACTIVE_REFRESH_FENCE_BRAND]: true;
}>;

export type ActiveRefreshCredentialPublication = Readonly<{
  readonly [ACTIVE_REFRESH_PUBLICATION_BRAND]: true;
}>;

type ActiveRefreshCredentialFenceState = Readonly<{
  epoch: number;
  cutoffSerial: number;
}>;

type ActiveRefreshCredentialRecord = Readonly<{
  owner: ActiveRefreshCredentialOwner;
  secretStore: SecureSecretStore;
  secretName: string;
  epoch: number;
  serial: number;
}>;

/**
 * Serializes process-wide refresh-token authority while keeping each session
 * owner opaque. Epochs are captured synchronously when an operation is
 * requested so a later fence invalidates work already waiting in the queue.
 */
export class ActiveRefreshCredentialCoordinator {
  private tail: Promise<void> = Promise.resolve();
  private readonly pending = new Set<Promise<void>>();
  private readonly owners = new WeakSet<object>();
  private readonly fences = new WeakSet<object>();
  private readonly fenceStates = new WeakMap<object, ActiveRefreshCredentialFenceState>();
  private readonly publications = new WeakSet<object>();
  private readonly publicationRecords = new WeakMap<object, ActiveRefreshCredentialRecord>();
  private epoch = 0;
  private publicationSerial = 0;
  private current: ActiveRefreshCredentialRecord | null = null;

  constructor(private readonly defaultSecretName = DEFAULT_ACTIVE_REFRESH_TOKEN_KEY) {}

  createOwner(): ActiveRefreshCredentialOwner {
    const owner = Object.freeze({ [ACTIVE_REFRESH_OWNER_BRAND]: true as const });
    this.owners.add(owner);
    return owner;
  }

  pendingFlights(): readonly Promise<void>[] { return [...this.pending]; }

  /** Must remain synchronous: callers fence before starting a replacement identity. */
  fence(): ActiveRefreshCredentialFence {
    this.epoch += 1;
    const fence = Object.freeze({ [ACTIVE_REFRESH_FENCE_BRAND]: true as const });
    this.fences.add(fence);
    this.fenceStates.set(fence, Object.freeze({
      epoch: this.epoch,
      cutoffSerial: this.publicationSerial,
    }));
    return fence;
  }

  private assertOwner(owner: ActiveRefreshCredentialOwner): void {
    if (!owner || typeof owner !== 'object' || !this.owners.has(owner)) {
      throw new Error('ACTIVE_REFRESH_CREDENTIAL_OWNER_INVALID');
    }
  }

  private fenceState(fence: ActiveRefreshCredentialFence): ActiveRefreshCredentialFenceState {
    if (!fence || typeof fence !== 'object' || !this.fences.has(fence)) {
      throw new Error('ACTIVE_REFRESH_CREDENTIAL_FENCE_INVALID');
    }
    const state = this.fenceStates.get(fence);
    if (!state) throw new Error('ACTIVE_REFRESH_CREDENTIAL_FENCE_INVALID');
    return state;
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const resultFlight = this.tail.then(operation, operation);
    let settlement!: Promise<void>;
    settlement = resultFlight.then(
      () => { this.pending.delete(settlement); },
      () => { this.pending.delete(settlement); },
    );
    this.tail = settlement;
    this.pending.add(settlement);
    return resultFlight;
  }

  runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    return this.enqueue(operation);
  }

  private assertCurrent(operationEpoch: number, isCurrent: () => boolean): void {
    if (operationEpoch !== this.epoch || !isCurrent() || operationEpoch !== this.epoch) {
      throw new Error('SESSION_GENERATION_CHANGED');
    }
  }

  private publication(record: ActiveRefreshCredentialRecord): ActiveRefreshCredentialPublication {
    const publication = Object.freeze({ [ACTIVE_REFRESH_PUBLICATION_BRAND]: true as const });
    this.publications.add(publication);
    this.publicationRecords.set(publication, record);
    return publication;
  }

  private publicationRecord(
    publication: ActiveRefreshCredentialPublication,
  ): ActiveRefreshCredentialRecord {
    if (!publication || typeof publication !== 'object' || !this.publications.has(publication)) {
      throw new Error('ACTIVE_REFRESH_CREDENTIAL_PUBLICATION_INVALID');
    }
    const record = this.publicationRecords.get(publication);
    if (!record) throw new Error('ACTIVE_REFRESH_CREDENTIAL_PUBLICATION_INVALID');
    return record;
  }

  private async removeExact(
    secretStore: SecureSecretStore,
    secretName: string,
    token: string,
  ): Promise<boolean> {
    const stored = await secretStore.get(secretName, 'REFRESH_TOKEN');
    if (stored !== token) return false;
    await secretStore.remove(secretName);
    const confirmed = await secretStore.get(secretName, 'REFRESH_TOKEN');
    if (confirmed !== null) {
      throw new Error('ACTIVE_REFRESH_TOKEN_REMOVE_FAILED');
    }
    return true;
  }

  private async commitDurable<T>(
    secretStore: SecureSecretStore,
    secretName: string,
    token: string,
    operationEpoch: number,
    isCurrent: () => boolean,
    commit: () => T,
  ): Promise<T> {
    let writeAttempted = false;
    try {
      this.assertCurrent(operationEpoch, isCurrent);
      // Native SecureStore can commit before reporting an error. Treat every
      // set attempt as potentially durable and clean the exact token below.
      writeAttempted = true;
      await secretStore.set(secretName, token, 'REFRESH_TOKEN');
      this.assertCurrent(operationEpoch, isCurrent);
      const confirmed = await secretStore.get(secretName, 'REFRESH_TOKEN');
      if (confirmed !== token) {
        throw new Error('REFRESH_TOKEN_COMMIT_FAILED');
      }
      // The last lifecycle/epoch validation and authority publication must be
      // one synchronous continuation. A fence raised by the guard itself is
      // caught by assertCurrent's post-guard epoch check.
      this.assertCurrent(operationEpoch, isCurrent);
      return commit();
    } catch (cause) {
      if (!writeAttempted) throw cause;
      try {
        // Cleanup stays inside the same serialized callback so no newer
        // publication can be removed by this stale operation.
        await this.removeExact(secretStore, secretName, token);
      } catch (cleanupCause) {
        this.epoch += 1;
        throw new Error('ACTIVE_REFRESH_TOKEN_CLEANUP_FAILED', { cause: cleanupCause });
      }
      throw cause;
    }
  }

  private publishAtEpoch(
    operationEpoch: number,
    owner: ActiveRefreshCredentialOwner,
    secretStore: SecureSecretStore,
    token: string,
    isCurrent: () => boolean,
    secretName: string,
  ): Promise<ActiveRefreshCredentialPublication> {
    this.assertOwner(owner);
    return this.enqueue(async () => {
      return this.commitDurable(secretStore, secretName, token, operationEpoch, isCurrent, () => {
        const record = Object.freeze({
          owner,
          secretStore,
          secretName,
          epoch: operationEpoch,
          serial: ++this.publicationSerial,
        });
        this.current = record;
        return this.publication(record);
      });
    });
  }

  async publish(
    owner: ActiveRefreshCredentialOwner,
    secretStore: SecureSecretStore,
    token: string,
    isCurrent: () => boolean = () => true,
    secretName = this.defaultSecretName,
  ): Promise<ActiveRefreshCredentialPublication> {
    // Direct callers get an invocation-time replacement fence by default.
    // Callers that fenced before asynchronous preparation must retain that
    // exact capability and use publishThroughFence instead.
    this.assertOwner(owner);
    const fence = this.fence();
    return this.publishThroughFence(fence, owner, secretStore, token, isCurrent, secretName);
  }

  async publishThroughFence(
    fence: ActiveRefreshCredentialFence,
    owner: ActiveRefreshCredentialOwner,
    secretStore: SecureSecretStore,
    token: string,
    isCurrent: () => boolean = () => true,
    secretName = this.defaultSecretName,
  ): Promise<ActiveRefreshCredentialPublication> {
    const operationEpoch = this.fenceState(fence).epoch;
    return this.publishAtEpoch(
      operationEpoch,
      owner,
      secretStore,
      token,
      isCurrent,
      secretName,
    );
  }

  async readAndClaim(
    owner: ActiveRefreshCredentialOwner,
    secretStore: SecureSecretStore,
    isCurrent: () => boolean = () => true,
    secretName = this.defaultSecretName,
  ): Promise<string | null> {
    this.assertOwner(owner);
    const operationEpoch = this.epoch;
    return this.enqueue(async () => {
      this.assertCurrent(operationEpoch, isCurrent);
      const current = this.current;
      if (current && (current.epoch !== operationEpoch
        || current.owner !== owner || current.secretStore !== secretStore
        || current.secretName !== secretName)) {
        throw new Error('SESSION_GENERATION_CHANGED');
      }
      const token = await secretStore.get(secretName, 'REFRESH_TOKEN');
      this.assertCurrent(operationEpoch, isCurrent);
      if (token === null || token === undefined) {
        if (current && this.current === current) this.current = null;
        return null;
      }
      if (!current) {
        this.current = Object.freeze({
          owner,
          secretStore,
          secretName,
          epoch: operationEpoch,
          serial: ++this.publicationSerial,
        });
      }
      return token;
    });
  }

  async rotateIfOwner(
    owner: ActiveRefreshCredentialOwner,
    secretStore: SecureSecretStore,
    token: string,
    isCurrent: () => boolean = () => true,
    secretName = this.defaultSecretName,
  ): Promise<ActiveRefreshCredentialPublication> {
    this.assertOwner(owner);
    const operationEpoch = this.epoch;
    return this.enqueue(async () => {
      const current = this.current;
      if (!current || current.epoch !== operationEpoch
        || current.owner !== owner || current.secretStore !== secretStore
        || current.secretName !== secretName) {
        throw new Error('SESSION_GENERATION_CHANGED');
      }
      this.assertCurrent(operationEpoch, isCurrent);
      return this.commitDurable(secretStore, secretName, token, operationEpoch, isCurrent, () => {
        if (this.current !== current) throw new Error('SESSION_GENERATION_CHANGED');
        const record = Object.freeze({
          owner,
          secretStore,
          secretName,
          epoch: operationEpoch,
          serial: ++this.publicationSerial,
        });
        this.current = record;
        return this.publication(record);
      });
    });
  }

  async commitIfOwner(
    owner: ActiveRefreshCredentialOwner,
    secretStore: SecureSecretStore,
    commit: () => undefined,
    isCurrent: () => boolean = () => true,
    secretName = this.defaultSecretName,
  ): Promise<void> {
    this.assertOwner(owner);
    const operationEpoch = this.epoch;
    return this.enqueue(async () => {
      const current = this.current;
      if (!current || current.epoch !== operationEpoch
        || current.owner !== owner || current.secretStore !== secretStore
        || current.secretName !== secretName) {
        throw new Error('SESSION_GENERATION_CHANGED');
      }
      this.assertCurrent(operationEpoch, isCurrent);
      // This callback is deliberately synchronous. It may start asynchronous
      // work, but no await or microtask boundary can sit between validation
      // and dispatch/publication.
      commit();
    });
  }

  async removePublication(publication: ActiveRefreshCredentialPublication): Promise<boolean> {
    const record = this.publicationRecord(publication);
    return this.enqueue(async () => {
      if (this.current !== record) return false;
      const token = await record.secretStore.get(record.secretName, 'REFRESH_TOKEN');
      if (token === null || token === undefined) {
        if (this.current === record) this.current = null;
        return false;
      }
      const removed = await this.removeExact(record.secretStore, record.secretName, token);
      if (removed && this.current === record) this.current = null;
      return removed;
    });
  }

  async removeIfOwner(
    owner: ActiveRefreshCredentialOwner,
    secretStore: SecureSecretStore,
  ): Promise<boolean> {
    this.assertOwner(owner);
    const operationEpoch = this.epoch;
    return this.enqueue(async () => {
      const current = this.current;
      if (!current || current.owner !== owner || current.secretStore !== secretStore
        || operationEpoch !== this.epoch) return false;
      const token = await current.secretStore.get(current.secretName, 'REFRESH_TOKEN');
      if (token === null || token === undefined) {
        if (this.current === current) this.current = null;
        return false;
      }
      const removed = await this.removeExact(current.secretStore, current.secretName, token);
      if (removed && this.current === current) this.current = null;
      return removed;
    });
  }

  async removeThroughFence(
    fence: ActiveRefreshCredentialFence,
    secretStore: SecureSecretStore,
  ): Promise<boolean> {
    const fenceState = this.fenceState(fence);
    return this.enqueue(async () => {
      const current = this.current;
      if (current) {
        if (current.serial > fenceState.cutoffSerial || current.epoch >= fenceState.epoch
          || current.secretStore !== secretStore) return false;
        const token = await current.secretStore.get(current.secretName, 'REFRESH_TOKEN');
        if (token === null || token === undefined) {
          if (this.current === current) this.current = null;
          return false;
        }
        const removed = await this.removeExact(current.secretStore, current.secretName, token);
        if (removed && this.current === current) this.current = null;
        return removed;
      }
      // A cold start may fence before any owner claims the durable alias.
      // Only remove an unclaimed token while this exact fence is current.
      if (this.epoch !== fenceState.epoch) return false;
      const token = await secretStore.get(this.defaultSecretName, 'REFRESH_TOKEN');
      if (token === null || token === undefined) return false;
      return this.removeExact(secretStore, this.defaultSecretName, token);
    });
  }
}

function parseLoginSessionResponse(value: unknown): MobileSessionLoginResponse {
  const parsed = MobileLoginV2ResponseSchema.parse(value);
  if (parsed.outcome !== 'SESSION') throw new Error('MOBILE_LOGIN_SESSION_REQUIRED');
  return parsed;
}

export type SessionState = 'ANONYMOUS' | 'AUTHENTICATED' | 'SIGN_IN_REQUIRED';

function isExplicitRefreshRejection(error: unknown): error is { status: number; code: string } {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { status?: unknown; code?: unknown };
  return (candidate.status === 401 || candidate.status === 403) && typeof candidate.code === 'string';
}

function isOrdinaryTransportOutage(error: unknown): boolean {
  return isRetryablePreDispatchTransportError(error);
}

/**
 * A refresh outcome that proves no server decision (no HTTP response, edge 5xx, or a
 * contract-carrying 5xx/429) keeps the session and stored token: if the server did
 * commit a rotation whose response was lost, the next refresh replays the old token
 * and the server revokes the device (mobileAuthService.ts REFRESH_REPLAY/CAS_LOSS),
 * so fail-closed is kept server-side. A 2xx that cannot be read stays terminal.
 */
function transientRefreshFailure(error: unknown): MobilePublicAuthTransportError | null {
  if (error instanceof MobilePublicAuthTransportError) {
    return error.successResponseReceived ? null : error;
  }
  if (error instanceof MobileApiError && (error.status >= 500 || error.status === 429)) {
    return new MobilePublicAuthTransportError('DISPATCHED');
  }
  return null;
}

function isNonTerminalRefreshFailure(error: unknown): boolean {
  return isOrdinaryTransportOutage(error)
    || (error instanceof MobilePublicAuthTransportError && !error.successResponseReceived);
}

function isSessionGenerationChanged(error: unknown): boolean {
  return error instanceof Error && error.message === 'SESSION_GENERATION_CHANGED';
}

export class MemoryAccessSession {
  private accessToken: string | null = null;
  private accountAccess: MobileSessionAccountAccess | null = null;
  private accountAccessRevision: string | null = null;
  private readonly authorityListeners = new Set<() => void>();
  private refreshFlight: Promise<string> | null = null;
  private readonly credentialCoordinator: ActiveRefreshCredentialCoordinator;
  private readonly credentialOwner: ActiveRefreshCredentialOwner;
  private generation = 0;
  private state: SessionState = 'ANONYMOUS';

  constructor(
    private readonly scope: { companyId: string; principalId: string } | null,
    private readonly secretStore: SecureSecretStore,
    private readonly refreshRequest: (refreshToken: string) => Promise<unknown>,
    private readonly refreshSecretName?: string,
    credentialCoordinator?: ActiveRefreshCredentialCoordinator,
  ) {
    this.credentialCoordinator = credentialCoordinator ?? new ActiveRefreshCredentialCoordinator();
    this.credentialOwner = this.credentialCoordinator.createOwner();
  }

  currentState(): SessionState { return this.state; }
  currentAccessToken(): string | null { return this.accessToken; }
  currentAccountAccess(): MobileSessionAccountAccess | null { return this.accountAccess; }
  currentAccountAccessRevision(): string | null { return this.accountAccessRevision; }
  captureGeneration(): number { return this.generation; }
  isGenerationCurrent(generation: number): boolean { return generation === this.generation; }
  subscribeAuthority(listener: () => void): () => void {
    this.authorityListeners.add(listener);
    return () => this.authorityListeners.delete(listener);
  }

  private notifyAuthority(): void {
    for (const listener of this.authorityListeners) {
      try { listener(); } catch { /* A subscriber cannot roll back committed credentials. */ }
    }
  }

  private clearAuthority(): void {
    if (this.accountAccess === null && this.accountAccessRevision === null) return;
    this.accountAccess = null;
    this.accountAccessRevision = null;
    this.notifyAuthority();
  }

  private enterSignInRequired(): void {
    this.accessToken = null;
    this.state = 'SIGN_IN_REQUIRED';
    this.clearAuthority();
  }

  private publishAuthenticated(response: MobileRefreshV2Response): void {
    this.accessToken = response.accessToken;
    this.accountAccess = response.accountAccess;
    this.accountAccessRevision = response.accountAccessRevision;
    this.state = 'AUTHENTICATED';
    this.notifyAuthority();
  }

  private async tokenSecretName(): Promise<string> {
    if (this.refreshSecretName) return this.refreshSecretName;
    if (!this.scope) throw new Error('REFRESH_TOKEN_SCOPE_MISSING');
    return scopedSecretName('REFRESH_TOKEN', this.scope.companyId, this.scope.principalId);
  }

  private assertRefreshAllowed(generation: number): void {
    if (this.state === 'SIGN_IN_REQUIRED') throw new Error('REAUTHENTICATION_REQUIRED');
    if (generation !== this.generation) throw new Error('SESSION_GENERATION_CHANGED');
  }

  async publishLogin(
    tokens: MobileSessionLoginResponse,
    lifecycleGuard?: () => boolean,
  ): Promise<void> {
    let parsed: MobileSessionLoginResponse;
    try {
      parsed = parseLoginSessionResponse(tokens);
    } catch (cause) {
      this.requireSignIn();
      throw new Error('MOBILE_LOGIN_SESSION_INVALID', { cause });
    }
    const generation = ++this.generation;
    const publicationFence = this.credentialCoordinator.fence();
    this.accessToken = null;
    this.state = 'SIGN_IN_REQUIRED';
    this.clearAuthority();
    const name = await this.tokenSecretName();
    let publication: ActiveRefreshCredentialPublication;
    try {
      publication = await this.credentialCoordinator.publishThroughFence(
        publicationFence,
        this.credentialOwner,
        this.secretStore,
        parsed.refreshToken,
        () => generation === this.generation && (lifecycleGuard?.() ?? true),
        name,
      );
    } catch (cause) {
      if (generation === this.generation && !isSessionGenerationChanged(cause)) {
        this.requireSignIn();
      } else if (generation === this.generation) {
        this.enterSignInRequired();
      }
      throw new Error('REFRESH_TOKEN_COMMIT_FAILED', { cause });
    }
    try {
      await this.credentialCoordinator.commitIfOwner(
        this.credentialOwner,
        this.secretStore,
        () => { this.publishAuthenticated(parsed); },
        () => generation === this.generation && (lifecycleGuard?.() ?? true),
        name,
      );
    } catch (cause) {
      try {
        // The publication capability removes only this exact coordinator
        // record. A newer publication by the same or a peer owner is retained.
        await this.credentialCoordinator.removePublication(publication);
      } catch (cleanupCause) {
        throw new Error('REFRESH_TOKEN_COMMIT_FAILED', { cause: cleanupCause });
      }
      if (isSessionGenerationChanged(cause)) throw cause;
      throw new Error('REFRESH_TOKEN_COMMIT_FAILED', { cause });
    }
  }

  async refresh(): Promise<string> {
    if (this.state === 'SIGN_IN_REQUIRED') throw new Error('REAUTHENTICATION_REQUIRED');
    if (this.refreshFlight) return this.refreshFlight;
    const generation = this.generation;
    this.refreshFlight = (async () => {
      const name = await this.tokenSecretName();
      this.assertRefreshAllowed(generation);
      let refreshToken: string | null;
      try {
        refreshToken = await this.credentialCoordinator.readAndClaim(
          this.credentialOwner,
          this.secretStore,
          () => generation === this.generation,
          name,
        );
      } catch (cause) {
        // Preserve the public session contract for a refresh invalidated by
        // this same session's sign-in fence; a peer-owner fence remains an
        // explicit generation change for its caller to handle.
        if (isSessionGenerationChanged(cause)
          && generation !== this.generation && this.state === 'SIGN_IN_REQUIRED') {
          throw new Error('REAUTHENTICATION_REQUIRED', { cause });
        }
        throw cause;
      }
      if (!refreshToken) throw new Error('REFRESH_TOKEN_MISSING');
      let responseFlight: Promise<unknown> | null = null;
      try {
        await this.credentialCoordinator.commitIfOwner(
          this.credentialOwner,
          this.secretStore,
          () => {
            // Async adoption converts a synchronous gateway throw into the
            // same rejected flight as an asynchronous transport failure.
            responseFlight = (async () => this.refreshRequest(refreshToken))();
          },
          () => generation === this.generation,
          name,
        );
      } catch (cause) {
        if (isSessionGenerationChanged(cause)
          && generation !== this.generation && this.state === 'SIGN_IN_REQUIRED') {
          throw new Error('REAUTHENTICATION_REQUIRED', { cause });
        }
        throw cause;
      }
      if (!responseFlight) throw new Error('SESSION_GENERATION_CHANGED');
      let response: unknown;
      try {
        response = await responseFlight;
      } catch (cause) {
        if (isExplicitRefreshRejection(cause)) throw cause;
        if (isOrdinaryTransportOutage(cause)) throw cause;
        const transient = transientRefreshFailure(cause);
        if (transient) throw transient;
        throw new Error('REFRESH_AMBIGUOUS', { cause });
      }
      let parsed: MobileRefreshV2Response;
      try {
        parsed = MobileRefreshV2ResponseSchema.parse(response);
      } catch (cause) {
        throw new Error('REFRESH_PROTOCOL_INVALID', { cause });
      }
      let rotationPublication: ActiveRefreshCredentialPublication;
      try {
        rotationPublication = await this.credentialCoordinator.rotateIfOwner(
          this.credentialOwner,
          this.secretStore,
          parsed.refreshToken,
          () => generation === this.generation,
          name,
        );
      } catch (cause) {
        if (isSessionGenerationChanged(cause)) {
          if (generation === this.generation) this.enterSignInRequired();
          throw cause;
        }
        if (generation === this.generation) this.requireSignIn();
        throw new Error('REFRESH_TOKEN_COMMIT_FAILED', { cause });
      }
      try {
        await this.credentialCoordinator.commitIfOwner(
          this.credentialOwner,
          this.secretStore,
          () => { this.publishAuthenticated(parsed); },
          () => generation === this.generation,
          name,
        );
      } catch (cause) {
        try {
          await this.credentialCoordinator.removePublication(rotationPublication);
        } catch (cleanupCause) {
          if (generation === this.generation) this.requireSignIn();
          throw new Error('REFRESH_TOKEN_COMMIT_FAILED', { cause: cleanupCause });
        }
        if (isSessionGenerationChanged(cause)) {
          if (generation === this.generation) this.enterSignInRequired();
          throw cause;
        }
        if (generation === this.generation) this.requireSignIn();
        throw new Error('REFRESH_TOKEN_COMMIT_FAILED', { cause });
      }
      return parsed.accessToken;
    })().catch((error) => {
      if (generation === this.generation && !isNonTerminalRefreshFailure(error)
        && !isSessionGenerationChanged(error)) {
        this.requireSignIn();
      }
      throw error;
    }).finally(() => {
      this.refreshFlight = null;
    });
    return this.refreshFlight;
  }

  async accessTokenAfterUnauthorized(tokenUsed: string): Promise<string> {
    if (this.accessToken && this.accessToken !== tokenUsed) return this.accessToken;
    return this.refresh();
  }

  requireSignIn(): void {
    this.generation += 1;
    this.credentialCoordinator.fence();
    this.accessToken = null;
    this.state = 'SIGN_IN_REQUIRED';
    this.clearAuthority();
  }

  async logout(): Promise<void> {
    await this.logoutIfGeneration(this.generation);
  }

  async logoutIfGeneration(expectedGeneration: number): Promise<boolean> {
    if (expectedGeneration !== this.generation) return false;
    this.requireSignIn();
    const logoutGeneration = this.generation;
    const removed = logoutGeneration === this.generation
      ? await this.credentialCoordinator.removeIfOwner(this.credentialOwner, this.secretStore)
      : false;
    if (removed && logoutGeneration === this.generation) this.state = 'ANONYMOUS';
    return removed && logoutGeneration === this.generation;
  }
}
