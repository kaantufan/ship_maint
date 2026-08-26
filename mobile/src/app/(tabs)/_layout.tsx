import { Redirect, Tabs } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { SecureUnlockGate } from '@/components/SecureUnlockGate';
import { FacilitySelectionGate } from '@/components/FacilitySelectionGate';
import { useAppTheme } from '@/design/theme';
import { getNativeTabRoutes } from '@/navigation/tabRoutes';
import { isDevelopmentPreviewEnabled, useMobileRuntime } from '@/runtime/context';
import { MOBILE_LOGOUT_BLOCKING_PHASES } from '@/runtime/types';

export default function TabLayout() {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const tabRoutes = getNativeTabRoutes();
  const { runtime, snapshot } = useMobileRuntime();

  const isolatedAccess = snapshot.phase === 'ACCOUNT_ACTION_REQUIRED' || snapshot.phase === 'PRIVACY_STATUS_ONLY';
  const logoutBlocked = MOBILE_LOGOUT_BLOCKING_PHASES.some((phase) => phase === snapshot.phase);
  const signInRequired = logoutBlocked
    || ['STARTING', 'SIGNED_OUT', 'AUTHENTICATING', 'REAUTHENTICATION_REQUIRED'].includes(snapshot.phase);
  if (isolatedAccess || (!isDevelopmentPreviewEnabled(__DEV__) && signInRequired)) {
    return <Redirect href="/sign-in" />;
  }

  const blocked = snapshot.phase === 'ACCESS_DISABLED' || snapshot.phase === 'STALE_AUTHORIZATION'
    || snapshot.phase === 'ERROR';
  return (
    <SecureUnlockGate
      initialState={blocked
        ? 'REVOKED'
        : snapshot.biometricState === 'INVALIDATED'
          ? 'BIOMETRIC_INVALIDATED'
          : 'LOCKED'}
      lock={(session) => runtime.lockVault(session)}
      onPasswordFallback={() => runtime.requestBiometricPasswordFallback()}
      unlock={() => runtime.unlock({
        promptMessage: t('workExecution.biometric.promptMessage'),
        promptDescription: t('workExecution.biometric.promptDescription'),
        promptSubtitle: t('workExecution.biometric.promptSubtitle'),
        cancelLabel: t('actions.cancel'),
      })}
    >
      <FacilitySelectionGate>
        <Tabs
          backBehavior="history"
          screenOptions={{
            headerShown: false,
            tabBarActiveTintColor: palette.text,
            tabBarInactiveTintColor: palette.mutedText,
            tabBarItemStyle: { minHeight: tokens.size.minimumTouchTarget },
            tabBarLabelStyle: { fontSize: 12, fontWeight: '700' },
            tabBarStyle: {
              backgroundColor: palette.surface,
              borderTopColor: palette.border,
              minHeight: 68,
              paddingBottom: 8,
              paddingTop: 8,
            },
          }}
        >
          {tabRoutes.map((route) => (
            <Tabs.Screen
              key={route.id}
              name={route.route}
              options={{
                tabBarAccessibilityLabel: t(route.accessibilityLabelKey),
                title: t(route.labelKey),
              }}
            />
          ))}
        </Tabs>
      </FacilitySelectionGate>
    </SecureUnlockGate>
  );
}
