import { DeviceRecoveryPanel } from '@/components/DeviceRecoveryPanel';
import { RuntimeScaffold } from '@/components/RuntimeScaffold';

export default function DevicesRoute() {
  return (
    <RuntimeScaffold presentation="stack" titleKey="screens.devicesTitle" subtitleKey="screens.devicesSubtitle">
      <DeviceRecoveryPanel />
    </RuntimeScaffold>
  );
}
