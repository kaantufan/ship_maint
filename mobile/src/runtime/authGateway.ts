import { CanonicalApiErrorSchema } from '@neryth/shared/mobile';
import { z } from 'zod';
import { MobileApiError, MobileProtocolError, MobileTransportError } from '@/api/client';

const WorkspaceResponseSchema = z.object({
  workspaceToken: z.string().min(1),
  expiresInSeconds: z.number().int().positive(),
  next: z.literal('CHALLENGE'),
}).strict();

const ChallengeResponseSchema = z.object({
  challenge: z.string().min(1),
  challengeToken: z.string().min(1),
  expiresInSeconds: z.number().int().positive(),
  integrityVerification: z.literal('METADATA_ONLY'),
}).strict();

export const MobileLoginResponseSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  tokenType: z.literal('Bearer'),
  expiresInSeconds: z.number().int().positive(),
  deviceId: z.string().uuid(),
  deviceSessionId: z.string().uuid(),
  integrityVerification: z.literal('METADATA_ONLY'),
}).strict();

const RefreshResponseSchema = MobileLoginResponseSchema.pick({
  accessToken: true,
  refreshToken: true,
  tokenType: true,
  expiresInSeconds: true,
}).strict();

export type MobileLoginResponse = z.infer<typeof MobileLoginResponseSchema>;

export class MobilePublicAuthGateway {
  constructor(
    private readonly baseUrl: string,
    private readonly fetcher: typeof fetch = fetch,
    private readonly timeoutMs = 15_000,
  ) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
      || url.pathname !== '/') throw new TypeError('Mobile API origin must be an HTTPS origin');
    this.baseUrl = url.origin;
  }

  private async request(path: string, body: unknown, accessToken?: string): Promise<unknown> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        method: path.endsWith('/me') ? 'GET' : 'POST',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'x-neryth-mobile-protocol-version': '2',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        ...(path.endsWith('/me') ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new MobileTransportError();
    } finally {
      clearTimeout(timeout);
    }
    let decoded: unknown;
    try { decoded = await response.json(); } catch { throw new MobileProtocolError(); }
    if (!response.ok) {
      const parsed = CanonicalApiErrorSchema.safeParse(decoded);
      if (!parsed.success) throw new MobileProtocolError();
      throw new MobileApiError(response.status, parsed.data.error.code, parsed.data.error.message, response.headers.get('Retry-After'));
    }
    return decoded;
  }

  async discoverWorkspace(workspace: string) {
    return WorkspaceResponseSchema.parse(await this.request('/api/v1/mobile/auth/workspace', { workspace }));
  }

  async challenge(input: {
    workspaceToken: string;
    identifier: string;
    installationId: string;
    deviceName: string;
    platform: 'IOS' | 'ANDROID';
    osVersion?: string;
    appVersion?: string;
    publicKey: string;
  }) {
    return ChallengeResponseSchema.parse(await this.request('/api/v1/mobile/auth/challenge', input));
  }

  async login(input: { challengeToken: string; identifier: string; password: string }) {
    const decoded = await this.request('/api/v1/mobile/auth/login', {
      ...input,
      integritySignals: {
        provider: 'UNAVAILABLE',
        verdict: 'NATIVE_ATTESTATION_NOT_COMMISSIONED',
        generatedAt: new Date().toISOString(),
      },
    });
    const parsed = MobileLoginResponseSchema.safeParse(decoded);
    if (!parsed.success) throw new MobileApiError(403, 'MOBILE_PRIVACY_OR_LOGIN_UNAVAILABLE', 'Full mobile access was not granted', null);
    return parsed.data;
  }

  async refresh(refreshToken: string) {
    return RefreshResponseSchema.parse(await this.request('/api/v1/mobile/auth/refresh', { refreshToken }));
  }

  me(accessToken: string): Promise<unknown> {
    return this.request('/api/v1/mobile/me', undefined, accessToken);
  }

  bootstrap(accessToken: string): Promise<unknown> {
    return this.request('/api/v1/mobile/bootstrap', {}, accessToken);
  }
}
