import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { ListDetailLayout, useIsListDetail, useListSelection } from '@/components/ListDetailLayout';
import { RuntimeScaffold } from '@/components/RuntimeScaffold';
import { ApprovalsList, WorkOrderDetail } from '@/components/WorkBoard';

export default function ApprovalsRoute() {
  const { t } = useTranslation();
  const router = useRouter();
  const listDetail = useIsListDetail();
  const [openId, setOpenId] = useListSelection();
  return (
    <RuntimeScaffold presentation={listDetail ? 'tabFixed' : 'tab'} titleKey="screens.workTitle" subtitleKey="screens.workSubtitle">
      {listDetail ? (
        <ListDetailLayout
          detail={openId ? <WorkOrderDetail mode="review" workOrderId={openId} /> : null}
          list={<ApprovalsList onOpen={setOpenId} selectedId={openId} />}
          pinnedDetail
          placeholder={t('field.listDetail.placeholder')}
          testID="approvals-split"
        />
      ) : (
        <ApprovalsList onOpen={(recordId) => router.push({ pathname: '/(tabs)/work/[recordId]', params: { recordId } })} />
      )}
    </RuntimeScaffold>
  );
}
