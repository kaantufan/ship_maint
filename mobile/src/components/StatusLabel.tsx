import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps } from 'react';
import { StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';

import { useAppTheme } from '@/design/theme';

type IconName = ComponentProps<typeof Ionicons>['name'];

interface StatusLabelProps {
  label: string;
  tone: 'neutral' | 'active' | 'warning' | 'critical' | 'success';
  icon?: IconName;
  testID?: string;
}

const TONE_ICONS: Record<StatusLabelProps['tone'], IconName> = {
  neutral: 'ellipse',
  active: 'information-circle',
  warning: 'alert-circle',
  critical: 'warning',
  success: 'checkmark-circle',
};

// Status chip: tonal background plus a tone icon, so state never relies on colour alone.
export function StatusLabel({ label, tone, icon, testID }: StatusLabelProps) {
  const { palette, tokens } = useAppTheme();
  const { color, background } = {
    neutral: { color: palette.mutedText, background: palette.neutralBg },
    active: { color: palette.action, background: palette.infoBg },
    warning: { color: palette.warning, background: palette.warningBg },
    critical: { color: palette.critical, background: palette.criticalBg },
    success: { color: palette.success, background: palette.successBg },
  }[tone];

  return (
    <View
      accessibilityLabel={label}
      accessibilityRole="text"
      style={[styles.container, { backgroundColor: background, borderRadius: tokens.radius.pill }]}
      testID={testID}
    >
      <Ionicons accessible={false} color={color} name={icon ?? TONE_ICONS[tone]} size={tone === 'neutral' && !icon ? 10 : 16} />
      <Text
        allowFontScaling
        maxFontSizeMultiplier={tokens.type.maximumScale}
        style={[styles.label, { color: palette.text }]}
      >
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    flexDirection: 'row',
    flexShrink: 1,
    gap: 6,
    maxWidth: '100%',
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  label: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '700',
    lineHeight: 18,
    textAlign: 'auto',
    writingDirection: 'auto',
  },
});
