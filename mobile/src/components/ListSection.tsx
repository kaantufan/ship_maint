import Ionicons from '@expo/vector-icons/Ionicons';
import { Children, isValidElement, useState, type ComponentProps, type ReactNode } from 'react';
import { I18nManager, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';

import { useAppTheme } from '@/design/theme';
import { MotionPressable } from './motion';

type IconName = ComponentProps<typeof Ionicons>['name'];

// Row padding (14) and, with an icon, the 32pt tile plus its 12pt gap.
const ROW_INSET = 14;
const ROW_ICON_INSET = 58;

export function ListSection({ title, footer, testID, bare = false, radioGroup, iconRows = false, children }: {
  title?: string;
  // Custom rows that lead with an icon tile (and so have no `icon` prop to read) start their hairline at the text column too.
  iconRows?: boolean;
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
          style={[styles.group, { backgroundColor: palette.surface, borderRadius: tokens.radius.card }]}
        >
          {rows.map((row, index) => (
            <View key={index}>
              {/* Inset hairline: it starts at the text column, so it clears the row's icon tile when there is one. */}
              {index > 0 ? <View style={[styles.separator, { backgroundColor: palette.separator, marginStart: iconRows || (isValidElement<{ icon?: IconName }>(row) && row.props.icon) ? ROW_ICON_INSET : ROW_INSET }]} /> : null}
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
  busy = false,
  accessibilityLabel,
  testID,
}: {
  // Overrides the name read from the row text (e.g. "Edit answers: <question>" on a row that shows the answer).
  accessibilityLabel?: string;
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
  // An action in flight: announced as busy and not pressable again until it settles.
  busy?: boolean;
  testID: string;
}) {
  const { palette, tokens } = useAppTheme();
  const [focused, setFocused] = useState(false);
  const textColor = disabled ? palette.disabledText : palette.text;
  const mutedColor = disabled ? palette.disabledText : palette.mutedText;
  const radio = role === 'radio';
  const body = (
    <>
      {icon ? (
        <View style={[styles.iconTile, { backgroundColor: disabled ? palette.neutralBg : palette.infoBg }]}>
          <Ionicons accessible={false} color={disabled ? palette.disabledText : palette.action} name={icon} size={18} />
        </View>
      ) : null}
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
        <Ionicons accessible={false} color={disabled ? palette.disabledText : palette.tertiary} name={I18nManager.isRTL ? 'chevron-back' : 'chevron-forward'} size={16} />
      ) : null}
    </>
  );
  const style = { minHeight: tokens.size.minimumOperationalRow };
  return onPress || radio ? (
    <MotionPressable
      {...(accessibilityLabel ? { accessibilityLabel } : {})}
      accessibilityRole={role}
      accessibilityState={radio ? { checked: selected, disabled } : { disabled, busy }}
      busy={busy}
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
  footer: { fontSize: 13, lineHeight: 18, paddingHorizontal: 16, textAlign: 'auto', writingDirection: 'auto' },
  group: { overflow: 'hidden' },
  iconTile: { alignItems: 'center', borderRadius: 8, height: 32, justifyContent: 'center', width: 32 },
  row: { alignItems: 'center', flexDirection: 'row', gap: 12, paddingEnd: 12, paddingStart: 14, paddingVertical: 12 },
  rowTitle: { fontSize: 17, fontWeight: '400', letterSpacing: -0.2, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  section: { gap: 8 },
  separator: { height: StyleSheet.hairlineWidth },
  subtitle: { fontSize: 15, lineHeight: 20, textAlign: 'auto', writingDirection: 'auto' },
  title: { fontSize: 13, fontWeight: '600', lineHeight: 18, paddingHorizontal: 16, textAlign: 'auto', writingDirection: 'auto' },
  value: { fontSize: 15, lineHeight: 20, textAlign: 'auto', writingDirection: 'auto' },
});
