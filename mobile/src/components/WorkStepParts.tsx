import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps, ReactNode, Ref } from 'react';
import { StyleSheet, TextInput, View, type Text as RNText, type TextInputProps } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { AppText as Text } from './AppText';
import { MotionPressable, ScaleIn } from './motion';

type IconName = ComponentProps<typeof Ionicons>['name'];

// Top bar of a work step: the close control, the work title with "Step n of m", and the local-save pill.
// The pill keeps its space while a save is in flight or has failed (the runner shows that state itself), so nothing reflows.
export function WorkTopBar({ title, progress, progressRef, saved, closeControl }: {
  title: string;
  progress?: string | undefined;
  progressRef?: Ref<RNText> | undefined;
  saved: boolean;
  closeControl?: ReactNode;
}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const pill = (
    <View style={[styles.pill, { backgroundColor: palette.surface, borderRadius: tokens.radius.pill }]}>
      <Ionicons accessible={false} color={palette.successFill} name="checkmark" size={14} />
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.pillLabel, tokens.typography.caption, { color: palette.success }]}>
        {t('states.saved.label')}
      </Text>
    </View>
  );
  return (
    <View style={styles.topBar} testID="work-top-bar">
      {closeControl}
      <View style={styles.topCenter}>
        <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} numberOfLines={1} style={[styles.topTitle, tokens.typography.subhead, { color: palette.text }]}>
          {title}
        </Text>
        {progress ? (
          <Text
            accessibilityLiveRegion="polite"
            maxFontSizeMultiplier={tokens.type.maximumScale}
            {...(progressRef ? { ref: progressRef } : {})}
            style={[styles.topProgress, tokens.typography.footnote, { color: palette.mutedText }]}
            testID="guided-progress"
          >
            {progress}
          </Text>
        ) : null}
      </View>
      {saved ? (
        <View accessible accessibilityLabel={t('workExecution.guided.savedLocally')} testID="guided-saved">{pill}</View>
      ) : (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={styles.reserved}>{pill}</View>
      )}
    </View>
  );
}

// A checkbox row inside a grouped list: icon tile, label and a trailing check that scales in.
export function ToggleRow({ icon, label, checked, disabled, onPress, testID }: {
  icon: IconName;
  label: string;
  checked: boolean;
  disabled: boolean;
  onPress(): void;
  testID: string;
}) {
  const { palette, tokens } = useAppTheme();
  return (
    <MotionPressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.toggle, { minHeight: tokens.size.minimumOperationalRow }]}
      testID={testID}
    >
      <View style={[styles.iconTile, { backgroundColor: palette.infoBg }]}>
        <Ionicons accessible={false} color={palette.action} name={icon} size={18} />
      </View>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.toggleLabel, tokens.typography.body, { color: palette.text }]}>{label}</Text>
      {checked ? (
        <ScaleIn>
          <Ionicons accessible={false} color={palette.action} name="checkmark-circle" size={26} />
        </ScaleIn>
      ) : <Ionicons accessible={false} color={palette.tertiary} name="ellipse-outline" size={26} />}
    </MotionPressable>
  );
}

// A text field row inside a grouped list (56pt, or 96pt for a note); the surface is the group's, so there is no hard border.
export function FieldInput({ icon, multiline = false, style, ...props }: TextInputProps & { icon?: IconName }) {
  const { palette, tokens } = useAppTheme();
  return (
    <View style={styles.field}>
      {icon ? (
        <View style={[styles.iconTile, multiline ? styles.iconTop : null, { backgroundColor: palette.infoBg }]}>
          <Ionicons accessible={false} color={palette.action} name={icon} size={18} />
        </View>
      ) : null}
      <TextInput
        maxFontSizeMultiplier={tokens.type.maximumScale}
        multiline={multiline}
        placeholderTextColor={palette.mutedText}
        selectionColor={palette.action}
        style={[styles.input, tokens.typography.body, { color: palette.text, minHeight: multiline ? 96 : tokens.size.field }, multiline ? styles.multiline : null, style]}
        {...props}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  field: { alignItems: 'center', flexDirection: 'row', gap: 12, paddingHorizontal: 14 },
  iconTile: { alignItems: 'center', borderRadius: 8, height: 32, justifyContent: 'center', width: 32 },
  iconTop: { alignSelf: 'flex-start', marginTop: 12 },
  input: { flex: 1, paddingVertical: 8, textAlign: 'auto', writingDirection: 'auto' },
  multiline: { paddingTop: 14, textAlignVertical: 'top' },
  pill: { alignItems: 'center', flexDirection: 'row', flexShrink: 0, gap: 4, height: 28, paddingHorizontal: 9 },
  pillLabel: { fontWeight: '600', textAlign: 'auto', writingDirection: 'auto' },
  reserved: { opacity: 0 },
  toggle: { alignItems: 'center', flexDirection: 'row', gap: 12, paddingEnd: 12, paddingStart: 14, paddingVertical: 8 },
  toggleLabel: { flex: 1, textAlign: 'auto', writingDirection: 'auto' },
  topBar: { alignItems: 'center', flexDirection: 'row', gap: 8, minHeight: 48 },
  topCenter: { alignItems: 'center', flex: 1, minWidth: 0 },
  topProgress: { textAlign: 'center', writingDirection: 'auto' },
  topTitle: { fontWeight: '600', textAlign: 'center', writingDirection: 'auto' },
});
