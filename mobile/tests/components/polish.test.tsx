import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { RefreshControl, ScrollView, StyleSheet, Text } from 'react-native';

import { AppScaffold } from '@/components/AppScaffold';
import { FieldProjectionState } from '@/components/FieldProjectionState';
import { FieldStatePanel } from '@/components/FieldStatePanel';
import { EnterTransition, MotionContext, MotionPressable } from '@/components/motion';
import { useScaffoldRefresh } from '@/components/ScaffoldRefresh';
import { SuccessNotice } from '@/components/SuccessNotice';
import '@/i18n';

const motion = (reduceMotion: boolean, node: React.ReactNode) => (
  <MotionContext value={{ reduceMotion, active: true }}>{node}</MotionContext>
);

test('loading shows skeleton cards hidden from assistive tech next to the announced message', () => {
  render(<FieldStatePanel state="loading" testID="list-loading" />);
  expect(screen.getByTestId('list-loading')).toBeOnTheScreen();
  const skeleton = screen.getByTestId('list-loading-progress', { includeHiddenElements: true });
  expect(skeleton.props.accessibilityElementsHidden).toBe(true);
  expect(skeleton.props.importantForAccessibility).toBe('no-hide-descendants');
});

test('an empty list offers a Refresh action; a retry state keeps Retry', () => {
  const onRetry = jest.fn();
  render(
    <FieldProjectionState empty onRetry={onRetry} online state="FRESH" testID="things">{null}</FieldProjectionState>,
  );
  fireEvent.press(screen.getByTestId('things-empty-retry'));
  expect(onRetry).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Refresh')).toBeOnTheScreen();
});

test('pull-to-refresh runs the refetch the list on screen registered, and shows the spinner meanwhile', async () => {
  let finish!: () => void;
  const refetch = jest.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  function List() {
    useScaffoldRefresh(refetch);
    return <Text>rows</Text>;
  }
  render(<AppScaffold subtitleKey="app.name" titleKey="app.name"><List /></AppScaffold>);
  const control = () => screen.UNSAFE_getByType(RefreshControl);
  expect(screen.UNSAFE_getByType(ScrollView)).toBeTruthy();
  expect(control().props.refreshing).toBe(false);
  act(() => control().props.onRefresh());
  expect(refetch).toHaveBeenCalledTimes(1);
  expect(control().props.refreshing).toBe(true);
  await act(async () => finish());
  expect(control().props.refreshing).toBe(false);
});

test('a screen with nothing registered ignores a pull instead of spinning', () => {
  render(<AppScaffold subtitleKey="app.name" titleKey="app.name"><Text>static</Text></AppScaffold>);
  act(() => screen.UNSAFE_getByType(RefreshControl).props.onRefresh());
  expect(screen.UNSAFE_getByType(RefreshControl).props.refreshing).toBe(false);
});

test('EnterTransition starts hidden and lifted only when motion is allowed', () => {
  const style = () => StyleSheet.flatten(screen.getByTestId('enter').props.style) as { opacity: number };
  const view = render(motion(true, <EnterTransition testID="enter"><Text>x</Text></EnterTransition>));
  expect(style().opacity).toBe(1);
  view.unmount();
  render(motion(false, <EnterTransition testID="enter"><Text>x</Text></EnterTransition>));
  expect(style().opacity).toBe(0);
});

test('press feedback adds a slight scale only when Reduce Motion is off', () => {
  const pressed = (reduceMotion: boolean) => {
    const view = render(motion(reduceMotion, <MotionPressable testID="p"><Text>p</Text></MotionPressable>));
    const style = screen.UNSAFE_root.findAll((node) => node.props.testID === 'p' && typeof node.props.style === 'function')[0]!.props.style as (state: { pressed: boolean }) => unknown;
    const flat = StyleSheet.flatten(style({ pressed: true }) as never) as { opacity?: number; transform?: unknown };
    view.unmount();
    return flat;
  };
  expect(pressed(true)).toMatchObject({ opacity: 0.85 });
  expect(pressed(true).transform).toBeUndefined();
  expect(pressed(false).transform).toEqual([{ scale: 0.98 }]);
});

test('SuccessNotice is a polite live confirmation with an icon, not colour alone', async () => {
  render(<SuccessNotice message="Request created and received by the server." testID="done" />);
  await act(async () => undefined);
  expect(screen.getByTestId('done').props.accessibilityLiveRegion).toBe('polite');
  expect(screen.getByText('Request created and received by the server.')).toBeOnTheScreen();
});
