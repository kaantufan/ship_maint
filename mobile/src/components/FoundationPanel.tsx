import type { PropsWithChildren } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { directionForLocale } from '@/i18n';

interface FoundationPanelProps extends PropsWithChildren {
  titleKey: string;
  descriptionKey: string;
  testID?: string;
}

export function FoundationPanel({ children, descriptionKey, testID, titleKey }: FoundationPanelProps) {
  const { t, i18n } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const direction = directionForLocale(i18n.language);

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: palette.surface,
          borderColor: palette.border,
          borderRadius: tokens.radius.lg,
          minHeight: tokens.size.minimumOperationalRow,
        },
      ]}
      testID={testID}
    >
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
        style={[styles.description, { color: palette.mutedText, textAlign: direction.textAlign, writingDirection: direction.writingDirection }]}
      >
        {t(descriptionKey)}
      </Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderWidth: 1,
    gap: 10,
    padding: 16,
  },
  description: {
    fontSize: 16,
    lineHeight: 24,
  },
  title: {
    fontSize: 18,
    fontWeight: '800',
    lineHeight: 24,
  },
});
