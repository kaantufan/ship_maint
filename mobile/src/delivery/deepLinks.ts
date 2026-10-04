import type { MobileDeepLinkAuthorizationRequest, MobilePushPayload } from '@neryth/shared/mobile';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type AuthorizedNavigationTarget = Omit<
  MobileDeepLinkAuthorizationRequest,
  'protocolVersion' | 'schemaVersion' | 'facilityId'
>;

export type NativeDeepLinkAttempt =
  | Readonly<{ ok: true; target: AuthorizedNavigationTarget }>
  | Readonly<{ ok: false; code: 'MOBILE_DEEP_LINK_INVALID' | 'NOT_OURS' }>;

export function navigationTargetFromPush(payload: MobilePushPayload): AuthorizedNavigationTarget | null {
  return payload.deepLinkHint ?? null;
}

export function parseNativeDeepLinkAttempt(value: unknown): NativeDeepLinkAttempt {
  if (typeof value !== 'string') return { ok: false, code: 'NOT_OURS' };
  const boundedPrefix = value.slice(0, 32);
  const ownedScheme = boundedPrefix.trimStart().toLowerCase().startsWith('neryth:');
  if (value.length > 512) {
    return { ok: false, code: ownedScheme ? 'MOBILE_DEEP_LINK_INVALID' : 'NOT_OURS' };
  }
  let parsed: URL;
  try { parsed = new URL(value); } catch {
    return { ok: false, code: ownedScheme ? 'MOBILE_DEEP_LINK_INVALID' : 'NOT_OURS' };
  }
  if (parsed.protocol !== 'neryth:') return { ok: false, code: 'NOT_OURS' };
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, code: 'MOBILE_DEEP_LINK_INVALID' };
  }
  const segments = [parsed.hostname, ...parsed.pathname.split('/')].filter(Boolean);
  if (segments.length === 1 && segments[0] === 'inbox') return { ok: true, target: { target: 'INBOX' } };
  if (segments.length !== 2 || !UUID_PATTERN.test(segments[1]!)) {
    return { ok: false, code: 'MOBILE_DEEP_LINK_INVALID' };
  }
  const target = ({ work: 'WORK_ORDER', requests: 'REQUEST', assets: 'ASSET' } as const)[segments[0]! as 'work' | 'requests' | 'assets'];
  return target
    ? { ok: true, target: { target, recordId: segments[1]! } }
    : { ok: false, code: 'MOBILE_DEEP_LINK_INVALID' };
}

export function parseNativeDeepLink(value: string): AuthorizedNavigationTarget | null {
  const attempt = parseNativeDeepLinkAttempt(value);
  return attempt.ok ? attempt.target : null;
}
