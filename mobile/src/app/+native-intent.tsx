import { MobilePushPayloadSchema } from '@neryth/shared/mobile';
import { parseDevelopmentE2ePushControl } from '@/e2e/developmentE2e';
import { parseNativeDeepLinkAttempt } from '../delivery/deepLinks';

// DeliveryBridge owns authorization and navigation for these external record URLs.
// Native initial launch still mounts the root; warm links leave the current gate intact.
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  const pushControl = parseDevelopmentE2ePushControl(path);
  const bridgeOwned = parseNativeDeepLinkAttempt(path).ok
    || (pushControl !== null && MobilePushPayloadSchema.safeParse(pushControl.payload).success);
  return bridgeOwned ? (initial ? '/' : null) : path;
}
