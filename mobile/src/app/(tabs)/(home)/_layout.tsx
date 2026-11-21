import { Stack } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useTabStackScreenOptions } from '@/navigation/stackScreenOptions';

export default function HomeLayout() {
  const { t } = useTranslation();
  return (
    <Stack screenOptions={useTabStackScreenOptions()}>
      <Stack.Screen name="index" options={{ title: t('navigation.work') }} />
      <Stack.Screen name="work-order/[recordId]" options={{ title: t('screens.workOrderTitle') }} />
      <Stack.Screen name="request/[recordId]" options={{ title: t('screens.requestTitle') }} />
      <Stack.Screen name="request/new" options={{ title: t('screens.newRequestTitle') }} />
    </Stack>
  );
}
