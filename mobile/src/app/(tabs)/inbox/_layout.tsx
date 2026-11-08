import { Stack } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useTabStackScreenOptions } from '@/navigation/stackScreenOptions';

export default function InboxLayout() {
  const { t } = useTranslation();
  return (
    <Stack screenOptions={useTabStackScreenOptions()}>
      <Stack.Screen name="index" options={{ title: t('navigation.notifications') }} />
      <Stack.Screen name="[recordId]" options={{ title: t('screens.notificationTitle') }} />
    </Stack>
  );
}
