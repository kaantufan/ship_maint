import { createContext, use, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Keyboard, Platform, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useAppTheme } from '@/design/theme';

// The enclosing fixed scaffold viewport: its measured height and scroll view (null when scrolling or
// before layout). On device, flex alone let tall step content grow this frame past the screen, pushing
// the footer off it, and window coordinates proved unreliable, so the frame measures itself relative
// to this viewport and takes exactly the remaining height.
export const ScaffoldViewportContext = createContext<{
  height: number;
  scrollRef: RefObject<ScrollView | null>;
  safeBottom: boolean;
} | null>(null);

// Scrolling body with an action footer pinned below it, so the primary action never scrolls away.
// `resetKey` scrolls the body to the top when the content changes.
export function PinnedFrame({ children, footer, testID, resetKey, scrollEnabled = true }: {
  children: ReactNode;
  footer?: ReactNode;
  testID?: string;
  resetKey?: string;
  // False while a child (the signature pad) needs the finger drag for itself.
  scrollEnabled?: boolean;
}) {
  const { palette } = useAppTheme();
  const root = useRef<View>(null);
  const scroll = useRef<ScrollView>(null);
  // The frame's top inside the scaffold viewport.
  const [top, setTop] = useState<number | null>(null);
  // The footer is absolutely pinned to the frame's bottom (on device, flex let the body squeeze it
  // off screen), so the body reserves its measured height as bottom padding.
  const [footerHeight, setFooterHeight] = useState(0);
  // How far the keyboard covers the frame's bottom; the frame shrinks by it so the footer docks above the keyboard.
  const [keyboardOverlap, setKeyboardOverlap] = useState(0);
  const keyboardTop = useRef<number | null>(Keyboard.metrics()?.screenY ?? null);
  const viewport = use(ScaffoldViewportContext);
  // A text-size change reflows everything above this frame without changing the frame's own layout, so the
  // cached top is stale and no onLayout would correct it: drop it (the frame fills) and measure again.
  const { fontScale } = useWindowDimensions();
  const [measuredScale, setMeasuredScale] = useState(fontScale);
  if (measuredScale !== fontScale) {
    setMeasuredScale(fontScale);
    setTop(null);
  }
  const height = viewport !== null && top !== null && viewport.height > top
    ? Math.max(0, viewport.height - top - keyboardOverlap)
    : null;
  useEffect(() => { scroll.current?.scrollTo({ y: 0, animated: false }); }, [resetKey]);
  const measure = () => {
    const frame = root.current;
    if (!frame) return;
    // Window geometry of a plain View is reliable; the unshrunk bottom is y + h + the overlap already applied.
    const keyboard = keyboardTop.current;
    if (keyboard !== null) {
      frame.measureInWindow((_x, y, _width, h) => {
        setKeyboardOverlap((current) => {
          const next = Math.max(0, Math.round(y + h + current - keyboard));
          return current === next ? current : next;
        });
      });
    }
    const scrollNode = viewport?.scrollRef.current?.getNativeScrollRef();
    if (scrollNode) {
      frame.measureLayout(scrollNode, (_x, y) => {
        const next = Math.round(y);
        setTop((current) => (current === next ? current : next));
      }, () => undefined);
    }
  };
  // Re-measure after every render too: an ancestor can move this frame (e.g. a banner above it disappears)
  // without changing its own layout, so onLayout alone leaves a stale top and a clipped footer.
  useEffect(() => { measure(); });
  // Keyboard listeners are registered once; they call the latest measure (which reads the current viewport).
  const measureRef = useRef(measure);
  useEffect(() => { measureRef.current = measure; });
  // iOS reports the keyboard before it animates in (Will*), Android only after (Did*). screenY is its top edge.
  useEffect(() => {
    const ios = Platform.OS === 'ios';
    const onFrame = (event: { endCoordinates: { screenY: number } }) => {
      keyboardTop.current = event.endCoordinates.screenY;
      measureRef.current();
    };
    const shown = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', onFrame);
    // The predictive bar, a keypad type change or a floating iPad keyboard moves the top edge without show/hide.
    const changed = ios ? Keyboard.addListener('keyboardWillChangeFrame', (event) => {
      if (keyboardTop.current !== null) onFrame(event);
    }) : null;
    const hidden = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => {
      keyboardTop.current = null;
      setKeyboardOverlap(0);
    });
    return () => { shown.remove(); hidden.remove(); changed?.remove(); };
  }, []);
  return (
    <View
      onLayout={measure}
      ref={root}
      style={height === null ? styles.fill : { height }}
      testID={testID}
    >
      {/* No KeyboardAvoidingView: on device it pushed the absolute footer below the frame. The frame itself
          shrinks by the keyboard overlap so the footer docks above the keyboard, and the body's
          automaticallyAdjustKeyboardInsets keeps a focused input visible. */}
      <ScrollView
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={[styles.body, footer ? { paddingBottom: footerHeight + 8 } : null]}
        keyboardShouldPersistTaps="handled"
        ref={scroll}
        scrollEnabled={scrollEnabled}
        style={styles.fill}
      >
        {children}
      </ScrollView>
      {footer ? (
        <SafeAreaView
          edges={viewport?.safeBottom && keyboardOverlap === 0 ? ['bottom'] : []}
          onLayout={(event) => {
            const next = Math.ceil(event.nativeEvent.layout.height);
            setFooterHeight((current) => (current === next ? current : next));
          }}
          // Without the bottom inset (tab bar below or keyboard up) keep a gap so the button doesn't touch the edge.
          style={[styles.footer, { backgroundColor: palette.chrome, borderTopColor: palette.separator }, viewport?.safeBottom && keyboardOverlap === 0 ? null : { paddingBottom: 8 }]}
          testID="pinned-footer"
        >
          {footer}
        </SafeAreaView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { flexGrow: 1, gap: 12, paddingVertical: 8 },
  fill: { flex: 1 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, bottom: 0, left: 0, paddingHorizontal: 4, paddingTop: 8, position: 'absolute', right: 0 },
});
