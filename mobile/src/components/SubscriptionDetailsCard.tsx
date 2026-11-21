import type { MobileAccountAccess } from '@neryth/shared/mobile';
import { StyleSheet } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { formatAccountDate, resolveSubscriptionDetails } from '@/presentation/accountDetails';
import { FieldRecordCard } from './FieldRecordCard';

export function SubscriptionDetailsCard({ access, issuedAt, online }: {
  access: MobileAccountAccess | null;
  issuedAt: string | null;
  online: boolean;
}) {
  const { i18n, t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const details = resolveSubscriptionDetails(access);
  if (!details) return null;
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const trialStartedAt = details.trialStartedAt ? formatAccountDate(details.trialStartedAt, locale) : null;
  const trialEndsAt = details.trialEndsAt ? formatAccountDate(details.trialEndsAt, locale) : null;
  const readOnlyEndsAt = details.readOnlyEndsAt ? formatAccountDate(details.readOnlyEndsAt, locale) : null;
  const lastVerifiedAt = issuedAt ? formatAccountDate(issuedAt, locale) : null;
  const line = (key: string, value: string, testID: string) => (
    <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.text }]} testID={testID}>
      {t(key, { date: value })}
    </Text>
  );
  return (
    <FieldRecordCard
      detail={t(details.descriptionKey)}
      status={!online ? t('accountDetails.cachedStatus') : undefined}
      testID="subscription-details-card"
      title={t(details.titleKey)}
    >
      {trialStartedAt ? line('accountDetails.subscription.trialStarted', trialStartedAt, 'subscription-trial-start') : null}
      {trialEndsAt ? line('accountDetails.subscription.trialEnds', trialEndsAt, 'subscription-trial-end') : null}
      {readOnlyEndsAt ? line('accountDetails.subscription.readOnlyEnds', readOnlyEndsAt, 'subscription-read-only-end') : null}
      {lastVerifiedAt ? line('accountDetails.lastVerifiedValue', lastVerifiedAt, 'subscription-last-verified') : null}
    </FieldRecordCard>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
});
