import type { TFunction } from 'i18next';
import { useQuery } from '@tanstack/react-query';
import { Share, StyleSheet, View } from 'react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppText as Text } from './AppText';
import { Button } from './Button';
import { FieldRecordCard } from './FieldRecordCard';
import { useAppTheme } from '@/design/theme';
import { useMobileRuntime } from '@/runtime/context';
import type { UnsentWork } from '@/features/work-execution';
import { formatLocalizedDateTime, INVALID_LOCALIZED_VALUE } from '@/presentation/localizedFormatters';

/** This user's work the server has not confirmed (local, read-only); refetched whenever sync or the open draft moves. */
export function useUnsentWork() {
  const { runtime, snapshot } = useMobileRuntime();
  const principal = snapshot.principal;
  return useQuery({
    // Under 'mobile-field' so sign-out and scope changes purge it with the other field caches.
    queryKey: [
      'mobile-field', 'unsent-work', principal?.companyId ?? null, principal?.principalId ?? null,
      snapshot.activeFacility?.id ?? null, principal?.authzVersion ?? null, snapshot.phase, snapshot.writeAuthority,
      snapshot.lastSuccessfulSync, snapshot.onlineSyncState ?? null, snapshot.draft?.status ?? null,
      snapshot.draft?.updatedAt ?? null, snapshot.workItems.length,
    ],
    enabled: principal !== null,
    // Fails while the vault is not open; that is an answer, not a transient error.
    retry: false,
    queryFn: () => runtime.listUnsentWork(),
  });
}

/** Work that cannot reach the office through normal sync any more, or needs the user to act. */
export function stuckUnsentWork(items: readonly UnsentWork[] | undefined): readonly UnsentWork[] {
  return (items ?? []).filter((item) => item.reason === 'FROZEN' || item.reason === 'REMOVED' || item.reason === 'FAILED');
}

/** Plain-text copy of what was done, for the OS share sheet. Photos stay encrypted on the phone and are only counted. */
export function unsentWorkSummary(work: UnsentWork, t: TFunction, locale: string): string {
  const finished = work.completedAt ? formatLocalizedDateTime(work.completedAt, locale) : INVALID_LOCALIZED_VALUE;
  const lines = [
    work.title,
    ...(work.assetName ? [work.assetName] : []),
    finished === INVALID_LOCALIZED_VALUE ? t('unsentWork.summary.notFinished') : t('unsentWork.summary.finished', { time: finished }),
  ];
  if (work.checklist.length > 0) {
    lines.push(t('unsentWork.summary.checklist'));
    for (const item of work.checklist) {
      const answer = item.answer ? t(`workExecution.checklist.${item.answer}`) : t('unsentWork.summary.unanswered');
      lines.push(`- ${item.description}: ${answer}`);
    }
  }
  if (work.meterValue) lines.push(t('unsentWork.summary.meter', { value: work.meterValue }));
  if (work.comment) lines.push(t('unsentWork.summary.comment', { comment: work.comment }));
  lines.push(t('unsentWork.summary.evidence', { count: work.evidenceCount }));
  lines.push(t(`unsentWork.reasons.${work.reason}`));
  return lines.join('\n');
}

export function UnsentWorkCard({ items: given, testID = 'unsent-work' }: { items: readonly UnsentWork[]; testID?: string }) {
  const { t, i18n } = useTranslation();
  const { palette } = useAppTheme();
  const [shareFailed, setShareFailed] = useState(false);
  // The item whose share is waiting for the user to confirm that the text leaves the app.
  const [confirming, setConfirming] = useState<string | null>(null);
  const locale = i18n.resolvedLanguage ?? i18n.language;
  // Only the user's own work that can no longer be sent normally is ever offered for sharing.
  const items = stuckUnsentWork(given);
  if (items.length === 0) return null;
  return (
    <FieldRecordCard
      status={t('unsentWork.count', { count: items.length })}
      statusTone="critical"
      testID={testID}
      title={t('unsentWork.title')}
    >
      <View style={styles.stack}>
        {items.map((work) => (
          <View key={`${work.facilityId}:${work.localId}`} style={styles.item} testID={`${testID}-item-${work.localId}`}>
            <Text style={[styles.title, { color: palette.text }]}>{work.title}</Text>
            <Text accessibilityRole="alert" style={[styles.body, { color: palette.mutedText }]}>
              {t(`unsentWork.reasons.${work.reason}`)}
            </Text>
            {confirming === work.localId ? (
              <>
                <Text style={[styles.body, { color: palette.warning }]} testID={`${testID}-share-notice-${work.localId}`}>
                  {t('unsentWork.shareLeavesApp')}
                </Text>
                <Button
                  icon="share-outline"
                  label={t('unsentWork.share')}
                  onError={() => setShareFailed(true)}
                  onPress={async () => {
                    setShareFailed(false);
                    setConfirming(null);
                    await Share.share({ title: work.title, message: unsentWorkSummary(work, t, locale) });
                  }}
                  testID={`${testID}-share-confirm-${work.localId}`}
                  variant="primary"
                />
                <Button label={t('actions.cancel')} onPress={() => setConfirming(null)} testID={`${testID}-share-cancel-${work.localId}`} />
              </>
            ) : (
              <Button
                icon="share-outline"
                label={t('unsentWork.share')}
                onPress={() => { setShareFailed(false); setConfirming(work.localId); }}
                testID={`${testID}-share-${work.localId}`}
              />
            )}
          </View>
        ))}
        {shareFailed ? (
          <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]} testID={`${testID}-share-error`}>
            {t('field.more.actionFailed')}
          </Text>
        ) : null}
      </View>
    </FieldRecordCard>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  item: { gap: 6 },
  stack: { gap: 16 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'auto', writingDirection: 'auto' },
});
