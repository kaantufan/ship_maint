import { useEffect, useMemo, useRef, useState, type PropsWithChildren, type ReactNode } from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Image, Keyboard, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { AppText as Text } from './AppText';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { OperationalContext, type OperationalContextSnapshot } from './OperationalContext';
import { MotionPressable } from './motion';
import { ScaffoldViewportContext } from './PinnedFrame';
import { PULL_TO_REFRESH, ScaffoldPullContext, ScaffoldRefreshContext } from './ScaffoldRefresh';
import { resolveResponsiveLayout } from '@/design/responsive';
import { useAppTheme } from '@/design/theme';
import { getLocaleDirectionStatus } from '@/i18n';
import { useUIStore } from '@/store/uiStore';

// tab: fixed app bar + scrolling body. tabFixed: same, but the body does not scroll (it owns its panes).
// stack: pushed detail under a native header (no app bar, no top inset). stackFixed: same, but the body owns its
// scrolling (a pinned action footer). task: full-bleed task mode (top inset only).
// The wrapper element types are identical in every presentation so a presentation change never remounts children.
export type ScaffoldPresentation = 'tab' | 'tabFixed' | 'stack' | 'stackFixed' | 'task';

interface AppScaffoldProps extends PropsWithChildren {
  titleKey: string;
  subtitleKey: string;
  operationalContext?: OperationalContextSnapshot;
  showHeading?: boolean;
  presentation?: ScaffoldPresentation;
  roleName?: string | null;
  onFacilityPress?: () => void;
  onSyncPress?: () => void;
  appBarTrailing?: ReactNode;
  // The screen draws its own brand header (sign-in), so only the theme toggle stays in the top row.
  showBrand?: boolean;
}

export function AppScaffold({
  children, operationalContext, titleKey, subtitleKey, showHeading = true,
  presentation = 'tab', roleName, onFacilityPress, onSyncPress, appBarTrailing, showBrand = true,
}: AppScaffoldProps) {
  const { t, i18n } = useTranslation();
  const { width, height, fontScale } = useWindowDimensions();
  const { mode, palette, tokens } = useAppTheme();
  const setThemePreference = useUIStore((state) => state.setThemePreference);
  const settingsErrorCode = useUIStore((state) => state.settingsErrorCode);
  const directionStatus = getLocaleDirectionStatus(i18n.language);
  const layout = resolveResponsiveLayout({ width, height, fontScale });
  const [themeButtonFocused, setThemeButtonFocused] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(() => Keyboard.isVisible());
  const chromeless = presentation === 'stack' || presentation === 'stackFixed' || presentation === 'task';
  const scrolls = presentation === 'tab' || presentation === 'stack';
  const appBar = operationalContext && !chromeless ? (
    <View style={[styles.appBarInner, { maxWidth: layout.contentWidth }]}>
      <OperationalContext
        context={operationalContext}
        onFacilityPress={onFacilityPress}
        onSyncPress={onSyncPress}
        roleName={roleName}
        trailing={appBarTrailing}
      />
    </View>
  ) : null;
  // At large text sizes a fixed app bar would take a third of the screen and cover scrolled content,
  // so it scrolls away with the body instead. Placeholders keep the body's position stable (R1).
  const appBarScrolls = scrolls && layout.scaledText;
  // A ScrollView's content container has an unbounded main axis, so flex cannot cap it: non-scrolling
  // presentations pin it to the measured viewport height (flex: 1 until the first layout).
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);
  const viewport = useRef<ScrollView>(null);
  // Fixed presentations let PinnedFrame size itself to the viewport (relative layout, not window
  // coordinates); in a scrolling body it keeps its in-flow footer.
  const viewportContext = useMemo(
    () => (scrolls || viewportHeight === null ? null : {
      height: viewportHeight,
      scrollRef: viewport,
      // Only task mode hides the tab bar, so only there does the footer reach the home indicator.
      safeBottom: presentation === 'task',
    }),
    [presentation, scrolls, viewportHeight],
  );

  // Pull-to-refresh: the list on screen registers its refetch (see ScaffoldRefresh); the spinner lasts as long as it runs.
  const refreshHandler = useRef<(() => Promise<unknown>) | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const refreshRegistry = useMemo(() => ({
    set: (refresh: () => Promise<unknown>) => { refreshHandler.current = refresh; },
    clear: (refresh: () => Promise<unknown>) => { if (refreshHandler.current === refresh) refreshHandler.current = null; },
  }), []);
  const pull = {
    refreshing,
    onRefresh: () => {
      const handler = refreshHandler.current;
      if (!handler) return;
      setRefreshing(true);
      void handler().catch(() => undefined /* the list shows its own error state */).finally(() => setRefreshing(false));
    },
  };

  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', () => setKeyboardVisible(true));
    const hidden = Keyboard.addListener('keyboardDidHide', () => setKeyboardVisible(false));
    return () => { shown.remove(); hidden.remove(); };
  }, []);

  return (
    <ScaffoldRefreshContext value={refreshRegistry}>
    <ScaffoldPullContext value={pull}>
    <SafeAreaView edges={presentation === 'stack' || presentation === 'stackFixed' ? [] : ['top']} style={[styles.safeArea, { backgroundColor: palette.background }]}>
      {keyboardVisible ? (
        <MotionPressable
          accessibilityRole="button"
          onPress={() => Keyboard.dismiss()}
          style={({ pressed }) => [styles.keyboardDismiss, {
            backgroundColor: pressed ? palette.border : palette.surface,
            borderColor: palette.border,
            minHeight: tokens.size.minimumTouchTarget,
          }]}
          testID="dismiss-keyboard"
        >
          <Ionicons accessible={false} name="chevron-down" size={20} color={palette.action} />
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={{ color: palette.action, fontSize: 16, fontWeight: '700', flexShrink: 1 }}>
            {t('accessibility.dismissKeyboard')}
          </Text>
        </MotionPressable>
      ) : null}
      {appBar && !appBarScrolls ? (
        <View style={[styles.appBar, { paddingHorizontal: layout.horizontalPadding }]}>{appBar}</View>
      ) : null}
      <ScrollView
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={[styles.scrollContent, !scrolls && (viewportHeight === null ? styles.fillContent : { height: viewportHeight }), (presentation === 'task' || presentation === 'stackFixed') && styles.taskContent, { paddingHorizontal: layout.horizontalPadding }]}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        onLayout={(event) => {
          const next = Math.round(event.nativeEvent.layout.height);
          setViewportHeight((current) => (current === next ? current : next));
        }}
        ref={viewport}
        refreshControl={PULL_TO_REFRESH}
        scrollEnabled={scrolls}
        // flexBasis 0: the viewport is sized by the screen, never by its content, so onLayout reports the visible height.
        style={styles.fill}
      >
        {appBar && appBarScrolls ? <View style={styles.scrolledAppBar}>{appBar}</View> : null}
        <View style={[styles.content, !scrolls && styles.fill, { maxWidth: layout.contentWidth, gap: showHeading ? 16 : 12 }]}>
          {!operationalContext && !chromeless ? <View style={styles.brandRow}>
            {showBrand ? (
              <View accessible accessibilityLabel={t('app.name')} style={styles.brand}>
                <Image accessible={false} source={require('../../assets/brand-mark.png')} style={styles.brandIcon} />
                <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.wordmark, { color: palette.text }]}>
                  {t('app.name')}
                </Text>
              </View>
            ) : <View style={styles.brand} />}
            <MotionPressable
              accessibilityLabel={t('accessibility.themeButton')}
              accessibilityRole="button"
              hitSlop={4}
              onBlur={() => setThemeButtonFocused(false)}
              onFocus={() => setThemeButtonFocused(true)}
              onPress={() => setThemePreference(mode === 'dark' ? 'light' : 'dark')}
              style={({ pressed }) => [styles.themeButton, {
                backgroundColor: pressed ? palette.border : palette.surface,
                borderColor: themeButtonFocused ? palette.focus : palette.border,
                borderWidth: themeButtonFocused ? tokens.accessibility.focusIndicatorWidth : 1,
                minHeight: tokens.size.minimumTouchTarget,
                minWidth: tokens.size.minimumTouchTarget,
              }]}
            >
              <Ionicons accessible={false} name={mode === 'dark' ? 'sunny-outline' : 'moon-outline'} size={22} color={palette.text} />
            </MotionPressable>
          </View> : null}
          {showHeading && !chromeless && titleKey !== 'runtime.signIn.title' ? (
            <View style={styles.headingCopy}>
              <Text accessibilityRole="header" allowFontScaling maxFontSizeMultiplier={tokens.type.maximumScale}
                style={[styles.title, { color: palette.text }]}>{t(titleKey)}</Text>
              <Text allowFontScaling maxFontSizeMultiplier={tokens.type.maximumScale}
                style={[styles.subtitle, { color: palette.mutedText }]}>{t(subtitleKey)}</Text>
            </View>
          ) : null}
          {settingsErrorCode ? (
            <Text
              accessibilityLiveRegion="polite"
              accessibilityRole="alert"
              style={[styles.settingsError, { borderColor: palette.critical, color: palette.critical }]}
              testID="settings-persistence-error"
            >
              {t('field.more.actionFailed')}
            </Text>
          ) : null}
          {directionStatus.requiresRestart ? (
            <Text
              accessibilityLiveRegion="polite"
              accessibilityRole="alert"
              style={[styles.directionNotice, { backgroundColor: palette.surface, borderColor: palette.warning, color: palette.text }]}
              testID="native-direction-restart"
            >
              {t('direction.restartRequired')}
            </Text>
          ) : null}
          <ScaffoldViewportContext.Provider value={viewportContext}>{children}</ScaffoldViewportContext.Provider>
        </View>
      </ScrollView>
    </SafeAreaView>
    </ScaffoldPullContext>
    </ScaffoldRefreshContext>
  );
}

const styles = StyleSheet.create({
  appBar: { paddingTop: 8 },
  appBarInner: { alignSelf: 'center', width: '100%' },
  scrolledAppBar: { marginBottom: 12 },
  fill: { flex: 1 },
  // Before the viewport is measured; afterwards an explicit height replaces it.
  fillContent: { flex: 1 },
  // Task mode: the pinned frame owns the bottom edge, so no scroll padding below it.
  taskContent: { paddingBottom: 0, paddingTop: 8 },
  keyboardDismiss: {
    alignItems: 'center',
    borderBottomWidth: 1,
    flexDirection: 'row',
    flexShrink: 0,
    gap: 8,
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  content: {
    alignSelf: 'center',
    gap: 16,
    width: '100%',
  },
  headingCopy: {
    flex: 1,
    gap: 4,
    minWidth: 0,
  },
  brand: { alignItems: 'center', flexDirection: 'row', flex: 1, gap: 10, minWidth: 0 },
  brandIcon: { width: 34, height: 34, borderRadius: 7 },
  brandRow: { alignItems: 'center', flexDirection: 'row', gap: 12, justifyContent: 'space-between' },
  wordmark: { flexShrink: 1, fontSize: 20, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  safeArea: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: 32,
    paddingTop: 16,
  },
  subtitle: {
    fontSize: 16,
    lineHeight: 24,
    textAlign: 'auto',
    writingDirection: 'auto',
  },
  settingsError: {
    borderRadius: 8,
    borderWidth: 1,
    fontSize: 15,
    lineHeight: 22,
    padding: 12,
  },
  directionNotice: {
    borderRadius: 8,
    borderWidth: 1,
    fontSize: 15,
    lineHeight: 22,
    padding: 12,
    textAlign: 'auto',
    writingDirection: 'auto',
  },
  themeButton: {
    alignItems: 'center',
    borderRadius: 8,
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  themeButtonText: {
    fontSize: 14,
    fontWeight: '700',
  },
  title: {
    fontSize: 28,
    fontWeight: '800',
    lineHeight: 40,
    textAlign: 'auto',
    writingDirection: 'auto',
  },
});
