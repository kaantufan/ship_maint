import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { View, Text, Pressable } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import './i18n';
import { AppScaffold } from '../src/components/AppScaffold';
import { AssignedWorkList } from '../src/components/AssignedWorkList';
import { WorkExecutionRunner } from '../src/components/WorkExecutionRunner';
import { MobileSignIn } from '../src/components/MobileSignIn';
import { startDraft } from '../src/features/work-execution/types';
import { useAppTheme } from '../src/design/theme';
import { LocalizedTabLabel, TabSelectionIndicator, resolveTabBarLayout } from '../src/components/NavigationTab';
import routes from '../src/navigation/routes.json';
const work = {
  companyId: '00000000-0000-4000-8000-000000000101', principalId: '00000000-0000-4000-8000-000000000102',
  facilityId: '00000000-0000-4000-8000-000000000103', localId: '00000000-0000-4000-8000-000000000104',
  workOrderId: '00000000-0000-4000-8000-000000000105', authzVersion: 1, baseVersion: '1',
  title: 'Pompa haftalık bakımı', assetName: 'Pompa · P-102', updatedAt: '2026-09-05T09:00:00.000Z',
  checklistItems: [
    { id: 'check-1', description: 'Pompa çevresinde sızıntı var mı?', expectedCompleted: false },
    { id: 'check-2', description: 'Bağlantılar sağlam mı?', expectedCompleted: true },
    { id: 'check-3', description: 'Çalışma sesi normal mi?', expectedCompleted: true },
  ], meteredPartId: null, meterExpectedVersion: null,
};
const items = [work, { ...work, localId: 'work-2', workOrderId: 'work-2', title: 'Yağ seviyesi kontrolü', assetName: 'Kompresör · K-201' }, { ...work, localId: 'work-3', workOrderId: 'work-3', title: 'Filtre temizliği', assetName: 'Havalandırma · H-03' }];
function Preview() {
  const { t } = useTranslation(); const { palette } = useAppTheme();
  const [route, setRoute] = useState(new URLSearchParams(location.search).get('screen') || 'home');
  const [selected, setSelected] = useState(route === 'guided' ? work.localId : null); const [draft, setDraft] = useState(() => route === 'guided' ? startDraft(work, new Date().toISOString()) : null);
  const current = items.find((item) => item.localId === selected) || work;
  return <View style={{ flex: 1, height: '100%' }}>
    <AppScaffold showHeading={!selected} titleKey={route === 'signin' ? 'runtime.signIn.title' : 'screens.myWorkTitle'} subtitleKey={route === 'signin' ? 'runtime.signIn.description' : 'screens.myWorkSubtitle'}
      operationalContext={route === 'signin' ? undefined : { facilityName: 'Merkez Tesis', identityName: 'Örnek Kullanıcı', connection: 'online', lastSuccessfulSync: '2026-09-05T09:00:00.000Z', saveState: draft ? 'pending' : null }}>
      {route === 'signin' ? <MobileSignIn /> : <>
        {!selected ? <AssignedWorkList showSelectionHint={false} workItems={items} selectedWorkLocalId={null} onSelect={(id) => { setSelected(id); setDraft(null); }} /> : <>
          <Pressable accessibilityRole="button" testID="preview-back" onPress={() => { setSelected(null); setDraft(null); }} style={{ minHeight: 48, justifyContent: 'center' }}><Text style={{ color: palette.action, fontSize: 16 }}>{t('assignedWorkList.title')}</Text></Pressable>
          <WorkExecutionRunner initiallyOpened cachedWork={current} initialDraft={draft} role="TECHNICIAN" onDraftChange={(next) => setDraft(next)} onDiscardEvidence={async () => undefined}
            onCaptureCleanupFailure={async () => undefined} onProtectPhoto={async () => { throw new Error('NATIVE_DEVICE_REQUIRED'); }}
            onQueue={async (next) => ({ ...next, status: 'PENDING_EVIDENCE', updatedAt: new Date().toISOString() })} />
        </>}
      </>}
    </AppScaffold>
    {route !== 'signin' ? <View style={{ flexDirection: 'row', backgroundColor: palette.surface, borderTopColor: palette.border, borderTopWidth: 1, ...resolveTabBarLayout({width:innerWidth,height:innerHeight,fontScale:1}) }}>
      {routes.tabs.map((item) => <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={t(item.accessibilityLabelKey)} accessibilityState={{disabled:item.id !== 'my-work',selected:item.id === 'my-work'}} disabled={item.id !== 'my-work'} onPress={() => {setRoute('home');setSelected(null);setDraft(null);}} style={{ flex: 1, minHeight: 48, alignItems: 'center', paddingVertical:5 }}>
        <TabSelectionIndicator selected={item.id === 'my-work'} routeId={item.id} testID={`preview-tab-${item.id}`} />
        <LocalizedTabLabel color={item.id === 'my-work' ? palette.focus : palette.mutedText} labelKey={item.labelKey} testID={`preview-tab-label-${item.id}`} />
      </Pressable>)}
    </View> : null}
  </View>;
}
const previewRoot = import.meta.hot?.data.previewRoot || createRoot(document.getElementById('root'));
if (import.meta.hot) import.meta.hot.data.previewRoot = previewRoot;
previewRoot.render(<SafeAreaProvider initialMetrics={{ frame: { x:0,y:0,width:innerWidth,height:innerHeight }, insets: {top:0,left:0,right:0,bottom:0} }}><Preview /></SafeAreaProvider>);
