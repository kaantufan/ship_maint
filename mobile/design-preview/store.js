import { create } from 'zustand';
export const useUIStore = create((set) => ({
  themePreference: 'system', motionPreference: 'system', settingsErrorCode: null,
  setThemePreference: (themePreference) => set({ themePreference }),
  setMotionPreference: (motionPreference) => set({ motionPreference }),
}));
