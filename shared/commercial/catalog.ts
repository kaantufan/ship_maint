export type CommercialOfferId = 'free' | 'evaluation' | 'starter' | 'team' | 'pro' | 'enterprise';
export type InternalPlanCode = 'free' | 'evaluation' | 'basic' | 'team' | 'pro' | 'enterprise';
export type CommercialLimit = number | 'contract';

export interface CommercialEntitlements {
  readonly operationalUsersPerActiveFacility: CommercialLimit;
  readonly activeFacilities: CommercialLimit;
  readonly protectedStorageMiB: CommercialLimit;
  /** Monthly AI assists per active user; mirrors backend PLAN_DEFINITIONS.maxAiAssistsPerUser. */
  readonly aiAssistsPerUserPerMonth: number;
}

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
  readonly pricingAvailability: 'announced_later';
  readonly price: null;
  readonly entitlements: CommercialEntitlements;
  readonly extraUsers: CommercialExtraUsers;
  readonly publicClaims: readonly string[];
  readonly paidCheckoutEnabled: false;
  readonly checkoutUrl: null;
}

import {
  COMMERCIAL_OFFERS as RUNTIME_COMMERCIAL_OFFERS,
  PAID_CHECKOUT_ENABLED as RUNTIME_PAID_CHECKOUT_ENABLED,
} from './catalog.mjs';

export const PAID_CHECKOUT_ENABLED: false = RUNTIME_PAID_CHECKOUT_ENABLED;
export const COMMERCIAL_OFFERS = RUNTIME_COMMERCIAL_OFFERS as readonly CommercialOffer[];
