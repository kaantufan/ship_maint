import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { AppScaffold } from '@/components/AppScaffold';
import { FoundationPanel } from '@/components/FoundationPanel';
import { useAppTheme } from '@/design/theme';

export default function AssetsRoute() {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();

  return (
    <AppScaffold titleKey="screens.assetsTitle" subtitleKey="screens.assetsSubtitle">
      <FoundationPanel descriptionKey="states.empty.description" titleKey="states.empty.title" testID="assets-foundation">
        <View style={styles.previewAction}>
          <Pressable
            accessibilityLabel={`${t('actions.qrPreviewUnavailable')}. ${t('actions.qrUnavailableExplanation')}`}
            accessibilityRole="button"
            accessibilityState={{ disabled: true }}
            disabled
            style={[
              styles.button,
              {
                backgroundColor: palette.background,
                borderColor: palette.border,
                minHeight: tokens.size.minimumTouchTarget,
              },
            ]}
            testID="contextual-qr-action"
          >
            <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, { color: palette.mutedText }]}>
              {t('actions.qrPreviewUnavailable')}
            </Text>
          </Pressable>
          <Text
            maxFontSizeMultiplier={tokens.type.maximumScale}
            style={[styles.explanation, { color: palette.mutedText }]}
            testID="contextual-qr-explanation"
          >
            {t('actions.qrUnavailableExplanation')}
          </Text>
        </View>
      </FoundationPanel>
    </AppScaffold>
  );
}

const styles = StyleSheet.create({
  button: {
    alignItems: 'center',
    borderRadius: 8,
    borderWidth: 1,
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  label: {
    fontSize: 16,
    fontWeight: '800',
  },
  explanation: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'auto',
    writingDirection: 'auto',
  },
  previewAction: {
    gap: 8,
  },
});
