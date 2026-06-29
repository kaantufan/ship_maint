import { motion } from 'framer-motion';
import { CheckCircle as CheckCircle2, X, ArrowLeft } from '@phosphor-icons/react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

export default function Pricing() {
    const { t } = useTranslation();

    const plans = [
        {
            nameKey: 'pricing.basic',
            price: '₺990',
            periodKey: 'pricing.perMonth',
            descKey: 'pricing.basicDesc',
            highlight: false,
            features: [
                { key: 'pricing.maxFacilities', included: true, params: { count: 5 } },
                { key: 'pricing.maxUsers', included: true, params: { count: 10 } },
                { key: 'pricing.maintenanceRecords', included: true },
                { key: 'pricing.workOrderManagement', included: true },
                { key: 'pricing.inventoryManagement', included: true },
                { key: 'pricing.supplierManagement', included: true },
                { key: 'pricing.emailNotifications', included: true },
                { key: 'pricing.certificateTracking', included: false },
                { key: 'pricing.fleetHealthView', included: false },
                { key: 'pricing.advancedReporting', included: false },
                { key: 'pricing.apiAccess', included: false },
                { key: 'pricing.customDomain', included: false },
            ],
        },
        {
            nameKey: 'pricing.pro',
            price: '₺2.490',
            periodKey: 'pricing.perMonth',
            descKey: 'pricing.proDesc',
            highlight: true,
            badgeKey: 'pricing.popular',
            features: [
                { key: 'pricing.maxFacilities', included: true, params: { count: 10 } },
                { key: 'pricing.maxUsers', included: true, params: { count: 30 } },
                { key: 'pricing.maintenanceRecords', included: true },
                { key: 'pricing.workOrderManagement', included: true },
                { key: 'pricing.inventoryManagement', included: true },
                { key: 'pricing.supplierManagement', included: true },
                { key: 'pricing.emailPushNotifications', included: true },
                { key: 'pricing.certificateTracking', included: true },
                { key: 'pricing.fleetHealthView', included: true },
                { key: 'pricing.advancedReporting', included: true },
                { key: 'pricing.apiAccess', included: false },
                { key: 'pricing.customDomain', included: false },
            ],
        },
        {
            nameKey: 'pricing.enterprise',
            price: 'Quote',
            periodKey: '',
            descKey: 'pricing.enterpriseDesc',
            highlight: false,
            features: [
                { key: 'pricing.unlimitedFacilities', included: true },
                { key: 'pricing.unlimitedUsers', included: true },
                { key: 'pricing.maintenanceRecords', included: true },
                { key: 'pricing.workOrderManagement', included: true },
                { key: 'pricing.inventoryManagement', included: true },
                { key: 'pricing.supplierManagement', included: true },
                { key: 'pricing.allNotificationChannels', included: true },
                { key: 'pricing.certificateTracking', included: true },
                { key: 'pricing.fleetHealthView', included: true },
                { key: 'pricing.advancedReporting', included: true },
                { key: 'pricing.apiAccess', included: true },
                { key: 'pricing.customDomain', included: true },
            ],
        },
    ];

    return (
        <div className="space-y-8">
            {/* Header */}
            <div className="flex items-center gap-4">
                <Link to="/" className="p-2 hover:bg-n-panel-alt rounded-lg transition-colors duration-200">
                    <ArrowLeft size={20} className="text-n-muted" />
                </Link>
                <div>
                    <h1 className="text-2xl font-bold text-n-text">{t('pricing.title')}</h1>
                    <p className="text-n-muted text-sm mt-1">{t('pricing.subtitle')}</p>
                </div>
            </div>

            {/* Plans Grid */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl">
                {plans.map((plan, i) => (
                    <motion.div
                        key={plan.nameKey}
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: i * 0.1, duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                        className={`
                            relative rounded-card border p-6 flex flex-col
                            ${plan.highlight
                                ? 'border-n-accent bg-n-panel shadow-elevated ring-2 ring-n-accent/20'
                                : 'border-n-border bg-n-panel'
                            }
                        `}
                    >
                        {plan.badgeKey && (
                            <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                                <span className="bg-n-accent text-white text-xs font-semibold px-3 py-1 rounded-md">
                                    {t(plan.badgeKey)}
                                </span>
                            </div>
                        )}

                        <div className="mb-6">
                            <h3 className="text-lg font-bold text-n-text">{t(plan.nameKey)}</h3>
                            <p className="text-xs text-n-muted mt-1">{t(plan.descKey)}</p>
                            <div className="mt-4 flex items-baseline gap-1">
                                <span className="text-3xl font-bold text-n-text">{plan.price}</span>
                                <span className="text-sm text-n-muted">{plan.periodKey && t(plan.periodKey)}</span>
                            </div>
                        </div>

                        <ul className="space-y-2.5 flex-1 mb-6">
                            {plan.features.map((feature) => (
                                <li key={feature.key} className="flex items-start gap-2">
                                    {feature.included ? (
                                        <CheckCircle2 size={16} className="text-n-ok mt-0.5 shrink-0" />
                                    ) : (
                                        <X size={16} className="text-n-muted/40 mt-0.5 shrink-0" />
                                    )}
                                    <span className={`text-sm ${
                                        feature.included
                                            ? 'text-n-text-sub'
                                            : 'text-n-muted'
                                    }`}>
                                        {t(feature.key, feature.params || {})}
                                    </span>
                                </li>
                            ))}
                        </ul>

                        <button
                            className={`
                                w-full py-2.5 rounded-lg text-sm font-medium transition-colors duration-200
                                ${plan.highlight
                                    ? 'btn-accent'
                                    : 'btn-outline'
                                }
                            `}
                        >
                            {plan.price === 'Quote' ? t('pricing.contactUs') : t('pricing.choosePlan')}
                        </button>
                    </motion.div>
                ))}
            </div>

            {/* FAQ */}
            <div className="max-w-2xl">
                <h2 className="text-lg font-bold text-n-text mb-4">{t('pricing.faq')}</h2>
                <div className="space-y-3">
                    {[
                        {
                            qKey: 'pricing.faqTrialEnd',
                            aKey: 'pricing.faqTrialEndAnswer',
                        },
                        {
                            qKey: 'pricing.faqChangePlan',
                            aKey: 'pricing.faqChangePlanAnswer',
                        },
                    ].map((faq) => (
                        <div key={faq.qKey} className="bg-n-panel-alt rounded-card p-4 border border-n-border">
                            <p className="text-sm font-medium text-n-text">{t(faq.qKey)}</p>
                            <p className="text-xs text-n-muted mt-1.5">{t(faq.aKey)}</p>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}
