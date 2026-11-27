export const PAID_CHECKOUT_ENABLED = false;

// Published list prices (owner decision 2026-11-27). Annual is a 12-month commitment billed as ten months; amounts exclude taxes.
// Checkout stays disabled: paid plans start with a sales conversation.
const priceUsd = (monthly, annual) => Object.freeze({ currency: 'USD', monthly, annual });
const EXTRA_USER_PRICE = priceUsd(15, 150);

function freezeOffer(offer) {
  Object.freeze(offer.entitlements);
  Object.freeze(offer.extraUsers);
  Object.freeze(offer.publicClaims);
  return Object.freeze(offer);
}

export const COMMERCIAL_OFFERS = Object.freeze([
  freezeOffer({
    id: 'free',
    publicName: 'Free',
    internalPlanCode: 'free',
    billingMetric: 'active_facility',
    durationDays: null,
    cardRequired: false,
    autoRenews: false,
    salesAssisted: false,
    pricingAvailability: 'free',
    price: null,
    entitlements: { operationalUsersPerActiveFacility: 3, activeFacilities: 1, protectedStorageMiB: 250, aiAssistsPerUserPerMonth: 10 },
    extraUsers: { maximum: 0, publicPrice: null },
    publicClaims: [
      'Free plan with no card and no time limit; verify your email and start right away.',
      'Larger teams and more facilities move to a paid plan; paid checkout is not active yet.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
  freezeOffer({
    id: 'evaluation',
    publicName: 'Free Evaluation',
    internalPlanCode: 'evaluation',
    billingMetric: 'active_facility',
    durationDays: 30,
    cardRequired: false,
    autoRenews: false,
    salesAssisted: false,
    pricingAvailability: 'free',
    price: null,
    entitlements: { operationalUsersPerActiveFacility: 2, activeFacilities: 1, protectedStorageMiB: 250, aiAssistsPerUserPerMonth: 10 },
    extraUsers: { maximum: 0, publicPrice: null },
    publicClaims: [
      '30-day evaluation with no card and no automatic renewal.',
      'An email-verified request awaits administrator approval before activation.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
  freezeOffer({
    id: 'starter',
    publicName: 'Starter',
    internalPlanCode: 'basic',
    billingMetric: 'active_facility',
    durationDays: null,
    cardRequired: true,
    autoRenews: false,
    salesAssisted: true,
    pricingAvailability: 'list_price',
    price: priceUsd(45, 450),
    entitlements: { operationalUsersPerActiveFacility: 4, activeFacilities: 1, protectedStorageMiB: 250, aiAssistsPerUserPerMonth: 50 },
    extraUsers: { maximum: 2, publicPrice: EXTRA_USER_PRICE },
    publicClaims: [
      'All paid tiers include the same product modules and differ by limits, onboarding, and contracted support.',
      'Paid plans start with a short sales conversation; online checkout is not open yet.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
  freezeOffer({
    id: 'team',
    publicName: 'Team',
    internalPlanCode: 'team',
    billingMetric: 'active_facility',
    durationDays: null,
    cardRequired: true,
    autoRenews: false,
    salesAssisted: true,
    pricingAvailability: 'list_price',
    price: priceUsd(100, 1000),
    entitlements: { operationalUsersPerActiveFacility: 6, activeFacilities: 2, protectedStorageMiB: 1024, aiAssistsPerUserPerMonth: 80 },
    extraUsers: { maximum: 4, publicPrice: EXTRA_USER_PRICE },
    publicClaims: [
      'All paid tiers include the same product modules and differ by limits, onboarding, and contracted support.',
      'Paid plans start with a short sales conversation; online checkout is not open yet.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
  freezeOffer({
    id: 'pro',
    publicName: 'Pro',
    internalPlanCode: 'pro',
    billingMetric: 'active_facility',
    durationDays: null,
    cardRequired: true,
    autoRenews: false,
    salesAssisted: true,
    pricingAvailability: 'list_price',
    price: priceUsd(180, 1800),
    entitlements: { operationalUsersPerActiveFacility: 11, activeFacilities: 3, protectedStorageMiB: 5120, aiAssistsPerUserPerMonth: 130 },
    extraUsers: { maximum: 4, publicPrice: EXTRA_USER_PRICE },
    publicClaims: [
      'All paid tiers include the same product modules and differ by limits, onboarding, and contracted support.',
      'Paid plans start with a short sales conversation; online checkout is not open yet.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
  freezeOffer({
    id: 'enterprise',
    publicName: 'Enterprise',
    internalPlanCode: 'enterprise',
    billingMetric: 'active_facility',
    durationDays: null,
    cardRequired: true,
    autoRenews: false,
    salesAssisted: true,
    pricingAvailability: 'contract_only',
    price: null,
    entitlements: { operationalUsersPerActiveFacility: 'contract', activeFacilities: 'contract', protectedStorageMiB: 'contract', aiAssistsPerUserPerMonth: 200 },
    extraUsers: { maximum: 'contract', publicPrice: null },
    publicClaims: [
      'Enterprise scope, onboarding, support, and limits are set by contract.',
      'Paid plans start with a short sales conversation; online checkout is not open yet.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
]);
