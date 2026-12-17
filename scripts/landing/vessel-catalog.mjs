// Frozen copy of the per-vessel catalog (shared/commercial/catalog.mjs before 2026-12-07) so the old
// landing build in landing_page/ stays byte-identical. The product moved to package pricing; whoever
// owns the marketing site switches these imports to shared/commercial/catalog.mjs when the site does.

export const PAID_CHECKOUT_ENABLED = false;

// A tenant user limit at or above this is the 'no_limit' tier (backend PLAN_DEFINITIONS uses 999).
export const NO_USER_LIMIT_MIN_USERS = 999;

// Published per-vessel list prices (owner decision 2026-12-01). Amounts exclude taxes. Paid plans
// start with a short call and are invoiced; checkout stays disabled.
const pricePerVesselUsd = (perVesselMonthly, perVesselMonthlyAnnual) => Object.freeze({
  currency: 'USD',
  perVesselMonthly,
  perVesselMonthlyAnnual,
});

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
    minActiveFacilities: 1,
    entitlements: { operationalUsersPerActiveFacility: 3, activeFacilities: 1, protectedStorageMiB: 250, aiAssistsPerUserPerMonth: 10 },
    extraUsers: { maximum: 0, publicPrice: null },
    publicClaims: [
      'Free plan with no card and no time limit; verify your email and start right away.',
      'More vessels or users move to a paid plan, which starts with a short call and is invoiced.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
  // Fleet Pilot: started by a Neryth operator on an existing Free workspace, once per workspace.
  freezeOffer({
    id: 'evaluation',
    publicName: 'Fleet Pilot',
    internalPlanCode: 'evaluation',
    billingMetric: 'active_facility',
    durationDays: 30,
    cardRequired: false,
    autoRenews: false,
    salesAssisted: true,
    pricingAvailability: 'free',
    price: null,
    minActiveFacilities: 1,
    entitlements: { operationalUsersPerActiveFacility: 5, activeFacilities: 15, protectedStorageMiB: 250, aiAssistsPerUserPerMonth: 50 },
    extraUsers: { maximum: 0, publicPrice: null },
    publicClaims: [
      '30 days across your whole fleet: up to 15 vessels and 5 users per vessel, with no card and no automatic renewal.',
      'Neryth starts the pilot on your Free workspace after a short call; each workspace can use it once.',
      'When the pilot ends the workspace closes and your data is kept until you move to a paid plan or back to Free.',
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
    cardRequired: false,
    autoRenews: false,
    salesAssisted: true,
    pricingAvailability: 'list_price',
    price: pricePerVesselUsd(99, 79),
    minActiveFacilities: 1,
    entitlements: { operationalUsersPerActiveFacility: 5, activeFacilities: 3, protectedStorageMiB: 250, aiAssistsPerUserPerMonth: 50 },
    extraUsers: { maximum: 0, publicPrice: null },
    publicClaims: [
      'All paid tiers include the same product modules; they differ by users per vessel, data migration and support.',
      'Paid plans start with a short call and are invoiced; online card payment is not open yet.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
  // Legacy tier: kept so existing workspaces on the `team` plan keep their name and limits. Not sold.
  freezeOffer({
    id: 'team',
    publicName: 'Team',
    internalPlanCode: 'team',
    billingMetric: 'active_facility',
    durationDays: null,
    cardRequired: false,
    autoRenews: false,
    salesAssisted: true,
    pricingAvailability: 'not_offered',
    price: null,
    minActiveFacilities: 2,
    entitlements: { operationalUsersPerActiveFacility: 3, activeFacilities: 2, protectedStorageMiB: 1024, aiAssistsPerUserPerMonth: 80 },
    extraUsers: { maximum: 4, publicPrice: null },
    publicClaims: [
      'Earlier tier kept for existing workspaces; new customers choose Starter or Fleet Pro.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
  freezeOffer({
    id: 'pro',
    publicName: 'Fleet Pro',
    internalPlanCode: 'pro',
    billingMetric: 'active_facility',
    durationDays: null,
    cardRequired: false,
    autoRenews: false,
    salesAssisted: true,
    pricingAvailability: 'list_price',
    price: pricePerVesselUsd(129, 105),
    minActiveFacilities: 4,
    entitlements: { operationalUsersPerActiveFacility: 'no_limit', activeFacilities: 15, protectedStorageMiB: 5120, aiAssistsPerUserPerMonth: 130 },
    extraUsers: { maximum: 0, publicPrice: null },
    publicClaims: [
      'All paid tiers include the same product modules; they differ by users per vessel, data migration and support.',
      'No user limit, data migration from Excel or CSV done by Neryth, and priority support.',
      'Paid plans start with a short call and are invoiced; online card payment is not open yet.',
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
    cardRequired: false,
    autoRenews: false,
    salesAssisted: true,
    pricingAvailability: 'contract_only',
    price: null,
    minActiveFacilities: 16,
    entitlements: { operationalUsersPerActiveFacility: 'contract', activeFacilities: 'contract', protectedStorageMiB: 'contract', aiAssistsPerUserPerMonth: 200 },
    extraUsers: { maximum: 'contract', publicPrice: null },
    publicClaims: [
      'Enterprise scope, price, onboarding, support, and limits are set by agreement.',
      'Paid plans start with a short call and are invoiced; online card payment is not open yet.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
]);
