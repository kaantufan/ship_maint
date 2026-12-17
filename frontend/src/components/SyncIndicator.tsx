import { useEffect, useRef, useState } from 'react';
import { useIsMutating, useMutationState } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNetworkStore } from '../store/networkStore';
import NerythLogo from './NerythLogo';

export type SyncState = 'offline' | 'syncing' | 'online';

/** Offline wins; otherwise writes still waiting for the server's answer mean syncing; no pending write means up to date. */
export function resolveSyncState(isOnline: boolean, pendingWrites: number): SyncState {
    if (!isOnline) return 'offline';
    return pendingWrites > 0 ? 'syncing' : 'online';
}

const LABEL_KEY: Record<SyncState, string> = {
    offline: 'offline.offline',
    syncing: 'offline.syncing',
    online: 'offline.upToDate',
};

/**
 * Top-bar connection state: the Splice mark (halves apart offline, half open while writes are in
 * flight, seated when up to date) next to its words. State comes from the app's network store (read only,
 * the root App owns its listeners) plus the query client's pending mutations; there is no new data source.
 */
export default function SyncIndicator() {
    const { t } = useTranslation();
    const isOnline = useNetworkStore((s) => s.isOnline);
    const pendingWrites = useIsMutating();
    const state = resolveSyncState(isOnline, pendingWrites);
    // A failed latest write means "up to date" would be a false promise: show the mark without that claim.
    const statuses = useMutationState({ select: (m) => m.state.status });
    const failed = statuses[statuses.length - 1] === 'error';
    const label = state === 'online' && failed ? '' : t(LABEL_KEY[state]);

    // Screen readers hear only real connection changes (gone offline, back online), not every save.
    const wasOffline = useRef(false);
    const [announced, setAnnounced] = useState<SyncState | null>(null);
    useEffect(() => {
        if (state === 'offline') {
            wasOffline.current = true;
            setAnnounced('offline');
        } else if (state === 'online') {
            setAnnounced(wasOffline.current ? 'online' : null);
            wasOffline.current = false;
        }
    }, [state]);

    // Phones (below 640 px): hidden while up to date, so the 390 px top bar keeps room for the facility name.
    // 768-1279 px: hidden, the bar has no room (the offline banner still reports a lost connection).
    return (
        <div className={`flex items-center gap-1.5 px-1 md:max-xl:hidden${state === 'online' ? ' max-sm:hidden' : ''}`} title={label || undefined}>
            <NerythLogo state={state} size={18} className={state === 'offline' ? 'text-n-warn' : 'text-n-accent'} />
            <span className="sr-only text-[13px] leading-[18px] text-n-muted 2xl:not-sr-only">{label}</span>
            <span role="status" className="sr-only">{announced && t(LABEL_KEY[announced])}</span>
        </div>
    );
}
