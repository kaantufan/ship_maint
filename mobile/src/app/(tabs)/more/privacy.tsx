import { MorePrivacySection } from '@/components/MorePanel';
import { RuntimeScaffold } from '@/components/RuntimeScaffold';

export default function MorePrivacyRoute() {
  return (
    <RuntimeScaffold presentation="stack" titleKey="screens.privacyTitle" subtitleKey="screens.moreSubtitle">
      <MorePrivacySection />
    </RuntimeScaffold>
  );
}
