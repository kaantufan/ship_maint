import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '@/design/theme';
import type { PrincipalVaultSession } from '@/db/vault';

export type UnlockState = 'LOCKED' | 'UNLOCKING' | 'UNLOCKED' | 'REVOKED' | 'KEY_UNAVAILABLE';

export function SecureUnlockGate({
  children,
  initialState = 'LOCKED',
  lock,
  unlock,
}: React.PropsWithChildren<{
  initialState?: Extract<UnlockState, 'LOCKED' | 'REVOKED' | 'KEY_UNAVAILABLE'>;
  lock?(session: PrincipalVaultSession): Promise<void>;
  unlock(): Promise<PrincipalVaultSession>;
}>) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const [gate, setGate] = useState<{ observedInitialState: typeof initialState; state: UnlockState }>({
    observedInitialState: initialState,
    state: initialState,
  });
  const session = useRef<PrincipalVaultSession | null>(null);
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
    if (initialState === 'LOCKED') return;
    const current = session.current;
    session.current = null;
    if (current) void Promise.resolve(closeSession(current)).catch(() => undefined);
  }, [closeSession, initialState]);

  const unlockVault = async () => {
    if (effectiveState !== 'LOCKED') return;
    setGate({ observedInitialState: initialState, state: 'UNLOCKING' });
    try {
      const opened = await unlock();
      if (!mounted.current || unlockGuard.cancelled || unlockGuard.initialState !== 'LOCKED') {
        await closeSession(opened);
        return;
      }
      session.current = opened;
      setGate({ observedInitialState: initialState, state: 'UNLOCKED' });
    } catch {
      if (mounted.current && !unlockGuard.cancelled) {
        setGate({ observedInitialState: initialState, state: 'KEY_UNAVAILABLE' });
      }
    }
  };
  if (effectiveState === 'UNLOCKED') return <>{children}</>;
  const unavailable = effectiveState === 'REVOKED' || effectiveState === 'KEY_UNAVAILABLE';
  return (
    <View
      accessibilityRole="summary"
      style={[styles.card, { backgroundColor: palette.surface, borderColor: unavailable ? palette.critical : palette.border }]}
      testID="secure-unlock-gate"
    >
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>
        {t(unavailable ? `workExecution.unlock.${effectiveState === 'REVOKED' ? 'revokedTitle' : 'keyUnavailableTitle'}` : 'workExecution.unlock.title')}
      </Text>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>
        {t(unavailable ? `workExecution.unlock.${effectiveState === 'REVOKED' ? 'revokedBody' : 'keyUnavailableBody'}` : 'workExecution.unlock.body')}
      </Text>
      {!unavailable ? (
        <Pressable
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
            {t(effectiveState === 'UNLOCKING' ? 'workExecution.unlock.unlocking' : 'workExecution.unlock.action')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  action: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16 },
  actionText: { fontSize: 16, fontWeight: '800' },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 16, borderWidth: 1, gap: 12, padding: 16 },
  title: { fontSize: 20, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
