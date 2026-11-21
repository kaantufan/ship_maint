import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Animated, RefreshControl, ScrollView, StyleSheet, Text } from 'react-native';

import { AppScaffold } from '@/components/AppScaffold';
import { FieldProjectionState } from '@/components/FieldProjectionState';
import { FieldStatePanel } from '@/components/FieldStatePanel';
import { EnterTransition, MotionContext, MotionPressable, PRESS_OPACITY, PRESS_SCALE } from '@/components/motion';
import { useScaffoldRefresh } from '@/components/ScaffoldRefresh';
import { ConnectivityRecheckContext } from '@/runtime/connectivity';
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

test('a pull re-reads connectivity, and the spinner lasts for the probe as well as the list refetch', async () => {
  let finishProbe!: () => void;
  const recheck = jest.fn(() => new Promise<void>((resolve) => { finishProbe = resolve; }));
  function List() {
    useScaffoldRefresh(async () => undefined);
    return <Text>rows</Text>;
  }
  render(
    <ConnectivityRecheckContext.Provider value={recheck}>
      <AppScaffold subtitleKey="app.name" titleKey="app.name"><List /></AppScaffold>
    </ConnectivityRecheckContext.Provider>,
  );
  const control = () => screen.UNSAFE_getByType(RefreshControl);
  await act(async () => { control().props.onRefresh(); });
  expect(recheck).toHaveBeenCalledTimes(1);
  expect(control().props.refreshing).toBe(true);
  await act(async () => finishProbe());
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

test('press feedback dims the surface, and scales it with a spring release only when Reduce Motion is off', () => {
  const pressed = (reduceMotion: boolean) => {
    const view = render(motion(reduceMotion, <MotionPressable testID="p"><Text>p</Text></MotionPressable>));
    fireEvent(screen.getByTestId('p'), 'pressIn');
    const flat = StyleSheet.flatten(screen.getByTestId('p').props.style) as { opacity?: number; transform?: { scale: number }[] };
    view.unmount();
    return flat;
  };
  expect(pressed(true)).toMatchObject({ opacity: PRESS_OPACITY });
  expect(pressed(true).transform).toBeUndefined();
  expect(pressed(false)).toMatchObject({ opacity: PRESS_OPACITY });
  expect(PRESS_OPACITY).toBe(0.9);
  expect(PRESS_SCALE).toBe(0.96);
  expect(pressed(false).transform).toHaveLength(1);
});

test('press-in shrinks the surface, release springs it back, and a disabled one never dims', () => {
  const timing = jest.spyOn(Animated, 'timing');
  const spring = jest.spyOn(Animated, 'spring');
  try {
    render(motion(false, <MotionPressable testID="p"><Text>p</Text></MotionPressable>));
    fireEvent(screen.getByTestId('p'), 'pressIn');
    expect(timing).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ toValue: PRESS_SCALE, useNativeDriver: true }));
    fireEvent(screen.getByTestId('p'), 'pressOut');
    expect(spring).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ toValue: 1, useNativeDriver: true }));
    expect((StyleSheet.flatten(screen.getByTestId('p').props.style) as { opacity?: number }).opacity).toBeUndefined();
    screen.unmount();
    // Reduce Motion keeps the opacity cue but starts no animation.
    timing.mockClear();
    spring.mockClear();
    render(motion(true, <MotionPressable testID="r"><Text>r</Text></MotionPressable>));
    fireEvent(screen.getByTestId('r'), 'pressIn');
    fireEvent(screen.getByTestId('r'), 'pressOut');
    expect(timing).not.toHaveBeenCalled();
    expect(spring).not.toHaveBeenCalled();
    screen.unmount();
    render(motion(false, <MotionPressable disabled testID="d"><Text>d</Text></MotionPressable>));
    fireEvent(screen.getByTestId('d'), 'pressIn');
    expect((StyleSheet.flatten(screen.getByTestId('d').props.style) as { opacity?: number }).opacity).toBeUndefined();
  } finally {
    timing.mockRestore();
    spring.mockRestore();
  }
});

test('SuccessNotice is a polite live confirmation with an icon, not colour alone', async () => {
  render(<SuccessNotice message="Request created and received by the server." testID="done" />);
  await act(async () => undefined);
  expect(screen.getByTestId('done').props.accessibilityLiveRegion).toBe('polite');
  expect(screen.getByText('Request created and received by the server.')).toBeOnTheScreen();
});
