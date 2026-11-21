import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AccountSettingsCard } from '@/components/AccountSettingsCard';
import i18n from '@/i18n';
import { useUIStore } from '@/store/uiStore';

const mockStorageSetItemSync = jest.fn((_key: string, _value: string): void => undefined);
const mockRecordSettingsDiagnostic = jest.fn();

jest.mock('expo-sqlite/kv-store', () => ({
  SQLiteStorage: jest.fn(() => ({
    getItemSync: () => JSON.stringify({ version: 1, locale: 'ar', themePreference: 'dark', motionPreference: 'reduce' }),
    setItemSync: (key: string, value: string) => mockStorageSetItemSync(key, value),
  })),
}));

jest.mock('@/e2e/developmentE2e', () => ({
  recordDevelopmentE2eSettingsDiagnostic: (...args: unknown[]) => mockRecordSettingsDiagnostic(...args),
}));

test('diagnostic throws cannot alter locale/theme persistence failures or checked state', async () => {
  mockRecordSettingsDiagnostic.mockImplementation(() => { throw new Error('diagnostic I/O failed'); });
  mockStorageSetItemSync.mockImplementation(() => { throw new Error('settings write failed'); });
  await act(async () => { await i18n.changeLanguage('ar'); });
  const priorTheme = useUIStore.getState().themePreference;
  const view = render(<AccountSettingsCard />);

  fireEvent.press(view.getByTestId('settings-language-row'));
  await act(async () => { fireEvent.press(view.getByTestId('settings-locale-en')); });
  await waitFor(() => expect(view.getByTestId('account-settings-error')).toBeTruthy());
  expect(i18n.language).toBe('ar');
  expect(view.getByTestId('settings-locale-ar').props.accessibilityState.checked).toBe(true);

  await act(async () => { fireEvent.press(view.getByTestId('settings-theme-light')); });
  expect(useUIStore.getState().themePreference).toBe(priorTheme);
  expect(view.getByTestId('settings-theme-dark').props.accessibilityState.checked).toBe(true);
  expect(view.getByTestId('account-settings-error')).toBeTruthy();
  expect(mockRecordSettingsDiagnostic).toHaveBeenCalledWith({ event: 'LOCALE_PRESS' });
  expect(mockRecordSettingsDiagnostic).toHaveBeenCalledWith({ event: 'THEME_PRESS' });
});
