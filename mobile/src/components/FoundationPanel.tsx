import type { PropsWithChildren } from 'react';
import { StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';

interface FoundationPanelProps extends PropsWithChildren {
  titleKey: string;
  descriptionKey: string;
  testID?: string;
}

export function FoundationPanel({ children, descriptionKey, testID, titleKey }: FoundationPanelProps) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();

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
        style={[styles.title, { color: palette.text }]}
      >
        {t(titleKey)}
      </Text>
      <Text
        allowFontScaling
        maxFontSizeMultiplier={tokens.type.maximumScale}
        style={[styles.description, { color: palette.mutedText }]}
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
    textAlign: 'auto',
    writingDirection: 'auto',
  },
  title: {
    fontSize: 18,
    fontWeight: '800',
    lineHeight: 24,
    textAlign: 'auto',
    writingDirection: 'auto',
  },
});
