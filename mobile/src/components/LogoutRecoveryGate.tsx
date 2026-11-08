import type { PropsWithChildren } from 'react';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import type { MobileLogoutPresentationStep } from '@/runtime/types';
import { useMobileRuntime } from '@/runtime/context';
import { AppScaffold } from './AppScaffold';
import { AccountStateFocusHeading } from './AccountStateFocusHeading';

const STEP_KEYS: Readonly<Record<MobileLogoutPresentationStep, string>> = {
  PENDING_OPERATIONS: 'logoutRecovery.steps.pendingOperations',
  EVIDENCE: 'logoutRecovery.steps.evidence',
  SESSION: 'logoutRecovery.steps.session',
  SIGNING: 'logoutRecovery.steps.signing',
  LOCAL_CACHE: 'logoutRecovery.steps.localCache',
  VAULT: 'logoutRecovery.steps.vault',
  SERVER: 'logoutRecovery.steps.server',
};

export function LogoutRecoveryGate({ children }: PropsWithChildren) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const blocked = snapshot.phase === 'SIGNING_OUT'
    || snapshot.phase === 'LOGOUT_RECOVERY_REQUIRED'
    || snapshot.phase === 'SERVER_REVOKE_UNCONFIRMED';
  if (!blocked) return children;

  const durableFenceRetry = snapshot.phase === 'SIGNING_OUT'
    && snapshot.logout?.state === 'LOCAL_RECOVERY_REQUIRED';
  const signingOut = snapshot.phase === 'SIGNING_OUT' && !durableFenceRetry;
  const serverOnly = snapshot.phase === 'SERVER_REVOKE_UNCONFIRMED';
  const serverTimedOut = serverOnly && snapshot.logout?.serverStatus === 'TIMED_OUT';
  const serverRejected = serverOnly && snapshot.logout?.serverStatus === 'REJECTED';
  const serverTitleKey = serverTimedOut
    ? 'logoutRecovery.serverTimedOutTitle'
    : serverRejected ? 'logoutRecovery.serverRejectedTitle' : 'logoutRecovery.serverTitle';
  const serverDescriptionKey = serverTimedOut
    ? 'logoutRecovery.serverTimedOutDescription'
    : serverRejected ? 'logoutRecovery.serverRejectedDescription' : 'logoutRecovery.serverDescription';
  const retryKey = serverTimedOut
    ? 'logoutRecovery.serverTimedOutAction'
    : serverRejected ? 'logoutRecovery.serverRejectedAction' : 'logoutRecovery.retry';
  const retry = () => {
    if (busy || signingOut) return;
    setBusy(true);
    setFailed(false);
    void runtime.retryLogoutRecovery()
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  };

  return (
    <AppScaffold titleKey="logoutRecovery.shellTitle" subtitleKey="logoutRecovery.shellDescription">
      <View
        accessibilityRole="summary"
        style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.warning }]}
        testID="logout-recovery-gate"
      >
        <AccountStateFocusHeading
          focusKey={snapshot.phase}
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.title, { color: palette.text }]}
        >
          {t(signingOut
            ? 'logoutRecovery.signingOutTitle'
            : serverOnly ? serverTitleKey : 'logoutRecovery.localTitle')}
        </AccountStateFocusHeading>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>
          {t(signingOut
            ? 'logoutRecovery.signingOutDescription'
            : serverOnly ? serverDescriptionKey : 'logoutRecovery.localDescription')}
        </Text>
        {!signingOut && snapshot.logout?.pendingSteps.length ? (
          <View accessibilityRole="list" style={styles.steps} testID="logout-recovery-steps">
            {snapshot.logout.pendingSteps.map((step) => (
              <Text
                accessibilityRole="text"
                key={step}
                maxFontSizeMultiplier={tokens.type.maximumScale}
                style={[styles.step, { color: palette.text }]}
              >
                {t(STEP_KEYS[step])}
              </Text>
            ))}
          </View>
        ) : null}
        {!signingOut ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ busy, disabled: busy }}
            disabled={busy}
            onPress={retry}
            style={({ pressed }) => [styles.action, {
              backgroundColor: pressed ? palette.focus : palette.action,
              minHeight: tokens.size.minimumTouchTarget,
              opacity: busy ? 0.55 : 1,
            }]}
            testID="logout-recovery-action"
          >
            <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.actionLabel, { color: palette.onAction }]}>
              {t(busy ? 'logoutRecovery.retrying' : retryKey)}
            </Text>
          </Pressable>
        ) : null}
        {failed ? (
          <Text
            accessibilityLiveRegion="assertive"
            accessibilityRole="alert"
            maxFontSizeMultiplier={tokens.type.maximumScale}
            style={[styles.body, { color: palette.critical }]}
            testID="logout-recovery-error"
          >
            {t('logoutRecovery.retryFailed')}
          </Text>
        ) : null}
      </View>
    </AppScaffold>
  );
}

const styles = StyleSheet.create({
  action: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16 },
  actionLabel: { fontSize: 16, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 16, borderWidth: 1, gap: 14, padding: 16 },
  step: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  steps: { gap: 6 },
  title: { fontSize: 22, fontWeight: '800', lineHeight: 28, textAlign: 'auto', writingDirection: 'auto' },
});
