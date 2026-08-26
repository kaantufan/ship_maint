import {
  MobileLoginV2ResponseSchema,
  MobileRefreshV2ResponseSchema,
  type MobileLoginV2Response,
  type MobileRefreshV2Response,
} from '@neryth/shared/mobile';
import { scopedSecretName, type SecureSecretStore } from '@/security/secureStore';

type MobileSessionLoginResponse = Extract<MobileLoginV2Response, { outcome: 'SESSION' }>;
type MobileSessionAccountAccess = MobileSessionLoginResponse['accountAccess'];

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
  return Boolean(error && typeof error === 'object'
    && (error as { code?: unknown }).code === 'MOBILE_TRANSPORT_UNAVAILABLE'
    && (error as { requestDispatchState?: unknown }).requestDispatchState === 'NOT_DISPATCHED');
}

export class MemoryAccessSession {
  private accessToken: string | null = null;
  private accountAccess: MobileSessionAccountAccess | null = null;
  private accountAccessRevision: string | null = null;
  private readonly authorityListeners = new Set<() => void>();
  private refreshFlight: Promise<string> | null = null;
  private secretMutation: Promise<void> = Promise.resolve();
  private generation = 0;
  private state: SessionState = 'ANONYMOUS';

  constructor(
    private readonly scope: { companyId: string; principalId: string } | null,
    private readonly secretStore: SecureSecretStore,
    private readonly refreshRequest: (refreshToken: string) => Promise<unknown>,
    private readonly refreshSecretName?: string,
  ) {}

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

  private publishAuthenticated(response: MobileRefreshV2Response): void {
    this.accessToken = response.accessToken;
    this.accountAccess = response.accountAccess;
    this.accountAccessRevision = response.accountAccessRevision;
    this.state = 'AUTHENTICATED';
    this.notifyAuthority();
  }

  private mutateSecret<T>(task: () => Promise<T>): Promise<T> {
    const mutation = this.secretMutation.then(task, task);
    this.secretMutation = mutation.then(() => undefined, () => undefined);
    return mutation;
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

  async publishLogin(tokens: MobileSessionLoginResponse): Promise<void> {
    let parsed: MobileSessionLoginResponse;
    try {
      parsed = parseLoginSessionResponse(tokens);
    } catch (cause) {
      this.requireSignIn();
      throw new Error('MOBILE_LOGIN_SESSION_INVALID', { cause });
    }
    const generation = ++this.generation;
    this.accessToken = null;
    this.state = 'SIGN_IN_REQUIRED';
    this.clearAuthority();
    const name = await this.tokenSecretName();
    try {
      if (generation !== this.generation) throw new Error('SESSION_GENERATION_CHANGED');
      await this.mutateSecret(() => this.secretStore.set(name, parsed.refreshToken, 'REFRESH_TOKEN'));
    } catch (cause) {
      if (generation === this.generation) this.requireSignIn();
      throw new Error('REFRESH_TOKEN_COMMIT_FAILED', { cause });
    }
    if (generation !== this.generation) return;
    this.publishAuthenticated(parsed);
  }

  async refresh(): Promise<string> {
    if (this.state === 'SIGN_IN_REQUIRED') throw new Error('REAUTHENTICATION_REQUIRED');
    if (this.refreshFlight) return this.refreshFlight;
    const generation = this.generation;
    this.refreshFlight = (async () => {
      const name = await this.tokenSecretName();
      this.assertRefreshAllowed(generation);
      const refreshToken = await this.secretStore.get(name, 'REFRESH_TOKEN');
      this.assertRefreshAllowed(generation);
      if (!refreshToken) throw new Error('REFRESH_TOKEN_MISSING');
      let response: unknown;
      try {
        response = await this.refreshRequest(refreshToken);
      } catch (cause) {
        if (isExplicitRefreshRejection(cause)) throw cause;
        if (isOrdinaryTransportOutage(cause)) throw cause;
        throw new Error('REFRESH_AMBIGUOUS', { cause });
      }
      let parsed: MobileRefreshV2Response;
      try {
        parsed = MobileRefreshV2ResponseSchema.parse(response);
      } catch (cause) {
        throw new Error('REFRESH_PROTOCOL_INVALID', { cause });
      }
      try {
        if (generation !== this.generation) throw new Error('SESSION_GENERATION_CHANGED');
        await this.mutateSecret(() => this.secretStore.set(name, parsed.refreshToken, 'REFRESH_TOKEN'));
      } catch (cause) {
        if (generation === this.generation) this.requireSignIn();
        throw new Error('REFRESH_TOKEN_COMMIT_FAILED', { cause });
      }
      if (generation !== this.generation) throw new Error('SESSION_GENERATION_CHANGED');
      this.publishAuthenticated(parsed);
      return parsed.accessToken;
    })().catch((error) => {
      if (generation === this.generation && !isOrdinaryTransportOutage(error)) this.requireSignIn();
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
    const name = await this.tokenSecretName();
    const removed = await this.mutateSecret(async () => {
      if (logoutGeneration !== this.generation) return false;
      await this.secretStore.remove(name);
      // A login may begin while the native secret deletion is in flight. Its
      // serialized refresh-token commit owns the new generation, so the old
      // logout must relinquish the claim instead of closing the new session.
      return logoutGeneration === this.generation;
    });
    if (removed && logoutGeneration === this.generation) this.state = 'ANONYMOUS';
    return removed && logoutGeneration === this.generation;
  }
}
