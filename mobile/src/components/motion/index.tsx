import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AccessibilityInfo,
  Animated,
  AppState,
  Easing,
  I18nManager,
  Pressable,
  type PressableProps,
  type ViewProps,
} from 'react-native';

import { createMotionPolicyController, type MotionAccessibilityAdapter } from '@/design/motionPolicy';
import { useUIStore } from '@/store/uiStore';

export type MotionKind = 'press' | 'state' | 'step' | 'panel' | 'container';
export type MotionDurationContext = Readonly<{ reduceMotion?: boolean; active?: boolean }>;

const MOTION_DURATIONS: Readonly<Record<MotionKind, number>> = Object.freeze({
  press: 120,
  state: 180,
  step: 220,
  panel: 260,
  container: 320,
});

export function motionDuration(kind: MotionKind, context: MotionDurationContext = {}): number {
  if (context.reduceMotion === true || context.active === false) return 0;
  return MOTION_DURATIONS[kind];
}

type MotionContextValue = Readonly<{
  reduceMotion: boolean;
  active: boolean;
}>;
export const MotionContext = createContext<MotionContextValue>({ reduceMotion: true, active: true });

const accessibilityAdapter: MotionAccessibilityAdapter = {
  isReduceMotionEnabled: () => AccessibilityInfo.isReduceMotionEnabled(),
  isScreenReaderEnabled: () => AccessibilityInfo.isScreenReaderEnabled(),
  addReduceMotionListener: (listener) => AccessibilityInfo.addEventListener('reduceMotionChanged', listener),
  addScreenReaderListener: (listener) => AccessibilityInfo.addEventListener('screenReaderChanged', listener),
};

export function MotionProvider({
  children,
  initialReduceMotion,
}: React.PropsWithChildren<{ initialReduceMotion?: boolean }>) {
  const appPreference = useUIStore((state) => state.motionPreference);
  const initialPreference = useRef(appPreference);
  const controller = useMemo(() => createMotionPolicyController(accessibilityAdapter), []);
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  useEffect(() => {
    const initialState = AppState.currentState === 'active' ? 'active' : 'background';
    controller.start(initialPreference.current, initialState);
    const appStateSubscription = AppState.addEventListener('change', (state) => {
      controller.setAppState(state === 'active' ? 'active' : 'background');
    });
    return () => {
      appStateSubscription.remove();
      controller.stop();
    };
  }, [controller]);
  useEffect(() => controller.setAppPreference(appPreference), [appPreference, controller]);
  const reduceMotion = appPreference === 'reduce' || initialReduceMotion === true || snapshot.reduceMotion;
  return <MotionContext.Provider value={{ reduceMotion, active: snapshot.active }}>{children}</MotionContext.Provider>;
}

export function useMotion() {
  const { reduceMotion, active } = useContext(MotionContext);
  return {
    reduceMotion,
    active,
    duration: (kind: MotionKind) => motionDuration(kind, { reduceMotion, active }),
  };
}

// The shared press cue: the surface shrinks and dims while held, then springs back on release.
export const PRESS_SCALE = 0.96;
export const PRESS_OPACITY = 0.9;

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export type MotionPressableProps = PressableProps & Readonly<{ busy?: boolean }>;
export function MotionPressable({ busy = false, disabled = false, accessibilityState, style, onPressIn, onPressOut, ...props }: MotionPressableProps) {
  const { reduceMotion, active, duration } = useMotion();
  const [pressed, setPressed] = useState(false);
  const [scale] = useState(() => new Animated.Value(1));
  const effectiveBusy = busy || accessibilityState?.busy === true;
  const effectiveDisabled = disabled || effectiveBusy || accessibilityState?.disabled === true;
  // A press cut short by disabling (a busy submit) never reports its release, so drop it here.
  if (effectiveDisabled && pressed) setPressed(false);
  const animated = !reduceMotion && active;
  const showPressed = pressed && !effectiveDisabled;
  useEffect(() => {
    // Disabling mid-press (a busy submit) or a policy change must not leave the surface shrunk.
    if (animated && !effectiveDisabled) return;
    scale.stopAnimation();
    scale.setValue(1);
  }, [animated, effectiveDisabled, scale]);
  const base = typeof style === 'function' ? style({ pressed, hovered: false }) : style;
  return (
    <AnimatedPressable
      {...props}
      disabled={effectiveDisabled}
      accessibilityRole={props.accessibilityRole ?? 'button'}
      accessibilityState={{ ...accessibilityState, disabled: effectiveDisabled, busy: effectiveBusy }}
      onPressIn={(event) => {
        setPressed(true);
        if (animated) {
          Animated.timing(scale, { toValue: PRESS_SCALE, duration: duration('press'), easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
        }
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        setPressed(false);
        if (animated) Animated.spring(scale, { toValue: 1, speed: 40, bounciness: 9, useNativeDriver: true }).start();
        onPressOut?.(event);
      }}
      // Transform and opacity only, so a press never shifts layout; Reduce Motion keeps the opacity cue alone.
      style={[{ minHeight: 48, minWidth: 48 }, base, showPressed ? { opacity: PRESS_OPACITY } : null, animated ? { transform: [{ scale }] } : null]}
    />
  );
}

type TransitionProps = React.PropsWithChildren<ViewProps & Readonly<{ stateKey?: string; kind?: MotionKind }>>;
type ContainerTransitionProps = TransitionProps & Readonly<{ identity?: string; radius?: number }>;

export function StateTransition({ children, stateKey, kind = 'state', style, ...viewProps }: TransitionProps) {
  const { reduceMotion, active } = useMotion();
  const duration = motionDuration(kind, { reduceMotion, active });
  const [opacity] = useState(() => new Animated.Value(1));
  const firstRender = useRef(true);
  const wasInactive = useRef(false);
  const previousKey = useRef(stateKey);
  useEffect(() => {
    const changed = previousKey.current !== stateKey;
    previousKey.current = stateKey;
    if (!active) {
      wasInactive.current = true;
      firstRender.current = false;
      opacity.stopAnimation();
      opacity.setValue(1);
      return undefined;
    }
    if (reduceMotion || firstRender.current || wasInactive.current || !changed) {
      firstRender.current = false;
      wasInactive.current = false;
      opacity.stopAnimation();
      opacity.setValue(1);
      return undefined;
    }
    opacity.stopAnimation();
    opacity.setValue(0.85);
    Animated.timing(opacity, { toValue: 1, duration, easing: Easing.bezier(0.2, 0, 0, 1), useNativeDriver: true }).start();
    return () => opacity.stopAnimation();
  }, [active, duration, opacity, reduceMotion, stateKey]);
  return <Animated.View {...viewProps} style={[style, { opacity }]}>{children}</Animated.View>;
}

export function ContainerTransition({
  children,
  stateKey,
  identity,
  kind = 'container',
  radius = 16,
  style,
  ...viewProps
}: ContainerTransitionProps) {
  const { reduceMotion, active } = useMotion();
  const duration = motionDuration(kind, { reduceMotion, active });
  const [opacity] = useState(() => new Animated.Value(1));
  const [radiusValue] = useState(() => new Animated.Value(radius));
  const firstRender = useRef(true);
  const wasInactive = useRef(false);
  const previousIdentity = useRef(identity);
  const previousPresentation = useRef({ stateKey, radius });
  useEffect(() => {
    const authorityChanged = previousIdentity.current !== identity;
    const changed = previousPresentation.current.stateKey !== stateKey || previousPresentation.current.radius !== radius;
    previousPresentation.current = { stateKey, radius };
    previousIdentity.current = identity;
    opacity.stopAnimation();
    radiusValue.stopAnimation();
    if (!active) {
      wasInactive.current = true;
      firstRender.current = false;
      opacity.setValue(1);
      radiusValue.setValue(radius);
      return undefined;
    }
    if (reduceMotion || firstRender.current || wasInactive.current || authorityChanged || !changed) {
      firstRender.current = false;
      wasInactive.current = false;
      opacity.setValue(1);
      radiusValue.setValue(radius);
      return undefined;
    }
    opacity.setValue(0.85);
    Animated.timing(opacity, { toValue: 1, duration, easing: Easing.bezier(0.2, 0, 0, 1), useNativeDriver: true }).start();
    Animated.timing(radiusValue, { toValue: radius, duration, easing: Easing.bezier(0.2, 0, 0, 1), useNativeDriver: true }).start();
    return () => {
      opacity.stopAnimation();
      radiusValue.stopAnimation();
    };
  }, [active, duration, identity, opacity, radius, radiusValue, reduceMotion, stateKey]);
  return (
    <Animated.View
      {...viewProps}
      style={[style, { opacity, borderRadius: radiusValue }]}
    >
      {children}
    </Animated.View>
  );
}

// Fades and lifts a newly mounted item into place (transform and opacity only, so siblings never reflow).
// Reduce Motion and a backgrounded app render it still.
// `kind` picks the duration (default panel) and `delay` staggers the start; both are inert when motion is off.
// `skip` mounts it already settled (a row added after the list's first appearance does not animate).
export function EnterTransition({ children, style, kind = 'panel', delay = 0, skip = false, ...viewProps }: React.PropsWithChildren<ViewProps & Readonly<{ kind?: MotionKind; delay?: number; skip?: boolean }>>) {
  const { reduceMotion, active } = useMotion();
  const duration = skip ? 0 : motionDuration(kind, { reduceMotion, active });
  const [progress] = useState(() => new Animated.Value(duration === 0 ? 1 : 0));
  useEffect(() => {
    if (duration === 0) {
      progress.setValue(1);
      return undefined;
    }
    Animated.timing(progress, { toValue: 1, duration, delay, easing: Easing.bezier(0.2, 0, 0, 1), useNativeDriver: true }).start();
    return () => progress.stopAnimation();
  }, [delay, duration, progress]);
  return (
    <Animated.View
      {...viewProps}
      style={[style, { opacity: progress, transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] }]}
    >
      {children}
    </Animated.View>
  );
}

// Answer selection: a surface that becomes `active` springs from slightly shrunk back to rest.
// Already-active on mount and Reduce Motion render it still (transform only, so layout never moves).
export function SelectionPop({ active, children, style, ...viewProps }: React.PropsWithChildren<ViewProps & Readonly<{ active: boolean }>>) {
  const { reduceMotion, active: motionActive } = useMotion();
  const animated = !reduceMotion && motionActive;
  const [scale] = useState(() => new Animated.Value(1));
  const wasActive = useRef(active);
  useEffect(() => {
    const becameActive = active && !wasActive.current;
    wasActive.current = active;
    scale.stopAnimation();
    scale.setValue(1);
    if (!becameActive || !animated) return undefined;
    scale.setValue(PRESS_SCALE);
    Animated.spring(scale, { toValue: 1, speed: 28, bounciness: 14, useNativeDriver: true }).start();
    return () => scale.stopAnimation();
  }, [active, animated, scale]);
  return <Animated.View {...viewProps} style={[style, { transform: [{ scale }] }]}>{children}</Animated.View>;
}

// A mark (check disc) that scales in with a spring when it mounts; settled under Reduce Motion.
export function ScaleIn({ children, style, ...viewProps }: React.PropsWithChildren<ViewProps>) {
  const { reduceMotion, active } = useMotion();
  const animated = !reduceMotion && active;
  const [scale] = useState(() => new Animated.Value(animated ? 0 : 1));
  useEffect(() => {
    if (!animated) {
      scale.setValue(1);
      return undefined;
    }
    Animated.spring(scale, { toValue: 1, speed: 16, bounciness: 12, useNativeDriver: true }).start();
    return () => scale.stopAnimation();
  }, [animated, scale]);
  return <Animated.View {...viewProps} style={[style, { transform: [{ scale }] }]}>{children}</Animated.View>;
}

// One soft ring that expands and fades once behind a success mark. Renders nothing when motion is off.
export function PulseRing({ style }: Readonly<{ style?: ViewProps['style'] }>) {
  const { reduceMotion, active, duration } = useMotion();
  const animated = !reduceMotion && active;
  const [progress] = useState(() => new Animated.Value(0));
  const pulse = duration('container') * 2;
  useEffect(() => {
    if (!animated) return undefined;
    Animated.timing(progress, { toValue: 1, duration: pulse, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
    return () => progress.stopAnimation();
  }, [animated, progress, pulse]);
  if (!animated) return null;
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={[style, {
        opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0] }),
        transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [1, 1.9] }) }],
      }]}
    />
  );
}

// Step change: the new content fades in while sliding a short distance in the direction of travel
// (+1 forward, -1 back; mirrored in RTL). The first render and Reduce Motion are still.
export function StepTransition({ children, stepKey, direction = 1, style, ...viewProps }: React.PropsWithChildren<ViewProps & Readonly<{ stepKey: string; direction?: 1 | -1 }>>) {
  const { reduceMotion, active } = useMotion();
  const stepDuration = motionDuration('step', { reduceMotion, active });
  const [progress] = useState(() => new Animated.Value(1));
  const previousKey = useRef(stepKey);
  useEffect(() => {
    const changed = previousKey.current !== stepKey;
    previousKey.current = stepKey;
    progress.stopAnimation();
    if (!changed || stepDuration === 0) {
      progress.setValue(1);
      return undefined;
    }
    progress.setValue(0);
    Animated.timing(progress, { toValue: 1, duration: stepDuration, easing: Easing.bezier(0.2, 0, 0, 1), useNativeDriver: true }).start();
    return () => progress.stopAnimation();
  }, [progress, stepDuration, stepKey]);
  const travel = STEP_TRAVEL * direction * (I18nManager.isRTL ? -1 : 1);
  return (
    <Animated.View
      {...viewProps}
      style={[style, { opacity: progress, transform: [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [travel, 0] }) }] }]}
    >
      {children}
    </Animated.View>
  );
}
const STEP_TRAVEL = 18;

// Tab bar: the icon of a tab that just became active gives one small bounce.
export function BounceOnActive({ active, children, style, ...viewProps }: React.PropsWithChildren<ViewProps & Readonly<{ active: boolean }>>) {
  const { reduceMotion, active: motionActive, duration } = useMotion();
  const animated = !reduceMotion && motionActive;
  const [scale] = useState(() => new Animated.Value(1));
  const wasActive = useRef(active);
  const pressDuration = duration('press');
  useEffect(() => {
    const becameActive = active && !wasActive.current;
    wasActive.current = active;
    scale.stopAnimation();
    scale.setValue(1);
    if (!becameActive || !animated) return undefined;
    Animated.sequence([
      Animated.timing(scale, { toValue: 1.2, duration: pressDuration, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.spring(scale, { toValue: 1, speed: 20, bounciness: 14, useNativeDriver: true }),
    ]).start();
    return () => scale.stopAnimation();
  }, [active, animated, pressDuration, scale]);
  return <Animated.View {...viewProps} style={[style, { transform: [{ scale }] }]}>{children}</Animated.View>;
}
