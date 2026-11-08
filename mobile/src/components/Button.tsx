import Ionicons from '@expo/vector-icons/Ionicons';
import { useState, type ComponentProps } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useAppTheme } from '@/design/theme';
import { MotionPressable } from './motion';

export type ButtonVariant = 'primary' | 'secondary' | 'tertiary' | 'destructive';

export function Button({
  label,
  onPress,
  testID,
  variant = 'secondary',
  disabled = false,
  busy = false,
  disabledReason,
  icon,
  iconOnly = false,
  accessibilityLabel,
  onPressIn,
  onError,
  operational = false,
}: {
  label: string;
  onPress(): unknown | Promise<unknown>;
  testID: string;
  variant?: ButtonVariant;
  disabled?: boolean;
  busy?: boolean;
  // Shown as caption text under the button while it is disabled, so the user learns what unblocks it.
  disabledReason?: string | null | undefined;
  icon?: ComponentProps<typeof Ionicons>['name'];
  iconOnly?: boolean;
  accessibilityLabel?: string | undefined;
  onPressIn?: (() => void) | undefined;
  onError?: (() => void) | undefined;
  // Operational (field-work) actions use the 56pt row height instead of the 48pt touch target.
  operational?: boolean;
}) {
  const { palette, tokens } = useAppTheme();
  const [focused, setFocused] = useState(false);
  const inactive = disabled || busy;
  const colors = inactive
    ? { background: palette.disabledBg, border: palette.disabledBg, text: palette.disabledText }
    : {
        primary: { background: palette.action, border: palette.action, text: palette.onAction },
        secondary: { background: palette.surface, border: palette.border, text: palette.action },
        tertiary: { background: 'transparent', border: 'transparent', text: palette.action },
        destructive: { background: 'transparent', border: palette.critical, text: palette.critical },
      }[variant];
  const minHeight = operational ? tokens.size.minimumOperationalRow : tokens.size.minimumTouchTarget;
  const press = () => {
    try {
      Promise.resolve(onPress()).catch(() => onError?.());
    } catch {
      onError?.();
    }
  };

  return (
    <View>
      <MotionPressable
        {...(accessibilityLabel || iconOnly ? { accessibilityLabel: accessibilityLabel ?? label } : {})}
        accessibilityRole="button"
        accessibilityState={{ busy, disabled }}
        busy={busy}
        disabled={disabled}
        onBlur={() => setFocused(false)}
        onFocus={() => setFocused(true)}
        onPress={press}
        {...(onPressIn ? { onPressIn } : {})}
        style={[styles.button, {
          backgroundColor: colors.background,
          borderColor: focused ? palette.focus : colors.border,
          borderRadius: tokens.radius.card,
          borderWidth: focused ? tokens.accessibility.focusIndicatorWidth : 1,
          minHeight,
          minWidth: iconOnly ? minHeight : tokens.size.minimumTouchTarget,
          paddingHorizontal: iconOnly ? 0 : 16,
        }]}
        testID={testID}
      >
        {icon ? <Ionicons accessible={false} color={colors.text} name={icon} size={20} /> : null}
        {iconOnly ? null : (
          <Text
            allowFontScaling
            maxFontSizeMultiplier={tokens.type.maximumScale}
            style={[styles.label, { color: colors.text }]}
          >
            {label}
          </Text>
        )}
      </MotionPressable>
      {disabled && disabledReason ? (
        <Text
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.reason, { color: palette.mutedText }]}
          testID={`${testID}-disabled-reason`}
        >
          {disabledReason}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  button: { alignItems: 'center', flexDirection: 'row', gap: 8, justifyContent: 'center' },
  label: { flexShrink: 1, fontSize: 16, fontWeight: '800', textAlign: 'center', writingDirection: 'auto' },
  reason: { fontSize: 13, lineHeight: 18, paddingTop: 4, textAlign: 'auto', writingDirection: 'auto' },
});
