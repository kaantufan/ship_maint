import { WarningCircle } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { createSupportMailto } from '../config/contact';
import { availableUpgradeOffers, planNameKey, planNameKeyForOffer } from '../config/subscriptionOffers';
import { useSubscription } from '../hooks/useSubscription';
import { formatCurrency, formatDateTime, formatFileSize, formatNumber } from '../lib/format';

type UsageCardProps = {
    label: string;
    value: string;
    percentage: number | null;
    detail?: string;
};

function UsageCard({ label, value, percentage, detail }: UsageCardProps) {
    const hasPercentage = typeof percentage === 'number' && Number.isFinite(percentage);
    const boundedPercentage = Math.min(100, Math.max(0, hasPercentage ? percentage : 0));
    return (
        <article className="rounded-card border border-n-border bg-n-panel p-4">
            <div className="flex items-start justify-between gap-3">
                <h2 className="text-sm font-medium text-n-text-sub">{label}</h2>
                <span className="text-sm font-semibold text-n-text">{value}</span>
            </div>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-n-panel-alt" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={hasPercentage ? Math.round(boundedPercentage) : undefined}>
                <div className={`h-full rounded-full ${boundedPercentage >= 100 ? 'bg-n-crit' : boundedPercentage >= 80 ? 'bg-n-warn' : 'bg-n-accent'}`} style={{ width: `${boundedPercentage}%` }} />
            </div>
            {detail && <p className="mt-2 text-xs text-n-muted">{detail}</p>}
        </article>
    );
}

export default function Subscription() {
    const { t } = useTranslation();
    const { summary, usage, isLoading, isError, refetch } = useSubscription();

    if (isLoading) {
        return (
            <section role="region" aria-label={t('subscription.title')} aria-busy="true" className="space-y-4">
                <h1 className="page-title">{t('subscription.title')}</h1>
                <div role="status" className="card p-6 text-sm text-n-muted">{t('common.loading')}</div>
            </section>
        );
    }

    if (isError || !summary || !usage) {
        return (
            <section role="region" aria-label={t('subscription.title')} className="space-y-4">
                <h1 className="page-title">{t('subscription.title')}</h1>
                <div role="alert" className="card border-n-crit/30 p-6">
                    <p className="text-sm text-n-crit">{t('subscription.loadFailed')}</p>
                    <button type="button" className="btn-secondary mt-4 min-h-11" onClick={() => { void refetch(); }}>{t('common.retry')}</button>
                </div>
            </section>
        );
    }

    // The Free plan never expires and has no trial clock, so it gets no expiry wording at all.
    const isFree = summary.planCode === 'free';
    const expiryDate = isFree ? null : summary.trialEndsAt || summary.currentPeriodEnd || summary.readOnlyEndsAt || summary.endedAt;
    const upgradeOffers = availableUpgradeOffers(summary.planCode);
    const storageUsage = Number(usage.usage.protectedStorageBytes);
    const storageLimit = Number(usage.limits.maxStorageBytes);
    const cards: UsageCardProps[] = [
        { label: t('subscription.users'), value: `${formatNumber(usage.usage.activeUsers)} / ${formatNumber(usage.limits.maxUsers)}`, percentage: usage.percentages.users },
        { label: t('subscription.facilities'), value: `${formatNumber(usage.usage.facilities)} / ${formatNumber(usage.limits.maxFacilities)}`, percentage: usage.percentages.facilities },
        { label: t('subscription.storage'), value: `${formatFileSize(storageUsage)} / ${formatFileSize(storageLimit)}`, percentage: usage.percentages.storage },
        {
            label: t('subscription.aiAssists'),
            value: usage.limits.maxAiAssists === null
                ? formatNumber(usage.usage.aiAssistsRollingMonth)
                : `${formatNumber(usage.usage.aiAssistsRollingMonth)} / ${formatNumber(usage.limits.maxAiAssists)}`,
            percentage: usage.percentages.ai,
            detail: usage.limits.maxAiAssists === null ? undefined : t(
                usage.limits.aiAssistsCompanyCap === null ? 'subscription.aiAllowance' : 'subscription.aiAllowanceCapped',
                {
                    // `count` selects the singular/plural form of "user(s)".
                    count: usage.limits.aiAssistsActiveUsers,
                    perUser: formatNumber(usage.limits.aiAssistsPerUser),
                    users: formatNumber(usage.limits.aiAssistsActiveUsers),
                    cap: usage.limits.aiAssistsCompanyCap === null ? undefined : formatNumber(usage.limits.aiAssistsCompanyCap),
                    total: formatNumber(usage.limits.maxAiAssists),
                },
            ),
        },
    ];

    return (
        <section role="region" aria-label={t('subscription.title')} className="mx-auto max-w-5xl space-y-6">
            <header>
                <h1 className="page-title">{t('subscription.title')}</h1>
                <p className="page-subtitle">{t('subscription.subtitle')}</p>
            </header>

            {(summary.status === 'EXPIRED' || summary.status === 'PAST_DUE' || summary.status === 'SUSPENDED') && (
                <div role="status" className="flex items-start gap-3 rounded-card border border-n-warn/30 bg-n-warn/10 p-4 text-sm text-n-text-sub">
                    <WarningCircle className="mt-0.5 h-5 w-5 shrink-0 text-n-warn" aria-hidden="true" />
                    <span>{t(`subscription.action.${summary.status}`)}</span>
                </div>
            )}

            <div className="card grid grid-cols-1 gap-4 p-5 sm:grid-cols-3 sm:p-6">
                <div>
                    <p className="text-xs font-medium uppercase tracking-wide text-n-muted">{t('subscription.offer')}</p>
                    <p className="mt-1 text-lg font-semibold text-n-text">{t(planNameKey(summary.planCode))}</p>
                </div>
                <div>
                    <p className="text-xs font-medium uppercase tracking-wide text-n-muted">{t('subscription.lifecycle')}</p>
                    <p className="mt-1 text-lg font-semibold text-n-text">{t(`subscription.state.${summary.status}`)}</p>
                </div>
                <div>
                    <p className="text-xs font-medium uppercase tracking-wide text-n-muted">{t(isFree ? 'subscription.accessPeriod' : 'subscription.expiry')}</p>
                    <p className="mt-1 text-lg font-semibold text-n-text">{isFree ? t('subscription.noTimeLimit') : expiryDate ? formatDateTime(expiryDate) : t('subscription.notScheduled')}</p>
                </div>
            </div>

            <div>
                <h2 className="text-lg font-semibold text-n-text">{t('subscription.usageTitle')}</h2>
                <p className="mt-1 text-sm text-n-muted">{t('subscription.usageMeasuredAt', { date: formatDateTime(usage.measuredAt) })}</p>
                <p className="mt-1 text-sm text-n-muted">
                    {usage.usage.lastActivityAt
                        ? t('subscription.lastActivity', { date: formatDateTime(usage.usage.lastActivityAt) })
                        : t('subscription.noActivity')}
                </p>
                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">{cards.map((card) => <UsageCard key={card.label} {...card} />)}</div>
            </div>

            {upgradeOffers.length > 0 && (
                <div>
                    <h2 className="text-lg font-semibold text-n-text">{t('subscription.manage.upgradeTitle')}</h2>
                    <p className="mt-1 text-sm text-n-muted">{t('subscription.manage.upgradeDescription')} {t('subscription.priceTaxNote')}</p>
                    <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                        {upgradeOffers.map((offer) => {
                            const planName = t(planNameKeyForOffer(offer.id));
                            const { price } = offer;
                            const extra = offer.extraUsers.publicPrice;
                            return (
                                <article key={offer.id} className="rounded-card border border-n-border bg-n-panel p-4">
                                    <h3 className="font-semibold text-n-text">{planName}</h3>
                                    {price ? (
                                        <>
                                            <p className="mt-2 text-sm text-n-text">{t('subscription.manage.priceMonthly', { price: formatCurrency(price.monthly, price.currency) })}</p>
                                            <p className="mt-1 text-sm text-n-text">{t('subscription.manage.priceAnnual', { price: formatCurrency(price.annual, price.currency) })}</p>
                                            {extra && (
                                                <p className="mt-1 text-xs text-n-muted">{t('subscription.extraUserPrice', { monthly: formatCurrency(extra.monthly, extra.currency), annual: formatCurrency(extra.annual, extra.currency) })}</p>
                                            )}
                                        </>
                                    ) : (
                                        <p className="mt-2 text-sm text-n-text">{t('subscription.manage.customQuote')}</p>
                                    )}
                                    <a href={createSupportMailto(t('subscription.requestPlanSubject', { plan: planName }))} className="btn-secondary mt-4 inline-flex min-h-11 items-center">{t('subscription.manage.requestUpgrade')}</a>
                                </article>
                            );
                        })}
                    </div>
                </div>
            )}

            <div className="card flex flex-col items-start justify-between gap-4 p-5 sm:flex-row sm:items-center sm:p-6">
                <div>
                    <h2 className="font-semibold text-n-text">{t('subscription.needMore')}</h2>
                    <p className="mt-1 text-sm text-n-muted">{t('subscription.contactOnly')}</p>
                    {isFree && (
                        <p className="mt-2 text-sm text-n-text-sub">
                            {t('subscription.freeMoreSeats')}{' '}
                            <a href={createSupportMailto(t('subscription.freeMoreSeatsSubject'))} className="font-medium text-n-accent hover:underline">{t('subscription.freeContact')}</a>
                        </p>
                    )}
                </div>
                <a href={createSupportMailto(t('subscription.moreCapacitySubject'))} className="btn-secondary inline-flex min-h-11 items-center">{t('subscription.contactSupport')}</a>
            </div>
        </section>
    );
}
