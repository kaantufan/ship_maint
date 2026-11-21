import { useRouter } from 'expo-router';
import type { PropsWithChildren } from 'react';
import { useTranslation } from 'react-i18next';

import { AppScaffold, type ScaffoldPresentation } from './AppScaffold';
import { SubscriptionStatusCard } from './SubscriptionStatusCard';
import type { OperationalContextSnapshot } from './OperationalContext';
import { sectorTranslationKey } from '@/i18n/fieldLabels';
import { resolveAccountProfile } from '@/presentation/accountDetails';
import { useMobileRuntime } from '@/runtime/context';

// App bar inputs derived from the runtime snapshot; shared by every screen that shows the bar.
export function useRuntimeAppBar() {
  const { t } = useTranslation();
  const router = useRouter();
  const { runtime, snapshot } = useMobileRuntime();
  const draft = snapshot.draft;
  const sector = snapshot.activeFacility?.manifest?.sector;
  const profile = resolveAccountProfile(snapshot.principal, snapshot.activeFacility, snapshot.online);
  const openAccount = () => router.navigate('/(tabs)/more');
  const operationalContext: OperationalContextSnapshot = {
    facilityName: snapshot.activeFacility?.name ?? null,
    sectorName: sector ? t(sectorTranslationKey(sector)) : null,
    identityName: snapshot.principal?.displayName ?? null,
    connection: snapshot.online ? 'online' : 'offline',
    lastSuccessfulSync: snapshot.lastSuccessfulSync,
    recordState: draft?.status ?? null,
    saveState: draft?.status === 'APPLIED' ? 'saved'
      : draft?.status === 'CONFLICT' || draft?.status === 'REJECTED' || draft?.status === 'QUARANTINED'
        ? 'needsAction'
        : draft ? 'pending' : null,
    syncing: snapshot.onlineSyncState === 'RUNNING',
  };
  return {
    operationalContext,
    roleName: profile ? t(profile.roleKey) : null,
    // A single facility has nothing to switch: no chevron, no dead-end tap (the sync pill still opens Account).
    onFacilityPress: runtime.availableFacilities().length > 1 ? openAccount : undefined,
    onSyncPress: openAccount,
  };
}

export function RuntimeScaffold({ children, titleKey, subtitleKey, presentation, showHeading = false }: PropsWithChildren<{
  titleKey: string;
  subtitleKey: string;
  presentation?: ScaffoldPresentation;
  // Tab roots title themselves through the tab bar; routes without a native header (devices) keep the heading.
  showHeading?: boolean;
}>) {
  const { snapshot } = useMobileRuntime();
  return (
    <AppScaffold
      {...useRuntimeAppBar()}
      {...(presentation ? { presentation } : {})}
      showHeading={showHeading}
      titleKey={titleKey}
      subtitleKey={subtitleKey}
    >
      <SubscriptionStatusCard access={snapshot.accountAccess} />
      {children}
    </AppScaffold>
  );
}
