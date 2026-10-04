import { ArrowLeft, ClockCountdown } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

/**
 * Paid subscription mutations stay intentionally unavailable until the
 * commercial, tax and payment-provider gates are approved. Keeping this as a
 * dedicated route means every upgrade/cancellation entry point lands on the
 * same truthful, non-actionable state instead of exposing a partial checkout.
 */
export default function SubscriptionManage() {
    const { t } = useTranslation();

    return (
        <section role="region" aria-label={t('subscription.manage.title')} className="mx-auto max-w-3xl space-y-6">
            <header className="space-y-3">
                <Link to="/settings/subscription" className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-n-accent-light hover:text-n-accent">
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                    {t('subscription.manage.back')}
                </Link>
                <div>
                    <h1 className="page-title">{t('subscription.manage.title')}</h1>
                    <p className="page-subtitle">{t('subscription.manage.subtitle')}</p>
                </div>
            </header>

            <div className="card overflow-hidden border-n-accent/25">
                <div className="h-1 bg-gradient-to-r from-n-accent/40 via-n-accent to-n-accent/40" aria-hidden="true" />
                <div className="p-6 text-center sm:p-10">
                    <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-n-accent/10 text-n-accent">
                        <ClockCountdown className="h-7 w-7" aria-hidden="true" />
                    </div>
                    <h2 className="mt-5 text-xl font-semibold text-n-text">{t('subscription.manage.unavailableTitle')}</h2>
                    <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-n-muted">
                        {t('subscription.manage.unavailableBody')}
                    </p>
                    <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-n-text-sub">
                        {t('subscription.manage.unavailableFollowUp')}
                    </p>
                </div>
            </div>
        </section>
    );
}
