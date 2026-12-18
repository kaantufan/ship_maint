/**
 * UpdatePrompt — Shows a toast/banner when a new service worker version is available.
 * Uses the useServiceWorkerUpdate hook.
 */
import { motion, AnimatePresence } from 'framer-motion';
import { X, CheckCircle as CheckCircle2 } from '@phosphor-icons/react';
import { useServiceWorkerUpdate } from '../hooks/useServiceWorkerUpdate';
import { useTranslation } from 'react-i18next';
import { useEffect } from 'react';

export default function UpdatePrompt() {
    const { t } = useTranslation();
    const {
        offlineReady,
        dismissOfflineReady,
    } = useServiceWorkerUpdate();

    useEffect(() => {
        if (!offlineReady) return undefined;
        const timeout = window.setTimeout(dismissOfflineReady, 8000);
        return () => window.clearTimeout(timeout);
    }, [dismissOfflineReady, offlineReady]);

    return (
        <AnimatePresence>
            {/* Offline Ready */}
            {offlineReady && (
                <motion.div
                    className="fixed bottom-48 sm:bottom-24 lg:bottom-6 left-4 right-4 lg:left-auto lg:right-6 lg:w-80 z-50
                               bg-[rgb(var(--n-ok-strong))] text-[rgb(var(--n-on-ok))] rounded-lg shadow-elevated
                               p-4 flex items-center gap-3"
                    initial={{ y: 100, opacity: 0, scale: 0.9 }}
                    animate={{ y: 0, opacity: 1, scale: 1 }}
                    exit={{ y: 100, opacity: 0, scale: 0.9 }}
                    transition={{ type: 'spring', damping: 25, stiffness: 300 }}
                >
                    <CheckCircle2 className="w-6 h-6 flex-shrink-0" />
                    <div className="flex-1 min-w-0">
                        <p className="font-semibold text-sm">{t('updatePrompt.offlineTitle')}</p>
                        <p className="text-xs text-[rgb(var(--n-on-ok)/0.9)] mt-0.5">
                            {t('updatePrompt.offlineBody')}
                        </p>
                    </div>
                    <button
                        onClick={dismissOfflineReady}
                        aria-label={t('common.close')}
                        className="min-h-11 min-w-11 flex items-center justify-center text-[rgb(var(--n-on-ok)/0.9)] hover:text-[rgb(var(--n-on-ok))] transition-colors duration-200"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </motion.div>
            )}
        </AnimatePresence>
    );
}
