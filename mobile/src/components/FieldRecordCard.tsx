import type { ComponentProps, PropsWithChildren } from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import { I18nManager, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';

import { useAppTheme } from '@/design/theme';
import { EnterTransition, MotionPressable } from './motion';
import { StatusLabel } from './StatusLabel';

export function FieldRecordCard({ children, title, detail, status, statusTone = 'neutral', reserveStatus, onPress, actionLabel, selected = false, testID }: PropsWithChildren<{
  title: string;
  detail?: string | null | undefined;
  status?: string | null | undefined;
  statusTone?: ComponentProps<typeof StatusLabel>['tone'];
  // Label text whose layout is reserved while `status` is absent, so a status that comes and goes never reflows the controls below the card.
  reserveStatus?: string | undefined;
  onPress?: (() => void) | undefined;
  // Not rendered (the card shows a chevron); announced as the accessibility hint instead.
  actionLabel?: string | undefined;
  // The row open in a list-detail layout (tablet): tinted and announced as selected.
  selected?: boolean;
  testID: string;
}>) {
  const { palette, tokens, elevation } = useAppTheme();
  const content = (
    <>
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, tokens.typography.headline, { color: palette.text }]}>{title}</Text>
      {detail ? <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.detail, tokens.typography.callout, { color: palette.mutedText }]}>{detail}</Text> : null}
      {status ? <StatusLabel label={status} tone={statusTone} /> : reserveStatus ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={styles.reserved}>
          <StatusLabel label={reserveStatus} tone="neutral" />
        </View>
      ) : null}
      {children}
    </>
  );
  const style = { ...elevation.card, ...(selected ? { backgroundColor: palette.infoBg, borderColor: palette.action } : null), borderRadius: tokens.radius.card, minHeight: tokens.size.minimumOperationalRow };
  return (
    <EnterTransition>
      {onPress ? (
        <MotionPressable accessibilityRole="button" accessibilityState={{ selected }} {...(actionLabel ? { accessibilityHint: actionLabel } : {})} onPress={onPress} style={({ pressed }) => [styles.card, styles.pressable, style, pressed && { borderColor: palette.action }]} testID={testID}>
          <View style={styles.content}>{content}</View>
          <Ionicons accessible={false} color={palette.mutedText} name={I18nManager.isRTL ? 'chevron-back' : 'chevron-forward'} size={20} />
        </MotionPressable>
      ) : <View accessibilityRole="summary" style={[styles.card, style]} testID={testID}>{content}</View>}
    </EnterTransition>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, gap: 10, padding: 16 },
  content: { flex: 1, gap: 10 },
  pressable: { alignItems: 'center', flexDirection: 'row' },
  detail: { textAlign: 'auto', writingDirection: 'auto' },
  reserved: { opacity: 0 },
  title: { fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
