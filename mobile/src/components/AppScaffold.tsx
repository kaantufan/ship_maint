import type { PropsWithChildren } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { OperationalContext } from './OperationalContext';
import { useAppTheme } from '@/design/theme';
import { directionForLocale } from '@/i18n';
import { useUIStore } from '@/store/uiStore';

interface AppScaffoldProps extends PropsWithChildren {
  titleKey: string;
  subtitleKey: string;
}

export function AppScaffold({ children, titleKey, subtitleKey }: AppScaffoldProps) {
  const { t, i18n } = useTranslation();
  const { width } = useWindowDimensions();
  const { mode, palette, tokens } = useAppTheme();
  const setThemePreference = useUIStore((state) => state.setThemePreference);
  const direction = directionForLocale(i18n.language);
  const horizontalPadding = width >= tokens.breakpoint.tablet ? tokens.space.xxl : tokens.space.lg;

  return (
    <SafeAreaView edges={['top']} style={[styles.safeArea, { backgroundColor: palette.background }]}>
      <ScrollView
        contentContainerStyle={[styles.scrollContent, { paddingHorizontal: horizontalPadding }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={[styles.content, { maxWidth: tokens.size.contentMaximum }]}>
          <View style={[styles.headingRow, { flexDirection: direction.flexDirection }]}>
            <View style={styles.headingCopy}>
              <Text
                accessibilityRole="header"
                allowFontScaling
                maxFontSizeMultiplier={tokens.type.maximumScale}
                style={[styles.title, { color: palette.text, textAlign: direction.textAlign, writingDirection: direction.writingDirection }]}
              >
                {t(titleKey)}
              </Text>
              <Text
                allowFontScaling
                maxFontSizeMultiplier={tokens.type.maximumScale}
                style={[styles.subtitle, { color: palette.mutedText, textAlign: direction.textAlign, writingDirection: direction.writingDirection }]}
              >
                {t(subtitleKey)}
              </Text>
            </View>
            <Pressable
              accessibilityLabel={t('accessibility.themeButton')}
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => setThemePreference(mode === 'dark' ? 'light' : 'dark')}
              style={({ pressed }) => [
                styles.themeButton,
                {
                  backgroundColor: pressed ? palette.border : palette.surface,
                  borderColor: palette.border,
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
          <OperationalContext />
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
  },
  themeButton: {
    alignItems: 'center',
    borderRadius: 8,
    borderWidth: 1,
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
  },
});
