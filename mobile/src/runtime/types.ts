import type {
  MobileAccountAccess,
  MobileBootstrapV2Response,
  MobileDeletionRequestStatusValue,
} from '@neryth/shared/mobile';
import type { BiometricVaultState } from '@/security/biometricVault';

export type ReturnTypeOfBootstrap = MobileBootstrapV2Response;

export type MobileWriteAuthority = 'UNKNOWN' | 'VERIFYING' | 'FULL' | 'FROZEN';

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
  expiresAt: string;
  requestState: 'LOADING' | 'READY' | 'RETRYABLE_ERROR';
  deletionRequestStatus: MobileDeletionRequestStatusValue | null;
};

export type MobileRuntimeAccountAuthority = {
  accountAccess: MobileAccountAccess | null;
  accountAccessRevision: string | null;
  writeAuthority: MobileWriteAuthority;
  biometricState: BiometricVaultState;
};
