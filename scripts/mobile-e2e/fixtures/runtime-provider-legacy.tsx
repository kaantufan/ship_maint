// Frozen pre-process-owner provider used only as a pinned Hermes parser fixture.
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { useMemo, type PropsWithChildren } from 'react';
import { openOpaquePrincipalVault } from '@/db/vault';
import { createProductionMobileRuntime, type ProductionMobileRuntime } from './composition';
import {
  createDevelopmentE2eFetch,
  recordDevelopmentE2eEvidenceDiagnostic,
  recordDevelopmentE2eSyncProgress,
  createDevelopmentE2eCameraFixture,
  createDevelopmentE2ePdfDocumentFixture,
  createDevelopmentE2eSecretStore,
  isDisposableMobileE2eEnabled,
} from '@/e2e/developmentE2e';

export function MobileRuntimeProvider({ children, runtime: injected }: PropsWithChildren<{
  runtime?: ProductionMobileRuntime;
}>) {
  const apiOrigin = process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN;
  const runtime = useMemo(() => {
    if (injected) return injected;
    const e2eSecretStore = createDevelopmentE2eSecretStore();
    const e2eFetch = apiOrigin && isDisposableMobileE2eEnabled()
      ? createDevelopmentE2eFetch({
        apiOrigin,
        ...(process.env.EXPO_PUBLIC_NERYTH_E2E_ATTACHMENT_ORIGIN
          ? { attachmentOrigin: process.env.EXPO_PUBLIC_NERYTH_E2E_ATTACHMENT_ORIGIN }
          : {}),
      })
      : undefined;
    return createProductionMobileRuntime({
      apiOrigin,
      openVault: (input) => openOpaquePrincipalVault({
        ...input,
      }),
      platform: Platform.OS === 'ios' ? 'IOS' : 'ANDROID',
      deviceName: Platform.OS === 'ios' ? 'Neryth iOS device' : 'Neryth Android device',
      osVersion: String(Platform.Version),
      ...(Constants.expoConfig?.version ? { appVersion: Constants.expoConfig.version } : {}),
      ...(e2eSecretStore ? {
        secretStore: e2eSecretStore,
        evidenceKeys: {
          get: (name) => e2eSecretStore.get(name, 'VAULT_KEY'),
          set: (name, value) => e2eSecretStore.set(name, value, 'VAULT_KEY'),
          remove: (name) => e2eSecretStore.remove(name),
        },
      } : {}),
      ...(e2eFetch ? { fetcher: e2eFetch } : {}),
      ...(isDisposableMobileE2eEnabled() ? {
        captureCameraFixture: createDevelopmentE2eCameraFixture,
        evidenceDiagnostic: recordDevelopmentE2eEvidenceDiagnostic,
        syncProgressDiagnostic: recordDevelopmentE2eSyncProgress,
        pickOwnedPdfDocument: createDevelopmentE2ePdfDocumentFixture,
      } : {}),
    });
  }, [apiOrigin, injected]);

  return runtime;
}
