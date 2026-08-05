import { z } from 'zod';
import { scopedSecretName, type SecureSecretStore } from '@/security/secureStore';

const TokenResponseSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  tokenType: z.literal('Bearer'),
  expiresInSeconds: z.number().int().positive(),
}).strict();

export type SessionState = 'ANONYMOUS' | 'AUTHENTICATED' | 'SIGN_IN_REQUIRED';

export class MemoryAccessSession {
  private accessToken: string | null = null;
  private refreshFlight: Promise<string> | null = null;
  private secretMutation: Promise<void> = Promise.resolve();
  private generation = 0;
  private state: SessionState = 'ANONYMOUS';

  constructor(
    private readonly scope: { companyId: string; principalId: string },
    private readonly secretStore: SecureSecretStore,
    private readonly refreshRequest: (refreshToken: string) => Promise<unknown>,
  ) {}

  currentState(): SessionState { return this.state; }
  currentAccessToken(): string | null { return this.accessToken; }
  captureGeneration(): number { return this.generation; }
  isGenerationCurrent(generation: number): boolean { return generation === this.generation; }

  private mutateSecret<T>(task: () => Promise<T>): Promise<T> {
    const mutation = this.secretMutation.then(task, task);
    this.secretMutation = mutation.then(() => undefined, () => undefined);
    return mutation;
  }

  async publishLogin(tokens: unknown): Promise<void> {
    const parsed = TokenResponseSchema.parse(tokens);
    const generation = ++this.generation;
    this.accessToken = null;
    const name = await scopedSecretName('REFRESH_TOKEN', this.scope.companyId, this.scope.principalId);
    try {
      if (generation !== this.generation) throw new Error('SESSION_GENERATION_CHANGED');
      await this.mutateSecret(() => this.secretStore.set(name, parsed.refreshToken, 'REFRESH_TOKEN'));
    } catch (cause) {
      if (generation === this.generation) this.requireSignIn();
      throw new Error('REFRESH_TOKEN_COMMIT_FAILED', { cause });
    }
    if (generation !== this.generation) return;
    this.accessToken = parsed.accessToken;
    this.state = 'AUTHENTICATED';
  }

  async refresh(): Promise<string> {
    if (this.refreshFlight) return this.refreshFlight;
    const generation = this.generation;
    this.refreshFlight = (async () => {
      const name = await scopedSecretName('REFRESH_TOKEN', this.scope.companyId, this.scope.principalId);
      const refreshToken = await this.secretStore.get(name, 'REFRESH_TOKEN');
      if (!refreshToken) throw new Error('REFRESH_TOKEN_MISSING');
      let response: unknown;
      try {
        response = await this.refreshRequest(refreshToken);
      } catch (cause) {
        throw new Error('REFRESH_AMBIGUOUS', { cause });
      }
      const parsed = TokenResponseSchema.parse(response);
      try {
        if (generation !== this.generation) throw new Error('SESSION_GENERATION_CHANGED');
        await this.mutateSecret(() => this.secretStore.set(name, parsed.refreshToken, 'REFRESH_TOKEN'));
      } catch (cause) {
        if (generation === this.generation) this.requireSignIn();
        throw new Error('REFRESH_TOKEN_COMMIT_FAILED', { cause });
      }
      if (generation !== this.generation) throw new Error('SESSION_GENERATION_CHANGED');
      this.accessToken = parsed.accessToken;
      this.state = 'AUTHENTICATED';
      return parsed.accessToken;
    })().catch((error) => {
      if (generation === this.generation) this.requireSignIn();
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
  }

  async logout(): Promise<void> {
    await this.logoutIfGeneration(this.generation);
  }

  async logoutIfGeneration(expectedGeneration: number): Promise<boolean> {
    if (expectedGeneration !== this.generation) return false;
    this.requireSignIn();
    const logoutGeneration = this.generation;
    const name = await scopedSecretName('REFRESH_TOKEN', this.scope.companyId, this.scope.principalId);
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
