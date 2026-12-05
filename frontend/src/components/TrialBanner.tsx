import { useState, useEffect } from 'react';
import { Clock, X, Sparkle as Sparkles } from '@phosphor-icons/react';
import { useTranslation, Trans } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useAuthStore, isRoleAtLeast } from '../store/authStore';

interface TrialBannerProps {
    trialEndsAt?: string | null;
    plan?: string;
    status?: string;
}

export default function TrialBanner({ trialEndsAt, plan, status }: TrialBannerProps) {
    const { t } = useTranslation();
    const [dismissed, setDismissed] = useState(false);
    const [daysLeft, setDaysLeft] = useState<number | null>(null);
    // The subscription pages are ADMIN-only; other roles would be bounced to '/'.
    const canManageSubscription = useAuthStore((state) => isRoleAtLeast(state.user, 'ADMIN'));

    useEffect(() => {
        if (!trialEndsAt || status !== 'trial') {
            setDaysLeft(null);
            return;
        }
        const end = new Date(trialEndsAt).getTime();
        const now = Date.now();
        const diff = Math.ceil((end - now) / (1000 * 60 * 60 * 24));
        setDaysLeft(diff);
    }, [trialEndsAt, status]);

    // The Free plan has no trial clock, whatever the company status says.
    if (plan === 'free') return null;

    // Don't show if not trial. `daysLeft === 0` is the final day of the
    // evaluation, not an absent value, so it must stay visible.
    if (daysLeft === null || status !== 'trial' || dismissed) return null;

    const isUrgent = daysLeft <= 3;
    // The Fleet Pilot runs on the `evaluation` plan; other trial plans keep the generic copy.
    const k = plan === 'evaluation' ? { expired: 'trial.pilotExpired', left: 'trial.pilotDaysLeft' } : { expired: 'trial.expired', left: 'trial.daysLeft' };
    const isExpired = daysLeft <= 0;

    return (
        <div className={`
            relative flex items-center justify-between px-4 py-2 text-sm
            ${isExpired
                ? 'bg-n-crit text-[rgb(var(--n-on-crit))]'
                : isUrgent
                    ? 'bg-n-warn text-amber-950'
                    : 'bg-n-accent text-[rgb(var(--n-on-accent))]'
            }
        `}>
            <div className="flex items-center gap-2 mx-auto">
                {isExpired ? (
                    <>
                        <Clock size={14} />
                        <span className="font-medium">{t(k.expired)}</span>
                    </>
                ) : (
                    <>
                        <Sparkles size={14} />
                        <span>
                            <Trans i18nKey={k.left} count={daysLeft ?? 0} components={{ strong: <strong /> }} />
                        </span>
                    </>
                )}
                {canManageSubscription && <Link
                    to="/settings/subscription/unavailable"
                    className={`
                        ml-2 px-3 py-0.5 rounded-full text-xs font-semibold transition-colors duration-200
                        ${isExpired
                            ? 'bg-white text-n-crit hover:bg-red-50'
                            : isUrgent
                                ? 'bg-amber-900 text-white hover:bg-amber-800'
                                : 'bg-white/20 hover:bg-white/30 text-white'
                        }
                    `}
                >
                    {t('subscription.manageAction')}
                </Link>}
            </div>
            {!isExpired && (
                <button
                    type="button"
                    onClick={() => setDismissed(true)}
                    aria-label={t('common.close')}
                    className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center opacity-60 transition-opacity hover:opacity-100"
                >
                    <X size={14} aria-hidden="true" />
                </button>
            )}
        </div>
    );
}
