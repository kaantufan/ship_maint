import { StyleSheet, Text, View } from 'react-native';

import { useAppTheme } from '@/design/theme';
import { MotionPressable } from './motion';

export function ActionDock({
  primaryLabel,
  onPrimaryPress,
  primaryTestID,
  primaryDisabled = false,
  primaryBusy = false,
  secondaryLabel,
  onSecondaryPress,
  secondaryTestID,
  secondaryDisabled = false,
}: {
  primaryLabel: string;
  onPrimaryPress(): void;
  primaryTestID: string;
  primaryDisabled?: boolean;
  primaryBusy?: boolean;
  secondaryLabel?: string | undefined;
  onSecondaryPress?: (() => void) | undefined;
  secondaryTestID?: string | undefined;
  secondaryDisabled?: boolean;
}) {
  const { palette, tokens } = useAppTheme();
  return (
    <View style={styles.container} testID="action-dock">
      <MotionPressable
        accessibilityState={{ disabled: primaryDisabled, busy: primaryBusy }}
        busy={primaryBusy}
        disabled={primaryDisabled}
        onPress={onPrimaryPress}
        style={({ pressed }) => [styles.primary, {
          backgroundColor: pressed ? palette.focus : palette.action,
          minHeight: Math.max(56, tokens.size.minimumOperationalRow),
          opacity: primaryDisabled || primaryBusy ? 0.55 : 1,
        }]}
        testID={primaryTestID}
      >
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.primaryLabel, { color: palette.onAction }]}>
          {primaryLabel}
        </Text>
      </MotionPressable>
      {secondaryLabel && onSecondaryPress && secondaryTestID ? (
        <MotionPressable
          accessibilityState={{ disabled: secondaryDisabled }}
          disabled={secondaryDisabled}
          onPress={onSecondaryPress}
          style={[styles.secondary, { borderColor: palette.border, minHeight: tokens.size.minimumTouchTarget, opacity: secondaryDisabled ? 0.55 : 1 }]}
          testID={secondaryTestID}
        >
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.secondaryLabel, { color: palette.text }]}>
            {secondaryLabel}
          </Text>
        </MotionPressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 8, paddingTop: 4 },
  primary: { alignItems: 'center', borderRadius: 24, justifyContent: 'center', paddingHorizontal: 16 },
  primaryLabel: { fontSize: 16, fontWeight: '800', textAlign: 'center' },
  secondary: { alignItems: 'center', borderRadius: 24, borderWidth: 1, justifyContent: 'center', paddingHorizontal: 16 },
  secondaryLabel: { fontSize: 16, fontWeight: '800', textAlign: 'center' },
});
