import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Pressable, ScrollView, StyleSheet, View, type AppStateStatus } from 'react-native';
import { AppText as Text } from './AppText';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '@/design/theme';
import type { PrincipalVaultSession } from '@/db/vault';
import { isOperationalForeground } from '@/runtime/appState';
import { AccountStateFocusHeading } from './AccountStateFocusHeading';

export type UnlockState =
  | 'LOCKED'
  | 'UNLOCKING'
  | 'UNLOCKED'
  | 'REVOKED'
  | 'KEY_UNAVAILABLE'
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
  const { palette, tokens } = useAppTheme();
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
    if (effectiveState !== 'LOCKED' && effectiveState !== 'BIOMETRIC_RETRY' && effectiveState !== 'EVIDENCE_RETRY') return;
    const attemptGeneration = unlockGeneration.current;
    setGate({ observedInitialState: initialState, state: 'UNLOCKING' });
    try {
      const backgroundClose = pendingBackgroundClose.current;
      if (backgroundClose) await backgroundClose;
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
              : isTransientBiometricError(error) ? 'BIOMETRIC_RETRY' : 'KEY_UNAVAILABLE'
            : 'LOCKED',
        });
      }
    }
  };
  if (effectiveState === 'UNLOCKED') return <>{children}</>;
  const biometricInvalidated = effectiveState === 'BIOMETRIC_INVALIDATED';
  const biometricRetry = effectiveState === 'BIOMETRIC_RETRY';
  const evidenceRetry = effectiveState === 'EVIDENCE_RETRY';
  const unavailable = effectiveState === 'REVOKED' || effectiveState === 'KEY_UNAVAILABLE' || biometricInvalidated;
  const actionLabel = t(effectiveState === 'UNLOCKING'
    ? 'workExecution.unlock.unlocking'
    : evidenceRetry ? 'actions.retry'
      : biometricRetry ? 'workExecution.unlock.retry' : 'workExecution.unlock.action');
  const titleKey = evidenceRetry
    ? 'workExecution.receipts.PENDING_EVIDENCE.label'
    : biometricInvalidated
    ? 'workExecution.unlock.biometricInvalidatedTitle'
    : biometricRetry
      ? 'workExecution.unlock.biometricRetryTitle'
    : unavailable
      ? `workExecution.unlock.${effectiveState === 'REVOKED' ? 'revokedTitle' : 'keyUnavailableTitle'}`
      : 'workExecution.unlock.title';
  const bodyKey = evidenceRetry
    ? 'workExecution.receipts.PENDING_EVIDENCE.description'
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
          style={[styles.card, { backgroundColor: palette.surface, borderColor: unavailable ? palette.critical : palette.border }]}
          testID="secure-unlock-gate"
        >
          <AccountStateFocusHeading focusKey={effectiveState} maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>
            {t(titleKey)}
          </AccountStateFocusHeading>
          <Text
            maxFontSizeMultiplier={tokens.type.maximumScale}
            style={[styles.body, { color: palette.mutedText }]}
            testID={evidenceRetry ? 'secure-unlock-evidence-retry' : undefined}
          >
            {t(bodyKey)}
          </Text>
          {!unavailable ? (
            <Pressable
              accessibilityLabel={actionLabel}
              accessibilityRole="button"
              accessibilityState={{ busy: effectiveState === 'UNLOCKING', disabled: effectiveState === 'UNLOCKING' }}
              disabled={effectiveState === 'UNLOCKING'}
              onPress={unlockVault}
              style={({ pressed }) => [styles.action, {
                backgroundColor: pressed ? palette.focus : palette.action,
                minHeight: tokens.size.minimumTouchTarget,
              }]}
              testID="secure-unlock-action"
            >
              <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.actionText, { color: palette.onAction }]}>
                {actionLabel}
              </Text>
            </Pressable>
          ) : null}
          {(biometricInvalidated || biometricRetry) && onPasswordFallback ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => { void Promise.resolve().then(onPasswordFallback).catch(() => undefined); }}
              style={({ pressed }) => [styles.action, {
                backgroundColor: pressed ? palette.focus : palette.action,
                minHeight: tokens.size.minimumTouchTarget,
              }]}
              testID="secure-unlock-password-fallback"
            >
              <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.actionText, { color: palette.onAction }]}>
                {t('workExecution.unlock.passwordFallback')}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  scrollContent: { padding: 16 },
  action: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16 },
  actionText: { fontSize: 16, fontWeight: '800' },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 16, borderWidth: 1, gap: 12, padding: 16 },
  title: { fontSize: 20, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
