import { Redirect, Tabs, useRouter, useSegments } from 'expo-router';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { LocalizedTabLabel, TabSelectionIndicator, resolveTabBarLayout, resolveTabBarPlacement, resolveTabRailWidth, TAB_BAR_GEOMETRY, TAB_BAR_LABEL_POSITION, TAB_ICONS, TAB_RAIL } from '@/components/NavigationTab';
import { SecureUnlockGate } from '@/components/SecureUnlockGate';
import { FacilitySelectionGate } from '@/components/FacilitySelectionGate';
import { AppScaffold } from '@/components/AppScaffold';
import { TabBadgeSync } from '@/components/TabBadgeSync';
import { DeviceRecoveryPanel } from '@/components/DeviceRecoveryPanel';
import { resolveResponsiveLayout } from '@/design/responsive';
import { useAppTheme } from '@/design/theme';
import { getNativeTabRoutes } from '@/navigation/tabRoutes';
import { isDevelopmentPreviewEnabled, useMobileRuntime } from '@/runtime/context';
import { canReadAssets, canReadInbox, canReviewWork } from '@/runtime/fieldOperations';
import { MOBILE_LOGOUT_BLOCKING_PHASES } from '@/runtime/types';
import { useNavigationStore } from '@/store/navigationStore';

export { LocalizedTabLabel, TabSelectionIndicator, resolveTabBarLayout, resolveTabBarHeight,
  resolveTabBarPlacement, resolveTabRailWidth, TAB_BAR_GEOMETRY, TAB_BAR_LABEL_POSITION } from '@/components/NavigationTab';

export default function TabLayout() {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const { width, height, fontScale } = useWindowDimensions();
  const { bottom: bottomInset } = useSafeAreaInsets();
  const tabBarLayout = resolveTabBarLayout({ width, height, fontScale }, bottomInset);
  const responsiveLayout = resolveResponsiveLayout({ width, height, fontScale }).layout;
  const railPlacement = resolveTabBarPlacement({ width, height, fontScale }) === 'left';
  // Width only (no height): a left rail spans the screen, a bottom bar is sized by its content.
  const tabBarStyle = railPlacement
    ? {
        backgroundColor: palette.chrome,
        borderColor: palette.separator,
        paddingEnd: TAB_RAIL.edgePadding,
        paddingStart: TAB_RAIL.edgePadding,
        width: resolveTabRailWidth({ width, height, fontScale }),
      }
    : {
        // Near-opaque chrome with a 0.5pt top hairline (no blur library: expo-blur is not installed).
        backgroundColor: palette.chrome,
        borderTopColor: palette.separator,
        borderTopWidth: StyleSheet.hairlineWidth,
        ...tabBarLayout,
      };
  const tabRoutes = getNativeTabRoutes();
  const { runtime, snapshot } = useMobileRuntime();
  const router = useRouter();
  const segments = useSegments();
  const taskMode = useNavigationStore((state) => state.taskMode);
  const badges = useNavigationStore((state) => state.badges);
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
  // Role-gated tabs. `href: null` hides a tab; an absent href (undefined) keeps it a plain tab button.
  // Any other href value would wrap the tab in a Link.
  const fieldContext = runtime.field.context();
  const scoped = Boolean(fieldContext.principal && fieldContext.facility);
  const hiddenTabs: Record<string, boolean> = {
    work: !canReviewWork(fieldContext),
    assets: scoped && !canReadAssets(fieldContext),
    inbox: scoped && !canReadInbox(fieldContext),
  };
  const tabBadgeOptions = (routeId: string, accessibilityLabelKey: string) => {
    const count = routeId === 'work' ? badges.approvals : routeId === 'inbox' ? badges.notifications : null;
    return count
      ? {
          tabBarAccessibilityLabel: `${t(accessibilityLabelKey)}, ${t('accessibility.badgeCount', { count })}`,
          tabBarBadge: count,
          tabBarBadgeStyle: { backgroundColor: palette.critical, color: palette.onAction },
        }
      : { tabBarAccessibilityLabel: t(accessibilityLabelKey) };
  };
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
      ) : deviceRoute && (facilitySelectionRequired || facilityUnavailable) ? (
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
            <TabBadgeSync />
            <Tabs
              initialRouteName="(home)"
              backBehavior="history"
              safeAreaInsets={{ bottom: 0 }}
              screenOptions={{
                headerShown: false,
                sceneStyle: { backgroundColor: palette.background },
                tabBarActiveTintColor: palette.action,
                tabBarIconStyle: { height: TAB_BAR_GEOMETRY.iconWrapperHeight },
                tabBarInactiveTintColor: palette.mutedText,
                tabBarItemStyle: {
                  borderRadius: tokens.radius.sm,
                  minHeight: tokens.size.minimumTouchTarget,
                },
                tabBarLabelPosition: TAB_BAR_LABEL_POSITION,
                // expo-router rejects uikit + left + below-icon, so the rail uses the material variant.
                ...(railPlacement ? { tabBarPosition: 'left' as const, tabBarVariant: 'material' as const } : {}),
                tabBarStyle,
              }}
            >
              <Tabs.Screen name="devices" options={{ href: null, tabBarStyle: { display: 'none' } }} />
              {tabRoutes.map((route) => (
                <Tabs.Screen
                  key={route.id}
                  name={route.route}
                  options={{
                    ...(hiddenTabs[route.id] ? { href: null } : {}),
                    // Per-route options apply only while that route is focused, so other tabs keep their bar.
                    ...(route.id === 'my-work' && taskMode ? { tabBarStyle: { display: 'none' as const } } : {}),
                    ...tabBadgeOptions(route.id, route.accessibilityLabelKey),
                    tabBarIcon: ({ focused }) => (
                      <TabSelectionIndicator
                        selected={focused}
                        routeId={route.id as keyof typeof TAB_ICONS}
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
    borderRadius: 14,
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  recoveryLabel: {
    fontSize: 17,
    fontWeight: '600',
    textAlign: 'center',
    writingDirection: 'auto',
  },
  recoverySafeArea: { paddingHorizontal: 16, paddingTop: 8 },
  tabBoundary: { flex: 1 },
});
