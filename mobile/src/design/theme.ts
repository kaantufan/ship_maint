import { useColorScheme } from 'react-native';

import tokens from './tokens.json';
import { useUIStore } from '@/store/uiStore';

export type ColorMode = keyof typeof tokens.color;
export type AppPalette = (typeof tokens.color)[ColorMode];

export const useAppTheme = () => {
  const systemMode = useColorScheme();
  const themePreference = useUIStore((state) => state.themePreference);
  const mode: ColorMode = themePreference === 'system'
    ? systemMode === 'dark' ? 'dark' : 'light'
    : themePreference;

  return {
    mode,
    palette: tokens.color[mode],
    tokens,
  };
};
