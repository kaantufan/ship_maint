import { RuntimeScaffold } from '@/components/RuntimeScaffold';
import { WorkBoard } from '@/components/WorkBoard';

export default function WorkRoute() {
  return (
    <RuntimeScaffold titleKey="screens.workTitle" subtitleKey="screens.workSubtitle">
      <WorkBoard />
    </RuntimeScaffold>
  );
}
