import { AnimatePresence, motion } from 'framer-motion';
import { WifiSlash as WifiOff, WifiHigh as Wifi } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useNetworkStatus } from '../hooks/useNetworkStatus';
import { Card } from './ui';
import { OFFLINE_MOBILE_HANDOFF, ONLINE_REQUIRED } from '../db/offlinePolicy';

/**
 * The browser release supports cached reads only. The banner therefore never
 * renders a tenant-specific queue count and never offers a sync action that
 * could make an authenticated principal inherit another user's legacy data.
 */
export default function OfflineBanner() {
    const { t } = useTranslation();
    const { isOnline, wasOffline } = useNetworkStatus();
    const showOffline = !isOnline;
    const showReconnected = wasOffline && isOnline;

    if (!showOffline && !showReconnected) return null;

    return (
        <AnimatePresence>
            {showOffline && (
                <motion.div
                    className="fixed bottom-4 start-4 end-4 z-[60] md:start-auto md:end-4 md:w-96"
                    initial={{ y: 100, opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    exit={{ y: 100, opacity: 0 }}
                >
                    <Card variant="elevated" className="border-s-4 border-s-n-crit">
                        <div
                            className="flex items-center gap-2 p-4"
                            role="status"
                            aria-live="polite"
                            data-offline-code={ONLINE_REQUIRED}
                            data-offline-handoff={OFFLINE_MOBILE_HANDOFF}
                        >
                            <WifiOff className="h-5 w-5 flex-shrink-0 text-n-crit" aria-hidden="true" />
                            <span className="font-medium text-n-crit">{t('offline.offline')}</span>
                            <span className="text-xs text-n-muted">{t('offline.readsOnly')}</span>
                            <span className="sr-only">{t('offline.syncPending')}</span>
                        </div>
                    </Card>
                </motion.div>
            )}
            {showReconnected && (
                <motion.div
                    className="fixed start-0 end-0 top-0 z-[60] flex items-center justify-center gap-2 bg-[rgb(var(--n-ok-strong))] py-2 text-sm font-medium text-[rgb(var(--n-on-ok))]"
                    initial={{ y: -50, opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    exit={{ y: -50, opacity: 0 }}
                    style={{ paddingTop: 'max(env(safe-area-inset-top, 0px), 0.625rem)' }}
                    role="status"
                    aria-live="polite"
                >
                    <Wifi className="h-4 w-4 flex-shrink-0" aria-hidden="true" />
                    <span>{t('offline.reconnected')}</span>
                </motion.div>
            )}
        </AnimatePresence>
    );
}
