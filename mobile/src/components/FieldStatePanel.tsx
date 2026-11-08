import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { AccessibleStateMessage, type AccessibleStateTone } from './AccessibleStateMessage';
import { Button } from './Button';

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

const STATE_ICONS: Partial<Record<FieldState, ComponentProps<typeof Ionicons>['name']>> = {
  empty: 'file-tray-outline',
  offlineNoCache: 'cloud-offline-outline',
  permissionDenied: 'lock-closed-outline',
  rateLimited: 'hourglass-outline',
  serverError: 'alert-circle-outline',
  stale: 'time-outline',
  unavailable: 'alert-circle-outline',
};

export function FieldStatePanel({
  state,
  onRetry,
  testID,
  announcement = ASSERTIVE_STATES.has(state) ? 'assertive' : 'polite',
  title,
  description,
  retryDisabled = false,
  tone = CRITICAL_STATES.has(state) ? 'critical' : WARNING_STATES.has(state) ? 'warning' : 'informational',
}: {
  state: FieldState;
  onRetry?: () => void;
  testID: string;
  announcement?: 'polite' | 'assertive';
  title?: string;
  description?: string;
  retryDisabled?: boolean;
  tone?: AccessibleStateTone;
}) {
  const { t } = useTranslation();
  const { palette } = useAppTheme();
  const icon = STATE_ICONS[state];
  return (
    <View style={styles.stack}>
      {icon ? <Ionicons accessible={false} color={palette.mutedText} name={icon} size={32} style={styles.icon} /> : null}
      <AccessibleStateMessage
        announcement={announcement}
        message={description ?? t(`states.${state}.description`)}
        testID={testID}
        title={title ?? t(`states.${state}.title`)}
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
        <Button
          disabled={retryDisabled}
          label={t('actions.retry')}
          onPress={onRetry}
          testID={`${testID}-retry`}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  icon: { alignSelf: 'center' },
  stack: { gap: 10 },
});
