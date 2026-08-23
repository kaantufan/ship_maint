export type CommercialOfferId = 'evaluation' | 'core' | 'complete' | 'fleet';
export type InternalPlanCode = 'evaluation' | 'basic' | 'pro' | 'enterprise';
export type CommercialLimit = number | 'contract';
export type AiCommercialLimit = number | 'fair_use' | 'contract';

export interface CommercialEntitlements {
  readonly operationalUsersPerActiveFacility: CommercialLimit;
  readonly activeFacilities: CommercialLimit;
  readonly protectedStorageMiB: CommercialLimit;
  readonly aiAssistsPerRollingMonth: AiCommercialLimit;
}

export interface CommercialPrice {
  readonly currency: 'EUR';
  readonly monthly: number;
  readonly annualMonthlyEquivalent: number;
  readonly annualCommitmentMonths: 12;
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
  readonly price: CommercialPrice | null;
  readonly entitlements: CommercialEntitlements;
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
