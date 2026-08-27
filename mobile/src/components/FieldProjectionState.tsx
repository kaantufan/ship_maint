import type { PropsWithChildren, ReactNode } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { MobileApiError, MobileProtocolError } from '@/api/client';
import type { FieldProjectionStatus } from '@/field/projectionCache';
import { resolveCriticalScreenIssue, type CriticalScreenIssue } from '@/presentation/criticalScreenStates';
import { formatLocalizedNumber } from '@/presentation/localizedFormatters';
import { FieldStatePanel } from './FieldStatePanel';

function renderStaleProjection(testID: string, children: ReactNode) {
  return (
    <View style={{ gap: 12 }}>
      <FieldStatePanel state="stale" testID={`${testID}-stale`} />
      {children}
    </View>
  );
}

export function FieldProjectionState({
  state,
  empty,
  pending = false,
  error = null,
  online = true,
  onRetry,
  testID,
  children,
}: PropsWithChildren<{
  state: FieldProjectionStatus | undefined;
  empty: boolean;
  pending?: boolean;
  error?: unknown;
  online?: boolean;
  onRetry?: () => void;
  testID: string;
}>) {
  const { t, i18n } = useTranslation();

  const renderIssue = (issue: CriticalScreenIssue) => {
    if (issue.kind === 'FORBIDDEN') {
      return <FieldStatePanel announcement={issue.announcement} state="permissionDenied" testID={`${testID}-permission-denied`} tone={issue.tone} />;
    }
    if (issue.kind === 'OFFLINE') {
      return <FieldStatePanel announcement={issue.announcement} state="offlineNoCache" testID={`${testID}-offline-no-cache`} tone={issue.tone} />;
    }
    if (issue.kind === 'SERVER_ERROR') {
      return <FieldStatePanel {...(onRetry ? { onRetry } : {})} announcement={issue.announcement} state="serverError" testID={`${testID}-server-error`} tone={issue.tone} />;
    }
    if (issue.kind === 'RATE_LIMITED') {
      const description = issue.retryAfterSeconds === null
        ? undefined
        : t('states.rateLimited.retryAfter', {
          time: formatLocalizedNumber(issue.retryAfterSeconds, i18n.language),
        });
      return <FieldStatePanel {...(onRetry ? { onRetry } : {})} announcement={issue.announcement} {...(description ? { description } : {})} state="rateLimited" testID={`${testID}-rate-limited`} tone={issue.tone} />;
    }
    return <FieldStatePanel {...(onRetry ? { onRetry } : {})} announcement={issue.announcement} state="unavailable" testID={`${testID}-unavailable`} tone={issue.tone} />;
  };

  if (state === 'FORBIDDEN') return <FieldStatePanel state="permissionDenied" testID={`${testID}-permission-denied`} />;
  if (state === 'NONE') return <FieldStatePanel state="offlineNoCache" testID={`${testID}-offline-no-cache`} />;
  const issue = error === null ? null : resolveCriticalScreenIssue({ online, error });
  if (state === 'STALE') {
    if (error instanceof MobileProtocolError
      || (error instanceof MobileApiError && [401, 403].includes(error.status))
      || issue?.kind === 'FORBIDDEN') {
      return renderIssue(issue ?? resolveCriticalScreenIssue({ online, error }));
    }
    return renderStaleProjection(testID, children);
  }
  if (pending) return <FieldStatePanel state="loading" testID={`${testID}-loading`} />;
  if (state === undefined && issue) return renderIssue(issue);
  if (state === undefined) return renderIssue(resolveCriticalScreenIssue({ online, error }));
  if (state === 'FRESH' && empty) return <FieldStatePanel state="empty" testID={`${testID}-empty`} />;
  return <View style={{ gap: 12 }}>{children}</View>;
}
