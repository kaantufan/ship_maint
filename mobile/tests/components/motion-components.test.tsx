import { act, fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import { AccessibilityInfo, Animated, AppState, StyleSheet, Text } from 'react-native';
import { useUIStore } from '@/store/uiStore';

import {
  BounceOnActive,
  ContainerTransition,
  EnterTransition,
  MotionContext,
  MotionPressable,
  MotionProvider,
  PulseRing,
  ScaleIn,
  SelectionPop,
  StateTransition,
  StepTransition,
  motionDuration,
  useMotion,
} from '@/components/motion';

test('uses the prescribed duration ladder and exposes the active motion hook', () => {
  expect(motionDuration('press')).toBe(120);
  expect(motionDuration('state')).toBe(180);
  expect(motionDuration('step')).toBe(220);
  expect(motionDuration('panel')).toBe(260);
  expect(motionDuration('container')).toBe(320);
  expect(motionDuration('state', { reduceMotion: true })).toBe(0);
  function Probe() {
    const motion = useMotion();
    return <Text testID="motion-probe">{`${motion.reduceMotion}:${motion.duration('panel')}`}</Text>;
  }
  const view = render(<MotionProvider initialReduceMotion><Probe /></MotionProvider>);
  expect(view.getByTestId('motion-probe').props.children).toBe('true:0');
});

test('MotionPressable keeps native press semantics, disables busy controls, and does not delay onPress', async () => {
  const onPress = jest.fn();
  const view = render(
    <MotionProvider initialReduceMotion>
      <MotionPressable busy onPress={onPress} accessibilityLabel="Save">
        <Text>Save</Text>
      </MotionPressable>
    </MotionProvider>,
  );
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  const button = view.getByRole('button');
  expect(button.props.accessibilityState).toEqual(expect.objectContaining({ busy: true, disabled: true }));
  fireEvent.press(button);
  expect(onPress).not.toHaveBeenCalled();
});

test('transitions retain the child lifecycle across repeated state updates', () => {
  const mounted = jest.fn();
  function Child() {
    React.useEffect(() => {
      mounted();
      return undefined;
    }, []);
    return <Text>stable</Text>;
  }
  const view = render(
    <MotionProvider initialReduceMotion>
      <StateTransition stateKey="one"><Child /></StateTransition>
      <ContainerTransition stateKey="one"><Child /></ContainerTransition>
    </MotionProvider>,
  );
  expect(mounted).toHaveBeenCalledTimes(2);
  view.rerender(
    <MotionProvider initialReduceMotion>
      <StateTransition stateKey="two"><Child /></StateTransition>
      <ContainerTransition stateKey="two"><Child /></ContainerTransition>
    </MotionProvider>,
  );
  expect(mounted).toHaveBeenCalledTimes(2);
});

test('state transition changes opacity before settling, while container identity snaps radius', async () => {
  const timing = jest.spyOn(Animated, 'timing');
  const view = render(
    <MotionContext.Provider value={{ reduceMotion: false, active: true }}>
      <StateTransition stateKey="one"><Text>stable</Text></StateTransition>
      <ContainerTransition identity="record-a" stateKey="one" radius={20} testID="surface">
        <Text>surface</Text>
      </ContainerTransition>
    </MotionContext.Provider>,
  );
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  view.rerender(
    <MotionContext.Provider value={{ reduceMotion: false, active: true }}>
      <StateTransition stateKey="two"><Text>stable</Text></StateTransition>
      <ContainerTransition identity="record-b" stateKey="two" radius={28} testID="surface">
        <Text>surface</Text>
      </ContainerTransition>
    </MotionContext.Provider>,
  );
  expect(timing).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ toValue: 1, duration: expect.any(Number) }));
  const surfaceStyle = StyleSheet.flatten(view.getByTestId('surface').props.style) as Record<string, unknown>;
  const radius = surfaceStyle.borderRadius as number | { __getValue: () => number };
  expect(typeof radius === 'number' ? radius : radius.__getValue()).toBe(28);
  timing.mockRestore();
});

test('state transition exposes a changed intermediate opacity before its final value', () => {
  const timing = jest.spyOn(Animated, 'timing').mockImplementation(
    () => ({ start: jest.fn(), stop: jest.fn(), reset: jest.fn() }),
  );
  const view = render(
    <MotionContext.Provider value={{ reduceMotion: false, active: true }}>
      <StateTransition stateKey="one" testID="state"><Text>stable</Text></StateTransition>
    </MotionContext.Provider>,
  );
  view.rerender(
    <MotionContext.Provider value={{ reduceMotion: false, active: true }}>
      <StateTransition stateKey="two" testID="state"><Text>stable</Text></StateTransition>
    </MotionContext.Provider>,
  );
  const opacity = StyleSheet.flatten(view.getByTestId('state').props.style).opacity as number | { __getValue: () => number };
  expect(typeof opacity === 'number' ? opacity : opacity.__getValue()).toBe(0.85);
  expect(timing).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ toValue: 1, duration: 180 }));
  timing.mockRestore();
});

test('background cancellation settles immediately and foreground does not replay the same state', () => {
  const timing = jest.spyOn(Animated, 'timing');
  const view = render(
    <MotionContext.Provider value={{ reduceMotion: false, active: true }}>
      <StateTransition stateKey="same"><Text>stable</Text></StateTransition>
    </MotionContext.Provider>,
  );
  view.rerender(
    <MotionContext.Provider value={{ reduceMotion: false, active: false }}>
      <StateTransition stateKey="same"><Text>stable</Text></StateTransition>
    </MotionContext.Provider>,
  );
  const callsBeforeForeground = timing.mock.calls.length;
  view.rerender(
    <MotionContext.Provider value={{ reduceMotion: false, active: true }}>
      <StateTransition stateKey="same"><Text>stable</Text></StateTransition>
    </MotionContext.Provider>,
  );
  expect(timing.mock.calls.length).toBe(callsBeforeForeground);
  timing.mockRestore();
});

test('legacy native busy and disabled states cannot be cleared by the wrapper', () => {
  const press = jest.fn();
  const view = render(<MotionPressable accessibilityState={{ busy: true }} onPress={press}><Text>Send</Text></MotionPressable>);
  expect(view.getByRole('button').props.accessibilityState).toMatchObject({ busy: true, disabled: true });
  fireEvent.press(view.getByRole('button'));
  expect(press).not.toHaveBeenCalled();
});

test('resolving motion preferences never replays unchanged content', () => {
  const timing = jest.spyOn(Animated, 'timing');
  const content = (reduceMotion: boolean) => <MotionContext.Provider value={{ reduceMotion, active: true }}>
    <StateTransition stateKey="same"><Text>Receipt</Text></StateTransition>
    <ContainerTransition identity="scope" stateKey="same" radius={24}><Text>Work</Text></ContainerTransition>
  </MotionContext.Provider>;
  const view = render(content(true));
  view.rerender(content(false));
  expect(timing).not.toHaveBeenCalled();
  timing.mockRestore();
});

test('provider observes a live reduction before a stale startup response and unsubscribes', async () => {
  const preference = useUIStore.getState().motionPreference;
  useUIStore.setState({ motionPreference: 'system' });
  const appState = Object.getOwnPropertyDescriptor(AppState, 'currentState')!;
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
  let resolveReduce!: (value: boolean) => void;
  const reduceQuery = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockReturnValue(new Promise((resolve) => { resolveReduce = resolve; }));
  const readerQuery = jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(false);
  let onReduce: ((value: boolean) => void) | undefined;
  const removed = jest.fn();
  const subscribe = jest.spyOn(AccessibilityInfo, 'addEventListener').mockImplementation((...args: unknown[]) => {
    if (args[0] === 'reduceMotionChanged') onReduce = args[1] as (value: boolean) => void;
    return { remove: removed } as unknown as ReturnType<typeof AccessibilityInfo.addEventListener>;
  });
  function Probe() {
    const motion = useMotion();
    return <Text testID="live-policy">{String(motion.duration('container'))}</Text>;
  }
  const view = render(<MotionProvider><Probe /></MotionProvider>);
  expect(view.getByTestId('live-policy')).toHaveTextContent('0');
  await act(async () => { onReduce?.(true); resolveReduce(false); });
  expect(view.getByTestId('live-policy')).toHaveTextContent('0');
  act(() => onReduce?.(false));
  expect(view.getByTestId('live-policy')).toHaveTextContent('320');
  act(() => useUIStore.setState({ motionPreference: 'reduce' }));
  expect(view.getByTestId('live-policy')).toHaveTextContent('0');
  view.unmount();
  expect(removed).toHaveBeenCalledTimes(2);
  subscribe.mockRestore();
  reduceQuery.mockRestore();
  readerQuery.mockRestore();
  Object.defineProperty(AppState, 'currentState', appState);
  useUIStore.setState({ motionPreference: preference });
});

describe('part B motion', () => {
  const motion = (reduceMotion: boolean, children: React.ReactNode) => (
    <MotionContext.Provider value={{ reduceMotion, active: true }}>{children}</MotionContext.Provider>
  );

  test('a selected surface springs from shrunk to rest only when it becomes active, never under Reduce Motion', () => {
    const spring = jest.spyOn(Animated, 'spring');
    const tile = (active: boolean, reduce = false) => motion(reduce, <SelectionPop active={active} testID="pop"><Text>Yes</Text></SelectionPop>);
    const view = render(tile(false));
    expect(spring).not.toHaveBeenCalled();
    view.rerender(tile(true));
    expect(spring).toHaveBeenCalledTimes(1);
    expect(spring.mock.calls[0]![1]).toMatchObject({ toValue: 1, useNativeDriver: true });
    view.rerender(tile(true));
    expect(spring).toHaveBeenCalledTimes(1);
    spring.mockClear();
    const reduced = render(tile(false, true));
    reduced.rerender(tile(true, true));
    expect(spring).not.toHaveBeenCalled();
    spring.mockRestore();
  });

  test('step content eases over the 220ms step duration on a change and is still on first render and under Reduce Motion', () => {
    const timing = jest.spyOn(Animated, 'timing');
    const step = (key: string, reduce = false) => motion(reduce, <StepTransition direction={-1} stepKey={key}><Text>Step</Text></StepTransition>);
    const view = render(step('0'));
    expect(timing).not.toHaveBeenCalled();
    view.rerender(step('1'));
    expect(timing).toHaveBeenCalledTimes(1);
    expect(timing.mock.calls[0]![1]).toMatchObject({ duration: 220, toValue: 1, useNativeDriver: true });
    timing.mockClear();
    const reduced = render(step('0', true));
    reduced.rerender(step('1', true));
    expect(timing).not.toHaveBeenCalled();
    timing.mockRestore();
  });

  test('check marks scale in with a spring, the success ring pulses once, and both are absent under Reduce Motion', () => {
    const spring = jest.spyOn(Animated, 'spring');
    const timing = jest.spyOn(Animated, 'timing');
    const mark = (reduce: boolean) => motion(reduce, <><ScaleIn><Text>check</Text></ScaleIn><PulseRing style={{ height: 24, width: 24 }} /></>);
    render(mark(false));
    expect(spring).toHaveBeenCalledTimes(1);
    expect(timing).toHaveBeenCalledTimes(1);
    expect(timing.mock.calls[0]![1]).toMatchObject({ duration: 640, useNativeDriver: true });
    spring.mockClear();
    timing.mockClear();
    render(mark(true));
    expect(spring).not.toHaveBeenCalled();
    expect(timing).not.toHaveBeenCalled();
    spring.mockRestore();
    timing.mockRestore();
  });

  test('a tab icon bounces once when it becomes active and stays still under Reduce Motion', () => {
    const sequence = jest.spyOn(Animated, 'sequence');
    const icon = (active: boolean, reduce = false) => motion(reduce, <BounceOnActive active={active}><Text>icon</Text></BounceOnActive>);
    const view = render(icon(false));
    view.rerender(icon(true));
    expect(sequence).toHaveBeenCalledTimes(1);
    sequence.mockClear();
    const reduced = render(icon(false, true));
    reduced.rerender(icon(true, true));
    expect(sequence).not.toHaveBeenCalled();
    sequence.mockRestore();
  });

  test('an entrance can be skipped so rows that mount after the list first appeared stay settled', () => {
    const timing = jest.spyOn(Animated, 'timing');
    render(motion(false, <EnterTransition delay={80} skip><Text>row</Text></EnterTransition>));
    expect(timing).not.toHaveBeenCalled();
    render(motion(false, <EnterTransition delay={80}><Text>row</Text></EnterTransition>));
    expect(timing.mock.calls[0]![1]).toMatchObject({ delay: 80, duration: 260 });
    timing.mockRestore();
  });
});
