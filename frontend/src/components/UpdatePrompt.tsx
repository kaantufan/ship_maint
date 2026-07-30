/**
 * UpdatePrompt — Shows an inline status banner when the service worker has
 * finished preparing the application for offline use.
 */
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { X, CheckCircle as CheckCircle2 } from '@phosphor-icons/react';
import { useServiceWorkerUpdate } from '../hooks/useServiceWorkerUpdate';
import { useTranslation } from 'react-i18next';
import { useEffect, useId, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

export default function UpdatePrompt() {
    const { t } = useTranslation();
    const titleId = useId();
    const shouldReduceMotion = useReducedMotion();
    const [mainPortalHost, setMainPortalHost] = useState<HTMLDivElement | null>(null);
    const [portalResolved, setPortalResolved] = useState(false);
    const {
        offlineReady,
        dismissOfflineReady,
    } = useServiceWorkerUpdate();

    useLayoutEffect(() => {
        const main = document.querySelector('main');
        if (!main) {
            setPortalResolved(true);
            return undefined;
        }

        // Keep the transient banner in normal document flow. A fixed toast
        // obscured dashboard actions at narrow widths and sat outside every
        // landmark; prepending a dedicated host reserves real layout space.
        const host = document.createElement('div');
        host.dataset.updatePromptHost = '';
        main.prepend(host);
        setMainPortalHost(host);
        setPortalResolved(true);

        return () => host.remove();
    }, []);

    useEffect(() => {
        if (!offlineReady) return undefined;
        const timeout = window.setTimeout(dismissOfflineReady, 8000);
        return () => window.clearTimeout(timeout);
    }, [dismissOfflineReady, offlineReady]);

    const prompt = (
        <AnimatePresence>
            {offlineReady && (
                <motion.aside
                    aria-labelledby={titleId}
                    className="mb-4 flex items-center gap-3 rounded-lg border border-n-ok/40
                               bg-n-panel p-3 text-n-text shadow-elevated sm:p-4"
                    initial={shouldReduceMotion ? false : { y: -12, opacity: 0 }}
                    animate={{ y: 0, opacity: 1, scale: 1 }}
                    exit={shouldReduceMotion
                        ? { opacity: 0 }
                        : { y: -12, opacity: 0 }}
                    transition={shouldReduceMotion
                        ? { duration: 0 }
                        : { duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                >
                    <CheckCircle2
                        aria-hidden="true"
                        className="h-6 w-6 flex-shrink-0 text-n-ok"
                    />
                    <div
                        className="min-w-0 flex-1"
                        role="status"
                        aria-live="polite"
                        aria-atomic="true"
                    >
                        <p id={titleId} className="text-sm font-semibold text-n-text">
                            {t('updatePrompt.offlineTitle')}
                        </p>
                        <p className="mt-0.5 text-xs text-n-muted">
                            {t('updatePrompt.offlineBody')}
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={dismissOfflineReady}
                        aria-label={t('common.close')}
                        className="flex min-h-[45px] min-w-[45px] flex-shrink-0 items-center justify-center
                                   rounded-lg text-n-muted transition-colors duration-200
                                   hover:bg-n-panel-alt hover:text-n-text
                                   focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-n-accent
                                   focus-visible:ring-offset-2 focus-visible:ring-offset-n-panel
                                   motion-reduce:duration-0"
                    >
                        <X aria-hidden="true" className="h-4 w-4" />
                    </button>
                </motion.aside>
            )}
        </AnimatePresence>
    );

    // Wait until the layout effect resolves the host so assistive technology
    // receives one live-region mount instead of a fallback that is immediately
    // remounted through a portal.
    if (!portalResolved) return null;
    return mainPortalHost ? createPortal(prompt, mainPortalHost) : prompt;
}
