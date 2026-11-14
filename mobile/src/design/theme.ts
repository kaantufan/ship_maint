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
  const palette = tokens.color[mode];
  const { surface, ...cardShadow } = tokens.elevation[mode].card;
  const { raised, tile, thumb, brand } = tokens.elevation[mode];

  return {
    mode,
    palette,
    tokens,
    // Ready-to-spread View styles. `card` is a borderless white-on-gray surface; the rest are the only soft shadows
    // the system allows: `raised` (primary button), `tile` (selected answer tile), `thumb` (segmented control), `brand` (logo).
    elevation: {
      card: { ...cardShadow, backgroundColor: palette[surface as keyof typeof palette] },
      raised,
      tile,
      thumb,
      brand,
    },
  };
};
