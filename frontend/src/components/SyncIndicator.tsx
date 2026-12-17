import { useIsMutating } from '@tanstack/react-query';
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
    const label = t(LABEL_KEY[state]);

    return (
        <div role="status" className="flex items-center gap-1.5 px-1" title={label}>
            <NerythLogo state={state} size={18} className={state === 'offline' ? 'text-n-warn' : 'text-n-accent'} />
            <span className="sr-only text-[13px] leading-[18px] text-n-muted lg:not-sr-only">{label}</span>
        </div>
    );
}
