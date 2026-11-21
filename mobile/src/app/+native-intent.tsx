import { MobilePushPayloadSchema } from '@neryth/shared/mobile';
import { parseDevelopmentE2ePushControl } from '@/e2e/developmentE2e';
import { parseNativeDeepLinkAttempt, shadowsRouterRoute } from '../delivery/deepLinks';

// DeliveryBridge owns authorization and navigation for these external record URLs.
// Native initial launch still mounts the root; warm links leave the current gate intact.
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  const pushControl = parseDevelopmentE2ePushControl(path);
  // Links that name a router route but are not valid bridge links (e.g. `neryth://inbox/<id>`) must never reach
  // the router; the bridge reports them as invalid. Dev e2e controls never start with these segments.
  const bridgeOwned = parseNativeDeepLinkAttempt(path).ok || shadowsRouterRoute(path)
    || (pushControl !== null && MobilePushPayloadSchema.safeParse(pushControl.payload).success);
  return bridgeOwned ? (initial ? '/' : null) : path;
}
