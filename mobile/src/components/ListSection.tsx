import Ionicons from '@expo/vector-icons/Ionicons';
import { Children, isValidElement, useState, type ComponentProps, type ReactNode } from 'react';
import { I18nManager, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';

import { useAppTheme } from '@/design/theme';
import { MotionPressable } from './motion';

type IconName = ComponentProps<typeof Ionicons>['name'];

export function ListSection({ title, footer, testID, bare = false, radioGroup, children }: {
  title?: string;
  footer?: string;
  testID?: string;
  // Title and footer around content that brings its own surface (a card), instead of the grouped row surface.
  bare?: boolean;
  // Forces the radio-group semantics when the rows are wrapper components whose props do not expose `role`.
  radioGroup?: boolean;
  children: ReactNode;
}) {
  const { palette, tokens } = useAppTheme();
  const rows = Children.toArray(children);
  // A section made only of radio rows is one radio group for assistive tech.
  const isRadioGroup = radioGroup ?? (rows.length > 0 && rows.every((row) => isValidElement<{ role?: string }>(row) && row.props.role === 'radio'));
  return (
    <View style={styles.section} testID={testID}>
      {title ? (
        <Text
          accessibilityRole="header"
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.title, { color: palette.mutedText }]}
        >
          {title}
        </Text>
      ) : null}
      {bare ? children : (
        <View
          {...(isRadioGroup ? { accessibilityRole: 'radiogroup' as const } : {})}
          style={[styles.group, { backgroundColor: palette.surfaceAlt, borderRadius: tokens.radius.card }]}
        >
          {rows.map((row, index) => (
            <View key={index}>
              {index > 0 ? <View style={[styles.separator, { backgroundColor: palette.border }]} /> : null}
              {row}
            </View>
          ))}
        </View>
      )}
      {footer ? (
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.footer, { color: palette.mutedText }]}>
          {footer}
        </Text>
      ) : null}
    </View>
  );
}

export function ListRow({
  title,
  subtitle,
  value,
  icon,
  onPress,
  role = 'button',
  selected = false,
  disabled = false,
  disabledReason,
  trailing,
  testID,
}: {
  title: string;
  subtitle?: string | null;
  value?: string | null;
  icon?: IconName;
  onPress?(): unknown;
  role?: 'button' | 'radio';
  selected?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  trailing?: ReactNode;
  testID: string;
}) {
  const { palette, tokens } = useAppTheme();
  const [focused, setFocused] = useState(false);
  const textColor = disabled ? palette.disabledText : palette.text;
  const mutedColor = disabled ? palette.disabledText : palette.mutedText;
  const radio = role === 'radio';
  const body = (
    <>
      {icon ? <Ionicons accessible={false} color={disabled ? palette.disabledText : palette.action} name={icon} size={22} /> : null}
      <View style={styles.copy}>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.rowTitle, { color: textColor }]}>{title}</Text>
        {subtitle ? <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.subtitle, { color: mutedColor }]}>{subtitle}</Text> : null}
        {disabled && disabledReason ? <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.subtitle, { color: palette.mutedText }]}>{disabledReason}</Text> : null}
      </View>
      {value ? <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.value, { color: mutedColor }]}>{value}</Text> : null}
      {trailing}
      {radio ? (
        <Ionicons accessible={false} color={selected && !disabled ? palette.action : mutedColor} name={selected ? 'radio-button-on' : 'radio-button-off'} size={22} />
      ) : onPress ? (
        <Ionicons accessible={false} color={mutedColor} name={I18nManager.isRTL ? 'chevron-back' : 'chevron-forward'} size={20} />
      ) : null}
    </>
  );
  const style = { minHeight: tokens.size.minimumOperationalRow };
  return onPress || radio ? (
    <MotionPressable
      accessibilityRole={role}
      accessibilityState={radio ? { checked: selected, disabled } : { disabled }}
      disabled={disabled}
      onBlur={() => setFocused(false)}
      onFocus={() => setFocused(true)}
      onPress={() => { void Promise.resolve(onPress?.()).catch(() => undefined); }}
      style={[styles.row, style, focused && { borderColor: palette.focus, borderWidth: tokens.accessibility.focusIndicatorWidth }]}
      testID={testID}
    >
      {body}
    </MotionPressable>
  ) : <View style={[styles.row, style]} testID={testID}>{body}</View>;
}

const styles = StyleSheet.create({
  copy: { flex: 1, gap: 2 },
  footer: { fontSize: 13, lineHeight: 18, paddingHorizontal: 4, textAlign: 'auto', writingDirection: 'auto' },
  group: { overflow: 'hidden' },
  row: { alignItems: 'center', flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  rowTitle: { fontSize: 17, fontWeight: '600', lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  section: { gap: 8 },
  separator: { height: StyleSheet.hairlineWidth },
  subtitle: { fontSize: 15, lineHeight: 20, textAlign: 'auto', writingDirection: 'auto' },
  title: { fontSize: 13, fontWeight: '700', lineHeight: 18, paddingHorizontal: 4, textAlign: 'auto', writingDirection: 'auto' },
  value: { fontSize: 15, lineHeight: 20, textAlign: 'auto', writingDirection: 'auto' },
});
