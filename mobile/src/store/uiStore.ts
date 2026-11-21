import { create } from 'zustand';

import {
  initialSettingsLoad,
  persistMotionPreference,
  persistThemePreference,
  type MotionPreference,
  type SettingsErrorCode,
  type SettingsMutationResult,
  type ThemePreference,
} from './settingsPersistence';

export type { MotionPreference, ThemePreference } from './settingsPersistence';

interface UIState {
  themePreference: ThemePreference;
  motionPreference: MotionPreference;
  settingsErrorCode: SettingsErrorCode | null;
  setThemePreference: (preference: ThemePreference) => SettingsMutationResult;
  setMotionPreference: (preference: MotionPreference) => SettingsMutationResult;
}

export const useUIStore = create<UIState>((set) => ({
  themePreference: initialSettingsLoad.settings.themePreference,
  motionPreference: initialSettingsLoad.settings.motionPreference,
  settingsErrorCode: null,
  setThemePreference: (themePreference) => {
    const result = persistThemePreference(themePreference);
    if (result.ok) set({ themePreference, settingsErrorCode: null });
    else set({ settingsErrorCode: result.error.code });
    return result;
  },
  setMotionPreference: (motionPreference) => {
    const result = persistMotionPreference(motionPreference);
    if (result.ok) set({ motionPreference, settingsErrorCode: null });
    else set({ settingsErrorCode: result.error.code });
    return result;
  },
}));
