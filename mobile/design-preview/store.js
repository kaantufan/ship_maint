import { create } from 'zustand';
export const useUIStore = create((set) => ({
  themePreference: 'light', motionPreference: 'reduce', settingsErrorCode: null,
  setThemePreference: (themePreference) => set({ themePreference }),
}));
