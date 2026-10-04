import type { CameraCapturedPicture } from 'expo-camera';
import type { OwnedPdfDocument } from '@/evidence/document';
import type { SecureSecretStore } from '@/security/secureStore';

export type DevelopmentE2ePushControl = Readonly<{ payload: unknown }>;

export function isDisposableMobileE2eEnabled(): boolean {
  return false;
}

export function isDisposableSimulatorUnlockEnabled(): boolean {
  return false;
}

export function isDevelopmentE2eTransportFaultActive(): boolean {
  return false;
}

export function setDevelopmentE2eTransportFault(): never {
  throw new Error('MOBILE_E2E_CONTROL_DISABLED');
}

export function parseDevelopmentE2eTransportControl(): null {
  return null;
}

export function parseDevelopmentE2ePushControl(): DevelopmentE2ePushControl | null {
  return null;
}

export async function probeDevelopmentE2eApi(): Promise<{
  isConnected: boolean;
  isInternetReachable: boolean;
}> {
  return { isConnected: false, isInternetReachable: false };
}

export function createDevelopmentE2eFetch(input: { fetcher?: typeof fetch }): typeof fetch {
  return input.fetcher ?? fetch;
}

export function createDevelopmentE2eSecretStore(): SecureSecretStore | null {
  return null;
}

export function createDevelopmentE2eCameraFixture(): CameraCapturedPicture | null {
  return null;
}

export async function createDevelopmentE2ePdfDocumentFixture(): Promise<OwnedPdfDocument | null> {
  return null;
}

export function recordDevelopmentE2eEvidenceDiagnostic(_value: unknown): void {}

export function recordDevelopmentE2eSyncProgress(_value: unknown): void {}

export function recordDevelopmentE2eSettingsDiagnostic(_value: unknown): void {}
