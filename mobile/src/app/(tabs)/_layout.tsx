import { Redirect, Tabs, useRouter, useSegments } from 'expo-router';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type ColorValue,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { SecureUnlockGate } from '@/components/SecureUnlockGate';
import { FacilitySelectionGate } from '@/components/FacilitySelectionGate';
import { AppScaffold } from '@/components/AppScaffold';
import { DeviceRecoveryPanel } from '@/components/DeviceRecoveryPanel';
import type { ViewportMetrics } from '@/design/responsive';
import { useAppTheme } from '@/design/theme';
import designTokens from '@/design/tokens.json';
import { getNativeTabRoutes } from '@/navigation/tabRoutes';
import { isDevelopmentPreviewEnabled, useMobileRuntime } from '@/runtime/context';
import { MOBILE_LOGOUT_BLOCKING_PHASES } from '@/runtime/types';

const TAB_BAR_BASE_HEIGHT = designTokens.size.minimumTouchTarget
  + designTokens.space.lg
  + designTokens.space.xs;
const TAB_BAR_SCALE_ALLOWANCE = designTokens.type.body * 2;

export function resolveTabBarHeight(metrics: ViewportMetrics): number {
  if (!Number.isFinite(metrics.width)
    || !Number.isFinite(metrics.height)
    || !Number.isFinite(metrics.fontScale)
    || metrics.width <= 0
    || metrics.height <= 0
    || metrics.fontScale <= 0) {
    return TAB_BAR_BASE_HEIGHT;
  }
  const boundedScale = Math.min(metrics.fontScale, designTokens.type.maximumScale);
  const scaledHeight = Math.ceil(
    TAB_BAR_BASE_HEIGHT + Math.max(0, boundedScale - 1) * TAB_BAR_SCALE_ALLOWANCE,
  );
  return Math.min(scaledHeight, Math.max(TAB_BAR_BASE_HEIGHT, Math.floor(metrics.height / 4)));
}

export function LocalizedTabLabel({
  color,
  labelKey,
  testID,
}: Readonly<{ color: ColorValue; labelKey: string; testID: string }>) {
  const { t } = useTranslation();
  const { tokens } = useAppTheme();
  return (
    <Text
      maxFontSizeMultiplier={tokens.type.maximumScale}
      numberOfLines={2}
      style={[styles.tabLabel, { color }]}
      testID={testID}
    >
      {t(labelKey)}
    </Text>
  );
}

export function TabSelectionIndicator({
  selected,
  testID,
}: Readonly<{ selected: boolean; testID: string }>) {
  const { palette, tokens } = useAppTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={[styles.tabIndicator, {
        backgroundColor: selected ? palette.focus : 'transparent',
        borderColor: selected ? palette.focus : 'transparent',
        borderWidth: selected ? tokens.accessibility.focusIndicatorWidth : 0,
      }]}
      testID={testID}
    />
  );
}

export default function TabLayout() {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const { width, height, fontScale } = useWindowDimensions();
  const tabBarHeight = resolveTabBarHeight({ width, height, fontScale });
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
      {snapshot.phase === 'ACCESS_DISABLED' ? (
        <AppScaffold titleKey="screens.devicesTitle" subtitleKey="screens.devicesSubtitle">
          <DeviceRecoveryPanel />
        </AppScaffold>
      ) : deviceRoute ? (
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
                tabBarActiveTintColor: palette.focus,
                tabBarInactiveTintColor: palette.mutedText,
                tabBarItemStyle: {
                  borderRadius: tokens.radius.sm,
                  minHeight: tokens.size.minimumTouchTarget,
                },
                tabBarStyle: {
                  backgroundColor: palette.surface,
                  borderTopColor: palette.border,
                  height: tabBarHeight,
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
                    tabBarIcon: ({ focused }) => (
                      <TabSelectionIndicator
                        selected={focused}
                        testID={`tab-selection-${route.id}`}
                      />
                    ),
                    tabBarLabel: ({ color }) => (
                      <LocalizedTabLabel
                        color={color}
                        labelKey={route.labelKey}
                        testID={`tab-label-${route.id}`}
                      />
                    ),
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
  tabIndicator: { borderRadius: 999, height: 8, width: 24 },
  tabLabel: {
    flexShrink: 1,
    fontSize: 12,
    fontWeight: '700',
    includeFontPadding: false,
    lineHeight: 16,
    textAlign: 'center',
    width: '100%',
    writingDirection: 'auto',
  },
});
