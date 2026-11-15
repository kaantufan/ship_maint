import Ionicons from '@expo/vector-icons/Ionicons';
import { StyleSheet, Text, View, type ColorValue } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '@/design/theme';
import { RESPONSIVE_LIMITS, type ViewportMetrics } from '@/design/responsive';
import designTokens from '@/design/tokens.json';
import { BounceOnActive } from './motion';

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

// Tablets get a left material rail (labels stay below icons); a landscape phone (e.g. 932x430) keeps the bottom bar.
export const TAB_RAIL = Object.freeze({
  // Wide enough that "Notifications" / "Bildirimler" fit the two-line label without a mid-word break.
  baseWidth: 112,
  maximumWidth: 160,
  minimumHeight: 600,
  // The material sidebar adds 12pt per side by default; the label needs that width more than the margin does.
  edgePadding: 6,
});

export function resolveTabBarPlacement(metrics: ViewportMetrics): 'bottom' | 'left' {
  return metrics.width >= RESPONSIVE_LIMITS.tabletBreakpoint && metrics.height >= TAB_RAIL.minimumHeight ? 'left' : 'bottom';
}

export function resolveTabRailWidth(metrics: ViewportMetrics): number {
  return Math.min(TAB_RAIL.maximumWidth, Math.ceil(TAB_RAIL.baseWidth * normalizedFontScale(metrics.fontScale)));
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
      // A one-word label cannot wrap, so a narrow tab (iPhone app in an iPad window) shrinks it instead of ellipsizing.
      adjustsFontSizeToFit
      maxFontSizeMultiplier={tokens.type.maximumScale}
      minimumFontScale={0.75}
      numberOfLines={2}
      style={[tabStyles.tabLabel, { color }]}
      testID={testID}
    >
      {t(labelKey)}
    </Text>
  );
}

export const TAB_ICONS = {
  'my-work': 'clipboard-outline',
  work: 'checkmark-done-outline',
  assets: 'construct-outline',
  inbox: 'notifications-outline',
  more: 'person-circle-outline',
} as const;

export function TabSelectionIndicator({
  selected,
  testID,
  routeId = 'my-work',
}: Readonly<{ selected: boolean; testID: string; routeId?: keyof typeof TAB_ICONS }>) {
  const { palette, tokens } = useAppTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={tabStyles.tabIconWrapper}
      testID={testID}
    >
      <BounceOnActive active={selected}>
        <Ionicons accessible={false} name={TAB_ICONS[routeId]} size={23} color={selected ? palette.action : palette.mutedText} />
      </BounceOnActive>
      <View style={[tabStyles.tabIndicator, {
        backgroundColor: selected ? palette.action : 'transparent',
        borderColor: selected ? palette.action : 'transparent',
        borderWidth: selected ? tokens.accessibility.focusIndicatorWidth : 0,
      }]} testID={`${testID}-indicator`} />
    </View>
  );
}

const tabStyles = StyleSheet.create({
  tabIconWrapper: { height: 28, alignItems: 'center', justifyContent: 'flex-start' },
  tabIndicator: { position: 'absolute', bottom: 0, borderRadius: 999, height: 3, width: 14 },
  tabLabel: {
    flexShrink: 1, fontSize: 11, fontWeight: '600', includeFontPadding: false,
    lineHeight: TAB_BAR_GEOMETRY.labelLineHeight, textAlign: 'center', width: '100%', writingDirection: 'auto',
  },
});
