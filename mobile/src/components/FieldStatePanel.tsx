import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { AccessibleStateMessage, type AccessibleStateTone } from './AccessibleStateMessage';

export type FieldState =
  | 'loading'
  | 'empty'
  | 'offlineNoCache'
  | 'stale'
  | 'unavailable'
  | 'permissionDenied'
  | 'interruptedDraft'
  | 'queued'
  | 'partialUpload'
  | 'conflict'
  | 'rejected'
  | 'recovered'
  | 'serverError'
  | 'rateLimited';

const ASSERTIVE_STATES = new Set<FieldState>([
  'conflict',
  'permissionDenied',
  'rejected',
  'serverError',
  'unavailable',
]);

const WARNING_STATES = new Set<FieldState>([
  'offlineNoCache',
  'partialUpload',
  'rateLimited',
  'stale',
]);

const CRITICAL_STATES = new Set<FieldState>([
  'conflict',
  'permissionDenied',
  'rejected',
  'serverError',
  'unavailable',
]);

export function FieldStatePanel({
  state,
  onRetry,
  testID,
  announcement = ASSERTIVE_STATES.has(state) ? 'assertive' : 'polite',
  description,
  retryDisabled = false,
  tone = CRITICAL_STATES.has(state) ? 'critical' : WARNING_STATES.has(state) ? 'warning' : 'informational',
}: {
  state: FieldState;
  onRetry?: () => void;
  testID: string;
  announcement?: 'polite' | 'assertive';
  description?: string;
  retryDisabled?: boolean;
  tone?: AccessibleStateTone;
}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  return (
    <View style={styles.stack}>
      <AccessibleStateMessage
        announcement={announcement}
        message={description ?? t(`states.${state}.description`)}
        testID={testID}
        title={t(`states.${state}.title`)}
        tone={tone}
      />
      {state === 'loading' ? (
        <ActivityIndicator
          accessibilityLabel={t('states.loading.title')}
          accessibilityElementsHidden
          color={palette.action}
          importantForAccessibility="no"
          testID={`${testID}-progress`}
        />
      ) : null}
      {onRetry ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: retryDisabled }}
          disabled={retryDisabled}
          onPress={onRetry}
          style={[styles.action, {
            backgroundColor: palette.action,
            minHeight: tokens.size.minimumTouchTarget,
            opacity: retryDisabled ? 0.55 : 1,
          }]}
        >
          <Text
            maxFontSizeMultiplier={tokens.type.maximumScale}
            style={[styles.actionText, { color: palette.onAction }]}
          >
            {t('actions.retry')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  action: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16 },
  actionText: { fontSize: 16, fontWeight: '800' },
  stack: { gap: 10 },
});
