import { WarningCircle } from '@phosphor-icons/react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { COMMERCIAL_ADD_ONS, type CommercialLimit, type CommercialOffer } from '../../../shared/commercial/catalog.ts';
import { createSupportMailto } from '../config/contact';
import { availableUpgradeOffers, hasNoSiteLimit, hasNoUserLimit, planNameKey, planNameKeyForOffer } from '../config/subscriptionOffers';
import { useSubscription } from '../hooks/useSubscription';
import { useTerminology } from '../hooks/useTerminology';
import { formatCurrency, formatDateTime, formatFileSize, formatNumber } from '../lib/format';
import { supportAPI } from '../services/api/support';

type PlanRequestState = 'idle' | 'sending' | 'sent' | 'rateLimited' | 'failed';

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
            {hasPercentage && (
                <div className="mt-3 h-2 overflow-hidden rounded-full bg-n-panel-alt" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(boundedPercentage)}>
                    <div className={`h-full rounded-full ${boundedPercentage >= 100 ? 'bg-n-crit' : boundedPercentage >= 80 ? 'bg-n-warn' : 'bg-n-accent'}`} style={{ width: `${boundedPercentage}%` }} />
                </div>
            )}
            {detail && <p className="mt-2 text-xs text-n-muted">{detail}</p>}
        </article>
    );
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

function limitValue(value: CommercialLimit, t: Translate, format: (value: number) => string = formatNumber): string {
    return value === 'contract' ? t('subscription.byAgreement') : format(value);
}

// Neryth's operator reads these tickets, so they are always Turkish, whatever the admin's UI language.
function planRequestTicket(offer: CommercialOffer, usage: { activeUsers: number; facilities: number; equipment: number }) {
    return {
        subject: `Paket değişikliği isteği: ${offer.publicName}`,
        body: `${offer.publicName} paketine geçmek istiyoruz. Plan kodu: ${offer.internalPlanCode}. Mevcut kullanım: ${usage.activeUsers} operasyon kullanıcısı, ${usage.facilities} saha, ${usage.equipment} ekipman.`,
    };
}

export default function Subscription() {
    const { t } = useTranslation();
    const term = useTerminology();
    const { summary, usage, isLoading, isError, refetch } = useSubscription();
    const [planRequest, setPlanRequest] = useState<PlanRequestState>('idle');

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
    // The page is admin-only (SubscriptionRoute); the request lands in Neryth's operator support inbox.
    const requestPlan = async (offer: CommercialOffer) => {
        setPlanRequest('sending');
        try {
            await supportAPI.create(planRequestTicket(offer, usage.usage));
            setPlanRequest('sent');
        } catch (error) {
            setPlanRequest((error as { response?: { status?: number } }).response?.status === 429 ? 'rateLimited' : 'failed');
        }
    };
    const storageUsage = Number(usage.usage.protectedStorageBytes);
    const storageLimit = Number(usage.limits.maxStorageBytes);
    const [extraUser, extraEquipment] = COMMERCIAL_ADD_ONS;
    const cards: UsageCardProps[] = [
        {
            label: t('subscription.users'),
            value: `${formatNumber(usage.usage.activeUsers)} / ${hasNoUserLimit(usage.limits.maxUsers) ? t('subscription.noUserLimit') : formatNumber(usage.limits.maxUsers)}`,
            percentage: hasNoUserLimit(usage.limits.maxUsers) ? null : usage.percentages.users,
            detail: t('subscription.usersDetail'),
        },
        {
            label: term.facility,
            value: `${formatNumber(usage.usage.facilities)} / ${hasNoSiteLimit(usage.limits.maxFacilities) ? t('subscription.unlimited') : formatNumber(usage.limits.maxFacilities)}`,
            percentage: hasNoSiteLimit(usage.limits.maxFacilities) ? null : usage.percentages.facilities,
        },
        { label: t('subscription.equipment'), value: `${formatNumber(usage.usage.equipment)} / ${formatNumber(usage.limits.maxEquipment)}`, percentage: usage.percentages.equipment },
        { label: t('subscription.storage'), value: `${formatFileSize(storageUsage)} / ${formatFileSize(storageLimit)}`, percentage: usage.percentages.storage },
        {
            label: t('subscription.aiAssists'),
            value: usage.limits.maxAiAssists === null
                ? formatNumber(usage.usage.aiAssistsRollingMonth)
                : `${formatNumber(usage.usage.aiAssistsRollingMonth)} / ${formatNumber(usage.limits.maxAiAssists)}`,
            percentage: usage.percentages.ai,
            detail: usage.limits.maxAiAssists === null ? undefined : t('subscription.aiPool'),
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
                    <h2 className="text-lg font-semibold text-n-text">{t('subscription.packagesTitle')}</h2>
                    <p className="mt-1 text-sm text-n-muted">{t('subscription.packagesIntro')}</p>
                    <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
                        {upgradeOffers.map((offer) => {
                            const limits = offer.entitlements;
                            return (
                                <article key={offer.id} className="flex flex-col rounded-card border border-n-border bg-n-panel p-4">
                                    <h3 className="font-semibold text-n-text">{t(planNameKeyForOffer(offer.id))}</h3>
                                    {offer.price ? (
                                        <>
                                            <p className="mt-3 text-sm font-medium text-n-text">{t('subscription.priceMonthly', { price: formatCurrency(offer.price.monthly, offer.price.currency) })}</p>
                                            <p className="mt-1 text-sm text-n-text-sub">{t('subscription.priceAnnual', { price: formatCurrency(offer.price.monthlyAnnual, offer.price.currency) })}</p>
                                        </>
                                    ) : (
                                        <p className="mt-3 text-sm font-medium text-n-text">{t('subscription.byAgreement')}</p>
                                    )}
                                    {limits.operationalUsers === 'contract' ? (
                                        <p className="mt-3 text-sm text-n-muted">{t('subscription.enterpriseScope')}</p>
                                    ) : (
                                        <ul className="mt-3 space-y-1 text-sm text-n-muted">
                                            <li>{t('subscription.limitUsers', { value: limitValue(limits.operationalUsers, t) })}</li>
                                            <li>{t('subscription.limitSites', { unit: term.facility })}</li>
                                            <li>{t('subscription.limitEquipment', { value: limitValue(limits.equipment, t) })}</li>
                                            <li>{t('subscription.limitStorage', { value: limitValue(limits.protectedStorageMiB, t, (mib) => formatFileSize(mib * 1024 * 1024)) })}</li>
                                            <li>{t('subscription.limitAi', { value: limitValue(limits.aiAssistsPerMonth, t) })}</li>
                                        </ul>
                                    )}
                                    {offer.id === 'pro' && <p className="mt-2 text-xs text-n-muted">{t('subscription.proExtras')}</p>}
                                    <button type="button" className="btn-secondary mt-4 min-h-11 self-start" disabled={planRequest === 'sending' || planRequest === 'sent'} onClick={() => { void requestPlan(offer); }}>{t('subscription.requestPlan')}</button>
                                </article>
                            );
                        })}
                    </div>
                    <p className="mt-3 text-sm text-n-text-sub">{t('subscription.addOns', {
                        userMonthly: formatCurrency(extraUser.price.monthly, extraUser.price.currency),
                        userAnnual: formatCurrency(extraUser.price.monthlyAnnual, extraUser.price.currency),
                        equipmentUnit: formatNumber(extraEquipment.unitSize),
                        equipmentMonthly: formatCurrency(extraEquipment.price.monthly, extraEquipment.price.currency),
                        equipmentAnnual: formatCurrency(extraEquipment.price.monthlyAnnual, extraEquipment.price.currency),
                    })}</p>
                    <p className="mt-1 text-xs text-n-muted">{t('subscription.priceNote')}</p>
                    {planRequest === 'sent' && (
                        <p role="status" className="mt-3 text-sm text-n-text-sub">
                            {t('subscription.requestPlanSent')}{' '}
                            <Link to="/support" className="font-medium text-n-accent hover:underline">{t('feedback.support.title')}</Link>
                        </p>
                    )}
                    {(planRequest === 'rateLimited' || planRequest === 'failed') && (
                        <p role="alert" className="mt-3 text-sm text-n-crit">{t(planRequest === 'rateLimited' ? 'subscription.requestPlanRateLimited' : 'subscription.requestPlanFailed')}</p>
                    )}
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
