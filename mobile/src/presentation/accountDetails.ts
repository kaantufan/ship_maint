import type { MobileAccountAccess, MobilePrincipalSnapshot } from '@neryth/shared/mobile';

export type AccountProfileDetails = Readonly<{
  displayName: string;
  email: string;
  roleKey: string;
  facilityName: string | null;
  issuedAt: string;
  cached: boolean;
}>;

const ROLE_KEYS: Readonly<Record<MobilePrincipalSnapshot['role'], string>> = Object.freeze({
  SUPER_ADMIN: 'accountDetails.roles.superAdmin',
  ADMIN: 'accountDetails.roles.admin',
  MANAGER: 'accountDetails.roles.manager',
  TECHNICIAN: 'accountDetails.roles.technician',
  VIEWER: 'accountDetails.roles.viewer',
  REQUESTER: 'accountDetails.roles.requester',
});

export function resolveAccountProfile(
  principal: MobilePrincipalSnapshot | null,
  activeFacility: { name: string } | null,
  online: boolean,
): AccountProfileDetails | null {
  if (!principal) return null;
  return Object.freeze({
    displayName: principal.displayName,
    email: principal.email,
    roleKey: ROLE_KEYS[principal.role],
    facilityName: activeFacility?.name ?? null,
    issuedAt: principal.issuedAt,
    cached: !online,
  });
}

export type SubscriptionDetails = Readonly<{
  titleKey: string;
  descriptionKey: string;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  readOnlyEndsAt: string | null;
}>;

export function resolveSubscriptionDetails(access: MobileAccountAccess | null): SubscriptionDetails | null {
  if (!access || access.mode === 'BLOCKED') return null;
  if (access.state === 'TRIAL') {
    return Object.freeze({
      titleKey: 'accountDetails.subscription.trialTitle',
      descriptionKey: 'accountDetails.subscription.trialDescription',
      trialStartedAt: access.dates.trialStartedAt,
      trialEndsAt: access.dates.trialEndsAt,
      readOnlyEndsAt: null,
    });
  }
  if (access.state === 'READ_ONLY_GRACE') {
    return Object.freeze({
      titleKey: 'accountDetails.subscription.readOnlyTitle',
      descriptionKey: 'accountDetails.subscription.readOnlyDescription',
      trialStartedAt: null,
      trialEndsAt: null,
      readOnlyEndsAt: access.dates.readOnlyEndsAt,
    });
  }
  return Object.freeze({
    titleKey: 'accountDetails.subscription.activeTitle',
    descriptionKey: 'accountDetails.subscription.activeDescription',
    trialStartedAt: null,
    trialEndsAt: null,
    readOnlyEndsAt: null,
  });
}

export function formatAccountDate(value: string, locale: string): string | null {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
      .format(new Date(timestamp));
  } catch {
    return null;
  }
}
