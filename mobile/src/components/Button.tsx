import Ionicons from '@expo/vector-icons/Ionicons';
import { useState, type ComponentProps } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';

import { useAppTheme } from '@/design/theme';
import { MotionPressable } from './motion';

// primary: tint fill. secondary: neutral fill. tertiary: plain tint text. destructive is the soft red tint
// (arming an irreversible action); danger is the filled confirmation.
export type ButtonVariant = 'primary' | 'secondary' | 'tertiary' | 'destructive' | 'danger';

export function Button({
  label,
  onPress,
  testID,
  variant = 'secondary',
  disabled = false,
  busy = false,
  showSpinner = false,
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
  // While busy, replace the icon with a spinner next to the (busy) label.
  showSpinner?: boolean;
  // Shown as caption text under the button while it is disabled, so the user learns what unblocks it.
  disabledReason?: string | null | undefined;
  icon?: ComponentProps<typeof Ionicons>['name'];
  iconOnly?: boolean;
  accessibilityLabel?: string | undefined;
  onPressIn?: (() => void) | undefined;
  onError?: (() => void) | undefined;
  // Operational (field-work) actions use the 54pt button height instead of the 48pt touch target.
  operational?: boolean;
}) {
  const { palette, tokens, elevation } = useAppTheme();
  const [focused, setFocused] = useState(false);
  const inactive = disabled || busy;
  // Busy labels ("Creating…") are status text, so they stay at full text contrast; only truly disabled labels are muted.
  const colors = inactive
    ? { background: palette.disabledBg, text: disabled ? palette.disabledText : palette.text }
    : {
        primary: { background: palette.action, text: palette.onAction },
        secondary: { background: palette.fill, text: palette.text },
        tertiary: { background: 'transparent', text: palette.actionText },
        destructive: { background: palette.criticalBg, text: palette.critical },
        danger: { background: palette.criticalFill, text: palette.onAction },
      }[variant];
  const minHeight = operational || variant === 'primary' ? tokens.size.button : tokens.size.minimumTouchTarget;
  // Without onError the caller owns failures: a throw or rejection propagates exactly as it would from a bare handler.
  const reportError = () => {
    try { onError?.(); } catch { /* error reporting must never raise a second failure */ }
  };
  const press = () => {
    if (!onError) {
      void onPress();
      return;
    }
    try {
      Promise.resolve(onPress()).catch(reportError);
    } catch {
      reportError();
    }
  };
  return (
    <View>
      <MotionPressable
        {...(accessibilityLabel || iconOnly ? { accessibilityLabel: accessibilityLabel ?? label } : {})}
        {...(disabled && disabledReason ? { accessibilityHint: disabledReason } : {})}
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
          borderColor: palette.focus,
          borderRadius: tokens.radius.control,
          borderWidth: focused ? tokens.accessibility.focusIndicatorWidth : 0,
          minHeight,
          minWidth: iconOnly ? minHeight : tokens.size.minimumTouchTarget,
          paddingHorizontal: iconOnly ? 0 : 16,
        }, variant === 'primary' && !inactive ? elevation.raised : null]}
        testID={testID}
      >
        {busy && showSpinner ? <ActivityIndicator color={colors.text} /> : icon ? <Ionicons accessible={false} color={colors.text} name={icon} size={20} /> : null}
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
  button: { alignItems: 'center', flexDirection: 'row', gap: 8, justifyContent: 'center', paddingVertical: 8 },
  label: { flexShrink: 1, fontSize: 17, fontWeight: '600', letterSpacing: -0.2, lineHeight: 22, textAlign: 'center', writingDirection: 'auto' },
  reason: { fontSize: 13, lineHeight: 18, paddingTop: 4, textAlign: 'auto', writingDirection: 'auto' },
});
