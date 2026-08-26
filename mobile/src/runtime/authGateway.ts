import {
  CanonicalApiErrorSchema,
  MobileChallengeResponseSchema,
  MobileLoginResponseSchema,
  MobileRefreshResponseSchema,
  MobileWorkspaceResponseSchema,
} from '@neryth/shared/mobile';
import { MobileApiError, MobileProtocolError, MobileTransportError } from '@/api/client';

export { MobileLoginResponseSchema } from '@neryth/shared/mobile';
export type { MobileLoginResponse } from '@neryth/shared/mobile';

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
    return MobileWorkspaceResponseSchema.parse(await this.request('/api/v1/mobile/auth/workspace', { workspace }));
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
    return MobileChallengeResponseSchema.parse(await this.request('/api/v1/mobile/auth/challenge', input));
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
    return MobileRefreshResponseSchema.parse(await this.request('/api/v1/mobile/auth/refresh', { refreshToken }));
  }

  me(accessToken: string): Promise<unknown> {
    return this.request('/api/v1/mobile/me', undefined, accessToken);
  }

  bootstrap(accessToken: string): Promise<unknown> {
    return this.request('/api/v1/mobile/bootstrap', {}, accessToken);
  }
}
