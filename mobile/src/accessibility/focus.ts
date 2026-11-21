import { AccessibilityInfo, type Text } from 'react-native';

export type AccessibilityFocusTarget = Text | null | undefined;

export function focusAccessibilityTarget(target: AccessibilityFocusTarget): void {
  if (!target) return;
  try {
    AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
  } catch {
    // A detached host ref is non-fatal; RN does not expose native delivery acknowledgement.
  }
}

export function focusFirstAccessibilityTarget(
  targets: readonly AccessibilityFocusTarget[],
): void {
  for (const target of targets) {
    if (!target) continue;
    focusAccessibilityTarget(target);
    return;
  }
}
