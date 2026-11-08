import { useRouter } from 'expo-router';

import { DeviceRecoveryPanel } from '@/components/DeviceRecoveryPanel';
import { RuntimeScaffold } from '@/components/RuntimeScaffold';

export default function DevicesRoute() {
  const router = useRouter();
  return (
    <RuntimeScaffold showHeading titleKey="screens.devicesTitle" subtitleKey="screens.devicesSubtitle">
      <DeviceRecoveryPanel onBack={() => router.replace('/(tabs)/more')} />
    </RuntimeScaffold>
  );
}
