import { useState, useEffect } from 'react';
import { Clock, X, Sparkle as Sparkles } from '@phosphor-icons/react';
import { useTranslation, Trans } from 'react-i18next';

interface TrialBannerProps {
    trialEndsAt?: string | null;
    plan?: string;
    status?: string;
}

export default function TrialBanner({ trialEndsAt, status }: TrialBannerProps) {
    const { t } = useTranslation();
    const [dismissed, setDismissed] = useState(false);
    const [daysLeft, setDaysLeft] = useState<number | null>(null);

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

    // Don't show if not trial
    if (!daysLeft || status !== 'trial' || dismissed) return null;

    const isUrgent = daysLeft <= 3;
    const isExpired = daysLeft <= 0;

    return (
        <div className={`
            relative flex items-center justify-between px-4 py-2 text-sm
            ${isExpired
                ? 'bg-n-crit text-white'
                : isUrgent
                    ? 'bg-n-warn text-amber-950'
                    : 'bg-n-accent text-white'
            }
        `}>
            <div className="flex items-center gap-2 mx-auto">
                {isExpired ? (
                    <>
                        <Clock size={14} />
                        <span className="font-medium">{t('trial.expired')}</span>
                    </>
                ) : (
                    <>
                        <Sparkles size={14} />
                        <span>
                            <Trans i18nKey="trial.daysLeft" count={daysLeft ?? 0} components={{ strong: <strong /> }} />
                        </span>
                    </>
                )}
                <a
                    href="mailto:sales@neryth.com?subject=Neryth%20Plan%20Upgrade"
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
                    {t('trial.contactSales')}
                </a>
            </div>
            {!isExpired && (
                <button
                    onClick={() => setDismissed(true)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 opacity-60 hover:opacity-100 transition-opacity"
                >
                    <X size={14} />
                </button>
            )}
        </div>
    );
}
