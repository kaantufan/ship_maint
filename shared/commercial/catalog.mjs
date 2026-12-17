export const PAID_CHECKOUT_ENABLED = false;

// A tenant user or site limit at or above this means "no limit" (backend planDefinitions NO_LIMIT).
export const NO_USER_LIMIT_MIN_USERS = 999;

// Package list prices (owner decision 2026-12-07). USD excluding VAT; Turkish customers are invoiced
// in TRY at the central bank rate. The package is chosen by operation users (admins, managers,
// technicians); requesters and viewers are free; sites are unlimited on paid packages. Paid plans
// start with a short call and are invoiced; checkout stays disabled.
const packagePriceUsd = (monthly, monthlyAnnual) => Object.freeze({
  currency: 'USD',
  monthly,
  monthlyAnnual,
});

function freezeOffer(offer) {
  Object.freeze(offer.entitlements);
  Object.freeze(offer.publicClaims);
  return Object.freeze(offer);
}

const STARTER_ENTITLEMENTS = { operationalUsers: 8, sites: 'no_limit', equipment: 2000, protectedStorageMiB: 10240, aiAssistsPerMonth: 400 };
const PROFESSIONAL_ENTITLEMENTS = { operationalUsers: 25, sites: 'no_limit', equipment: 10000, protectedStorageMiB: 51200, aiAssistsPerMonth: 1500 };

export const COMMERCIAL_OFFERS = Object.freeze([
  freezeOffer({
    id: 'free',
    publicName: 'Free',
    internalPlanCode: 'free',
    billingMetric: 'package',
    durationDays: null,
    cardRequired: false,
    autoRenews: false,
    salesAssisted: false,
    pricingAvailability: 'free',
    price: null,
    entitlements: { operationalUsers: 3, sites: 1, equipment: 100, protectedStorageMiB: 250, aiAssistsPerMonth: 20 },
    publicClaims: [
      'Free plan with no card and no time limit; verify your email and start right away.',
      'Requesters and viewers are free; more operation users, sites or equipment move to a paid package, which starts with a short call and is invoiced.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
  // Pilot: started by a Neryth operator on an existing Free workspace, once per company (tax number).
  freezeOffer({
    id: 'evaluation',
    publicName: 'Pilot',
    internalPlanCode: 'evaluation',
    billingMetric: 'package',
    durationDays: 30,
    cardRequired: false,
    autoRenews: false,
    salesAssisted: true,
    pricingAvailability: 'free',
    price: null,
    entitlements: { ...PROFESSIONAL_ENTITLEMENTS },
    publicClaims: [
      '30 days with the Professional package limits, with no card and no automatic renewal.',
      'Neryth starts the pilot on your Free workspace after a short call; each company can use it once.',
      'When the pilot ends the workspace closes and your data is kept until you move to a paid plan or back to Free.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
  freezeOffer({
    id: 'starter',
    publicName: 'Starter',
    internalPlanCode: 'basic',
    billingMetric: 'package',
    durationDays: null,
    cardRequired: false,
    autoRenews: false,
    salesAssisted: true,
    pricingAvailability: 'list_price',
    price: packagePriceUsd(119, 99),
    entitlements: { ...STARTER_ENTITLEMENTS },
    publicClaims: [
      'All your sites in one package; requesters and viewers are free.',
      'Email support.',
      'Paid plans start with a short call and are invoiced; online card payment is not open yet.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
  // Legacy tier: kept so existing workspaces on the `team` plan keep their name; Starter limits. Not sold.
  freezeOffer({
    id: 'team',
    publicName: 'Team',
    internalPlanCode: 'team',
    billingMetric: 'package',
    durationDays: null,
    cardRequired: false,
    autoRenews: false,
    salesAssisted: true,
    pricingAvailability: 'not_offered',
    price: null,
    entitlements: { ...STARTER_ENTITLEMENTS },
    publicClaims: [
      'Earlier tier kept for existing workspaces; new customers choose Starter or Professional.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
  freezeOffer({
    id: 'pro',
    publicName: 'Professional',
    internalPlanCode: 'pro',
    billingMetric: 'package',
    durationDays: null,
    cardRequired: false,
    autoRenews: false,
    salesAssisted: true,
    pricingAvailability: 'list_price',
    price: packagePriceUsd(299, 249),
    entitlements: { ...PROFESSIONAL_ENTITLEMENTS },
    publicClaims: [
      'All your sites in one package; requesters and viewers are free.',
      'Data migration from Excel or CSV done by Neryth, priority support and API access.',
      'Paid plans start with a short call and are invoiced; online card payment is not open yet.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
  freezeOffer({
    id: 'enterprise',
    publicName: 'Enterprise',
    internalPlanCode: 'enterprise',
    billingMetric: 'package',
    durationDays: null,
    cardRequired: false,
    autoRenews: false,
    salesAssisted: true,
    pricingAvailability: 'contract_only',
    price: null,
    entitlements: { operationalUsers: 'contract', sites: 'no_limit', equipment: 'contract', protectedStorageMiB: 'contract', aiAssistsPerMonth: 'contract' },
    publicClaims: [
      'For more than 25 operation users, more than 10,000 equipment records or group companies.',
      'Enterprise scope, price, onboarding, support, and limits are set by agreement.',
    ],
    paidCheckoutEnabled: PAID_CHECKOUT_ENABLED,
    checkoutUrl: null,
  }),
]);

// Add-ons on Starter and Professional, priced per unit per month.
export const COMMERCIAL_ADD_ONS = Object.freeze([
  Object.freeze({ id: 'extra_user', unitSize: 1, price: packagePriceUsd(15, 12), availableOn: Object.freeze(['starter', 'pro']) }),
  Object.freeze({ id: 'extra_equipment', unitSize: 2000, price: packagePriceUsd(25, 20), availableOn: Object.freeze(['starter', 'pro']) }),
]);
