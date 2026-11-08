import { MoreSecuritySection } from '@/components/MorePanel';
import { RuntimeScaffold } from '@/components/RuntimeScaffold';

export default function MoreSecurityRoute() {
  return (
    <RuntimeScaffold presentation="stack" titleKey="screens.securityTitle" subtitleKey="screens.moreSubtitle">
      <MoreSecuritySection />
    </RuntimeScaffold>
  );
}
