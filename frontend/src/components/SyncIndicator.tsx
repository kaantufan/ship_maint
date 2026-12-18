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
 * Connection state for the top bar: offline wins, then writes in flight, then "up to date", which a failed
 * latest write turns into "not saved" (an "up to date" would be a false promise). `active` = anything but a
 * plain up to date; only that is shown at every width, "up to date" needs the wide bar's room for its words.
 */
export function useSyncStatus() {
    const { t } = useTranslation();
    const isOnline = useNetworkStore((s) => s.isOnline);
    const pendingWrites = useIsMutating();
    const state = resolveSyncState(isOnline, pendingWrites);
    const statuses = useMutationState({ select: (m) => m.state.status });
    const failed = state === 'online' && statuses[statuses.length - 1] === 'error';
    return { state, failed, active: state !== 'online' || failed, label: t(failed ? 'offline.syncFailed' : LABEL_KEY[state]) };
}

/**
 * Top-bar connection state: the Splice mark (halves apart offline, half open while writes are in
 * flight, seated when up to date) next to its words. State comes from the app's network store (read only,
 * the root App owns its listeners) plus the query client's pending mutations; there is no new data source.
 */
export default function SyncIndicator() {
    const { t } = useTranslation();
    const { state, failed, active, label } = useSyncStatus();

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

    // A bare mark with no words reads as a second logo, so a plain "up to date" shows only where its words fit
    // (2xl and up); offline, syncing and not-saved show at every width, their words capped at 5rem.
    return (
        <div className={`flex items-center gap-1.5 px-1${active ? '' : ' max-2xl:hidden'}`} title={label}>
            <NerythLogo state={state} size={18} className={state === 'offline' || failed ? 'text-n-warn' : 'text-n-accent'} />
            <span className="max-w-20 truncate text-[13px] leading-[18px] text-n-muted">{label}</span>
            <span role="status" className="sr-only">{announced && t(LABEL_KEY[announced])}</span>
        </div>
    );
}
