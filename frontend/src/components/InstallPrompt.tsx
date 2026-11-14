/**
 * InstallPrompt — Custom PWA install banner.
 * Shows a beautiful, maritime-themed install prompt.
 * Handles iOS (shows manual instructions) and Android/desktop (shows native prompt).
 */
import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { DownloadSimple as Download, X, ShareNetwork as Share, Plus, DeviceMobile as Smartphone, Desktop as Monitor, ArrowUp } from '@phosphor-icons/react';
import { useInstallPrompt } from '../hooks/useInstallPrompt';
import { hapticFeedback } from '../utils/pwa';
import { useChatStore } from '../store/chatStore';

export default function InstallPrompt() {
    const { t } = useTranslation();
    const { canInstall, isInstalled, isIOS, platform, promptInstall } = useInstallPrompt();
    const [visible, setVisible] = useState(false);
    const [dismissed, setDismissed] = useState(false);
    // B9 Option A: hide the install banner while the chat panel is open so they
    // don't overlap at the same bottom-right position.
    const isChatOpen = useChatStore((s) => s.isChatOpen);

    // Show prompt after 60s of usage, but only if not dismissed before
    useEffect(() => {
        if (isInstalled || dismissed) return;

        const wasDismissed = sessionStorage.getItem('pwa-install-dismissed');
        if (wasDismissed) {
            setDismissed(true);
            return;
        }

        // For iOS: show after delay even without beforeinstallprompt
        // For others: show only when canInstall
        const shouldShow = canInstall || (isIOS && !isInstalled);
        if (!shouldShow) return;

        const timer = setTimeout(() => {
            setVisible(true);
        }, 45000); // 45 seconds

        return () => clearTimeout(timer);
    }, [canInstall, isInstalled, isIOS, dismissed]);

    const handleDismiss = () => {
        setVisible(false);
        setDismissed(true);
        sessionStorage.setItem('pwa-install-dismissed', 'true');
    };

    const handleInstall = async () => {
        hapticFeedback('success');
        const accepted = await promptInstall();
        if (accepted) {
            setVisible(false);
        }
    };

    if (!visible || isInstalled || isChatOpen) return null;

    return (
        <AnimatePresence>
            <motion.div
                className="fixed bottom-20 lg:bottom-6 left-3 right-3 lg:left-auto lg:right-6 lg:w-[420px] z-50"
                initial={{ y: 120, opacity: 0, scale: 0.9 }}
                animate={{ y: 0, opacity: 1, scale: 1 }}
                exit={{ y: 120, opacity: 0, scale: 0.9 }}
                transition={{ type: 'spring', damping: 22, stiffness: 260 }}
            >
                <div className="relative bg-n-panel border border-n-border
                                text-n-text rounded-lg shadow-elevated overflow-hidden">
                    {/* Decorative wave */}
                    <div className="absolute top-0 right-0 w-32 h-32 opacity-10">
                        <svg viewBox="0 0 100 100" fill="none">
                            <path
                                d="M0 50C20 30 40 60 60 50C80 40 100 60 100 40V0H0V50Z"
                                fill="currentColor"
                            />
                        </svg>
                    </div>

                    <div className="relative p-4">
                        {/* Close button */}
                        <button
                            type="button"
                            onClick={handleDismiss}
                            aria-label={t('common.close')}
                            className="absolute top-1 right-1 p-3 text-n-muted hover:text-n-text
                                       transition-colors duration-200 rounded-full hover:bg-n-panel-alt"
                        >
                            <X className="w-4 h-4" />
                        </button>

                        <div className="flex items-start gap-3.5">
                            {/* App Icon */}
                            <div className="w-14 h-14 rounded-lg bg-n-accent/20 border border-n-accent/30
                                            flex items-center justify-center flex-shrink-0">
                                <img
                                    src="/icons/icon.svg"
                                    alt="Neryth"
                                    className="w-10 h-10 rounded-lg"
                                />
                            </div>

                            <div className="flex-1 min-w-0 pr-6">
                                <h3 className="font-bold text-base">Install Neryth</h3>
                                <p className="text-sm text-n-muted mt-1 leading-snug">
                                    Add to your home screen. Quick access, offline support, and notifications.
                                </p>
                            </div>
                        </div>

                        {/* Install action */}
                        <div className="mt-4">
                            {isIOS ? (
                                // iOS manual instructions
                                <div className="bg-n-panel-alt rounded-lg p-3 space-y-2">
                                    <p className="text-xs text-n-muted font-medium mb-2">
                                        Installation steps in Safari:
                                    </p>
                                    <div className="flex items-center gap-3 text-sm">
                                        <div className="w-7 h-7 rounded-full bg-n-accent/30 flex items-center justify-center flex-shrink-0">
                                            <Share className="w-3.5 h-3.5" />
                                        </div>
                                        <span className="text-n-text-sub">
                                            1. Tap the <span className="font-semibold">Share</span>{' '}
                                            <ArrowUp className="w-3 h-3 inline" /> button from the bottom menu
                                        </span>
                                    </div>
                                    <div className="flex items-center gap-3 text-sm">
                                        <div className="w-7 h-7 rounded-full bg-n-accent/30 flex items-center justify-center flex-shrink-0">
                                            <Plus className="w-3.5 h-3.5" />
                                        </div>
                                        <span className="text-n-text-sub">
                                            2. Select <span className="font-semibold">"Add to Home Screen"</span>
                                        </span>
                                    </div>
                                </div>
                            ) : (
                                // Android / Desktop — native prompt
                                <div className="flex items-center gap-3">
                                    <motion.button
                                        onClick={handleInstall}
                                        className="flex-1 flex items-center justify-center gap-2
                                                   bg-n-accent hover:bg-n-accent/90 text-[rgb(var(--n-on-accent))]
                                                   py-2.5 px-4 rounded-lg font-semibold text-sm
                                                   transition-colors duration-200"
                                        whileTap={{ scale: 0.97 }}
                                    >
                                        <Download className="w-4 h-4" />
                                        Install App
                                    </motion.button>
                                    <div className="flex items-center gap-1 text-[10px] text-n-muted">
                                        {platform === 'android' ? (
                                            <Smartphone className="w-3 h-3" />
                                        ) : (
                                            <Monitor className="w-3 h-3" />
                                        )}
                                        <span>Free</span>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </motion.div>
        </AnimatePresence>
    );
}
