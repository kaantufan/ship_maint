import { act, render, screen } from '@testing-library/react-native';
import { Dimensions, StyleSheet, Text, View } from 'react-native';

import { AppText } from '@/components/AppText';
import { PinnedFrame, ScaffoldViewportContext } from '@/components/PinnedFrame';
import { SegmentedControl } from '@/components/SegmentedControl';
import '@/i18n';

const original = Dimensions.get('window');
const setFontScale = (fontScale: number) => act(() => Dimensions.set({ window: { ...original, fontScale } }));

beforeEach(() => setFontScale(1));
afterEach(() => {
  jest.restoreAllMocks();
  act(() => Dimensions.set({ window: original }));
});

test('a text-size change recreates the Text leaf (fresh native measurement) and nothing else does', () => {
  const view = render(<AppText>label</AppText>);
  const before = screen.getByText('label');
  view.rerender(<AppText>label</AppText>);
  expect(screen.getByText('label')).toBe(before);
  setFontScale(1.6);
  expect(screen.getByText('label')).not.toBe(before);
});

test('segments and their labels size by minHeight only, so larger text can grow them', () => {
  render(
    <SegmentedControl
      onChange={() => undefined}
      segments={[{ value: 'a', label: 'Aa' }, { value: 'b', label: 'Bb' }]}
      testID="seg"
      value="a"
    />,
  );
  for (const style of [screen.getByTestId('seg-a').props.style, screen.getByText('Aa').props.style]) {
    const flat = StyleSheet.flatten(style) as { height?: number; maxHeight?: number };
    expect(flat.height).toBeUndefined();
    expect(flat.maxHeight).toBeUndefined();
  }
  expect(StyleSheet.flatten(screen.getByTestId('seg-a').props.style).minHeight).toBeGreaterThanOrEqual(48);
});

test('the pinned frame drops its cached top on a text-size change and measures again', () => {
  let frameTop = 40;
  let hold = false;
  let pending: ((x: number, y: number) => void) | null = null;
  jest.spyOn(View.prototype as unknown as { measureLayout: jest.Mock }, 'measureLayout')
    .mockImplementation(((_node: unknown, onSuccess: (x: number, y: number) => void) => {
      if (hold) pending = onSuccess; else onSuccess(0, frameTop);
    }) as never);
  const scrollRef = { current: { getNativeScrollRef: () => ({}) } } as never;
  render(
    <ScaffoldViewportContext value={{ height: 700, scrollRef, safeBottom: false }}>
      <PinnedFrame footer={<Text>dock</Text>} testID="frame"><Text>body</Text></PinnedFrame>
    </ScaffoldViewportContext>,
  );
  const height = () => (screen.getByTestId('frame').props.style as { height?: number }).height;
  expect(height()).toBe(660);
  // The text above the frame grew, so the frame now starts lower; the measurement has not come back yet.
  frameTop = 90;
  hold = true;
  setFontScale(1.6);
  expect(height()).toBeUndefined();
  act(() => pending?.(0, frameTop));
  expect(height()).toBe(610);
});
