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
  const { palette, tokens } = useAppTheme();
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
      style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.critical }]}
      testID="account-access-panel"
    >
      <View testID={`account-access-state-${resolved.id}`}>
        <AccountStateFocusHeading
          focusKey={resolved.id}
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.title, { color: palette.text }]}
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
          style={[styles.secondary, {
            borderColor: palette.border,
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
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ busy, disabled: busy }}
          disabled={busy}
          onPress={() => void execute(onManageDevices)}
          style={[styles.secondary, {
            borderColor: palette.border,
            minHeight: tokens.size.minimumTouchTarget,
            opacity: busy ? 0.55 : 1,
          }]}
          testID="account-manage-devices"
        >
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.actionLabel, { color: palette.text }]}>
            {t('field.more.manageDevices')}
          </Text>
        </Pressable>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ busy, disabled: busy }}
        disabled={busy}
        onPress={() => void execute(onSignOut)}
        style={[styles.primary, {
          backgroundColor: palette.action,
          minHeight: tokens.size.minimumTouchTarget,
          opacity: busy ? 0.55 : 1,
        }]}
        testID="account-use-another"
      >
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.actionLabel, { color: palette.onAction }]}>
          {t('accountAccess.actions.useAnotherAccount')}
        </Text>
      </Pressable>
      {failed ? (
        <Text accessibilityLiveRegion="assertive" accessibilityRole="alert" style={[styles.body, { color: palette.critical }]} testID="account-action-error">
          {t(safeErrorTranslationKey('accountActionFailed'))}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  actionLabel: { fontSize: 16, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 16, borderWidth: 1, gap: 14, padding: 16 },
  guidance: { fontSize: 16, fontWeight: '700', lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  primary: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16 },
  secondary: { alignItems: 'center', borderRadius: 10, borderWidth: 1, justifyContent: 'center', paddingHorizontal: 16 },
  title: { fontSize: 22, fontWeight: '800', lineHeight: 28, textAlign: 'auto', writingDirection: 'auto' },
});
