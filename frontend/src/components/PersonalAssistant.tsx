/**
 * PersonalAssistant — Post-login greeting overlay.
 * Shows on first visit of a session unless the user has opted out.
 * Reads user info from authStore, provides quick-action cards.
 */
import { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ClipboardText, Users, Buildings } from '@phosphor-icons/react';
import { useAuthStore } from '../store/authStore';
import { useTranslation } from 'react-i18next';
import {
    PRINCIPAL_STORAGE_NAMESPACE,
    readPrincipalValue,
    toStoragePrincipal,
    writePrincipalValue,
} from '../lib/principalStorage';
import { isOnboardingSkipped } from '../hooks/useOnboarding';

interface QuickAction {
    icon: React.ElementType;
    label: string;
    action: () => void;
}

export default function PersonalAssistant() {
    const navigate = useNavigate();
    const user = useAuthStore((s) => s.user);
    const principal = useMemo(
        () => toStoragePrincipal(user),
        [user],
    );
    const principalKey = principal ? `${principal.companyId}:${principal.userId}` : null;
    const { t } = useTranslation();
    const [visible, setVisible] = useState(false);
    const [dontShowAgain, setDontShowAgain] = useState(false);
    const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
    const dialogRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        setVisible(false);
        setDontShowAgain(false);
        if (!principal) return;
        // The dashboard tour and this greeting are both modal experiences.
        // Never mount them concurrently: overlapping portals break focus,
        // obscure contrast evaluation, and present two competing dialogs.
        if (!isOnboardingSkipped(principal)) return;

        const skipGreeting = readPrincipalValue<boolean>(
            `${PRINCIPAL_STORAGE_NAMESPACE.assistantGreeting}:skip`,
            principal,
        ) === true;
        const alreadyShown = readPrincipalValue<boolean>(
            `${PRINCIPAL_STORAGE_NAMESPACE.assistantGreeting}:shown`,
            principal,
            'session',
        ) === true;

        if (!skipGreeting && !alreadyShown) {
            setVisible(true);
            writePrincipalValue(
                `${PRINCIPAL_STORAGE_NAMESPACE.assistantGreeting}:shown`,
                principal,
                true,
                'session',
            );
            // Welcome once per user, not once per browser session.
            writePrincipalValue(`${PRINCIPAL_STORAGE_NAMESPACE.assistantGreeting}:skip`, principal, true);
        }
    }, [principalKey, principal]);

    useEffect(() => {
        let target = document.getElementById('personal-assistant-portal-root');
        if (!target) {
            target = document.createElement('div');
            target.id = 'personal-assistant-portal-root';
            document.body.appendChild(target);
        }
        setPortalTarget(target);
    }, []);

    useEffect(() => {
        if (!visible || !portalTarget) return undefined;

        const appRoot = document.getElementById('root');
        const rootWasInert = appRoot?.hasAttribute('inert') ?? false;
        const previousAriaHidden = appRoot?.getAttribute('aria-hidden');
        appRoot?.setAttribute('inert', '');
        appRoot?.setAttribute('aria-hidden', 'true');
        document.body.style.overflow = 'hidden';

        const frame = requestAnimationFrame(() => {
            dialogRef.current?.querySelector<HTMLElement>('button, input, [href], [tabindex]:not([tabindex="-1"])')?.focus();
        });

        return () => {
            cancelAnimationFrame(frame);
            document.body.style.overflow = '';
            if (!appRoot) return;
            if (!rootWasInert) appRoot.removeAttribute('inert');
            if (previousAriaHidden == null) appRoot.removeAttribute('aria-hidden');
            else appRoot.setAttribute('aria-hidden', previousAriaHidden);
        };
    }, [portalTarget, visible]);

    const handleClose = (path?: string) => {
        if (dontShowAgain) {
            writePrincipalValue(
                `${PRINCIPAL_STORAGE_NAMESPACE.assistantGreeting}:skip`,
                principal,
                true,
            );
        }
        setVisible(false);
        if (path) {
            navigate(path);
        }
    };

    const quickActions: QuickAction[] = [
        {
            icon: ClipboardText,
            label: t('welcome.actions.reviewTasks'),
            action: () => handleClose('/work-orders'),
        },
        {
            icon: Users,
            label: t('welcome.actions.activeTeam'),
            action: () => handleClose('/personnel'),
        },
        {
            icon: Buildings,
            label: t('welcome.actions.myFacilities'),
            action: () => handleClose('/my-facilities'),
        },
    ];

    if (!portalTarget) return null;

    return createPortal(
        <AnimatePresence>
            {visible && (
                <motion.div
                    ref={dialogRef}
                    className="fixed inset-0 z-[100] flex items-center justify-center bg-n-bg/80 backdrop-blur-sm"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="personal-assistant-title"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.25 }}
                >
                    <motion.div
                        className="w-full max-w-lg mx-4 bg-n-panel border border-n-border rounded-2xl shadow-dropdown p-6"
                        initial={{ opacity: 0, y: 24, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 24, scale: 0.96 }}
                        transition={{ duration: 0.3, ease: [0.4, 0, 0.2, 1] }}
                    >
                        {/* Greeting */}
                        <div className="text-center mb-6">
                            <h1 id="personal-assistant-title" className="text-2xl font-bold text-n-text">
                                {t('welcome.greeting', { name: user?.name ?? t('welcome.defaultName') })} 👋
                            </h1>
                            <p className="text-n-text-sub mt-1">
                                {t('welcome.subtitle')}
                            </p>
                        </div>

                        {/* Quick action cards — 2x2 grid */}
                        <div className="grid grid-cols-2 gap-3 mb-6">
                            {quickActions.map((action, idx) => {
                                const Icon = action.icon;
                                return (
                                    <button
                                        key={action.label}
                                        onClick={action.action}
                                        className={`bg-n-panel-alt hover:bg-n-accent/10 border border-n-border
                                                   rounded-xl p-4 cursor-pointer transition-all text-left
                                                   flex flex-col items-center gap-2 text-center${idx === 2 ? ' col-span-2' : ''}`}
                                    >
                                        <Icon className="w-6 h-6 text-n-accent" />
                                        <span className="text-sm font-medium text-n-text">
                                            {action.label}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>

                        {/* Go to Dashboard */}
                        <button
                            onClick={() => handleClose('/')}
                            data-testid="personal-assistant-continue"
                            className="btn-accent w-full py-2.5 rounded-lg font-medium"
                        >
                            {t('welcome.goToDashboard')}
                        </button>

                        {/* Don't show again */}
                        <label className="flex items-center justify-center gap-2 mt-4 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={dontShowAgain}
                                onChange={(e) => setDontShowAgain(e.target.checked)}
                                className="rounded border-n-border"
                            />
                            <span className="text-xs text-n-muted">{t('welcome.dontShowAgain')}</span>
                        </label>
                    </motion.div>
                </motion.div>
            )}
        </AnimatePresence>,
        portalTarget,
    );
}
