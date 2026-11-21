import fs from 'node:fs';
import path from 'node:path';

import { render } from '@testing-library/react-native';

import {
  LocalizedTabLabel,
  resolveTabBarLayout,
  resolveTabBarHeight,
  resolveTabBarPlacement,
  resolveTabRailWidth,
  TAB_BAR_GEOMETRY,
  TAB_BAR_LABEL_POSITION,
  TabSelectionIndicator,
} from '@/app/(tabs)/_layout';
import tokens from '@/design/tokens.json';
import i18n from '@/i18n';
import { getNativeTabRoutes } from '@/navigation/tabRoutes';

jest.mock('expo-router', () => {
  const MockTabs = () => null;
  function MockTabScreen() { return null; }
  MockTabs.Screen = MockTabScreen;
  return {
    Redirect: () => null,
    Tabs: MockTabs,
    useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
    useSegments: () => [],
  };
});

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
    .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrast(left: string, right: string): number {
  const values = [luminance(left), luminance(right)].sort((a, b) => b - a);
  return (values[0]! + 0.05) / (values[1]! + 0.05);
}

test('theme tokens provide a three-pixel, 3:1 focus and selected indicator in both modes', () => {
  expect(tokens.accessibility.focusIndicatorWidth).toBeGreaterThanOrEqual(3);
  expect(tokens.accessibility.minimumNonTextContrast).toBe(3);
  for (const mode of ['light', 'dark'] as const) {
    expect(contrast(tokens.color[mode].focus, tokens.color[mode].surface))
      .toBeGreaterThanOrEqual(tokens.accessibility.minimumNonTextContrast);
    expect(contrast(tokens.color[mode].focus, tokens.color[mode].background))
      .toBeGreaterThanOrEqual(tokens.accessibility.minimumNonTextContrast);
    // The selected tab indicator and icon use the tint.
    expect(contrast(tokens.color[mode].action, tokens.color[mode].surface))
      .toBeGreaterThanOrEqual(tokens.accessibility.minimumNonTextContrast);
  }
});

test('tab selection indicator outlines only the selected route', () => {
  const selected = render(<TabSelectionIndicator selected testID="selected-tab" />);
  expect(selected.getByTestId('selected-tab-indicator', { includeHiddenElements: true })).toHaveStyle({
    backgroundColor: tokens.color.light.action,
    borderColor: tokens.color.light.action,
    borderWidth: tokens.accessibility.focusIndicatorWidth,
  });

  const inactive = render(<TabSelectionIndicator selected={false} testID="inactive-tab" />);
  expect(inactive.getByTestId('inactive-tab-indicator', { includeHiddenElements: true })).toHaveStyle({
    backgroundColor: 'transparent',
    borderColor: 'transparent',
    borderWidth: 0,
  });
});

test.each([
  ['en', 'Notifications'],
  ['tr', 'Bildirimler'],
  ['ar', 'الإشعارات'],
] as const)('renders a localized two-line-capable %s tab label', async (locale, expected) => {
  await i18n.changeLanguage(locale);
  const view = render(
    <LocalizedTabLabel
      color={tokens.color.light.text}
      labelKey="navigation.notifications"
      testID={`tab-label-${locale}`}
    />,
  );
  const label = view.getByTestId(`tab-label-${locale}`);
  expect(label).toHaveTextContent(expected);
  expect(label).toHaveProp('numberOfLines', 2);
  expect(label).not.toHaveProp('numberOfLines', 1);
  // A single long word cannot wrap, so it shrinks to fit instead of ending in an ellipsis.
  expect(label).toHaveProp('adjustsFontSizeToFit', true);
  expect(label).toHaveProp('minimumFontScale', 0.75);
  expect(label).toHaveProp('maxFontSizeMultiplier', tokens.type.maximumScale);
  expect(label).toHaveStyle({ textAlign: 'center', writingDirection: 'auto', width: '100%' });
});

test.each([
  ['en', 'Notifications'],
  ['tr', 'Bildirimler'],
  ['ar', 'الإشعارات'],
] as const)('reserves exact two-line geometry for %s labels on phones and tablets', async (
  locale,
  expected,
) => {
  await i18n.changeLanguage(locale);
  const requiredContentHeight = TAB_BAR_GEOMETRY.barPaddingPerEdge * 2
    + TAB_BAR_GEOMETRY.itemPaddingPerEdge * 2
    + TAB_BAR_GEOMETRY.iconWrapperHeight
    + TAB_BAR_GEOMETRY.labelLineHeight
      * TAB_BAR_GEOMETRY.labelLines
      * tokens.type.maximumScale;

  expect(requiredContentHeight).toBe(118);
  expect(TAB_BAR_LABEL_POSITION).toBe('below-icon');
  // Phones keep the bottom bar; tablets use the left rail (see the placement matrix below).
  for (const metrics of [
    { width: 360, height: 800, fontScale: 2 },
    { width: 932, height: 430, fontScale: 2 },
  ]) {
    const layout = resolveTabBarLayout(metrics, 0);
    expect(resolveTabBarHeight(metrics, 0)).toBe(requiredContentHeight);
    expect(layout).toEqual({
      height: requiredContentHeight,
      minHeight: requiredContentHeight,
      paddingBottom: TAB_BAR_GEOMETRY.barPaddingPerEdge,
      paddingTop: TAB_BAR_GEOMETRY.barPaddingPerEdge,
    });
    expect(layout.height).toBeLessThan(metrics.height);
  }

  const view = render(
    <LocalizedTabLabel
      color={tokens.color.light.text}
      labelKey="navigation.notifications"
      testID={`exact-tab-label-${locale}`}
    />,
  );
  expect(view.getByTestId(`exact-tab-label-${locale}`)).toHaveTextContent(expected);
});

test.each([
  [{ width: 360, height: 800 }, 'bottom'],
  [{ width: 932, height: 430 }, 'bottom'],
  [{ width: 767, height: 1024 }, 'bottom'],
  [{ width: 768, height: 599 }, 'bottom'],
  [{ width: 768, height: 1024 }, 'left'],
  [{ width: 1024, height: 768 }, 'left'],
  [{ width: 1280, height: 800 }, 'left'],
] as const)('places the tab bar at %j on the %s', (viewport, expected) => {
  expect(resolveTabBarPlacement({ ...viewport, fontScale: 1 })).toBe(expected);
  expect(resolveTabBarPlacement({ ...viewport, fontScale: 2 })).toBe(expected);
});

test('scales the rail with text up to a cap so two-line labels keep their width', () => {
  const metrics = { width: 1024, height: 768 };
  expect(resolveTabRailWidth({ ...metrics, fontScale: 1 })).toBe(112);
  expect(resolveTabRailWidth({ ...metrics, fontScale: 1.25 })).toBe(140);
  expect(resolveTabRailWidth({ ...metrics, fontScale: 2 })).toBe(160);
  expect(resolveTabRailWidth({ ...metrics, fontScale: 3 })).toBe(160);
  expect(resolveTabRailWidth({ ...metrics, fontScale: Number.NaN })).toBe(112);
});

test('adds the bottom safe-area inset without stealing label content geometry', () => {
  const metrics = { width: 360, height: 800, fontScale: 2 };
  const noInset = resolveTabBarLayout(metrics, 0);
  const withInset = resolveTabBarLayout(metrics, 34);
  expect(withInset.height).toBe(noInset.height + 34);
  expect(withInset.minHeight).toBe(withInset.height);
  expect(withInset.paddingTop).toBe(TAB_BAR_GEOMETRY.barPaddingPerEdge);
  expect(withInset.paddingBottom).toBe(TAB_BAR_GEOMETRY.barPaddingPerEdge + 34);
  expect(resolveTabBarHeight({ ...metrics, fontScale: 5 }, 0)).toBe(noInset.height);
});

test('Arabic navigation keeps logical route order and contains no manual direction reversal', () => {
  expect(getNativeTabRoutes().map((route) => route.id)).toEqual([
    'my-work', 'work', 'assets', 'inbox', 'more',
  ]);
  const root = path.resolve(__dirname, '../..');
  const ownedSources = [
    '../app/(tabs)/_layout.tsx',
    'AppScaffold.tsx', 'OperationalContext.tsx', 'WorkExecutionRunner.tsx',
    'WorkBoard.tsx', 'AssetsBoard.tsx', 'MorePanel.tsx', 'SyncCenter.tsx',
  ].map((file) => fs.readFileSync(path.join(root, 'src/components', file), 'utf8')).join('\n');
  expect(ownedSources).not.toMatch(/row-reverse|direction\s*===\s*['"]rtl['"]/);
});

test('production boards pass online truth into field projection state resolution', () => {
  const root = path.resolve(__dirname, '../..');
  for (const file of ['WorkBoard.tsx', 'AssetsBoard.tsx', 'InboxBoard.tsx']) {
    const source = fs.readFileSync(path.join(root, 'src/components', file), 'utf8');
    const projectionCount = [...source.matchAll(/<FieldProjectionState\b/g)].length;
    const onlineCount = [...source.matchAll(/online=\{snapshot\.online\}/g)].length;
    expect(onlineCount).toBe(projectionCount);
  }
});
