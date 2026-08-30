import type { AppStateStatus } from 'react-native';

/**
 * AppState is not always resolved when the runtime starts. Until React Native
 * reports an explicit inactive/background state, operational work may proceed
 * in the foreground.
 */
export function isOperationalForeground(
  state: AppStateStatus | null | undefined,
): boolean {
  return state !== 'inactive' && state !== 'background';
}
