import { useTranslation } from 'react-i18next';

import { AssetDetail, AssetsBoard } from '@/components/AssetsBoard';
import { ListDetailLayout, useIsListDetail, useListSelection } from '@/components/ListDetailLayout';
import { RuntimeScaffold } from '@/components/RuntimeScaffold';

export default function AssetsRoute() {
  const { t } = useTranslation();
  const listDetail = useIsListDetail();
  const [openId, setOpenId] = useListSelection();
  return (
    <RuntimeScaffold presentation={listDetail ? 'tabFixed' : 'tab'} titleKey="screens.assetsTitle" subtitleKey="screens.assetsSubtitle">
      {listDetail ? (
        <ListDetailLayout
          detail={openId ? <AssetDetail assetId={openId} /> : null}
          list={<AssetsBoard onOpen={setOpenId} selectedId={openId} />}
          placeholder={t('field.listDetail.placeholder')}
          testID="assets-split"
        />
      ) : <AssetsBoard />}
    </RuntimeScaffold>
  );
}
