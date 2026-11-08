import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';
import type {
  MobileInboxItem,
  MobileSyncRecoveryAction,
  MobileSyncRecoveryCommandResponse,
} from '@neryth/shared/mobile';

import { useAppTheme } from '@/design/theme';
import { recoveryActionTranslationKey } from '@/i18n/fieldLabels';
import { useMobileRuntime } from '@/runtime/context';

type SyncAttentionItem = Extract<MobileInboxItem, { kind: 'SYNC_ATTENTION' }>;

const RECOVERY_ACTION_PRESENTATION_IDS: Readonly<Record<MobileSyncRecoveryAction, string>> = {
  CORRECT: 'correct-local',
  OMIT: 'omit-local',
  DEFER: 'defer-local',
  RETRY: 'retry-local',
};

const RECOVERY_OUTCOMES: Readonly<Record<MobileSyncRecoveryAction, MobileSyncRecoveryCommandResponse['outcome']>> = {
  RETRY: 'REQUEUED',
  DEFER: 'DEFERRED',
  CORRECT: 'CORRECTION_REQUIRED',
  OMIT: 'OMITTED',
};

export function RecoveryActionButtons({ item, onRecovered }: {
  item: SyncAttentionItem;
  onRecovered?(receipt: MobileSyncRecoveryCommandResponse): void | Promise<void>;
}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<MobileSyncRecoveryAction | null>(null);
  const [failed, setFailed] = useState(false);
  const canWrite = snapshot.accountAccess?.mode === 'FULL' && snapshot.writeAuthority === 'FULL';

  const execute = async (action: MobileSyncRecoveryAction) => {
    setBusy(action);
    setFailed(false);
    try {
      const receipt = await runtime.recoverSyncAttention(item, action);
      if (receipt.operationId !== item.recordId
        || receipt.action !== action
        || receipt.outcome !== RECOVERY_OUTCOMES[action]
        || receipt.state !== item.state
        || receipt.baseVersion !== item.baseVersion) {
        throw new Error('MOBILE_RECOVERY_RECEIPT_MISMATCH');
      }
      if (action === 'CORRECT') {
        if (item.state !== 'CONFLICT' && item.state !== 'REJECTED') {
          throw new Error('MOBILE_RECOVERY_RECEIPT_MISMATCH');
        }
        await runtime.prepareSyncCorrection(receipt.operationId, item.state);
      }
      await runtime.resumeOnline().catch(() => undefined);
      await queryClient.invalidateQueries({ queryKey: ['mobile-field'] });
      await onRecovered?.(receipt);
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };

  if (!canWrite) return null;

  return (
    <View style={styles.stack}>
      <View style={styles.actions}>
        {item.allowedActions.map((action) => {
          const key = recoveryActionTranslationKey(action);
          if (!key) return null;
          const disabled = busy !== null || !snapshot.online;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled, busy: busy === action }}
              disabled={disabled}
              key={action}
              onPress={() => void execute(action)}
              style={[
                styles.button,
                {
                  backgroundColor: action === 'OMIT' ? palette.critical : palette.action,
                  minHeight: tokens.size.minimumTouchTarget,
                  opacity: disabled ? 0.55 : 1,
                },
              ]}
              testID={`recovery-${item.recordId}-${RECOVERY_ACTION_PRESENTATION_IDS[action]}`}
            >
              <Text style={{ color: action === 'OMIT' ? palette.surface : palette.onAction, fontWeight: '800' }}>
                {t(key)}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {failed ? (
        <Text accessibilityRole="alert" style={{ color: palette.critical }} testID={`recovery-${item.recordId}-error`}>
          {t('field.more.actionFailed')}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 12 },
  stack: { gap: 8 },
});
