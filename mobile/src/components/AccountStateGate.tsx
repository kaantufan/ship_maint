import { useRouter, useSegments } from 'expo-router';
import type { PropsWithChildren } from 'react';
import { useTranslation } from 'react-i18next';

import { useMobileRuntime } from '@/runtime/context';
import { AppScaffold } from './AppScaffold';
import { AccountAccessPanel } from './AccountAccessPanel';
import { DeviceRecoveryPanel } from './DeviceRecoveryPanel';
import { PrivacyStatusCard } from './PrivacyStatusCard';
import { SecureUnlockGate } from './SecureUnlockGate';

export function AccountStateGate({ children }: PropsWithChildren) {
  const { t } = useTranslation();
  const { runtime, snapshot } = useMobileRuntime();
  const router = useRouter();
  const segments = useSegments();

  if (snapshot.phase === 'ACCOUNT_ACTION_REQUIRED') {
    const readOnlyRecovery = snapshot.accountAccess?.mode === 'READ_ONLY';
    if (readOnlyRecovery && segments.at(-1) === 'devices') {
      return (
        <SecureUnlockGate
          initialState={snapshot.biometricState === 'INVALIDATED' ? 'BIOMETRIC_INVALIDATED' : 'LOCKED'}
          lock={(session) => runtime.lockVault(session)}
          onPasswordFallback={() => runtime.requestBiometricPasswordFallback()}
          unlock={() => runtime.unlock({
            promptMessage: t('workExecution.biometric.promptMessage'),
            promptDescription: t('workExecution.biometric.promptDescription'),
            promptSubtitle: t('workExecution.biometric.promptSubtitle'),
            cancelLabel: t('actions.cancel'),
          })}
        >
          <AppScaffold titleKey="screens.devicesTitle" subtitleKey="screens.devicesSubtitle">
            <DeviceRecoveryPanel onBack={() => router.back()} />
          </AppScaffold>
        </SecureUnlockGate>
      );
    }
    return (
      <AppScaffold titleKey="accountAccess.shell.title" subtitleKey="accountAccess.shell.description">
        <AccountAccessPanel
          access={snapshot.accountAccess}
          {...(readOnlyRecovery ? { onManageDevices: () => router.push('/(tabs)/more/devices') } : {})}
          onSignOut={() => runtime.logout()}
        />
      </AppScaffold>
    );
  }
  if (snapshot.phase === 'PRIVACY_STATUS_ONLY') {
    return (
      <AppScaffold titleKey="accountAccess.shell.title" subtitleKey="accountAccess.shell.description">
        <PrivacyStatusCard
          onExit={() => runtime.exitPrivacyStatus()}
          onRetry={() => runtime.refreshPrivacyStatus()}
          status={snapshot.privacyStatus}
        />
      </AppScaffold>
    );
  }
  return children;
}
