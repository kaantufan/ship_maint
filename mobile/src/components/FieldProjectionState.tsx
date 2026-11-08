import { useEffect, useState, type PropsWithChildren, type ReactNode } from 'react';
import { View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';

import { MobileApiError, MobileProtocolError } from '@/api/client';
import { useAppTheme } from '@/design/theme';
import type { FieldProjectionStatus } from '@/field/projectionCache';
import { resolveCriticalScreenIssue, type CriticalScreenIssue } from '@/presentation/criticalScreenStates';
import { formatLocalizedNumber } from '@/presentation/localizedFormatters';
import { AccessibleStateMessage } from './AccessibleStateMessage';
import { FieldStatePanel } from './FieldStatePanel';

function renderStaleProjection(testID: string, children: ReactNode, onRetry?: () => void) {
  return (
    <View style={{ gap: 12 }}>
      <FieldStatePanel {...(onRetry ? { onRetry } : {})} state="stale" testID={`${testID}-stale`} />
      {children}
    </View>
  );
}

function RateLimitedProjection({
  onRetry,
  retryAfterSeconds,
  testID,
}: Readonly<{
  onRetry?: () => void;
  retryAfterSeconds: number | null;
  testID: string;
}>) {
  const { t, i18n } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const initialSeconds = retryAfterSeconds ?? 0;
  const [remainingSeconds, setRemainingSeconds] = useState(initialSeconds);

  useEffect(() => {
    if (initialSeconds <= 0) return undefined;
    const deadline = Date.now() + initialSeconds * 1_000;
    const timer = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1_000));
      setRemainingSeconds(remaining);
      if (remaining === 0) clearInterval(timer);
    }, 1_000);
    return () => clearInterval(timer);
  }, [initialSeconds]);

  const visualCountdown = retryAfterSeconds === null
    ? undefined
    : t('states.rateLimited.retryAfter', {
      count: remainingSeconds,
      time: formatLocalizedNumber(remainingSeconds, i18n.resolvedLanguage ?? i18n.language),
    });
  const stableDescription = retryAfterSeconds !== null && remainingSeconds === 0
    ? t('states.rateLimited.retryAvailable')
    : t('states.rateLimited.description');
  return (
    <View style={{ gap: 10 }}>
      <FieldStatePanel
        {...(onRetry ? { onRetry } : {})}
        announcement="polite"
        description={stableDescription}
        retryDisabled={remainingSeconds > 0}
        state="rateLimited"
        testID={`${testID}-rate-limited`}
        tone="warning"
      />
      {visualCountdown ? (
        <Text
          accessibilityElementsHidden
          importantForAccessibility="no"
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={{ color: palette.mutedText, fontSize: 15, lineHeight: 22 }}
          testID={`${testID}-retry-countdown`}
        >
          {visualCountdown}
        </Text>
      ) : null}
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
  emptyTitle,
  emptyDescription,
  children,
}: PropsWithChildren<{
  state: FieldProjectionStatus | undefined;
  empty: boolean;
  pending?: boolean;
  error?: unknown;
  online?: boolean;
  onRetry?: () => void;
  testID: string;
  // Overrides the generic assigned-work empty copy for lists that are not work (requests, assets).
  emptyTitle?: string;
  emptyDescription?: string;
}>) {
  const { t } = useTranslation();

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
      return (
        <RateLimitedProjection
          key={issue.retryAfterSeconds ?? 'unknown'}
          {...(onRetry ? { onRetry } : {})}
          retryAfterSeconds={issue.retryAfterSeconds}
          testID={testID}
        />
      );
    }
    return <FieldStatePanel {...(onRetry ? { onRetry } : {})} announcement={issue.announcement} state="unavailable" testID={`${testID}-unavailable`} tone={issue.tone} />;
  };

  const issue = error === null ? null : resolveCriticalScreenIssue({ online, error });
  if (error instanceof MobileApiError && [401, 403].includes(error.status)) {
    if (error.status === 401) {
      return (
        <AccessibleStateMessage
          announcement="assertive"
          message={t('states.signInRequired.description')}
          testID={`${testID}-sign-in-required`}
          title={t('states.signInRequired.title')}
          tone="critical"
        />
      );
    }
    return renderIssue(issue ?? resolveCriticalScreenIssue({ online, error }));
  }
  if (error instanceof MobileProtocolError) {
    return renderIssue(issue ?? resolveCriticalScreenIssue({ online, error }));
  }
  if (state === 'FORBIDDEN') return <FieldStatePanel state="permissionDenied" testID={`${testID}-permission-denied`} />;
  if (state === 'NONE') return <FieldStatePanel state="offlineNoCache" testID={`${testID}-offline-no-cache`} />;
  if (state === 'STALE') {
    if (issue?.kind === 'FORBIDDEN') {
      return renderIssue(issue ?? resolveCriticalScreenIssue({ online, error }));
    }
    return renderStaleProjection(testID, children, onRetry);
  }
  if (state === 'FRESH' && issue) {
    return (
      <View style={{ gap: 12 }}>
        {renderIssue(issue)}
        {children}
      </View>
    );
  }
  if (pending) return <FieldStatePanel state="loading" testID={`${testID}-loading`} />;
  if (state === undefined && issue) return renderIssue(issue);
  if (state === undefined) return renderIssue(resolveCriticalScreenIssue({ online, error }));
  if (state === 'FRESH' && empty) return <FieldStatePanel {...(emptyDescription ? { description: emptyDescription } : {})} {...(emptyTitle ? { title: emptyTitle } : {})} {...(onRetry ? { onRetry } : {})} state="empty" testID={`${testID}-empty`} />;
  return <View style={{ gap: 12 }}>{children}</View>;
}
