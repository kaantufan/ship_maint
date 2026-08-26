import type { MobileAccountAccess, MobileBootstrapV2Response } from '@neryth/shared/mobile';

export type ReturnTypeOfBootstrap = MobileBootstrapV2Response;

export type MobileWriteAuthority = 'UNKNOWN' | 'VERIFYING' | 'FULL' | 'FROZEN';

export type MobilePrivacyStatusSession = {
  access: 'PRIVACY_STATUS_ONLY';
  expiresAt: string;
};

export type MobileRuntimeAccountAuthority = {
  accountAccess: MobileAccountAccess | null;
  accountAccessRevision: string | null;
  writeAuthority: MobileWriteAuthority;
};
