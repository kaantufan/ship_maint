export type CommercialOfferId = 'free' | 'evaluation' | 'starter' | 'team' | 'pro' | 'enterprise';
export type InternalPlanCode = 'free' | 'evaluation' | 'basic' | 'team' | 'pro' | 'enterprise';
export type CommercialLimit = number | 'contract';

/** Package limits for the whole workspace (not per site). */
export interface CommercialEntitlements {
  /** Admins, managers and technicians; requesters and viewers are free and unlimited. */
  readonly operationalUsers: CommercialLimit;
  readonly sites: number | 'no_limit';
  /** Equipment (asset) records. */
  readonly equipment: CommercialLimit;
  readonly protectedStorageMiB: CommercialLimit;
  /** Fixed monthly AI-assist pool for the workspace; mirrors backend PLAN_DEFINITIONS.aiAssistsPerMonth. */
  readonly aiAssistsPerMonth: CommercialLimit;
}

/** Published package list price, USD excluding taxes. */
export interface CommercialPackagePrice {
  readonly currency: 'USD';
  /** Per month, billed monthly. */
  readonly monthly: number;
  /** Per month, when the year is paid in advance. */
  readonly monthlyAnnual: number;
}

export type CommercialPricingAvailability = 'free' | 'list_price' | 'contract_only' | 'not_offered';

export interface CommercialOffer {
  readonly id: CommercialOfferId;
  readonly publicName: string;
  readonly internalPlanCode: InternalPlanCode;
  readonly billingMetric: 'package';
  readonly durationDays: number | null;
  readonly cardRequired: boolean;
  readonly autoRenews: boolean;
  readonly salesAssisted: boolean;
  readonly pricingAvailability: CommercialPricingAvailability;
  readonly price: CommercialPackagePrice | null;
  readonly entitlements: CommercialEntitlements;
  readonly publicClaims: readonly string[];
  readonly paidCheckoutEnabled: false;
  readonly checkoutUrl: null;
}

export type CommercialAddOnId = 'extra_user' | 'extra_equipment';

export interface CommercialAddOn {
  readonly id: CommercialAddOnId;
  /** Users or equipment records one unit adds. */
  readonly unitSize: number;
  readonly price: CommercialPackagePrice;
  readonly availableOn: readonly CommercialOfferId[];
}

import {
  COMMERCIAL_ADD_ONS as RUNTIME_COMMERCIAL_ADD_ONS,
  COMMERCIAL_OFFERS as RUNTIME_COMMERCIAL_OFFERS,
  NO_USER_LIMIT_MIN_USERS as RUNTIME_NO_USER_LIMIT_MIN_USERS,
  PAID_CHECKOUT_ENABLED as RUNTIME_PAID_CHECKOUT_ENABLED,
} from './catalog.mjs';

export const PAID_CHECKOUT_ENABLED: false = RUNTIME_PAID_CHECKOUT_ENABLED;
/** A tenant user or site limit at or above this means "no limit". */
export const NO_USER_LIMIT_MIN_USERS: number = RUNTIME_NO_USER_LIMIT_MIN_USERS;
export const COMMERCIAL_OFFERS = RUNTIME_COMMERCIAL_OFFERS as readonly CommercialOffer[];
export const COMMERCIAL_ADD_ONS = RUNTIME_COMMERCIAL_ADD_ONS as readonly CommercialAddOn[];
