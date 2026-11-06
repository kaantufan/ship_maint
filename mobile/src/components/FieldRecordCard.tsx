import type { PropsWithChildren } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useAppTheme } from '@/design/theme';
import { StatusLabel } from './StatusLabel';

export function FieldRecordCard({ children, title, detail, status, reserveStatus, onPress, actionLabel, testID }: PropsWithChildren<{
  title: string;
  detail?: string | null | undefined;
  status?: string | null | undefined;
  // Label text whose layout is reserved while `status` is absent, so a status that comes and goes never reflows the controls below the card.
  reserveStatus?: string | undefined;
  onPress?: (() => void) | undefined;
  actionLabel?: string | undefined;
  testID: string;
}>) {
  const { palette, tokens } = useAppTheme();
  const content = (
    <>
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>{title}</Text>
      {detail ? <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.detail, { color: palette.mutedText }]}>{detail}</Text> : null}
      {status ? <StatusLabel label={status} tone="neutral" /> : reserveStatus ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={styles.reserved}>
          <StatusLabel label={reserveStatus} tone="neutral" />
        </View>
      ) : null}
      {children}
      {actionLabel ? <Text style={[styles.action, { color: palette.action }]}>{actionLabel}</Text> : null}
    </>
  );
  const style = { backgroundColor: palette.surface, borderColor: palette.border, minHeight: tokens.size.minimumOperationalRow };
  return onPress ? (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.card, style, pressed && { borderColor: palette.action }]} testID={testID}>
      {content}
    </Pressable>
  ) : <View accessibilityRole="summary" style={[styles.card, style]} testID={testID}>{content}</View>;
}

const styles = StyleSheet.create({
  action: { fontSize: 16, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 16, borderWidth: 1, gap: 10, padding: 16 },
  detail: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  reserved: { opacity: 0 },
  title: { fontSize: 18, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
