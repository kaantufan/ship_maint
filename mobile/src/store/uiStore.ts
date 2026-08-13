import { create } from 'zustand';

export type ThemePreference = 'system' | 'light' | 'dark';

interface UIState {
  themePreference: ThemePreference;
  setThemePreference: (preference: ThemePreference) => void;
}

export const useUIStore = create<UIState>((set) => ({
  themePreference: 'system',
  setThemePreference: (themePreference) => set({ themePreference }),
}));
