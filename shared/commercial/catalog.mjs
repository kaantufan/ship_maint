export const PAID_CHECKOUT_ENABLED = false;

function freezeOffer(offer) {
  Object.freeze(offer.entitlements);
  if (offer.price) Object.freeze(offer.price);
  Object.freeze(offer.publicClaims);
  return Object.freeze(offer);
}

export const COMMERCIAL_OFFERS = Object.freeze([
  freezeOffer({
    id: 'evaluation',
    publicName: 'Free Evaluation',
    internalPlanCode: 'evaluation',
    billingMetric: 'active_vessel',
    durationDays: 30,
    cardRequired: false,
    autoRenews: false,
    salesAssisted: false,
    price: { currency: 'EUR', monthly: 0, annualMonthlyEquivalent: 0, annualCommitmentMonths: 12 },
    entitlements: { operationalUsersPerActiveVessel: 2, activeVessels: 1, protectedStorageMiB: 250, aiAssistsPerRollingMonth: 25 },
    publicClaims: [
      '30-day evaluation with no card and no automatic renewal.',
      'Email verification is required before the workspace becomes active.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
  freezeOffer({
    id: 'core',
    publicName: 'Core',
    internalPlanCode: 'basic',
    billingMetric: 'active_vessel',
    durationDays: null,
    cardRequired: true,
    autoRenews: false,
    salesAssisted: false,
    price: { currency: 'EUR', monthly: 179, annualMonthlyEquivalent: 149, annualCommitmentMonths: 12 },
    entitlements: { operationalUsersPerActiveVessel: 5, activeVessels: 2, protectedStorageMiB: 1024, aiAssistsPerRollingMonth: 'fair_use' },
    publicClaims: [
      'Public prices are willingness-to-pay hypotheses and exclude applicable taxes.',
      'Paid activation remains contact-only until the finance and payment gates are complete.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
  freezeOffer({
    id: 'complete',
    publicName: 'Complete',
    internalPlanCode: 'pro',
    billingMetric: 'active_vessel',
    durationDays: null,
    cardRequired: true,
    autoRenews: false,
    salesAssisted: false,
    price: { currency: 'EUR', monthly: 299, annualMonthlyEquivalent: 249, annualCommitmentMonths: 12 },
    entitlements: { operationalUsersPerActiveVessel: 15, activeVessels: 2, protectedStorageMiB: 10240, aiAssistsPerRollingMonth: 'fair_use' },
    publicClaims: [
      'The active-vessel metric is reconciled against the vessels enabled in the workspace.',
      'Paid activation remains contact-only until the finance and payment gates are complete.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
  freezeOffer({
    id: 'fleet',
    publicName: 'Fleet',
    internalPlanCode: 'enterprise',
    billingMetric: 'active_vessel',
    durationDays: null,
    cardRequired: true,
    autoRenews: false,
    salesAssisted: true,
    price: null,
    entitlements: { operationalUsersPerActiveVessel: 'contract', activeVessels: 'contract', protectedStorageMiB: 'contract', aiAssistsPerRollingMonth: 'contract' },
    publicClaims: [
      'Fleet scope, support, migration, and limits are recorded in the order form.',
      'A public quote is not shown because the delivery scope must be agreed first.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
]);
