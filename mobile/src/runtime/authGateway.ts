import {
  MOBILE_CURRENT_CONTRACT_VERSION,
  MOBILE_CURRENT_PROTOCOL_VERSION,
  MOBILE_SCHEMA_VERSION,
  CanonicalApiErrorSchema,
  MobileBootstrapV2ResponseSchema,
  MobileChallengeResponseSchema,
  MobileLoginV2ResponseSchema,
  MobileMeV2ResponseSchema,
  MobileRefreshV2ResponseSchema,
  MobileWorkspaceResponseSchema,
} from '@neryth/shared/mobile';
import {
  assertCurrentMobileContract,
  MobileApiError,
  MobileProtocolError,
  MobileTransportError,
} from '@/api/client';

export { MobileLoginResponseSchema, MobileLoginV2ResponseSchema } from '@neryth/shared/mobile';
export type { MobileLoginResponse, MobileLoginV2Response } from '@neryth/shared/mobile';

function parsePublicProtocolBoundary<T>(schema: { parse(value: unknown): T }, value: unknown): T {
  try { return schema.parse(value); } catch { throw new MobileProtocolError(); }
}

function assertCurrentPublicProtocolScope(
  values: readonly { protocolVersion: number; schemaVersion: number }[],
): void {
  if (values.some(({ protocolVersion, schemaVersion }) => (
    protocolVersion !== MOBILE_CURRENT_PROTOCOL_VERSION || schemaVersion !== MOBILE_SCHEMA_VERSION
  ))) throw new MobileProtocolError();
}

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
          'x-neryth-mobile-protocol-version': String(MOBILE_CURRENT_PROTOCOL_VERSION),
          'x-neryth-mobile-contract-version': String(MOBILE_CURRENT_CONTRACT_VERSION),
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        ...(path.endsWith('/me') ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new MobileTransportError();
    } finally {
      clearTimeout(timeout);
    }
    assertCurrentMobileContract(response);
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
    return parsePublicProtocolBoundary(MobileLoginV2ResponseSchema, decoded);
  }

  async refresh(refreshToken: string) {
    return parsePublicProtocolBoundary(
      MobileRefreshV2ResponseSchema,
      await this.request('/api/v1/mobile/auth/refresh', { refreshToken }),
    );
  }

  async me(accessToken: string) {
    const parsed = parsePublicProtocolBoundary(
      MobileMeV2ResponseSchema,
      await this.request('/api/v1/mobile/me', undefined, accessToken),
    );
    assertCurrentPublicProtocolScope([
      parsed.principal,
      ...parsed.facilities.map(({ manifest }) => manifest),
    ]);
    return parsed;
  }

  async bootstrap(accessToken: string) {
    const parsed = parsePublicProtocolBoundary(
      MobileBootstrapV2ResponseSchema,
      await this.request('/api/v1/mobile/bootstrap', {}, accessToken),
    );
    assertCurrentPublicProtocolScope([
      parsed.principal,
      ...parsed.facilities.map(({ manifest }) => manifest),
      ...parsed.leases.map(({ lease }) => lease),
    ]);
    return parsed;
  }
}
