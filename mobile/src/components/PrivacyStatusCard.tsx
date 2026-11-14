import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import type { MobilePrivacyStatusSession } from '@/runtime/types';
import { AccountStateFocusHeading } from './AccountStateFocusHeading';
import { Button } from './Button';

type PrivacyCopy = Readonly<{ titleKey: string; bodyKey: string }>;

const READY_STATUS_COPY: Readonly<Record<
  NonNullable<MobilePrivacyStatusSession['deletionRequestStatus']>,
  PrivacyCopy
>> = {
  PSEUDONYMIZATION_PENDING: {
    titleKey: 'accountAccess.privacy.status.receivedTitle',
    bodyKey: 'accountAccess.privacy.status.receivedBody',
  },
  PROCESSING: {
    titleKey: 'accountAccess.privacy.status.processingTitle',
    bodyKey: 'accountAccess.privacy.status.processingBody',
  },
  COMPLETED: {
    titleKey: 'accountAccess.privacy.status.completedTitle',
    bodyKey: 'accountAccess.privacy.status.completedBody',
  },
  REJECTED: {
    titleKey: 'accountAccess.privacy.status.rejectedTitle',
    bodyKey: 'accountAccess.privacy.status.rejectedBody',
  },
};

function privacyCopy(status: MobilePrivacyStatusSession | null): PrivacyCopy {
  const hasVerifiedRecoveryReceipt = status?.requestState === 'STATUS_RECOVERY_REQUIRED'
    && status.receiptSource === 'DURABLE'
    && status.stale === true
    && Boolean(
      status.deletionRequestId
      && status.deletionRequestStatus
      && status.requestedAt
      && status.lastVerifiedAt,
    );
  if (hasVerifiedRecoveryReceipt) {
    return {
      titleKey: 'accountAccess.privacy.status.recoveryTitle',
      bodyKey: 'accountAccess.privacy.status.recoveryBody',
    };
  }
  if (!status
    || status.requestState === 'RETRYABLE_ERROR'
    || status.requestState === 'STATUS_RECOVERY_REQUIRED') {
    return {
      titleKey: 'accountAccess.privacy.status.unavailableTitle',
      bodyKey: 'accountAccess.privacy.status.unavailableBody',
    };
  }
  if (status.requestState === 'LOADING') {
    return {
      titleKey: 'accountAccess.privacy.status.loadingTitle',
      bodyKey: 'accountAccess.privacy.status.loadingBody',
    };
  }
  if (!status.deletionRequestStatus) {
    return {
      titleKey: 'accountAccess.privacy.status.noneTitle',
      bodyKey: 'accountAccess.privacy.status.noneBody',
    };
  }
  return READY_STATUS_COPY[status.deletionRequestStatus];
}

function formatExpiry(expiresAt: string, language: string): string | null {
  const date = new Date(expiresAt);
  if (!Number.isFinite(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  } catch {
    return null;
  }
}

export function PrivacyStatusCard({
  onExit,
  onRetry,
  status,
}: {
  onExit(): Promise<void> | void;
  onRetry(): Promise<void> | void;
  status: MobilePrivacyStatusSession | null;
}) {
  const { i18n, t } = useTranslation();
  const { palette, tokens, elevation } = useAppTheme();
  const [action, setAction] = useState<'EXIT' | 'RETRY' | null>(null);
  const [actionFailed, setActionFailed] = useState(false);
  const requestState = status?.requestState ?? null;
  const [announcement, setAnnouncement] = useState(() => ({ requestState, enabled: false }));
  if (announcement.requestState !== requestState) {
    setAnnouncement({
      requestState,
      enabled: announcement.requestState === 'LOADING' && requestState === 'READY',
    });
  }
  const announceResult = announcement.requestState === requestState && announcement.enabled;
  const copy = privacyCopy(status);
  const recoveryRequired = status?.requestState === 'STATUS_RECOVERY_REQUIRED';
  const retryable = !status || status.requestState === 'RETRYABLE_ERROR' || recoveryRequired;
  const expiry = status ? formatExpiry(status.expiresAt, i18n.resolvedLanguage ?? i18n.language) : null;
  const showReceiptMetadata = status?.requestState === 'READY' || status?.receiptSource === 'DURABLE';
  const lastVerified = showReceiptMetadata && status?.lastVerifiedAt
    ? formatExpiry(status.lastVerifiedAt, i18n.resolvedLanguage ?? i18n.language)
    : null;
  const requestedAt = showReceiptMetadata && status?.requestedAt
    ? formatExpiry(status.requestedAt, i18n.resolvedLanguage ?? i18n.language)
    : null;

  const invoke = (nextAction: 'EXIT' | 'RETRY', operation: () => Promise<void> | void) => {
    if (action) return;
    setAction(nextAction);
    setActionFailed(false);
    void Promise.resolve().then(operation).catch(() => setActionFailed(true)).finally(() => setAction(null));
  };

  return (
    <View
      style={[styles.card, elevation.card, { borderRadius: tokens.radius.card }]}
      testID="privacy-access-panel"
    >
      <View testID={`privacy-deletion-status-${status?.deletionRequestStatus ?? 'NONE'}`}>
        <AccountStateFocusHeading
          focusKey="privacyStatus"
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.title, tokens.typography.title2, { color: palette.text }]}
        >
          {t('accountAccess.privacy.title')}
        </AccountStateFocusHeading>
      </View>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>
        {t('accountAccess.privacy.description')}
      </Text>
      {retryable ? (
        <Text
          accessibilityRole="alert"
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.statusTitle, { color: palette.critical }]}
          testID="privacy-status-error"
        >
          {t(copy.titleKey)}
        </Text>
      ) : (
        <Text
          accessibilityLiveRegion={announceResult ? 'polite' : 'none'}
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.statusTitle, { color: palette.text }]}
          testID="privacy-status-result"
        >
          {t(copy.titleKey)}
        </Text>
      )}
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.text }]}>
        {t(copy.bodyKey)}
      </Text>
      {lastVerified ? (
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]} testID="privacy-last-verified">
          {t('accountAccess.privacy.lastVerified', { date: lastVerified })}
        </Text>
      ) : null}
      {requestedAt ? (
        <View testID={`privacy-deletion-request-${status?.deletionRequestId ?? 'NONE'}`}>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}
            testID="privacy-requested-at">
            {t('accountAccess.privacy.requestedAt', { date: requestedAt })}
          </Text>
        </View>
      ) : null}
      {expiry ? (
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>
          {t('accountAccess.privacy.expiresAt', { expiresAt: expiry })}
        </Text>
      ) : null}
      {retryable ? (
        <Button
          busy={action === 'RETRY'}
          disabled={action === 'EXIT'}
          label={t('accountAccess.privacy.retry')}
          onPress={() => invoke('RETRY', onRetry)}
          testID="privacy-retry-action"
          variant="primary"
        />
      ) : null}
      <Button
        busy={action === 'EXIT'}
        disabled={action === 'RETRY'}
        label={t('accountAccess.privacy.exit')}
        onPress={() => invoke('EXIT', onExit)}
        testID="privacy-exit-action"
        variant={retryable ? 'secondary' : 'primary'}
      />
      {actionFailed ? (
        <Text
          accessibilityRole="alert"
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.body, { color: palette.critical }]}
          testID="privacy-action-error"
        >
          {t('errors.accountActionFailed')}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { gap: 14, padding: 16 },
  statusTitle: { fontSize: 18, fontWeight: '700', lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  title: { fontWeight: '700', textAlign: 'auto', writingDirection: 'auto' },
});
