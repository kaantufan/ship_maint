import * as Linking from 'expo-linking';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';
import type { MobileAccountAccess } from '@neryth/shared/mobile';

import { useAppTheme } from '@/design/theme';
import { resolveAccountAccessPresentation } from '@/presentation/accountAccess';
import { safeErrorTranslationKey } from '@/presentation/errorPresentation';
import { AccountStateFocusHeading } from './AccountStateFocusHeading';
import { Button } from './Button';

function safeSupportTarget(access: MobileAccountAccess): string | null {
  const rawUrl = access.support.url;
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) return parsed.toString();
    } catch {
      // The shared contract validates support data; the presentation boundary still fails closed.
    }
  }
  return access.support.email ? `mailto:${access.support.email}` : null;
}

export function AccountAccessPanel({ access, onManageDevices, onSignOut }: {
  access: MobileAccountAccess | null;
  onManageDevices?(): Promise<void> | void;
  onSignOut(): Promise<void> | void;
}) {
  const { t } = useTranslation();
  const { palette, tokens, elevation } = useAppTheme();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const resolved = resolveAccountAccessPresentation(access);
  const supportTarget = access ? safeSupportTarget(access) : null;

  const execute = async (action: () => Promise<unknown> | unknown) => {
    setBusy(true);
    setFailed(false);
    try {
      await action();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View
      style={[styles.card, elevation.card, { borderRadius: tokens.radius.card }]}
      testID="account-access-panel"
    >
      <View testID={`account-access-state-${resolved.id}`}>
        <AccountStateFocusHeading
          focusKey={resolved.id}
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.title, tokens.typography.title2, { color: palette.text }]}
        >
          {t(resolved.titleKey)}
        </AccountStateFocusHeading>
      </View>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>
        {t(resolved.descriptionKey)}
      </Text>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.guidance, { color: palette.text }]}>
        {t(resolved.guidanceKey)}
      </Text>
      {supportTarget ? (
        <Pressable
          accessibilityRole="link"
          accessibilityState={{ busy, disabled: busy }}
          disabled={busy}
          onPress={() => void execute(() => Linking.openURL(supportTarget))}
          style={[styles.link, {
            backgroundColor: palette.fill,
            borderRadius: tokens.radius.control,
            minHeight: tokens.size.minimumTouchTarget,
            opacity: busy ? 0.55 : 1,
          }]}
          testID="account-support-action"
        >
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.actionLabel, { color: palette.text }]}>
            {t('accountAccess.actions.contactSupport')}
          </Text>
        </Pressable>
      ) : null}
      {onManageDevices ? (
        <Button
          busy={busy}
          label={t('field.more.manageDevices')}
          onPress={() => void execute(onManageDevices)}
          testID="account-manage-devices"
        />
      ) : null}
      <Button
        busy={busy}
        label={t('accountAccess.actions.useAnotherAccount')}
        onPress={() => void execute(onSignOut)}
        testID="account-use-another"
        variant="primary"
      />
      {failed ? (
        <Text accessibilityLiveRegion="assertive" accessibilityRole="alert" style={[styles.body, { color: palette.critical }]} testID="account-action-error">
          {t(safeErrorTranslationKey('accountActionFailed'))}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  actionLabel: { fontSize: 17, fontWeight: '600', textAlign: 'auto', writingDirection: 'auto' },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { gap: 14, padding: 16 },
  guidance: { fontSize: 16, fontWeight: '700', lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  // The support entry stays a link (not a button) for assistive tech, so it is the one control that is not the shared Button.
  link: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  title: { fontWeight: '700', textAlign: 'auto', writingDirection: 'auto' },
});
