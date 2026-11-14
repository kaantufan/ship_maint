import type { PropsWithChildren } from 'react';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import type { MobileLogoutPresentationStep } from '@/runtime/types';
import { useMobileRuntime } from '@/runtime/context';
import { AppScaffold } from './AppScaffold';
import { AccountStateFocusHeading } from './AccountStateFocusHeading';
import { Button } from './Button';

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
  const { palette, tokens, elevation } = useAppTheme();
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
        style={[styles.card, elevation.card, { borderRadius: tokens.radius.card }]}
        testID="logout-recovery-gate"
      >
        <AccountStateFocusHeading
          focusKey={snapshot.phase}
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.title, tokens.typography.title2, { color: palette.text }]}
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
          <Button
            busy={busy}
            label={t(busy ? 'logoutRecovery.retrying' : retryKey)}
            onPress={retry}
            testID="logout-recovery-action"
            variant="primary"
          />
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
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { gap: 14, padding: 16 },
  step: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  steps: { gap: 6 },
  title: { fontWeight: '700', textAlign: 'auto', writingDirection: 'auto' },
});
