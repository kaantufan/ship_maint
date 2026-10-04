import type { PropsWithChildren } from 'react';
import { useTranslation } from 'react-i18next';

import { AppScaffold } from './AppScaffold';
import { SubscriptionStatusCard } from './SubscriptionStatusCard';
import { sectorTranslationKey } from '@/i18n/fieldLabels';
import { useMobileRuntime } from '@/runtime/context';

export function RuntimeScaffold({ children, titleKey, subtitleKey }: PropsWithChildren<{
  titleKey: string;
  subtitleKey: string;
}>) {
  const { t } = useTranslation();
  const { snapshot } = useMobileRuntime();
  const draft = snapshot.draft;
  const sector = snapshot.activeFacility?.manifest?.sector;
  return (
    <AppScaffold
      operationalContext={{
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
      }}
      titleKey={titleKey}
      subtitleKey={subtitleKey}
    >
      <SubscriptionStatusCard access={snapshot.accountAccess} />
      {children}
    </AppScaffold>
  );
}
