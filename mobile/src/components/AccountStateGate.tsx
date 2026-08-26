import type { PropsWithChildren } from 'react';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { useMobileRuntime } from '@/runtime/context';
import { AppScaffold } from './AppScaffold';
import { AccountAccessPanel } from './AccountAccessPanel';
import { AccountStateFocusHeading } from './AccountStateFocusHeading';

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
    return <PrivacyAccessBoundary onExit={() => runtime.logout()} />;
  }
  return children;
}

function PrivacyAccessBoundary({ onExit }: { onExit(): Promise<void> | void }) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <AppScaffold titleKey="accountAccess.shell.title" subtitleKey="accountAccess.shell.description">
      <View accessibilityLiveRegion="assertive" style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="privacy-access-panel">
        <AccountStateFocusHeading focusKey="privacyStatus" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>
          {t('accountAccess.privacy.title')}
        </AccountStateFocusHeading>
        <Text style={[styles.body, { color: palette.mutedText }]}>{t('accountAccess.privacy.description')}</Text>
        <Text accessibilityRole="alert" style={[styles.body, { color: palette.text }]}>{t('accountAccess.privacy.guidance')}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ busy, disabled: busy }}
          disabled={busy}
          onPress={() => {
            setBusy(true);
            setFailed(false);
            void Promise.resolve().then(onExit).catch(() => setFailed(true)).finally(() => setBusy(false));
          }}
          style={[styles.action, { backgroundColor: palette.action, minHeight: tokens.size.minimumTouchTarget, opacity: busy ? 0.55 : 1 }]}
          testID="privacy-exit-action"
        >
          <Text style={[styles.actionLabel, { color: palette.onAction }]}>{t('accountAccess.privacy.exit')}</Text>
        </Pressable>
        {failed ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]}>{t('errors.accountActionFailed')}</Text> : null}
      </View>
    </AppScaffold>
  );
}

const styles = StyleSheet.create({
  action: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16 },
  actionLabel: { fontSize: 16, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 16, borderWidth: 1, gap: 14, padding: 16 },
  title: { fontSize: 22, fontWeight: '800', lineHeight: 28, textAlign: 'auto', writingDirection: 'auto' },
});
