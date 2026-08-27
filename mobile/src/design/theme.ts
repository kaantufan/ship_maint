import { useColorScheme } from 'react-native';
import type { ReduceMotion } from 'react-native-reanimated';

import tokens from './tokens.json';
import { useUIStore } from '@/store/uiStore';
import type { MotionPreference, ThemePreference } from '@/store/settingsPersistence';

export type ColorMode = keyof typeof tokens.color;
export type AppPalette = (typeof tokens.color)[ColorMode];

export const resolveColorMode = (
  preference: ThemePreference,
  systemMode: ReturnType<typeof useColorScheme>,
): ColorMode => preference === 'system'
  ? systemMode === 'dark' ? 'dark' : 'light'
  : preference;

export const toReanimatedReduceMotion = (preference: MotionPreference): ReduceMotion => (
  preference === 'reduce' ? 'always' : 'system'
) as ReduceMotion;

export const useAppTheme = () => {
  const systemMode = useColorScheme();
  const themePreference = useUIStore((state) => state.themePreference);
  const mode = resolveColorMode(themePreference, systemMode);

  return {
    mode,
    palette: tokens.color[mode],
    tokens,
  };
};
