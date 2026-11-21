import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, ScrollView, StyleSheet, View, type AppStateStatus } from 'react-native';
import { AppText as Text } from './AppText';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '@/design/theme';
import type { PrincipalVaultSession } from '@/db/vault';
import { isOperationalForeground } from '@/runtime/appState';
import { useConnectivityRecheck } from '@/runtime/connectivity';
import { AccountStateFocusHeading } from './AccountStateFocusHeading';
import { Button } from './Button';

export type UnlockState =
  | 'LOCKED'
  | 'UNLOCKING'
  | 'UNLOCKED'
  | 'REVOKED'
  | 'KEY_UNAVAILABLE'
  | 'ONLINE_RECOVERY_REQUIRED'
  | 'EVIDENCE_RETRY'
  | 'BIOMETRIC_RETRY'
  | 'BIOMETRIC_INVALIDATED';

function isTransientBiometricError(error: unknown): boolean {
  return error instanceof Error && [
    'BIOMETRIC_CANCELLED',
    'BIOMETRIC_TIMEOUT',
    'BIOMETRIC_LOCKED_OUT',
    'BIOMETRIC_AUTHENTICATION_FAILED',
  ].includes(error.message);
}

// Unlock needs the server (authority refresh) and could not reach it: not a key failure.
function isOnlineRecoveryError(error: unknown): boolean {
  return error instanceof Error && (error.message === 'MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED'
    || (error as { code?: unknown }).code === 'MOBILE_TRANSPORT_UNAVAILABLE');
}

export function SecureUnlockGate({
  children,
  initialState = 'LOCKED',
  lock,
  onPasswordFallback,
  unlock,
}: React.PropsWithChildren<{
  initialState?: Extract<UnlockState, 'LOCKED' | 'REVOKED' | 'KEY_UNAVAILABLE' | 'BIOMETRIC_INVALIDATED'>;
  lock?(session: PrincipalVaultSession): Promise<void>;
  onPasswordFallback?(): void | Promise<void>;
  unlock(): Promise<PrincipalVaultSession>;
}>) {
  const { t } = useTranslation();
  const recheckConnectivity = useConnectivityRecheck();
  const { palette, tokens, elevation } = useAppTheme();
  const [gate, setGate] = useState<{ observedInitialState: typeof initialState; state: UnlockState }>({
    observedInitialState: initialState,
    state: initialState,
  });
  const session = useRef<PrincipalVaultSession | null>(null);
  const appIsForeground = useRef(isOperationalForeground(AppState.currentState));
  const unlockGeneration = useRef(0);
  const pendingBackgroundClose = useRef<Promise<void> | null>(null);
  const lockRef = useRef(lock);
  const mounted = useRef(true);
  const unlockGuard = useMemo(() => ({ cancelled: false, initialState }), [initialState]);
  const closeSession = useCallback(
    (opened: PrincipalVaultSession) => lockRef.current?.(opened) ?? opened.lock(),
    [],
  );
  useEffect(() => { lockRef.current = lock; }, [lock]);
  if (gate.observedInitialState !== initialState) {
    setGate({ observedInitialState: initialState, state: initialState });
  }
  const effectiveState = initialState !== 'LOCKED'
    ? initialState
    : gate.observedInitialState === initialState ? gate.state : 'LOCKED';

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const current = session.current;
      session.current = null;
      if (current) void Promise.resolve(closeSession(current)).catch(() => undefined);
    };
  }, [closeSession]);

  useEffect(() => () => { unlockGuard.cancelled = true; }, [unlockGuard]);

  useEffect(() => {
    const handleAppStateChange = (nextState: AppStateStatus) => {
      if (isOperationalForeground(nextState)) {
        appIsForeground.current = true;
        return;
      }
      appIsForeground.current = false;
      unlockGeneration.current += 1;
      const current = session.current;
      session.current = null;
      setGate({ observedInitialState: initialState, state: initialState });
      if (current) {
        const closing = Promise.resolve().then(() => closeSession(current));
        pendingBackgroundClose.current = closing;
        void closing.finally(() => {
          if (pendingBackgroundClose.current === closing) pendingBackgroundClose.current = null;
        }).catch(() => undefined);
      }
    };
    const subscription = AppState.addEventListener('change', handleAppStateChange);
    return () => subscription.remove();
  }, [closeSession, initialState]);

  useEffect(() => {
    if (initialState === 'LOCKED') return;
    const current = session.current;
    session.current = null;
    if (current) void Promise.resolve(closeSession(current)).catch(() => undefined);
  }, [closeSession, initialState]);

  const unlockVault = async () => {
    if (effectiveState !== 'LOCKED' && effectiveState !== 'BIOMETRIC_RETRY' && effectiveState !== 'EVIDENCE_RETRY'
      && effectiveState !== 'KEY_UNAVAILABLE' && effectiveState !== 'ONLINE_RECOVERY_REQUIRED') return;
    const attemptGeneration = unlockGeneration.current;
    setGate({ observedInitialState: initialState, state: 'UNLOCKING' });
    try {
      const backgroundClose = pendingBackgroundClose.current;
      if (backgroundClose) await backgroundClose;
      // The runtime may still believe it is offline after a transient outage; unlock fails fast in that state.
      if (effectiveState === 'ONLINE_RECOVERY_REQUIRED') await recheckConnectivity();
      if (
        !mounted.current
        || !appIsForeground.current
        || attemptGeneration !== unlockGeneration.current
        || unlockGuard.cancelled
        || unlockGuard.initialState !== 'LOCKED'
      ) {
        if (mounted.current && !unlockGuard.cancelled) {
          setGate({ observedInitialState: initialState, state: 'LOCKED' });
        }
        return;
      }
      const opened = await unlock();
      if (
        !mounted.current
        || !appIsForeground.current
        || attemptGeneration !== unlockGeneration.current
        || unlockGuard.cancelled
        || unlockGuard.initialState !== 'LOCKED'
      ) {
        await closeSession(opened);
        return;
      }
      session.current = opened;
      setGate({ observedInitialState: initialState, state: 'UNLOCKED' });
    } catch (error) {
      if (mounted.current && !unlockGuard.cancelled) {
        const attemptIsCurrent = appIsForeground.current
          && attemptGeneration === unlockGeneration.current;
        setGate({
          observedInitialState: initialState,
          state: attemptIsCurrent
            ? error instanceof Error && error.message === 'MOBILE_AUTHORITY_EVIDENCE_PENDING'
              ? 'EVIDENCE_RETRY'
              : isTransientBiometricError(error) ? 'BIOMETRIC_RETRY'
                : isOnlineRecoveryError(error) ? 'ONLINE_RECOVERY_REQUIRED' : 'KEY_UNAVAILABLE'
            : 'LOCKED',
        });
      }
    }
  };
  if (effectiveState === 'UNLOCKED') return <>{children}</>;
  const biometricInvalidated = effectiveState === 'BIOMETRIC_INVALIDATED';
  const biometricRetry = effectiveState === 'BIOMETRIC_RETRY';
  const evidenceRetry = effectiveState === 'EVIDENCE_RETRY';
  const onlineRecovery = effectiveState === 'ONLINE_RECOVERY_REQUIRED';
  const unavailable = effectiveState === 'REVOKED' || effectiveState === 'KEY_UNAVAILABLE' || biometricInvalidated;
  // A key failure is not always permanent (vault open, authority and network errors share it), so it keeps a retry.
  const keyRetry = effectiveState === 'KEY_UNAVAILABLE' && initialState === 'LOCKED';
  const actionLabel = t(effectiveState === 'UNLOCKING'
    ? 'workExecution.unlock.unlocking'
    : evidenceRetry || keyRetry || onlineRecovery ? 'actions.retry'
      : biometricRetry ? 'workExecution.unlock.retry' : 'workExecution.unlock.action');
  const titleKey = evidenceRetry
    ? 'workExecution.receipts.PENDING_EVIDENCE.label'
    : onlineRecovery
    ? 'workExecution.unlock.onlineRequiredTitle'
    : biometricInvalidated
    ? 'workExecution.unlock.biometricInvalidatedTitle'
    : biometricRetry
      ? 'workExecution.unlock.biometricRetryTitle'
    : unavailable
      ? `workExecution.unlock.${effectiveState === 'REVOKED' ? 'revokedTitle' : 'keyUnavailableTitle'}`
      : 'workExecution.unlock.title';
  const bodyKey = evidenceRetry
    ? 'workExecution.receipts.PENDING_EVIDENCE.description'
    : onlineRecovery
    ? 'workExecution.unlock.onlineRequiredBody'
    : biometricInvalidated
    ? 'workExecution.unlock.biometricInvalidatedBody'
    : biometricRetry
      ? 'workExecution.unlock.biometricRetryBody'
    : unavailable
      ? `workExecution.unlock.${effectiveState === 'REVOKED' ? 'revokedBody' : 'keyUnavailableBody'}`
      : 'workExecution.unlock.body';
  return (
    <SafeAreaView edges={['top', 'right', 'bottom', 'left']} style={[styles.safeArea, { backgroundColor: palette.background }]}>
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <View
          accessibilityRole="summary"
          style={[styles.card, elevation.card, { borderRadius: tokens.radius.card }]}
          testID="secure-unlock-gate"
        >
          <AccountStateFocusHeading focusKey={effectiveState} maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, tokens.typography.title2, { color: unavailable ? palette.critical : palette.text }]}>
            {t(titleKey)}
          </AccountStateFocusHeading>
          <Text
            maxFontSizeMultiplier={tokens.type.maximumScale}
            style={[styles.body, { color: palette.mutedText }]}
            testID={evidenceRetry ? 'secure-unlock-evidence-retry' : undefined}
          >
            {t(bodyKey)}
          </Text>
          {!unavailable || keyRetry ? (
            <Button
              accessibilityLabel={actionLabel}
              busy={effectiveState === 'UNLOCKING'}
              label={actionLabel}
              onPress={unlockVault}
              testID="secure-unlock-action"
              variant="primary"
            />
          ) : null}
          {(biometricInvalidated || biometricRetry) && onPasswordFallback ? (
            <Button
              label={t('workExecution.unlock.passwordFallback')}
              onPress={() => { void Promise.resolve().then(onPasswordFallback).catch(() => undefined); }}
              testID="secure-unlock-password-fallback"
              variant="primary"
            />
          ) : null}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  scrollContent: { padding: 16 },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { gap: 12, padding: 16 },
  title: { fontWeight: '700', textAlign: 'auto', writingDirection: 'auto' },
});
