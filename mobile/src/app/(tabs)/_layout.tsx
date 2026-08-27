import { Redirect, Tabs, useRouter, useSegments } from 'expo-router';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type ColorValue,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { SecureUnlockGate } from '@/components/SecureUnlockGate';
import { FacilitySelectionGate } from '@/components/FacilitySelectionGate';
import { AppScaffold } from '@/components/AppScaffold';
import { DeviceRecoveryPanel } from '@/components/DeviceRecoveryPanel';
import { resolveResponsiveLayout, type ViewportMetrics } from '@/design/responsive';
import { useAppTheme } from '@/design/theme';
import designTokens from '@/design/tokens.json';
import { getNativeTabRoutes } from '@/navigation/tabRoutes';
import { isDevelopmentPreviewEnabled, useMobileRuntime } from '@/runtime/context';
import { MOBILE_LOGOUT_BLOCKING_PHASES } from '@/runtime/types';

export const TAB_BAR_LABEL_POSITION = 'below-icon' as const;
export const TAB_BAR_GEOMETRY = Object.freeze({
  barPaddingPerEdge: designTokens.space.sm,
  iconWrapperHeight: 28,
  itemPaddingPerEdge: 5,
  labelLineHeight: 16,
  labelLines: 2,
});

function normalizedFontScale(fontScale: number): number {
  if (!Number.isFinite(fontScale) || fontScale <= 0) {
    return 1;
  }
  return Math.min(fontScale, designTokens.type.maximumScale);
}

function normalizedBottomInset(bottomInset: number): number {
  return Number.isFinite(bottomInset) && bottomInset > 0 ? bottomInset : 0;
}

export function resolveTabBarHeight(metrics: ViewportMetrics, bottomInset = 0): number {
  const labelHeight = Math.ceil(
    TAB_BAR_GEOMETRY.labelLineHeight
      * TAB_BAR_GEOMETRY.labelLines
      * normalizedFontScale(metrics.fontScale),
  );
  return TAB_BAR_GEOMETRY.barPaddingPerEdge * 2
    + TAB_BAR_GEOMETRY.itemPaddingPerEdge * 2
    + TAB_BAR_GEOMETRY.iconWrapperHeight
    + labelHeight
    + normalizedBottomInset(bottomInset);
}

export function resolveTabBarLayout(metrics: ViewportMetrics, bottomInset = 0) {
  const safeAreaInset = normalizedBottomInset(bottomInset);
  const height = resolveTabBarHeight(metrics, safeAreaInset);
  return {
    height,
    minHeight: height,
    paddingBottom: TAB_BAR_GEOMETRY.barPaddingPerEdge + safeAreaInset,
    paddingTop: TAB_BAR_GEOMETRY.barPaddingPerEdge,
  } as const;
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
  const { bottom: bottomInset } = useSafeAreaInsets();
  const tabBarLayout = resolveTabBarLayout({ width, height, fontScale }, bottomInset);
  const responsiveLayout = resolveResponsiveLayout({ width, height, fontScale }).layout;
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
        <View style={styles.tabBoundary} testID={`tab-layout-${responsiveLayout}`}>
          <FacilitySelectionGate>
            <Tabs
              backBehavior="history"
              safeAreaInsets={{ bottom: 0 }}
              screenOptions={{
                headerShown: false,
                tabBarActiveTintColor: palette.focus,
                tabBarIconStyle: { height: TAB_BAR_GEOMETRY.iconWrapperHeight },
                tabBarInactiveTintColor: palette.mutedText,
                tabBarItemStyle: {
                  borderRadius: tokens.radius.sm,
                  minHeight: tokens.size.minimumTouchTarget,
                },
                tabBarLabelPosition: TAB_BAR_LABEL_POSITION,
                tabBarStyle: {
                  backgroundColor: palette.surface,
                  borderTopColor: palette.border,
                  ...tabBarLayout,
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
    lineHeight: TAB_BAR_GEOMETRY.labelLineHeight,
    textAlign: 'center',
    width: '100%',
    writingDirection: 'auto',
  },
});
