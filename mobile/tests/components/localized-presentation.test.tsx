import fs from 'node:fs';
import path from 'node:path';

import { render } from '@testing-library/react-native';

import { SyncCenter } from '@/components/SyncCenter';
import { WorkExecutionRunner } from '@/components/WorkExecutionRunner';
import type { EvidenceRecord } from '@/evidence';
import { startDraft, type CachedAssignedWork } from '@/features/work-execution';
import i18n from '@/i18n';
import { formatLocalizedDateTime, formatLocalizedFileSize } from '@/presentation/localizedFormatters';

const localeCodes = ['en', 'tr', 'de', 'es', 'fr', 'ja', 'ko', 'pt', 'ru', 'zh', 'ar'] as const;
const pluralSuffixes = ['zero', 'one', 'two', 'few', 'many', 'other'] as const;
const instant = '2026-08-27T08:00:00.000Z';

beforeEach(async () => i18n.changeLanguage('en'));

test('all locales ship the complete plural superset for evidence count and rate-limit retry', () => {
  const root = path.resolve(__dirname, '../..');
  for (const locale of localeCodes) {
    const resource = JSON.parse(fs.readFileSync(
      path.join(root, 'src/i18n/locales', `${locale}.json`),
      'utf8',
    ));
    for (const suffix of pluralSuffixes) {
      expect(resource.workExecution.evidence[`count_${suffix}`]).toEqual(expect.any(String));
      expect(resource.states.rateLimited[`retryAfter_${suffix}`]).toEqual(expect.any(String));
    }
  }
});

test('sync receipts localize strict instants and never render their raw ISO source', () => {
  const view = render(<SyncCenter recoveredReceipts={[{
    schemaVersion: 1,
    receiptHash: 'a'.repeat(64),
    response: {
      operationId: '00000000-0000-4000-8000-000000000001',
      action: 'RETRY',
      outcome: 'APPLIED',
      state: 'APPLIED',
      baseVersion: '7',
      availableAt: instant,
      processedAt: instant,
      terminal: true,
      replayed: false,
    },
  } as never]} />);

  expect(view.getByText(new RegExp(formatLocalizedDateTime(instant, 'en')))).toBeOnTheScreen();
  expect(JSON.stringify(view.toJSON())).not.toContain(instant);
});

test('work evidence renders a locale-aware IEC size', () => {
  const ids = {
    companyId: '00000000-0000-4000-8000-000000000001',
    principalId: '00000000-0000-4000-8000-000000000002',
    facilityId: '00000000-0000-4000-8000-000000000003',
    localId: '00000000-0000-4000-8000-000000000004',
    workOrderId: '00000000-0000-4000-8000-000000000005',
  };
  const work: CachedAssignedWork = {
    ...ids,
    authzVersion: 7,
    baseVersion: '7',
    title: 'Pump inspection',
    assetName: 'Pump',
    checklistItems: [],
    meteredPartId: null,
    meterExpectedVersion: null,
    updatedAt: instant,
  };
  const evidence: EvidenceRecord = {
    ...ids,
    authzVersion: 7,
    clientEvidenceId: ids.localId,
    idempotencyKey: ids.localId,
    opaqueFileName: `${ids.localId}.bin`,
    mimeType: 'image/jpeg',
    kind: 'PHOTO',
    displayName: 'pump.jpg',
    plaintextSha256: 'a'.repeat(64),
    plaintextByteSize: 1536,
    ciphertextByteSize: 1564,
    state: 'READY',
    createdAt: instant,
  };
  const draft = { ...startDraft(work, instant), evidenceItems: [evidence] };
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    initialDraft={draft}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={jest.fn(async () => undefined)}
    onDraftChange={jest.fn(async () => undefined)}
    onProtectPhoto={jest.fn(async () => evidence)}
    onQueue={jest.fn(async () => draft)}
    role="TECHNICIAN"
  />);

  expect(view.getByTestId('evidence-size-0').props.children)
    .toContain(formatLocalizedFileSize(1536, 'en'));
});
