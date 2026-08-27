import { AccessibilityInfo, findNodeHandle, type Text } from 'react-native';

export type AccessibilityFocusTarget = Text | null | undefined;

export function focusAccessibilityTarget(target: AccessibilityFocusTarget): boolean {
  if (!target) return false;
  try {
    const node = findNodeHandle(target);
    if (node === null) return false;
    AccessibilityInfo.setAccessibilityFocus(node);
    return true;
  } catch {
    return false;
  }
}

export function focusFirstAccessibilityTarget(
  targets: readonly AccessibilityFocusTarget[],
): boolean {
  for (const target of targets) {
    if (focusAccessibilityTarget(target)) return true;
  }
  return false;
}
