import { AccessibilityInfo, findNodeHandle, type Text } from 'react-native';

export function focusAccountStateHeading(target: Text | null): void {
  const node = findNodeHandle(target);
  if (node !== null) AccessibilityInfo.setAccessibilityFocus(node);
}
