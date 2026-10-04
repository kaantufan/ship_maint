import {
  MobileAccountAccessSchema,
  type MobileAccountAccessState,
} from '@neryth/shared/mobile';

export type AccountAccessPresentationId =
  | 'accessAvailable'
  | 'trialAccess'
  | 'readOnlyAccess'
  | 'emailVerificationRequired'
  | 'approvalPending'
  | 'trialAccessEnded'
  | 'accountSuspended'
  | 'userAccessInactive'
  | 'accessUnavailable';

export type AccountAccessPresentation = {
  id: AccountAccessPresentationId;
  titleKey: string;
  descriptionKey: string;
  guidanceKey: string;
  restricted: boolean;
};

const presentation = (
  id: AccountAccessPresentationId,
  restricted: boolean,
  copyPrefix = `accountAccess.states.${id}`,
): AccountAccessPresentation => ({
  id,
  titleKey: `${copyPrefix}.title`,
  descriptionKey: `${copyPrefix}.description`,
  guidanceKey: restricted ? 'accountAccess.restrictedGuidance' : `${copyPrefix}.guidance`,
  restricted,
});

/**
 * Protocol values stop here. UI components consume only reviewed presentation IDs
 * and translation keys, never server enum strings.
 */
export const ACCOUNT_ACCESS_PRESENTATIONS: Readonly<Record<MobileAccountAccessState, AccountAccessPresentation>> = {
  ACTIVE: presentation('accessAvailable', false, 'accountAccess.readOnly'),
  TRIAL: presentation('trialAccess', false, 'accountAccess.readOnly'),
  READ_ONLY_GRACE: presentation('readOnlyAccess', false, 'accountAccess.readOnly'),
  EMAIL_UNVERIFIED: presentation('emailVerificationRequired', true),
  PENDING_ADMIN_APPROVAL: presentation('approvalPending', true),
  TRIAL_ENDED: presentation('trialAccessEnded', true),
  SUSPENDED: presentation('accountSuspended', true),
  USER_INACTIVE: presentation('userAccessInactive', true),
};

const FALLBACK_PRESENTATION = presentation('accessUnavailable', true);

export function resolveAccountAccessPresentation(value: unknown): AccountAccessPresentation {
  const result = MobileAccountAccessSchema.safeParse(value);
  if (!result.success) return FALLBACK_PRESENTATION;
  const resolved = ACCOUNT_ACCESS_PRESENTATIONS[result.data.state];
  return resolved.restricted === (result.data.mode === 'BLOCKED') ? resolved : FALLBACK_PRESENTATION;
}
