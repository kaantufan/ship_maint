import { Redirect, Tabs, useRouter, useSegments } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { SecureUnlockGate } from '@/components/SecureUnlockGate';
import { FacilitySelectionGate } from '@/components/FacilitySelectionGate';
import { AppScaffold } from '@/components/AppScaffold';
import { DeviceRecoveryPanel } from '@/components/DeviceRecoveryPanel';
import { useAppTheme } from '@/design/theme';
import { getNativeTabRoutes } from '@/navigation/tabRoutes';
import { isDevelopmentPreviewEnabled, useMobileRuntime } from '@/runtime/context';
import { MOBILE_LOGOUT_BLOCKING_PHASES } from '@/runtime/types';

export default function TabLayout() {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const tabRoutes = getNativeTabRoutes();
  const { runtime, snapshot } = useMobileRuntime();
  const router = useRouter();
  const segments = useSegments();
  const deviceRoute = segments.at(-1) === 'devices';
  const facilitySelectionRequired = snapshot.phase === 'FACILITY_SELECTION_REQUIRED';
  const facilityUnavailable = snapshot.phase === 'STALE_AUTHORIZATION'
    && snapshot.facilitySelection.status === 'UNAVAILABLE'
    && snapshot.errorCode === 'MOBILE_NO_FACILITY_ACCESS';

  const isolatedAccess = snapshot.phase === 'ACCOUNT_ACTION_REQUIRED' || snapshot.phase === 'PRIVACY_STATUS_ONLY';
  const logoutBlocked = MOBILE_LOGOUT_BLOCKING_PHASES.some((phase) => phase === snapshot.phase);
  const signInRequired = logoutBlocked
    || ['STARTING', 'SIGNED_OUT', 'AUTHENTICATING', 'REAUTHENTICATION_REQUIRED'].includes(snapshot.phase);
  if (isolatedAccess || (!isDevelopmentPreviewEnabled(__DEV__) && signInRequired)) {
    return <Redirect href="/sign-in" />;
  }

  if (snapshot.phase === 'ACCESS_DISABLED') {
    return (
      <AppScaffold titleKey="screens.devicesTitle" subtitleKey="screens.devicesSubtitle">
        <DeviceRecoveryPanel />
      </AppScaffold>
    );
  }

  const blocked = (snapshot.phase === 'STALE_AUTHORIZATION' && !facilityUnavailable)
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
      {deviceRoute ? (
        <AppScaffold titleKey="screens.devicesTitle" subtitleKey="screens.devicesSubtitle">
          <DeviceRecoveryPanel onBack={() => router.back()} />
        </AppScaffold>
      ) : facilityUnavailable ? (
        <AppScaffold titleKey="screens.devicesTitle" subtitleKey="screens.devicesSubtitle">
          <FacilityDeviceRecoveryEntry onPress={() => router.push('/(tabs)/devices')} />
        </AppScaffold>
      ) : (
        <View style={styles.tabBoundary}>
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
              <Tabs.Screen name="devices" options={{ href: null }} />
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
          {facilitySelectionRequired ? (
            <FacilityDeviceRecoveryEntry onPress={() => router.push('/(tabs)/devices')} />
          ) : null}
        </View>
      )}
    </SecureUnlockGate>
  );
}

function FacilityDeviceRecoveryEntry({ onPress }: Readonly<{ onPress(): void }>) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  return (
    <SafeAreaView edges={['bottom']} style={[styles.recoverySafeArea, { backgroundColor: palette.background }]}>
      <Pressable
        accessibilityRole="button"
        onPress={onPress}
        style={[styles.recoveryAction, {
          backgroundColor: palette.action,
          minHeight: tokens.size.minimumTouchTarget,
        }]}
        testID="facility-manage-devices"
      >
        <Text
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.recoveryLabel, { color: palette.onAction }]}
        >
          {t('field.more.manageDevices')}
        </Text>
      </Pressable>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  recoveryAction: {
    alignItems: 'center',
    borderRadius: 10,
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  recoveryLabel: {
    fontSize: 16,
    fontWeight: '800',
    textAlign: 'center',
    writingDirection: 'auto',
  },
  recoverySafeArea: { paddingHorizontal: 16, paddingTop: 8 },
  tabBoundary: { flex: 1 },
});
