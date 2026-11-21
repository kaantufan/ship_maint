import { Stack } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useTabStackScreenOptions } from '@/navigation/stackScreenOptions';

export default function AccountLayout() {
  const { t } = useTranslation();
  return (
    <Stack screenOptions={useTabStackScreenOptions()}>
      <Stack.Screen name="index" options={{ title: t('navigation.account') }} />
      <Stack.Screen name="security" options={{ title: t('screens.securityTitle') }} />
      <Stack.Screen name="privacy" options={{ title: t('screens.privacyTitle') }} />
      <Stack.Screen name="assistant" options={{ title: t('screens.assistantTitle') }} />
      <Stack.Screen name="devices" options={{ title: t('screens.devicesTitle') }} />
    </Stack>
  );
}
