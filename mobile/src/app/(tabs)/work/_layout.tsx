import { Stack } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useTabStackScreenOptions } from '@/navigation/stackScreenOptions';

export default function ApprovalsLayout() {
  const { t } = useTranslation();
  return (
    <Stack screenOptions={useTabStackScreenOptions()}>
      <Stack.Screen name="index" options={{ title: t('navigation.approvals') }} />
      <Stack.Screen name="[recordId]" options={{ title: t('screens.reviewTitle') }} />
    </Stack>
  );
}
