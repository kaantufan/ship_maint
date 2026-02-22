/**
 * OfflineBanner — Persistent banner shown when device loses network connectivity.
 * Slides in from top with animation, shows connection quality info.
 */
import { motion, AnimatePresence } from 'framer-motion';
import { WifiOff, Wifi, Signal, SignalLow, SignalMedium, RefreshCw } from 'lucide-react';
import { useNetworkStatus } from '../hooks/useNetworkStatus';
import type { ConnectionQuality } from '../utils/pwa';

const QUALITY_CONFIG: Record<ConnectionQuality, {
    icon: React.ElementType;
    label: string;
    color: string;
    bg: string;
}> = {
    offline: {
        icon: WifiOff,
        label: 'Offline — No internet connection',
        color: 'text-n-crit',
        bg: 'bg-n-crit/10 border-n-border',
    },
    poor: {
        icon: SignalLow,
        label: 'Poor connection — Data may be delayed',
        color: 'text-n-warn',
        bg: 'bg-n-warn/10 border-n-border',
    },
    fair: {
        icon: SignalMedium,
        label: 'Fair connection',
        color: 'text-n-warn',
        bg: 'bg-n-warn/10 border-n-border',
    },
    good: {
        icon: Signal,
        label: '',
        color: '',
        bg: '',
    },
    excellent: {
        icon: Wifi,
        label: '',
        color: '',
        bg: '',
    },
};

export default function OfflineBanner() {
    const { isOnline, quality, wasOffline } = useNetworkStatus();

    // Show banner only for offline, poor, or coming-back-online states
    const showBanner = !isOnline || quality === 'poor';
    const showReconnected = wasOffline && isOnline && quality !== 'poor';

    const config = QUALITY_CONFIG[quality];

    return (
        <AnimatePresence>
            {showBanner && (
                <motion.div
                    className={`fixed top-0 left-0 right-0 z-[60] border-b ${config.bg}
                                flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium
                                ${config.color}`}
                    initial={{ y: -50, opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    exit={{ y: -50, opacity: 0 }}
                    transition={{ type: 'spring', damping: 25, stiffness: 300 }}
                    style={{ paddingTop: 'max(env(safe-area-inset-top, 0px), 0.625rem)' }}
                >
                    <config.icon className="w-4 h-4 flex-shrink-0" />
                    <span>{config.label}</span>
                    {!isOnline && (
                        <span className="text-xs opacity-75 ml-1">
                            (Cached data will be shown)
                        </span>
                    )}
                </motion.div>
            )}

            {/* Reconnected toast — shows briefly then fades */}
            {showReconnected && (
                <motion.div
                    className="fixed top-0 left-0 right-0 z-[60]
                               bg-n-ok/10 border-b border-n-border
                               flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium
                               text-n-ok"
                    initial={{ y: -50, opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    exit={{ y: -50, opacity: 0 }}
                    transition={{ type: 'spring', damping: 25, stiffness: 300 }}
                    style={{ paddingTop: 'max(env(safe-area-inset-top, 0px), 0.625rem)' }}
                >
                    <Wifi className="w-4 h-4 flex-shrink-0" />
                    <span>Connection re-established</span>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin ml-1" />
                </motion.div>
            )}
        </AnimatePresence>
    );
}
