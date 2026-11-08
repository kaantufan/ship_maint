import { createContext, use, useEffect, useRef, useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useAppTheme } from '@/design/theme';

// Window y of the enclosing scaffold viewport's bottom edge (null outside a scaffold or before layout).
// On device, flex alone let tall step content grow this frame past the screen, pushing the footer off it.
export const ViewportBottomContext = createContext<number | null>(null);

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
  const viewportBottom = use(ViewportBottomContext);
  const height = viewportBottom !== null && offset !== null && viewportBottom > offset ? viewportBottom - offset : null;
  useEffect(() => { scroll.current?.scrollTo({ y: 0, animated: false }); }, [resetKey]);
  return (
    <View
      onLayout={() => root.current?.measureInWindow((_x, y) => setOffset(y))}
      ref={root}
      style={height === null ? styles.fill : { height }}
      testID={testID}
    >
      <KeyboardAvoidingView
        {...(Platform.OS === 'ios' ? { behavior: 'padding' as const } : {})}
        keyboardVerticalOffset={offset ?? 0}
        style={styles.fill}
      >
        <ScrollView
          automaticallyAdjustKeyboardInsets
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          ref={scroll}
          style={styles.fill}
        >
          {children}
        </ScrollView>
        {footer ? (
          <SafeAreaView
            edges={['bottom']}
            style={[styles.footer, { backgroundColor: palette.surface, borderTopColor: palette.border }]}
            testID="pinned-footer"
          >
            {footer}
          </SafeAreaView>
        ) : null}
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { flexGrow: 1, gap: 12, paddingVertical: 8 },
  fill: { flex: 1 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 4, paddingTop: 8 },
});
