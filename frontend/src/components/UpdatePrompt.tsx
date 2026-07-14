/**
 * UpdatePrompt — Shows a toast/banner when a new service worker version is available.
 * Uses the useServiceWorkerUpdate hook.
 */
import { motion, AnimatePresence } from 'framer-motion';
import { DownloadSimple as Download, X, ArrowsClockwise as RefreshCw, CheckCircle as CheckCircle2 } from '@phosphor-icons/react';
import { useServiceWorkerUpdate } from '../hooks/useServiceWorkerUpdate';
import { hapticFeedback } from '../utils/pwa';
import { useTranslation } from 'react-i18next';
import { useEffect } from 'react';

export default function UpdatePrompt() {
    const { t } = useTranslation();
    const {
        needRefresh,
        offlineReady,
        updateServiceWorker,
        dismissUpdate,
        dismissOfflineReady,
    } = useServiceWorkerUpdate();

    useEffect(() => {
        if (!offlineReady || needRefresh) return undefined;
        const timeout = window.setTimeout(dismissOfflineReady, 8000);
        return () => window.clearTimeout(timeout);
    }, [dismissOfflineReady, needRefresh, offlineReady]);

    return (
        <AnimatePresence>
            {/* Update Available */}
            {needRefresh && (
                <motion.div
                    className="fixed bottom-48 sm:bottom-24 lg:bottom-6 left-4 right-4 lg:left-auto lg:right-6 lg:w-96 z-50
                               bg-n-accent text-white rounded-lg shadow-elevated
                               p-4 flex items-start gap-3"
                    initial={{ y: 100, opacity: 0, scale: 0.9 }}
                    animate={{ y: 0, opacity: 1, scale: 1 }}
                    exit={{ y: 100, opacity: 0, scale: 0.9 }}
                    transition={{ type: 'spring', damping: 25, stiffness: 300 }}
                >
                    <div className="w-10 h-10 rounded-full bg-white/20 flex items-center justify-center flex-shrink-0">
                        <Download className="w-5 h-5" />
                    </div>
                    <div className="flex-1 min-w-0">
                        <p className="font-semibold text-sm">{t('updatePrompt.title')}</p>
                        <p className="text-xs text-white/70 mt-0.5">
                            {t('updatePrompt.body')}
                        </p>
                        <div className="flex gap-2 mt-3">
                            <button
                                onClick={() => {
                                    hapticFeedback('success');
                                    updateServiceWorker();
                                }}
                                className="flex items-center gap-1.5 px-3 py-1.5 bg-white text-n-accent
                                           rounded-lg text-xs font-semibold hover:bg-white/90 transition-colors duration-200"
                            >
                                <RefreshCw className="w-3.5 h-3.5" />
                                {t('updatePrompt.update')}
                            </button>
                            <button
                                onClick={() => {
                                    hapticFeedback('tap');
                                    dismissUpdate();
                                }}
                                className="px-3 py-1.5 text-white/60 hover:text-white
                                           rounded-lg text-xs font-medium transition-colors duration-200"
                            >
                                {t('updatePrompt.notNow')}
                            </button>
                        </div>
                    </div>
                    <button
                        onClick={dismissUpdate}
                        aria-label={t('common.close')}
                        className="min-h-11 min-w-11 flex items-center justify-center text-white/70 hover:text-white transition-colors duration-200"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </motion.div>
            )}

            {/* Offline Ready */}
            {offlineReady && !needRefresh && (
                <motion.div
                    className="fixed bottom-48 sm:bottom-24 lg:bottom-6 left-4 right-4 lg:left-auto lg:right-6 lg:w-80 z-50
                               bg-n-ok text-white rounded-lg shadow-elevated
                               p-4 flex items-center gap-3"
                    initial={{ y: 100, opacity: 0, scale: 0.9 }}
                    animate={{ y: 0, opacity: 1, scale: 1 }}
                    exit={{ y: 100, opacity: 0, scale: 0.9 }}
                    transition={{ type: 'spring', damping: 25, stiffness: 300 }}
                >
                    <CheckCircle2 className="w-6 h-6 flex-shrink-0" />
                    <div className="flex-1 min-w-0">
                        <p className="font-semibold text-sm">{t('updatePrompt.offlineTitle')}</p>
                        <p className="text-xs text-white/70 mt-0.5">
                            {t('updatePrompt.offlineBody')}
                        </p>
                    </div>
                    <button
                        onClick={dismissOfflineReady}
                        aria-label={t('common.close')}
                        className="min-h-11 min-w-11 flex items-center justify-center text-white/70 hover:text-white transition-colors duration-200"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </motion.div>
            )}
        </AnimatePresence>
    );
}
