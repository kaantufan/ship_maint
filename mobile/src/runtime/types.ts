import type {
  MobileAccountAccess,
  MobileBootstrapV2Response,
  MobileDeletionRequestStatusValue,
} from '@neryth/shared/mobile';
import type { BiometricVaultState } from '@/security/biometricVault';

export type ReturnTypeOfBootstrap = MobileBootstrapV2Response;

export type MobileWriteAuthority = 'UNKNOWN' | 'VERIFYING' | 'FULL' | 'FROZEN';

export type MobileWorkDraftOrigin = 'NONE' | 'CURRENT' | 'RESTORED';

export type MobileDeviceLeaseState =
  | 'NO_LEASE'
  | 'VERIFYING'
  | 'VALID'
  | 'EXPIRED'
  | 'AMBIGUOUS'
  | 'REVOKED';

export type MobileAuthoritySecurityEvent =
  | 'AUTHORIZATION_CHANGED'
  | 'DEVICE_REVOKED'
  | 'KILL_SWITCH_CHANGED';

export type MobileRuntimeAuthorityEvent =
  | MobileAuthoritySecurityEvent
  | 'SESSION_REVOKED'
  | 'TOKEN_EXPIRED';

export type FacilitySelectionState =
  | Readonly<{
    status: 'UNAVAILABLE' | 'REQUIRED';
    selectedFacilityId: null;
    pendingFacilityId: null;
    revision: number | null;
  }>
  | Readonly<{
    status: 'SELECTED';
    selectedFacilityId: string;
    pendingFacilityId: null;
    revision: number;
  }>
  | Readonly<{
    status: 'SWITCHING' | 'VERIFYING';
    selectedFacilityId: string | null;
    pendingFacilityId: string;
    revision: number | null;
  }>;

export type FacilitySwitchReceipt = Readonly<{
  outcome: 'SWITCHED' | 'UNCHANGED';
  previousFacilityId: string | null;
  facilityId: string;
  revision: number;
}>;

export type MobileLogoutPresentationStep =
  | 'PENDING_OPERATIONS'
  | 'EVIDENCE'
  | 'SESSION'
  | 'SIGNING'
  | 'LOCAL_CACHE'
  | 'VAULT'
  | 'SERVER';

export type MobileLogoutPresentation = Readonly<{
  state: 'IN_PROGRESS' | 'LOCAL_RECOVERY_REQUIRED' | 'SERVER_UNCONFIRMED';
  pendingSteps: readonly MobileLogoutPresentationStep[];
  pendingPreserved: boolean | null;
  serverStatus: 'CONFIRMED' | 'REJECTED' | 'TIMED_OUT' | null;
}>;

export const MOBILE_LOGOUT_BLOCKING_PHASES = [
  'SIGNING_OUT',
  'LOGOUT_RECOVERY_REQUIRED',
  'SERVER_REVOKE_UNCONFIRMED',
] as const;

export type MobilePrivacyStatusSession = {
  access: 'PRIVACY_STATUS_ONLY';
  receiptSource: 'EPHEMERAL' | 'DURABLE';
  expiresAt: string;
  requestState: 'LOADING' | 'READY' | 'RETRYABLE_ERROR' | 'STATUS_RECOVERY_REQUIRED';
  deletionRequestStatus: MobileDeletionRequestStatusValue | null;
  deletionRequestId?: string | null;
  requestedAt?: string | null;
  lastVerifiedAt?: string | null;
  stale?: boolean;
};

export type MobileRuntimeAccountAuthority = {
  accountAccess: MobileAccountAccess | null;
  accountAccessRevision: string | null;
  writeAuthority: MobileWriteAuthority;
  biometricState: BiometricVaultState;
};
