import type { PropsWithChildren } from 'react';

import { useMobileRuntime } from '@/runtime/context';
import { AppScaffold } from './AppScaffold';
import { AccountAccessPanel } from './AccountAccessPanel';
import { PrivacyStatusCard } from './PrivacyStatusCard';

export function AccountStateGate({ children }: PropsWithChildren) {
  const { runtime, snapshot } = useMobileRuntime();

  if (snapshot.phase === 'ACCOUNT_ACTION_REQUIRED') {
    return (
      <AppScaffold titleKey="accountAccess.shell.title" subtitleKey="accountAccess.shell.description">
        <AccountAccessPanel access={snapshot.accountAccess} onSignOut={() => runtime.logout()} />
      </AppScaffold>
    );
  }
  if (snapshot.phase === 'PRIVACY_STATUS_ONLY') {
    return (
      <AppScaffold titleKey="accountAccess.shell.title" subtitleKey="accountAccess.shell.description">
        <PrivacyStatusCard
          onExit={() => runtime.logout()}
          onRetry={() => runtime.refreshPrivacyStatus()}
          status={snapshot.privacyStatus}
        />
      </AppScaffold>
    );
  }
  return children;
}
