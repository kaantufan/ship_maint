import type { MobileDeepLinkAuthorizationRequest, MobilePushPayload } from '@neryth/shared/mobile';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type AuthorizedNavigationTarget = Omit<
  MobileDeepLinkAuthorizationRequest,
  'protocolVersion' | 'schemaVersion' | 'facilityId'
>;

export function navigationTargetFromPush(payload: MobilePushPayload): AuthorizedNavigationTarget | null {
  return payload.deepLinkHint ?? null;
}

export function parseNativeDeepLink(value: string): AuthorizedNavigationTarget | null {
  let parsed: URL;
  try { parsed = new URL(value); } catch { return null; }
  if (parsed.protocol !== 'neryth:' || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  const segments = [parsed.hostname, ...parsed.pathname.split('/')].filter(Boolean);
  if (segments.length === 1 && segments[0] === 'inbox') return { target: 'INBOX' };
  if (segments.length !== 2 || !UUID_PATTERN.test(segments[1]!)) return null;
  const target = ({ work: 'WORK_ORDER', requests: 'REQUEST', assets: 'ASSET' } as const)[segments[0]! as 'work' | 'requests' | 'assets'];
  return target ? { target, recordId: segments[1]! } : null;
}
