import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { AppText as Text } from './AppText';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import foundation from '@/fixtures/foundation.json';

type GalleryState = (typeof foundation.galleryStates)[number];

const actionableStates = new Set<GalleryState>(['offlineNoCache', 'partialUpload', 'conflict', 'rejected']);

export function StateGallery() {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const { palette, tokens } = useAppTheme();
  const isTablet = width >= tokens.breakpoint.tablet;
  const [previewedStates, setPreviewedStates] = useState<Record<string, boolean>>({});

  return (
    <View
      accessibilityLabel={t('accessibility.stateGallery')}
      style={styles.gallery}
      testID="state-gallery"
    >
      <View style={styles.grid}>
        {foundation.galleryStates.map((state) => (
          <View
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
            testID={`state-card-${state}`}
          >
            <Text
              allowFontScaling
              maxFontSizeMultiplier={tokens.type.maximumScale}
              style={[styles.cardTitle, { color: palette.text }]}
            >
              {t(`states.${state}.title`)}
            </Text>
            <Text
              allowFontScaling
              maxFontSizeMultiplier={tokens.type.maximumScale}
              style={[styles.cardDescription, { color: palette.mutedText }]}
            >
              {t(`states.${state}.description`)}
            </Text>
            {actionableStates.has(state) ? (
              <Pressable
                accessibilityLabel={state === 'conflict' ? t('actions.previewReview') : t('actions.previewRetry')}
                accessibilityRole="button"
                accessibilityState={{ disabled: false }}
                onPress={() => setPreviewedStates((current) => ({ ...current, [state]: true }))}
                style={({ pressed }) => [
                  styles.action,
                  {
                    backgroundColor: pressed ? palette.border : palette.action,
                    minHeight: tokens.size.minimumTouchTarget,
                  },
                ]}
                testID={`state-action-${state}`}
              >
                <Text style={[styles.actionLabel, { color: palette.onAction }]}>
                  {state === 'conflict' ? t('actions.previewReview') : t('actions.previewRetry')}
                </Text>
              </Pressable>
            ) : null}
            {previewedStates[state] ? (
              <Text
                accessibilityLiveRegion="polite"
                style={[styles.feedback, { color: palette.success }]}
                testID={`state-feedback-${state}`}
              >
                {t('states.previewUpdated')}
              </Text>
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
    textAlign: 'auto',
    writingDirection: 'auto',
  },
  cardTitle: {
    fontSize: 17,
    fontWeight: '800',
    textAlign: 'auto',
    writingDirection: 'auto',
  },
  feedback: {
    fontSize: 14,
    fontWeight: '700',
    lineHeight: 20,
    textAlign: 'auto',
    writingDirection: 'auto',
  },
  gallery: {
    gap: 12,
  },
  grid: {
    flexDirection: 'row',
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
