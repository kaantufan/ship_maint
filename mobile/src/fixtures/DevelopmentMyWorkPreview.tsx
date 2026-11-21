import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { EvidenceRecord } from '@/evidence';
import type { CachedAssignedWork, WorkExecutionDraft } from '@/features/work-execution';
import { WorkExecutionRunner } from '@/components/WorkExecutionRunner';
import { useAppTheme } from '@/design/theme';

const IDS = {
  companyId: '00000000-0000-4000-8000-000000000101', principalId: '00000000-0000-4000-8000-000000000102',
  facilityId: '00000000-0000-4000-8000-000000000103', localId: '00000000-0000-4000-8000-000000000104',
  workOrderId: '00000000-0000-4000-8000-000000000105', partId: '00000000-0000-4000-8000-000000000106',
  checklist: ['00000000-0000-4000-8000-000000000107', '00000000-0000-4000-8000-000000000108', '00000000-0000-4000-8000-000000000109'],
} as const;

export function DevelopmentMyWorkPreview() {
  const { t } = useTranslation();
  const { palette } = useAppTheme();
  const previewWork: CachedAssignedWork = {
    ...IDS,
    authzVersion: 1,
    checklistItems: IDS.checklist.map((id, index) => ({
      id,
      description: t(`workExecution.checklist.item${index + 1}`),
      expectedCompleted: false,
    })),
    meteredPartId: IDS.partId, meterExpectedVersion: 2,
    baseVersion: '7', title: t('workExecution.preview.workTitle'), assetName: t('workExecution.preview.assetName'),
    updatedAt: '2026-08-05T00:00:00.000Z',
  };
  return <>
    <Text accessibilityRole="alert" style={{ color: palette.warning }} testID="development-preview-label">
      {t('workExecution.preview.disclaimer')}
    </Text>
    <WorkExecutionRunner
      cachedWork={previewWork}
      onCaptureCleanupFailure={async () => { throw new Error('DEVELOPMENT_PREVIEW_ONLY'); }}
      onDiscardEvidence={async () => undefined}
      onDraftChange={() => undefined}
      onProtectPhoto={async (): Promise<EvidenceRecord> => ({
        ...IDS, authzVersion: 1, clientEvidenceId: IDS.localId, idempotencyKey: IDS.localId,
        opaqueFileName: `${IDS.localId}.bin`,
        mimeType: 'image/jpeg', plaintextSha256: 'a'.repeat(64), plaintextByteSize: 1024, ciphertextByteSize: 1052,
        state: 'READY', createdAt: new Date().toISOString(),
      })}
      onQueue={async (draft: WorkExecutionDraft) => ({ ...draft, status: 'PENDING_EVIDENCE', updatedAt: new Date().toISOString() })}
      role="TECHNICIAN"
    />
  </>;
}
