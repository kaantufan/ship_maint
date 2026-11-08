import { StyleSheet, View } from 'react-native';

import { useAppTheme } from '@/design/theme';

// Visual bar only: the runner's own progress text carries the spoken "Step x of y".
export function StepProgress({ current, total }: { current: number; total: number }) {
  const { palette } = useAppTheme();
  const ratio = total > 0 ? Math.min(Math.max(current / total, 0), 1) : 0;
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[styles.track, { backgroundColor: palette.border }]}
      testID="step-progress"
    >
      <View style={[styles.fill, { backgroundColor: palette.action, width: `${ratio * 100}%` }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { borderRadius: 3, height: 6 },
  track: { borderRadius: 3, height: 6, overflow: 'hidden', width: '100%' },
});
