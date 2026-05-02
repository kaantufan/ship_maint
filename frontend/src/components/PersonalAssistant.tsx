/**
 * PersonalAssistant — Post-login greeting overlay.
 * Shows on first visit of a session unless the user has opted out.
 * Reads user info from authStore, provides quick-action cards.
 */
import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ClipboardText, Users, Bell, Buildings } from '@phosphor-icons/react';
import { useAuthStore } from '../store/authStore';
import { useTranslation } from 'react-i18next';

interface QuickAction {
    icon: React.ElementType;
    label: string;
    action: () => void;
}

export default function PersonalAssistant() {
    const navigate = useNavigate();
    const user = useAuthStore((s) => s.user);
    const { t } = useTranslation();
    const [visible, setVisible] = useState(false);
    const [dontShowAgain, setDontShowAgain] = useState(false);

    useEffect(() => {
        const skipGreeting = localStorage.getItem('skipAssistantGreeting') === 'true';
        const alreadyShown = sessionStorage.getItem('greetingShown') === 'true';

        if (!skipGreeting && !alreadyShown) {
            setVisible(true);
            sessionStorage.setItem('greetingShown', 'true');
        }
    }, []);

    const handleClose = (path?: string) => {
        if (dontShowAgain) {
            localStorage.setItem('skipAssistantGreeting', 'true');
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
            icon: Bell,
            label: t('welcome.actions.notifications'),
            action: () => handleClose('/notifications'),
        },
        {
            icon: Buildings,
            label: t('welcome.actions.myFacilities'),
            action: () => handleClose('/my-facilities'),
        },
    ];

    return (
        <AnimatePresence>
            {visible && (
                <motion.div
                    className="fixed inset-0 z-[100] flex items-center justify-center bg-n-bg/80 backdrop-blur-sm"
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
                            <h1 className="text-2xl font-bold text-n-text">
                                {t('welcome.greeting', { name: user?.name ?? t('welcome.defaultName') })} 👋
                            </h1>
                            <p className="text-n-text-sub mt-1">
                                {t('welcome.subtitle')}
                            </p>
                        </div>

                        {/* Quick action cards — 2x2 grid */}
                        <div className="grid grid-cols-2 gap-3 mb-6">
                            {quickActions.map((action) => {
                                const Icon = action.icon;
                                return (
                                    <button
                                        key={action.label}
                                        onClick={action.action}
                                        className="bg-n-panel-alt hover:bg-n-accent/10 border border-n-border
                                                   rounded-xl p-4 cursor-pointer transition-all text-left
                                                   flex flex-col items-center gap-2 text-center"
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
        </AnimatePresence>
    );
}
