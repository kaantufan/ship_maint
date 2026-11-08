import { Pressable, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { useDeliveryStore, type DeliveryNoticeCode } from '@/store/deliveryStore';

const noticeKey: Record<DeliveryNoticeCode, string> = {
  MOBILE_DEEP_LINK_INVALID: 'deliveryNotice.invalid',
  MOBILE_DEEP_LINK_OFFLINE: 'deliveryNotice.offline',
  MOBILE_DEEP_LINK_DENIED: 'deliveryNotice.denied',
  MOBILE_DELIVERY_UNAVAILABLE: 'deliveryNotice.unavailable',
};

export function DeliveryNotice() {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const notice = useDeliveryStore((state) => state.notice);
  const dismiss = useDeliveryStore((state) => state.dismissNotice);
  if (!notice) return null;

  return (
    <View
      accessibilityLiveRegion="assertive"
      accessibilityRole="alert"
      accessibilityState={{ busy: false }}
      style={[styles.container, { backgroundColor: palette.surface, borderColor: palette.critical }]}
      testID="delivery-notice"
    >
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.message, { color: palette.text }]}>
        {t(noticeKey[notice.code])}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => dismiss(notice.id)}
        style={[styles.button, { backgroundColor: palette.action, minHeight: tokens.size.minimumTouchTarget }]}
        testID="dismiss-delivery-notice"
      >
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.buttonText, { color: palette.onAction }]}>
          {t('deliveryNotice.dismiss')}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  button: { alignItems: 'center', alignSelf: 'stretch', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16 },
  buttonText: { fontSize: 16, fontWeight: '800', textAlign: 'center', writingDirection: 'auto' },
  container: { borderRadius: 12, borderWidth: 2, gap: 12, margin: 12, padding: 16 },
  message: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
});
