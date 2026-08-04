import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import foundation from '@/fixtures/foundation.json';
import { directionForLocale } from '@/i18n';

type GalleryState = (typeof foundation.galleryStates)[number];

const actionableStates = new Set<GalleryState>(['offlineNoCache', 'partialUpload', 'conflict', 'rejected']);

export function StateGallery() {
  const { t, i18n } = useTranslation();
  const { width } = useWindowDimensions();
  const { palette, tokens } = useAppTheme();
  const direction = directionForLocale(i18n.language);
  const isTablet = width >= tokens.breakpoint.tablet;

  return (
    <View
      accessibilityLabel={t('accessibility.stateGallery')}
      style={styles.gallery}
      testID="state-gallery"
    >
      <View style={[styles.grid, { flexDirection: direction.flexDirection }]}>
        {foundation.galleryStates.map((state) => (
          <View
            accessible
            accessibilityLabel={`${t(`states.${state}.title`)}. ${t(`states.${state}.description`)}`}
            key={state}
            style={[
              styles.card,
              isTablet ? styles.tabletCard : styles.phoneCard,
              {
                backgroundColor: palette.surface,
                borderColor: state === 'conflict' || state === 'rejected' ? palette.critical : palette.border,
                borderRadius: tokens.radius.md,
                minHeight: tokens.size.minimumOperationalRow,
              },
            ]}
          >
            <Text
              allowFontScaling
              maxFontSizeMultiplier={tokens.type.maximumScale}
              style={[styles.cardTitle, { color: palette.text, textAlign: direction.textAlign, writingDirection: direction.writingDirection }]}
            >
              {t(`states.${state}.title`)}
            </Text>
            <Text
              allowFontScaling
              maxFontSizeMultiplier={tokens.type.maximumScale}
              style={[styles.cardDescription, { color: palette.mutedText, textAlign: direction.textAlign, writingDirection: direction.writingDirection }]}
            >
              {t(`states.${state}.description`)}
            </Text>
            {actionableStates.has(state) ? (
              <Pressable
                accessibilityLabel={state === 'conflict' ? t('actions.review') : t('actions.retry')}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.action,
                  {
                    backgroundColor: pressed ? palette.border : palette.action,
                    minHeight: tokens.size.minimumTouchTarget,
                  },
                ]}
              >
                <Text style={[styles.actionLabel, { color: palette.onAction }]}>
                  {state === 'conflict' ? t('actions.review') : t('actions.retry')}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  action: {
    alignItems: 'center',
    alignSelf: 'stretch',
    borderRadius: 8,
    justifyContent: 'center',
    marginTop: 'auto',
    paddingHorizontal: 16,
  },
  actionLabel: {
    fontSize: 16,
    fontWeight: '800',
  },
  card: {
    borderWidth: 1,
    gap: 8,
    padding: 16,
  },
  cardDescription: {
    fontSize: 15,
    lineHeight: 22,
  },
  cardTitle: {
    fontSize: 17,
    fontWeight: '800',
  },
  gallery: {
    gap: 12,
  },
  grid: {
    flexWrap: 'wrap',
    gap: 12,
  },
  phoneCard: {
    flexBasis: '100%',
    width: '100%',
  },
  tabletCard: {
    flexBasis: '31%',
    flexGrow: 1,
    minWidth: 230,
  },
});
