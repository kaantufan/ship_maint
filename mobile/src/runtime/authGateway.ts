import {
  MOBILE_CURRENT_CONTRACT_VERSION,
  MOBILE_CURRENT_PROTOCOL_VERSION,
  MOBILE_SCHEMA_VERSION,
  CanonicalApiErrorSchema,
  MobileBootstrapV2ResponseSchema,
  MobileChallengeResponseSchema,
  MobileDeviceRevocationResponseSchema,
  MobileLoginV2ResponseSchema,
  MobileMeV2ResponseSchema,
  MobileRefreshV2ResponseSchema,
  MobileWorkspaceResponseSchema,
} from '@neryth/shared/mobile';
import {
  assertCurrentMobileContract,
  MobileApiError,
  MobileProtocolError,
  MobileRequestAbortedError,
  MobileTransportError,
} from '@/api/client';

export { MobileLoginResponseSchema, MobileLoginV2ResponseSchema } from '@neryth/shared/mobile';
export type { MobileLoginResponse, MobileLoginV2Response } from '@neryth/shared/mobile';

export const MOBILE_PUBLIC_AUTH_DEFAULT_TIMEOUT_MS = 15_000;
export const MOBILE_PUBLIC_AUTH_MAX_TIMEOUT_MS = 60_000;

export type MobileRequestDispatchState = 'NOT_DISPATCHED' | 'DISPATCHED';

type PublicAuthDispatch = { started: boolean; successResponse?: boolean };

export type PasswordAuthenticatedSessionResult = Extract<
  import('@neryth/shared/mobile').MobileLoginV2Response,
  { outcome: 'SESSION' }
>;

// A password session is authority only when it crossed this module's real
// protocol boundary.  Keeping the brand private prevents callers from
// manufacturing a structurally identical login result.
const passwordAuthenticatedSessionResults = new WeakSet<object>();
const passwordAuthenticatedSessionOwners = new WeakMap<object, MobilePublicAuthGateway>();
const consumedPasswordAuthenticatedSessionResults = new WeakSet<object>();

export function consumePasswordAuthenticatedSessionResult(
  value: unknown,
  expectedOwner: MobilePublicAuthGateway,
): PasswordAuthenticatedSessionResult {
  if (typeof value !== 'object' || value === null
    || !passwordAuthenticatedSessionResults.has(value)) {
    throw new Error('MOBILE_PASSWORD_SESSION_PROOF_REQUIRED');
  }
  if (passwordAuthenticatedSessionOwners.get(value) !== expectedOwner) {
    throw new Error('MOBILE_PASSWORD_SESSION_OWNER_MISMATCH');
  }
  if (consumedPasswordAuthenticatedSessionResults.has(value)) {
    throw new Error('MOBILE_PASSWORD_SESSION_PROOF_REPLAY');
  }
  consumedPasswordAuthenticatedSessionResults.add(value);
  return value as PasswordAuthenticatedSessionResult;
}

const RETRYABLE_PRE_DISPATCH_TRANSPORT_ERRORS = new WeakSet<object>();

export class MobilePublicAuthTransportError extends MobileTransportError {
  /**
   * True when a 2xx status line arrived before the deadline fired. The server
   * may then have committed the request, so the outcome is not "no decision".
   */
  constructor(
    public readonly requestDispatchState: MobileRequestDispatchState,
    public readonly successResponseReceived = false,
  ) {
    super();
    this.name = 'MobilePublicAuthTransportError';
  }
}

function createPublicAuthTransportError(
  requestDispatchState: MobileRequestDispatchState,
  successResponseReceived = false,
): MobilePublicAuthTransportError {
  const error = new MobilePublicAuthTransportError(requestDispatchState, successResponseReceived);
  if (requestDispatchState === 'NOT_DISPATCHED') {
    RETRYABLE_PRE_DISPATCH_TRANSPORT_ERRORS.add(error);
  }
  return error;
}

/**
 * Creates the trusted retryable outcome for a lifecycle fence that prevented
 * a refresh request from being dispatched. Keep this factory narrow so a
 * caller cannot manufacture dispatch provenance by invoking the public error
 * constructor directly.
 */
export function createRetryablePreDispatchAuthTransportError(): MobilePublicAuthTransportError {
  return createPublicAuthTransportError('NOT_DISPATCHED');
}

export function isRetryablePreDispatchTransportError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object'
    && RETRYABLE_PRE_DISPATCH_TRANSPORT_ERRORS.has(error));
}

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

function throwIfPublicAuthAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  if (signal.reason instanceof MobileRequestAbortedError || signal.reason instanceof MobileTransportError) {
    throw signal.reason;
  }
  throw new MobileTransportError();
}

export class MobilePublicAuthGateway {
  constructor(
    private readonly baseUrl: string,
    private readonly fetcher: typeof fetch = fetch,
    private readonly timeoutMs = MOBILE_PUBLIC_AUTH_DEFAULT_TIMEOUT_MS,
  ) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
      || url.pathname !== '/') throw new TypeError('Mobile API origin must be an HTTPS origin');
    this.baseUrl = url.origin;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MOBILE_PUBLIC_AUTH_MAX_TIMEOUT_MS) {
      throw new TypeError('Mobile public auth timeout is invalid');
    }
  }

  private async withDeadline<T>(
    callerSignal: AbortSignal | undefined,
    dispatch: PublicAuthDispatch,
    task: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (callerSignal?.aborted) throw new MobileRequestAbortedError();
    const controller = new AbortController();
    let boundaryError: MobileRequestAbortedError | MobileTransportError | null = null;
    let rejectBoundary!: (reason: Error) => void;
    const cancellationBoundary = new Promise<never>((_resolve, reject) => { rejectBoundary = reject; });
    const failBoundary = (error: MobileRequestAbortedError | MobileTransportError) => {
      if (boundaryError) return;
      boundaryError = error;
      controller.abort(error);
      rejectBoundary(error);
    };
    const abortFromCaller = () => failBoundary(new MobileRequestAbortedError());
    callerSignal?.addEventListener('abort', abortFromCaller, { once: true });
    const timeout = setTimeout(() => failBoundary(
      createPublicAuthTransportError(
        dispatch.started ? 'DISPATCHED' : 'NOT_DISPATCHED',
        dispatch.successResponse === true,
      ),
    ), this.timeoutMs);
    try {
      return await Promise.race([task(controller.signal), cancellationBoundary]);
    } catch (error) {
      if (boundaryError) throw boundaryError;
      throw error;
    } finally {
      clearTimeout(timeout);
      callerSignal?.removeEventListener('abort', abortFromCaller);
    }
  }

  private async requestWithinDeadline(
    path: string,
    body: unknown,
    accessToken: string | undefined,
    signal: AbortSignal,
    dispatch: PublicAuthDispatch,
  ): Promise<unknown> {
    let response: Response;
    try {
      dispatch.started = true;
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        method: path.endsWith('/me') ? 'GET' : 'POST',
        signal,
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
      throwIfPublicAuthAborted(signal);
      throw createPublicAuthTransportError('DISPATCHED');
    }
    throwIfPublicAuthAborted(signal);
    dispatch.successResponse = response.ok;
    // An edge or proxy error page (Caddy, Cloudflare) proves nothing about the
    // server's decision. Contract-less 5xx is transport; any other contract-less
    // response stays a protocol violation.
    if (response.status >= 500
      && response.headers.get('x-neryth-mobile-contract-version') === null) {
      throw createPublicAuthTransportError('DISPATCHED');
    }
    assertCurrentMobileContract(response);
    let decoded: unknown;
    try {
      decoded = await response.json();
    } catch {
      throwIfPublicAuthAborted(signal);
      throw new MobileProtocolError();
    }
    throwIfPublicAuthAborted(signal);
    if (!response.ok) {
      const parsed = CanonicalApiErrorSchema.safeParse(decoded);
      if (!parsed.success) throw new MobileProtocolError();
      throw new MobileApiError(response.status, parsed.data.error.code, parsed.data.error.message, response.headers.get('Retry-After'));
    }
    return decoded;
  }

  private request(
    path: string,
    body: unknown,
    accessToken?: string,
    callerSignal?: AbortSignal,
  ): Promise<unknown> {
    const dispatch: PublicAuthDispatch = { started: false };
    return this.withDeadline(callerSignal, dispatch, (signal) => (
      this.requestWithinDeadline(path, body, accessToken, signal, dispatch)
    ));
  }

  async discoverWorkspace(workspace: string, signal?: AbortSignal) {
    return parsePublicProtocolBoundary(
      MobileWorkspaceResponseSchema,
      await this.request('/api/v1/mobile/auth/workspace', { workspace }, undefined, signal),
    );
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
  }, signal?: AbortSignal) {
    return parsePublicProtocolBoundary(
      MobileChallengeResponseSchema,
      await this.request('/api/v1/mobile/auth/challenge', input, undefined, signal),
    );
  }

  async login(
    input: { challengeToken: string; identifier: string; password: string },
    signal?: AbortSignal,
  ) {
    const decoded = await this.request('/api/v1/mobile/auth/login', {
      ...input,
      integritySignals: {
        provider: 'UNAVAILABLE',
        verdict: 'NATIVE_ATTESTATION_NOT_COMMISSIONED',
        generatedAt: new Date().toISOString(),
      },
    }, undefined, signal);
    const parsed = parsePublicProtocolBoundary(MobileLoginV2ResponseSchema, decoded);
    if (parsed.outcome === 'SESSION') {
      passwordAuthenticatedSessionResults.add(parsed);
      passwordAuthenticatedSessionOwners.set(parsed, this);
    }
    return parsed;
  }

  async refresh(refreshToken: string, signal?: AbortSignal) {
    return parsePublicProtocolBoundary(
      MobileRefreshV2ResponseSchema,
      await this.request('/api/v1/mobile/auth/refresh', { refreshToken }, undefined, signal),
    );
  }

  async me(accessToken: string, signal?: AbortSignal) {
    const parsed = parsePublicProtocolBoundary(
      MobileMeV2ResponseSchema,
      await this.request('/api/v1/mobile/me', undefined, accessToken, signal),
    );
    assertCurrentPublicProtocolScope([
      parsed.principal,
      ...parsed.facilities.map(({ manifest }) => manifest),
    ]);
    return parsed;
  }

  async bootstrap(accessToken: string, signal?: AbortSignal) {
    const parsed = parsePublicProtocolBoundary(
      MobileBootstrapV2ResponseSchema,
      await this.request('/api/v1/mobile/bootstrap', {}, accessToken, signal),
    );
    assertCurrentPublicProtocolScope([
      parsed.principal,
      ...parsed.facilities.map(({ manifest }) => manifest),
      ...parsed.leases.map(({ lease }) => lease),
    ]);
    return parsed;
  }

  async logout(accessToken: string, signal?: AbortSignal) {
    if (typeof accessToken !== 'string' || accessToken.length === 0) {
      throw new MobileProtocolError();
    }
    return parsePublicProtocolBoundary(
      MobileDeviceRevocationResponseSchema,
      await this.request('/api/v1/mobile/auth/logout', {}, accessToken, signal),
    );
  }
}
