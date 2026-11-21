import type { Ref } from 'react';
import { Text, useWindowDimensions, type TextProps } from 'react-native';

// RN Text that is re-created when the system text size changes. A Dynamic Type change alone leaves every Text with
// unchanged props, so the native layer keeps its stale measurement and rows clip until the app is relaunched; a new
// key makes a fresh Text node that is measured with the new scale. Only the leaf is recreated, never its ancestors.
export function AppText(props: TextProps & { ref?: Ref<Text> }) {
  const { fontScale } = useWindowDimensions();
  return <Text key={fontScale} {...props} />;
}
