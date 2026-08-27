import fs from 'node:fs';
import path from 'node:path';

import { render } from '@testing-library/react-native';

import {
  LocalizedTabLabel,
  resolveTabBarHeight,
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
  }
});

test('tab selection indicator outlines only the selected route', () => {
  const selected = render(<TabSelectionIndicator selected testID="selected-tab" />);
  expect(selected.getByTestId('selected-tab', { includeHiddenElements: true })).toHaveStyle({
    backgroundColor: tokens.color.light.focus,
    borderColor: tokens.color.light.focus,
    borderWidth: tokens.accessibility.focusIndicatorWidth,
  });

  const inactive = render(<TabSelectionIndicator selected={false} testID="inactive-tab" />);
  expect(inactive.getByTestId('inactive-tab', { includeHiddenElements: true })).toHaveStyle({
    backgroundColor: 'transparent',
    borderColor: 'transparent',
    borderWidth: 0,
  });
});

test.each([
  ['en', 'Inbox'],
  ['tr', 'Gelen Kutusu'],
  ['ar', 'الوارد'],
] as const)('renders a localized two-line-capable %s tab label', async (locale, expected) => {
  await i18n.changeLanguage(locale);
  const view = render(
    <LocalizedTabLabel
      color={tokens.color.light.text}
      labelKey="navigation.inbox"
      testID={`tab-label-${locale}`}
    />,
  );
  const label = view.getByTestId(`tab-label-${locale}`);
  expect(label).toHaveTextContent(expected);
  expect(label).toHaveProp('numberOfLines', 2);
  expect(label).not.toHaveProp('numberOfLines', 1);
  expect(label).toHaveProp('maxFontSizeMultiplier', tokens.type.maximumScale);
  expect(label).toHaveStyle({ textAlign: 'center', writingDirection: 'auto', width: '100%' });
});

test('grows the tab bar for a 360x800 viewport at 200 percent text', () => {
  const regular = resolveTabBarHeight({ width: 360, height: 800, fontScale: 1 });
  const scaled = resolveTabBarHeight({ width: 360, height: 800, fontScale: 2 });
  expect(regular).toBeGreaterThanOrEqual(tokens.size.minimumTouchTarget);
  expect(scaled).toBeGreaterThan(regular);
  expect(scaled).toBeLessThan(800);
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
