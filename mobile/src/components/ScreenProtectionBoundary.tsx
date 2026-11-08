import type { PropsWithChildren } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, View, type AppStateStatus } from 'react-native';
import { AppText as Text } from './AppText';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import {
  productionScreenProtection,
  screenProtectionRecoveryFor,
  type ScreenProtectionArm,
} from '@/security/screenProtection';
import { AccountStateFocusHeading } from './AccountStateFocusHeading';

type ProtectionState = 'ARMING' | 'FAILED_RETRYABLE' | 'FAILED_TERMINAL' | 'READY';

export function ScreenProtectionBoundary({
  children,
  protection = productionScreenProtection,
}: PropsWithChildren<{ protection?: ScreenProtectionArm }>) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const [protectionState, setProtectionState] = useState<ProtectionState>('ARMING');
  const [childrenMounted, setChildrenMounted] = useState(false);
  const [shielded, setShielded] = useState(AppState.currentState !== 'active');
  const appState = useRef<AppStateStatus>(AppState.currentState ?? 'background');
  const armGeneration = useRef(0);
  const mounted = useRef(true);

  const arm = useCallback(() => {
    const generation = ++armGeneration.current;
    setProtectionState('ARMING');
    setShielded(true);
    void protection.arm().then(
      () => {
        if (!mounted.current || generation !== armGeneration.current || appState.current !== 'active') return;
        setChildrenMounted(true);
        setProtectionState('READY');
        setShielded(false);
      },
      (error) => {
        if (!mounted.current || generation !== armGeneration.current || appState.current !== 'active') return;
        setProtectionState(screenProtectionRecoveryFor(error) === 'RETRYABLE_TIMEOUT'
          ? 'FAILED_RETRYABLE'
          : 'FAILED_TERMINAL');
        setShielded(true);
      },
    );
  }, [protection]);

  useEffect(() => {
    mounted.current = true;
    void Promise.resolve().then(arm);
    const handleAppStateChange = (nextState: AppStateStatus) => {
      appState.current = nextState;
      if (nextState === 'active') {
        arm();
        return;
      }
      armGeneration.current += 1;
      setShielded(true);
    };
    const subscription = AppState.addEventListener('change', handleAppStateChange);
    return () => {
      mounted.current = false;
      armGeneration.current += 1;
      subscription.remove();
    };
  }, [arm]);

  if (!childrenMounted) {
    const retryable = protectionState === 'FAILED_RETRYABLE';
    const failed = retryable || protectionState === 'FAILED_TERMINAL';
    return (
      <SafeAreaView style={[styles.safeArea, { backgroundColor: palette.background }]}>
        <View style={[styles.statusCard, { backgroundColor: palette.surface, borderColor: failed ? palette.critical : palette.border }]}>
          <AccountStateFocusHeading
            focusKey={protectionState}
            maxFontSizeMultiplier={tokens.type.maximumScale}
            style={[styles.title, { color: palette.text }]}
          >
            {t(retryable
              ? 'screenProtection.timeoutTitle'
              : failed ? 'screenProtection.failureTitle' : 'screenProtection.armingTitle')}
          </AccountStateFocusHeading>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>
            {t(retryable
              ? 'screenProtection.timeoutDescription'
              : failed ? 'screenProtection.failureDescription' : 'screenProtection.armingDescription')}
          </Text>
          {retryable ? (
            <Pressable
              accessibilityRole="button"
              onPress={arm}
              style={({ pressed }) => [styles.action, {
                backgroundColor: pressed ? palette.focus : palette.action,
                minHeight: tokens.size.minimumTouchTarget,
              }]}
              testID="screen-protection-retry"
            >
              <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.actionLabel, { color: palette.onAction }]}>
                {t('screenProtection.retry')}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </SafeAreaView>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: palette.background }]}>
      <View
        accessibilityElementsHidden={shielded}
        importantForAccessibility={shielded ? 'no-hide-descendants' : 'auto'}
        style={[styles.container, shielded ? styles.hiddenContent : null]}
        testID="screen-protection-content"
      >
        {children}
      </View>
      {shielded ? (
        <View
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          pointerEvents="auto"
          style={[StyleSheet.absoluteFill, { backgroundColor: palette.background }]}
          testID="screen-protection-shield"
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  action: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16 },
  actionLabel: { fontSize: 16, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  container: { flex: 1 },
  hiddenContent: { opacity: 0 },
  safeArea: { flex: 1, justifyContent: 'center', padding: 24 },
  statusCard: { borderRadius: 16, borderWidth: 1, gap: 16, padding: 20 },
  title: { fontSize: 22, fontWeight: '800', lineHeight: 28, textAlign: 'auto', writingDirection: 'auto' },
});
