import { useState, type PropsWithChildren } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { OperationalContext, type OperationalContextSnapshot } from './OperationalContext';
import { resolveResponsiveLayout } from '@/design/responsive';
import { useAppTheme } from '@/design/theme';
import { getLocaleDirectionStatus } from '@/i18n';
import { useUIStore } from '@/store/uiStore';

interface AppScaffoldProps extends PropsWithChildren {
  titleKey: string;
  subtitleKey: string;
  operationalContext?: OperationalContextSnapshot;
}

export function AppScaffold({ children, operationalContext, titleKey, subtitleKey }: AppScaffoldProps) {
  const { t, i18n } = useTranslation();
  const { width, height, fontScale } = useWindowDimensions();
  const { mode, palette, tokens } = useAppTheme();
  const setThemePreference = useUIStore((state) => state.setThemePreference);
  const settingsErrorCode = useUIStore((state) => state.settingsErrorCode);
  const directionStatus = getLocaleDirectionStatus(i18n.language);
  const layout = resolveResponsiveLayout({ width, height, fontScale });
  const [themeButtonFocused, setThemeButtonFocused] = useState(false);

  return (
    <SafeAreaView edges={['top']} style={[styles.safeArea, { backgroundColor: palette.background }]}>
      <ScrollView
        contentContainerStyle={[styles.scrollContent, { paddingHorizontal: layout.horizontalPadding }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={[styles.content, { maxWidth: layout.contentWidth }]}>
          <View style={styles.headingRow}>
            <View style={styles.headingCopy}>
              <Text
                accessibilityRole="header"
                allowFontScaling
                maxFontSizeMultiplier={tokens.type.maximumScale}
                style={[styles.title, { color: palette.text }]}
              >
                {t(titleKey)}
              </Text>
              <Text
                allowFontScaling
                maxFontSizeMultiplier={tokens.type.maximumScale}
                style={[styles.subtitle, { color: palette.mutedText }]}
              >
                {t(subtitleKey)}
              </Text>
            </View>
            <Pressable
              accessibilityLabel={t('accessibility.themeButton')}
              accessibilityRole="button"
              hitSlop={8}
              onBlur={() => setThemeButtonFocused(false)}
              onFocus={() => setThemeButtonFocused(true)}
              onPress={() => {
                setThemePreference(mode === 'dark' ? 'light' : 'dark');
              }}
              style={({ pressed }) => [
                styles.themeButton,
                {
                  backgroundColor: pressed ? palette.border : palette.surface,
                  borderColor: themeButtonFocused ? palette.focus : palette.border,
                  borderWidth: themeButtonFocused ? tokens.accessibility.focusIndicatorWidth : 1,
                  minHeight: tokens.size.minimumTouchTarget,
                  minWidth: tokens.size.minimumTouchTarget,
                },
              ]}
            >
              <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.themeButtonText, { color: palette.text }]}>
                {t('actions.switchTheme')}
              </Text>
            </Pressable>
          </View>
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
          <OperationalContext context={operationalContext} />
          {children}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  content: {
    alignSelf: 'center',
    gap: 16,
    width: '100%',
  },
  headingCopy: {
    flex: 1,
    gap: 4,
    minWidth: 180,
  },
  headingRow: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    justifyContent: 'space-between',
  },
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
    lineHeight: 34,
    textAlign: 'auto',
    writingDirection: 'auto',
  },
});
