import { Pressable, StyleSheet, Text } from 'react-native';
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
        <Pressable
          accessibilityLabel={t('accessibility.openQr')}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.button,
            {
              backgroundColor: pressed ? palette.border : palette.action,
              minHeight: tokens.size.minimumTouchTarget,
            },
          ]}
          testID="contextual-qr-action"
        >
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, { color: palette.onAction }]}>
            {t('actions.openQr')}
          </Text>
        </Pressable>
      </FoundationPanel>
    </AppScaffold>
  );
}

const styles = StyleSheet.create({
  button: {
    alignItems: 'center',
    borderRadius: 8,
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  label: {
    fontSize: 16,
    fontWeight: '800',
  },
});
