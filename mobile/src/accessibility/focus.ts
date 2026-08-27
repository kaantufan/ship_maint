import { AccessibilityInfo, type Text } from 'react-native';

export type AccessibilityFocusTarget = Text | null | undefined;

export function focusAccessibilityTarget(target: AccessibilityFocusTarget): boolean {
  if (!target) return false;
  try {
    AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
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
