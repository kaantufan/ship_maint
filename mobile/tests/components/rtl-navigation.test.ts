import React from 'react';
import { act, render } from '@testing-library/react-native';

import { AppScaffold } from '@/components/AppScaffold';
import i18n, { getLocaleDirectionStatus } from '@/i18n';
import { getNativeTabRoutes } from '@/navigation/tabRoutes';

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
