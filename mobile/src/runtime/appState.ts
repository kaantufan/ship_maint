import type { AppStateStatus } from 'react-native';

/**
 * AppState is not always resolved when the runtime starts. Until React Native
 * reports an explicit background state, operational work may proceed in the
 * foreground.
 *
 * `inactive` is deliberately still foreground: iOS reports it for system
 * alerts (permission prompts), the Face ID sheet, Control Center and document
 * pickers, none of which leave the app. The app-switcher snapshot is taken on
 * `background`, which still locks; ScreenProtectionBoundary additionally hides
 * content on `inactive`.
 */
export function isOperationalForeground(
  state: AppStateStatus | null | undefined,
): boolean {
  return state !== 'background';
}
