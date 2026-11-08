import { createContext, use, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useAppTheme } from '@/design/theme';

// The enclosing fixed scaffold viewport: its measured height and scroll view (null when scrolling or
// before layout). On device, flex alone let tall step content grow this frame past the screen, pushing
// the footer off it, and window coordinates proved unreliable, so the frame measures itself relative
// to this viewport and takes exactly the remaining height.
export const ScaffoldViewportContext = createContext<{ height: number; scrollRef: RefObject<ScrollView | null> } | null>(null);

// Scrolling body with an action footer pinned below it, so the primary action never scrolls away
// and rises above the iOS keyboard. `resetKey` scrolls the body to the top when the content changes.
export function PinnedFrame({ children, footer, testID, resetKey }: {
  children: ReactNode;
  footer?: ReactNode;
  testID?: string;
  resetKey?: string;
}) {
  const { palette } = useAppTheme();
  const root = useRef<View>(null);
  const scroll = useRef<ScrollView>(null);
  // KeyboardAvoidingView needs the frame's distance from the top of the window.
  const [offset, setOffset] = useState<number | null>(null);
  // The frame's top inside the scaffold viewport.
  const [top, setTop] = useState<number | null>(null);
  // The footer is absolutely pinned to the frame's bottom (on device, flex let the body squeeze it
  // off screen), so the body reserves its measured height as bottom padding.
  const [footerHeight, setFooterHeight] = useState(0);
  const viewport = use(ScaffoldViewportContext);
  const height = viewport !== null && top !== null && viewport.height > top ? viewport.height - top : null;
  useEffect(() => { scroll.current?.scrollTo({ y: 0, animated: false }); }, [resetKey]);
  const measure = () => {
    const frame = root.current;
    if (!frame) return;
    frame.measureInWindow((_x, y) => setOffset((current) => (current === y ? current : y)));
    const scrollNode = viewport?.scrollRef.current?.getNativeScrollRef();
    if (scrollNode) {
      frame.measureLayout(scrollNode, (_x, y) => {
        const next = Math.round(y);
        setTop((current) => (current === next ? current : next));
      }, () => undefined);
    }
  };
  // Re-measure after every render too: an ancestor can move this frame (e.g. a banner above it disappears)
  // without changing its own layout, so onLayout alone leaves a stale offset and a clipped footer.
  useEffect(() => { measure(); });
  return (
    <View
      onLayout={measure}
      ref={root}
      style={height === null ? styles.fill : { height }}
      testID={testID}
    >
      <KeyboardAvoidingView
        {...(Platform.OS === 'ios' ? { behavior: 'padding' as const } : {})}
        keyboardVerticalOffset={offset ?? 0}
        style={styles.fill}
      >
        <View style={styles.fill}>
          <ScrollView
            automaticallyAdjustKeyboardInsets
            contentContainerStyle={[styles.body, footer ? { paddingBottom: footerHeight + 8 } : null]}
            keyboardShouldPersistTaps="handled"
            ref={scroll}
            style={styles.fill}
          >
            {children}
          </ScrollView>
          {footer ? (
            <SafeAreaView
              edges={['bottom']}
              onLayout={(event) => {
                const next = Math.ceil(event.nativeEvent.layout.height);
                setFooterHeight((current) => (current === next ? current : next));
              }}
              style={[styles.footer, { backgroundColor: palette.surface, borderTopColor: palette.border }]}
              testID="pinned-footer"
            >
              {footer}
            </SafeAreaView>
          ) : null}
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { flexGrow: 1, gap: 12, paddingVertical: 8 },
  fill: { flex: 1 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, bottom: 0, left: 0, paddingHorizontal: 4, paddingTop: 8, position: 'absolute', right: 0 },
});
