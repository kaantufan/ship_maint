import React from 'react';
import { act, render } from '@testing-library/react-native';
import { I18nManager } from 'react-native';

import { AppScaffold } from '@/components/AppScaffold';
import i18n, {
  changeAppLocale,
  getLocaleDirectionStatus,
  prepareNativeDirection,
} from '@/i18n';
import { getNativeTabRoutes } from '@/navigation/tabRoutes';

jest.mock('expo-sqlite/kv-store', () => ({
  SQLiteStorage: jest.fn(() => ({
    getItemSync: jest.fn(() => null),
    setItemSync: jest.fn(),
  })),
}));

const directionCases = [
  { deviceRTL: false, languageTag: 'ar', requestedRTL: true, requiresRestart: true },
  { deviceRTL: true, languageTag: 'ar', requestedRTL: true, requiresRestart: false },
  { deviceRTL: false, languageTag: 'en', requestedRTL: false, requiresRestart: false },
  { deviceRTL: true, languageTag: 'en', requestedRTL: false, requiresRestart: true },
] as const;

afterEach(() => {
  jest.restoreAllMocks();
});

test.each(directionCases)(
  'prepareNativeDirection maps deviceRTL=$deviceRTL and $languageTag to deterministic native calls',
  ({ deviceRTL, languageTag, requestedRTL, requiresRestart }) => {
    jest.replaceProperty(I18nManager, 'isRTL', deviceRTL);
    const allowRTL = jest.spyOn(I18nManager, 'allowRTL').mockImplementation();
    const forceRTL = jest.spyOn(I18nManager, 'forceRTL').mockImplementation();

    const status = prepareNativeDirection(languageTag);

    expect(status).toMatchObject({ nativeRTL: deviceRTL, requestedRTL, requiresRestart });
    expect(allowRTL).toHaveBeenCalledTimes(1);
    expect(allowRTL).toHaveBeenCalledWith(requestedRTL);
    expect(forceRTL).toHaveBeenCalledTimes(1);
    expect(forceRTL).toHaveBeenCalledWith(requestedRTL);
  }
);

test.each(directionCases)(
  'changeAppLocale maps deviceRTL=$deviceRTL and $languageTag to deterministic native calls',
  async ({ deviceRTL, languageTag, requestedRTL, requiresRestart }) => {
    jest.replaceProperty(I18nManager, 'isRTL', deviceRTL);
    const allowRTL = jest.spyOn(I18nManager, 'allowRTL').mockImplementation();
    const forceRTL = jest.spyOn(I18nManager, 'forceRTL').mockImplementation();

    let status: Awaited<ReturnType<typeof changeAppLocale>> | undefined;
    await act(async () => {
      status = await changeAppLocale(languageTag);
    });

    expect(status).toMatchObject({ nativeRTL: deviceRTL, requestedRTL, requiresRestart });
    expect(allowRTL).toHaveBeenCalledTimes(1);
    expect(allowRTL).toHaveBeenCalledWith(requestedRTL);
    expect(forceRTL).toHaveBeenCalledTimes(1);
    expect(forceRTL).toHaveBeenCalledWith(requestedRTL);
  }
);

test('native RTL state is the single direction source and restart is reported honestly', () => {
  expect(getLocaleDirectionStatus('ar', false)).toEqual({
    locale: 'ar',
    nativeRTL: false,
    requestedRTL: true,
    requiresRestart: true,
  });
  expect(getLocaleDirectionStatus('ar', true).requiresRestart).toBe(false);
  expect(getLocaleDirectionStatus('en', true).requiresRestart).toBe(true);
});

test('tab configuration stays logical because native navigation performs mirroring', () => {
  expect(getNativeTabRoutes().map(({ id }) => id)).toEqual([
    'my-work',
    'work',
    'assets',
    'inbox',
    'more',
  ]);
});

test('global chrome renders an honest restart notice when locale and native direction differ', async () => {
  await act(async () => i18n.changeLanguage('ar'));
  const view = render(React.createElement(AppScaffold, {
    titleKey: 'screens.myWorkTitle',
    subtitleKey: 'screens.myWorkSubtitle',
  }));

  expect(view.getByTestId('native-direction-restart')).toHaveTextContent(
    'أعد تشغيل التطبيق لتطبيق اتجاه القراءة المحدد.'
  );
  view.unmount();
  await act(async () => i18n.changeLanguage('en'));
});
