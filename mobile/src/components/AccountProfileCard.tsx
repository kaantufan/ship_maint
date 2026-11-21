import { StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { formatAccountDate, type AccountProfileDetails } from '@/presentation/accountDetails';
import { FieldRecordCard } from './FieldRecordCard';

export function AccountProfileCard({ profile }: { profile: AccountProfileDetails | null }) {
  const { i18n, t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  if (!profile) return null;
  const verifiedAt = formatAccountDate(profile.issuedAt, i18n.resolvedLanguage ?? i18n.language);
  const row = (label: string, value: string, testID: string) => (
    <View style={styles.row} testID={testID}>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, { color: palette.mutedText }]}>{label}</Text>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} selectable style={[styles.value, { color: palette.text }]}>{value}</Text>
    </View>
  );
  return (
    <FieldRecordCard
      detail={t(profile.cached ? 'accountDetails.profile.cachedDescription' : 'accountDetails.profile.verifiedDescription')}
      testID="account-profile-card"
      title={t('accountDetails.profile.title')}
    >
      {row(t('accountDetails.profile.name'), profile.displayName, 'account-profile-name')}
      {row(t('accountDetails.profile.email'), profile.email, 'account-profile-email')}
      {row(t('accountDetails.profile.role'), t(profile.roleKey), 'account-profile-role')}
      {profile.facilityName ? row(t('accountDetails.profile.facility'), profile.facilityName, 'account-profile-facility') : null}
      {verifiedAt ? row(t('accountDetails.lastVerified'), verifiedAt, 'account-profile-verified') : null}
    </FieldRecordCard>
  );
}

const styles = StyleSheet.create({
  label: { flexBasis: 104, flexGrow: 0, fontSize: 14, fontWeight: '700', lineHeight: 21, textAlign: 'auto', writingDirection: 'auto' },
  row: { alignItems: 'flex-start', flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  value: { flex: 1, fontSize: 16, lineHeight: 24, minWidth: 160, textAlign: 'auto', writingDirection: 'auto' },
});
