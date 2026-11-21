import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps } from 'react';
import { StyleSheet } from 'react-native';
import { AppText as Text } from './AppText';

import { useAppTheme } from '@/design/theme';
import { StateTransition } from './motion';

type IconName = ComponentProps<typeof Ionicons>['name'];

interface StatusLabelProps {
  label: string;
  tone: 'neutral' | 'active' | 'warning' | 'critical' | 'success';
  icon?: IconName;
  // Spoken label when the visible one is shortened; defaults to `label`.
  accessibilityLabel?: string;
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
export function StatusLabel({ label, tone, icon, accessibilityLabel, testID }: StatusLabelProps) {
  const { palette, tokens } = useAppTheme();
  const { color, background } = {
    neutral: { color: palette.neutralText, background: palette.neutralBg },
    active: { color: palette.actionPressed, background: palette.infoBg },
    warning: { color: palette.warning, background: palette.warningBg },
    critical: { color: palette.critical, background: palette.criticalBg },
    success: { color: palette.success, background: palette.successBg },
  }[tone];

  return (
    // The chip eases between states (a retry becoming "Saved to server") instead of snapping.
    <StateTransition
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole="text"
      stateKey={`${tone}:${label}`}
      style={[styles.container, { backgroundColor: background, borderRadius: tokens.radius.pill }]}
      testID={testID}
    >
      <Ionicons accessible={false} color={color} name={icon ?? TONE_ICONS[tone]} size={tone === 'neutral' && !icon ? 8 : 14} />
      <Text
        allowFontScaling
        maxFontSizeMultiplier={tokens.type.maximumScale}
        style={[styles.label, { color }]}
      >
        {label}
      </Text>
    </StateTransition>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    flexDirection: 'row',
    flexShrink: 1,
    gap: 5,
    maxWidth: '100%',
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  label: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
    textAlign: 'auto',
    writingDirection: 'auto',
  },
});
