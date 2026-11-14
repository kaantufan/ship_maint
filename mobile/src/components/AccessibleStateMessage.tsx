import { useEffect, useRef } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';

import { useAppTheme } from '@/design/theme';

export type AccessibleStateTone = 'informational' | 'warning' | 'critical';

export type AccessibleStateMessageProps = Readonly<{
  title: string;
  message: string;
  tone: AccessibleStateTone;
  announcement: 'polite' | 'assertive';
  testID: string;
}>;

const TONE_SYMBOL: Readonly<Record<AccessibleStateTone, string>> = {
  informational: 'i',
  warning: '!',
  critical: '×',
};

export function AccessibleStateMessage({
  announcement,
  message,
  testID,
  title,
  tone,
}: AccessibleStateMessageProps) {
  const { palette, tokens } = useAppTheme();
  const spokenMessage = `${title}. ${message}`;
  const lastSpokenMessage = useRef<string | null>(null);
  const accent = tone === 'critical'
    ? palette.critical
    : tone === 'warning' ? palette.warning : palette.action;
  // Soft tinted panel. Warnings and errors keep a 2pt accent frame (with the icon glyph and the title) so they never rely on colour alone.
  const surface = tone === 'critical' ? palette.criticalBg : tone === 'warning' ? palette.warningBg : palette.surface;

  useEffect(() => {
    if (Platform.OS !== 'ios' || lastSpokenMessage.current === spokenMessage) return;
    lastSpokenMessage.current = spokenMessage;
    try {
      if (typeof AccessibilityInfo.announceForAccessibilityWithOptions === 'function') {
        AccessibilityInfo.announceForAccessibilityWithOptions(spokenMessage, {
          priority: announcement === 'assertive' ? 'high' : 'default',
          queue: announcement === 'polite',
        });
      } else {
        AccessibilityInfo.announceForAccessibility(spokenMessage);
      }
    } catch {
      // The visual and semantic live-region state remains available if native announcement fails.
    }
  }, [announcement, spokenMessage]);

  return (
    <View
      accessibilityLabel={spokenMessage}
      accessibilityLiveRegion={announcement}
      accessibilityRole={announcement === 'assertive' ? 'alert' : 'summary'}
      accessible
      style={[styles.container, { backgroundColor: surface, borderColor: tone === 'informational' ? 'transparent' : accent }]}
      testID={testID}
    >
      <Text
        accessibilityElementsHidden
        allowFontScaling={false}
        importantForAccessibility="no"
        maxFontSizeMultiplier={1}
        style={[styles.icon, { backgroundColor: accent, color: palette.onAction }]}
        testID={`${testID}-icon`}
      >
        {TONE_SYMBOL[tone]}
      </Text>
      <View style={styles.copy}>
        <Text
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.title, { color: palette.text }]}
        >
          {title}
        </Text>
        <Text
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.message, { color: palette.mutedText }]}
        >
          {message}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'flex-start',
    borderRadius: 16,
    borderWidth: 2,
    flexDirection: 'row',
    gap: 12,
    padding: 14,
  },
  copy: { flex: 1, gap: 4 },
  icon: {
    borderRadius: 999,
    fontSize: 16,
    fontWeight: '700',
    height: 28,
    lineHeight: 28,
    overflow: 'hidden',
    textAlign: 'center',
    width: 28,
  },
  message: {
    fontSize: 16,
    lineHeight: 21,
    textAlign: 'auto',
    writingDirection: 'auto',
  },
  title: {
    fontSize: 17,
    fontWeight: '600',
    lineHeight: 22,
    textAlign: 'auto',
    writingDirection: 'auto',
  },
});
