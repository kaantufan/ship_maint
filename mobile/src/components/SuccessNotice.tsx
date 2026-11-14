import Ionicons from '@expo/vector-icons/Ionicons';
import { StyleSheet, View } from 'react-native';

import { useAppTheme } from '@/design/theme';
import { AppText as Text } from './AppText';
import { EnterTransition, PulseRing, ScaleIn } from './motion';

// Inline confirmation of something that has already happened. The caller words it honestly (on this device vs
// received by the server); the check icon plus a tinted surface means it never relies on colour alone.
// The check scales in with one soft ring pulse; both are still under Reduce Motion.
export function SuccessNotice({ message, testID }: { message: string; testID?: string }) {
  const { palette, tokens } = useAppTheme();
  return (
    <EnterTransition
      accessibilityLiveRegion="polite"
      accessibilityRole="summary"
      style={[styles.box, { backgroundColor: palette.successBg, borderRadius: tokens.radius.card }]}
      {...(testID ? { testID } : {})}
    >
      <View style={styles.mark}>
        <PulseRing style={[styles.ring, { borderColor: palette.successFill }]} />
        <ScaleIn>
          <Ionicons accessible={false} color={palette.success} name="checkmark-circle" size={24} />
        </ScaleIn>
      </View>
      <Text
        maxFontSizeMultiplier={tokens.type.maximumScale}
        style={[styles.message, tokens.typography.callout, { color: palette.text }]}
      >
        {message}
      </Text>
    </EnterTransition>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', flexDirection: 'row', gap: 12, minHeight: 48, padding: 12 },
  mark: { alignItems: 'center', height: 24, justifyContent: 'center', width: 24 },
  message: { flex: 1, fontWeight: '600', textAlign: 'auto', writingDirection: 'auto' },
  ring: { borderRadius: 12, borderWidth: 2, height: 24, position: 'absolute', width: 24 },
});
