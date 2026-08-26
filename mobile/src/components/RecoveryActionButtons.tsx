import * as Crypto from 'expo-crypto';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { MobileInboxItem, MobileSyncRecoveryAction } from '@neryth/shared/mobile';

import { useAppTheme } from '@/design/theme';
import { recoveryActionTranslationKey } from '@/i18n/fieldLabels';
import { useMobileRuntime } from '@/runtime/context';
import type { MobileClientSyncRecoveryCommand } from '@/runtime/fieldOperations';

type SyncAttentionItem = Extract<MobileInboxItem, { kind: 'SYNC_ATTENTION' }>;

const RECOVERY_ACTION_PRESENTATION_IDS: Readonly<Record<MobileSyncRecoveryAction, string>> = {
  CORRECT: 'correct-local',
  OMIT: 'omit-local',
  DEFER: 'defer-local',
  RETRY: 'retry-local',
};

function nextDay(): string {
  return new Date(Date.now() + 24 * 60 * 60_000).toISOString();
}

export function RecoveryActionButtons({ item, onRecovered }: {
  item: SyncAttentionItem;
  onRecovered?(): void | Promise<void>;
}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const queryClient = useQueryClient();
  const identities = useRef(new Map<string, { idempotencyKey: string; deferUntil?: string }>());
  const [busy, setBusy] = useState<MobileSyncRecoveryAction | null>(null);
  const [failed, setFailed] = useState(false);
  const canWrite = snapshot.accountAccess?.mode === 'FULL' && snapshot.writeAuthority === 'FULL';

  const execute = async (action: MobileSyncRecoveryAction) => {
    const fingerprint = [item.recordId, action, item.state, item.baseVersion ?? 'NULL'].join(':');
    const identity = identities.current.get(fingerprint) ?? {
      idempotencyKey: `recovery-${Crypto.randomUUID()}`,
      ...(action === 'DEFER' ? { deferUntil: nextDay() } : {}),
    };
    identities.current.set(fingerprint, identity);
    setBusy(action);
    setFailed(false);
    try {
      const base = {
        operationId: item.recordId,
        expectedState: item.state,
        expectedBaseVersion: item.baseVersion,
        idempotencyKey: identity.idempotencyKey,
      };
      const command: MobileClientSyncRecoveryCommand = action === 'DEFER'
        ? { ...base, action: 'DEFER', deferUntil: identity.deferUntil! }
        : action === 'RETRY'
          ? { ...base, action: 'RETRY' }
          : action === 'CORRECT'
            ? { ...base, action: 'CORRECT' }
            : { ...base, action: 'OMIT' };
      await runtime.field.recoverSyncOperation(command);
      identities.current.delete(fingerprint);
      await runtime.resumeOnline().catch(() => undefined);
      await queryClient.invalidateQueries({ queryKey: ['mobile-field'] });
      await onRecovered?.();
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
