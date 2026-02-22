import { motion } from 'framer-motion';
import { CheckCircle2, X, ArrowLeft } from 'lucide-react';
import { Link } from 'react-router-dom';

const plans = [
    {
        name: 'Basic',
        price: '₺990',
        period: '/mo',
        description: 'Basic maintenance management for small fleets',
        highlight: false,
        features: [
            { name: 'Max. 5 facilities', included: true },
            { name: 'Max. 10 users', included: true },
            { name: 'Maintenance records & tracking', included: true },
            { name: 'Work order management', included: true },
            { name: 'Inventory management', included: true },
            { name: 'Supplier management', included: true },
            { name: 'Email notifications', included: true },
            { name: 'Certificate & survey tracking', included: false },
            { name: 'Fleet health view', included: false },
            { name: 'Advanced reporting', included: false },
            { name: 'API access', included: false },
            { name: 'Custom domain', included: false },
        ],
    },
    {
        name: 'Pro',
        price: '₺2.490',
        period: '/mo',
        description: 'Professional solution for mid-size fleets',
        highlight: true,
        badge: 'Popular',
        features: [
            { name: 'Max. 10 facilities', included: true },
            { name: 'Max. 30 users', included: true },
            { name: 'Maintenance records & tracking', included: true },
            { name: 'Work order management', included: true },
            { name: 'Inventory management', included: true },
            { name: 'Supplier management', included: true },
            { name: 'Email & push notifications', included: true },
            { name: 'Certificate & survey tracking', included: true },
            { name: 'Fleet health view', included: true },
            { name: 'Advanced reporting', included: true },
            { name: 'API access', included: false },
            { name: 'Custom domain', included: false },
        ],
    },
    {
        name: 'Enterprise',
        price: 'Quote',
        period: '',
        description: 'For large fleets and corporate groups',
        highlight: false,
        features: [
            { name: 'Unlimited facilities', included: true },
            { name: 'Unlimited users', included: true },
            { name: 'Maintenance records & tracking', included: true },
            { name: 'Work order management', included: true },
            { name: 'Inventory management', included: true },
            { name: 'Supplier management', included: true },
            { name: 'All notification channels', included: true },
            { name: 'Certificate & survey tracking', included: true },
            { name: 'Fleet health view', included: true },
            { name: 'Advanced reporting', included: true },
            { name: 'API access', included: true },
            { name: 'Custom domain', included: true },
        ],
    },
];

export default function Pricing() {
    return (
        <div className="space-y-8">
            {/* Header */}
            <div className="flex items-center gap-4">
                <Link to="/" className="p-2 hover:bg-n-panel-alt rounded-lg transition-colors duration-200">
                    <ArrowLeft size={20} className="text-n-muted" />
                </Link>
                <div>
                    <h1 className="text-2xl font-bold text-n-text">Plans and Pricing</h1>
                    <p className="text-n-muted text-sm mt-1">Choose the plan that fits your needs</p>
                </div>
            </div>

            {/* Plans Grid */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl">
                {plans.map((plan, i) => (
                    <motion.div
                        key={plan.name}
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: i * 0.1, duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                        className={`
                            relative rounded-lg border p-6 flex flex-col
                            ${plan.highlight
                                ? 'border-n-accent bg-n-panel shadow-elevated ring-2 ring-n-accent/20'
                                : 'border-n-border bg-n-panel'
                            }
                        `}
                    >
                        {plan.badge && (
                            <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                                <span className="bg-n-accent text-white text-xs font-semibold px-3 py-1 rounded-md">
                                    {plan.badge}
                                </span>
                            </div>
                        )}

                        <div className="mb-6">
                            <h3 className="text-lg font-bold text-n-text">{plan.name}</h3>
                            <p className="text-xs text-n-muted mt-1">{plan.description}</p>
                            <div className="mt-4 flex items-baseline gap-1">
                                <span className="text-3xl font-bold text-n-text">{plan.price}</span>
                                <span className="text-sm text-n-muted">{plan.period}</span>
                            </div>
                        </div>

                        <ul className="space-y-2.5 flex-1 mb-6">
                            {plan.features.map((feature) => (
                                <li key={feature.name} className="flex items-start gap-2">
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
                                        {feature.name}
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
                            {plan.price === 'Quote' ? 'Contact Us' : 'Choose Plan'}
                        </button>
                    </motion.div>
                ))}
            </div>

            {/* FAQ */}
            <div className="max-w-2xl">
                <h2 className="text-lg font-bold text-n-text mb-4">Frequently Asked Questions</h2>
                <div className="space-y-3">
                    {[
                        {
                            q: 'What happens at the end of the trial period?',
                            a: 'When your trial expires, your account is suspended but your data is not deleted. You can continue immediately by choosing a plan.',
                        },
                        {
                            q: 'Can I change my plan?',
                            a: 'Yes, you can upgrade or downgrade your plan at any time. The difference is calculated proportionally.',
                        },
                        {
                            q: 'What are the payment methods?',
                            a: 'You can pay by credit card, bank transfer, and wire transfer. A 20% discount is applied for annual payments.',
                        },
                    ].map((faq) => (
                        <div key={faq.q} className="bg-n-panel-alt rounded-lg p-4 border border-n-border">
                            <p className="text-sm font-medium text-n-text">{faq.q}</p>
                            <p className="text-xs text-n-muted mt-1.5">{faq.a}</p>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}
