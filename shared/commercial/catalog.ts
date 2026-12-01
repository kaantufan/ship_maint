export type CommercialOfferId = 'free' | 'evaluation' | 'starter' | 'team' | 'pro' | 'enterprise';
export type InternalPlanCode = 'free' | 'evaluation' | 'basic' | 'team' | 'pro' | 'enterprise';
export type CommercialLimit = number | 'contract';
/** Users per vessel: a number, set by agreement, or no limit (Fleet Pro). */
export type CommercialUserLimit = CommercialLimit | 'no_limit';

export interface CommercialEntitlements {
  readonly operationalUsersPerActiveFacility: CommercialUserLimit;
  /** Largest fleet the tier is sold for (vessels). */
  readonly activeFacilities: CommercialLimit;
  readonly protectedStorageMiB: CommercialLimit;
  /** Monthly AI assists per active user; mirrors backend PLAN_DEFINITIONS.maxAiAssistsPerUser. */
  readonly aiAssistsPerUserPerMonth: number;
}

/** Published per-vessel list price, excluding taxes. */
export interface CommercialVesselPrice {
  readonly currency: 'USD';
  /** Per vessel per month, billed monthly. */
  readonly perVesselMonthly: number;
  /** Per vessel per month, when the year is paid in advance. */
  readonly perVesselMonthlyAnnual: number;
}

export type CommercialPricingAvailability = 'free' | 'list_price' | 'contract_only' | 'not_offered';

export interface CommercialExtraUsers {
  readonly maximum: CommercialLimit;
  readonly publicPrice: null;
}

export interface CommercialOffer {
  readonly id: CommercialOfferId;
  readonly publicName: string;
  readonly internalPlanCode: InternalPlanCode;
  readonly billingMetric: 'active_facility';
  readonly durationDays: number | null;
  readonly cardRequired: boolean;
  readonly autoRenews: boolean;
  readonly salesAssisted: boolean;
  readonly pricingAvailability: CommercialPricingAvailability;
  readonly price: CommercialVesselPrice | null;
  /** Smallest fleet the tier is sold for (vessels); also the default vessel limit of a new tenant. */
  readonly minActiveFacilities: number;
  readonly entitlements: CommercialEntitlements;
  readonly extraUsers: CommercialExtraUsers;
  readonly publicClaims: readonly string[];
  readonly paidCheckoutEnabled: false;
  readonly checkoutUrl: null;
}

import {
  COMMERCIAL_OFFERS as RUNTIME_COMMERCIAL_OFFERS,
  NO_USER_LIMIT_MIN_USERS as RUNTIME_NO_USER_LIMIT_MIN_USERS,
  PAID_CHECKOUT_ENABLED as RUNTIME_PAID_CHECKOUT_ENABLED,
} from './catalog.mjs';

export const PAID_CHECKOUT_ENABLED: false = RUNTIME_PAID_CHECKOUT_ENABLED;
/** A tenant user limit at or above this means "no user limit" (catalog 'no_limit'). */
export const NO_USER_LIMIT_MIN_USERS: number = RUNTIME_NO_USER_LIMIT_MIN_USERS;
export const COMMERCIAL_OFFERS = RUNTIME_COMMERCIAL_OFFERS as readonly CommercialOffer[];
