import { fireEvent, render } from '@testing-library/react-native';

import { MobileApiError, MobileProtocolError, MobileTransportError } from '@/api/client';
import { SyncCenter } from '@/components/SyncCenter';
import i18n from '@/i18n';
import type { DurableSyncRecoveryReceipt } from '@/sync/recoveryJournal';

const attention = {
  kind: 'SYNC_ATTENTION' as const,
  recordId: '00000000-0000-4000-8000-000000000021',
  entityType: 'WorkOrder',
  entityId: '10000000-0000-4000-8000-000000000021',
  state: 'CONFLICT' as const,
  baseVersion: '7', errorCode: 'PRIVATE_SYNC_DETAIL', retryAt: null, updatedAt: null,
  allowedActions: [],
};
const receipt: DurableSyncRecoveryReceipt = {
  receiptHash: 'a'.repeat(64), requestHash: 'b'.repeat(64), responseHash: 'c'.repeat(64),
  receivedAt: '2026-08-05T10:00:01.000Z',
  response: {
    operationId: attention.recordId, action: 'RETRY', outcome: 'REQUEUED', state: 'RETRYABLE',
    baseVersion: '7', availableAt: '2026-08-05T10:00:00.000Z',
    processedAt: '2026-08-05T10:00:00.000Z', terminal: false, replayed: false,
  },
};
const freshInbox = { state: 'FRESH' as const, online: true, pending: false, error: null };

beforeEach(async () => i18n.changeLanguage('en'));

test.each(['retry-required', 'recovered'])('an empty %s filter never claims a global all-clear', (filter) => {
  const view = render(<SyncCenter attentions={[attention]} inbox={freshInbox} historyStatus="ready" />);
  fireEvent.press(view.getByTestId(`sync-filter-${filter}`));
  expect(view.queryByTestId('sync-center-empty')).toBeNull();
  expect(view.getByTestId('sync-center-filter-empty')).toHaveTextContent('No sync records match this filter.');
  fireEvent.press(view.getByTestId('sync-filter-all'));
  expect(view.getByTestId(`sync-attention-${attention.recordId}`)).toBeOnTheScreen();
  expect(view.queryByTestId('sync-center-filter-empty')).toBeNull();
});

test('only a verified fresh inbox and ready history can report a global all-clear', () => {
  const view = render(<SyncCenter inbox={freshInbox} historyStatus="ready" />);
  expect(view.getByTestId('sync-center-empty')).toHaveTextContent('Nothing needs your attention');
});

test.each([
  [undefined, true, true, 'loading'],
  [undefined, false, true, 'unavailable'],
  ['NONE', false, false, 'offline-no-cache'],
  ['FORBIDDEN', false, true, 'permission-denied'],
  ['STALE', false, true, 'stale'],
] as const)('unverified inbox %s/%s cannot report an all-clear', (state, pending, online, suffix) => {
  const view = render(<SyncCenter inbox={{ state, pending, online, error: null }} historyStatus="ready" />);
  expect(view.queryByTestId('sync-center-empty')).toBeNull();
  expect(view.getByTestId(`sync-inbox-${suffix}`)).toBeOnTheScreen();
});

test.each(['loading', 'unknown'] as const)('unverified recovery history %s prevents an all-clear', (historyStatus) => {
  const view = render(<SyncCenter inbox={freshInbox} historyStatus={historyStatus} />);
  expect(view.queryByTestId('sync-center-empty')).toBeNull();
  expect(view.getByTestId(`sync-recovery-history-${historyStatus}`)).toBeOnTheScreen();
});

test('stale attention survives a pending transport retry with a warning', () => {
  const view = render(<SyncCenter attentions={[attention]} historyStatus="ready"
    inbox={{ state: 'STALE', online: false, pending: true, error: new MobileTransportError() }} />);
  expect(view.getByTestId('sync-inbox-stale')).toBeOnTheScreen();
  expect(view.getByTestId(`sync-attention-${attention.recordId}`)).toBeOnTheScreen();
  expect(view.queryByTestId('sync-center-empty')).toBeNull();
  expect(JSON.stringify(view.toJSON())).not.toContain('PRIVATE_SYNC_DETAIL');
});

test.each([
  [new MobileApiError(401, 'PRIVATE_AUTH', 'PRIVATE_AUTH_DETAIL', null), 'sign-in-required'],
  [new MobileApiError(403, 'PRIVATE_DENIAL', 'PRIVATE_DENIAL_DETAIL', null), 'permission-denied'],
  [new MobileProtocolError(), 'unavailable'],
] as const)('inbox failure %s hides cached attention but preserves independent local records', (error, suffix) => {
  const view = render(<SyncCenter attentions={[attention]} recoveredReceipts={[receipt]} state="ACCEPTED"
    inbox={{ state: 'STALE', online: true, pending: false, error }} historyStatus="ready" />);
  expect(view.getByTestId(`sync-inbox-${suffix}`)).toBeOnTheScreen();
  expect(view.queryByTestId(`sync-attention-${attention.recordId}`)).toBeNull();
  expect(view.getByTestId(`sync-receipt-${receipt.receiptHash}`)).toBeOnTheScreen();
  expect(view.getByTestId('receipt-server-received')).toBeOnTheScreen();
  expect(view.queryByTestId('sync-center-empty')).toBeNull();
  expect(JSON.stringify(view.toJSON())).not.toContain('PRIVATE_');
});

test('history failure retains a known receipt and fails closed without diagnostic leakage', () => {
  const view = render(<SyncCenter inbox={freshInbox} historyStatus="unavailable" recoveredReceipts={[receipt]} />);
  expect(view.getByTestId('sync-recovery-history-error')).toBeOnTheScreen();
  expect(view.getByTestId(`sync-receipt-${receipt.receiptHash}`)).toBeOnTheScreen();
  expect(view.queryByTestId('sync-center-empty')).toBeNull();
});

test('unknown active receipt and omitted query readiness never imply an empty queue', () => {
  const view = render(<SyncCenter state={'UNVERIFIED' as never} inbox={freshInbox} historyStatus="ready" />);
  expect(view.queryByTestId('sync-center-empty')).toBeNull();
  view.rerender(<SyncCenter />);
  expect(view.queryByTestId('sync-center-empty')).toBeNull();
});

test('each attention row names its job and gives the reason in plain words without the raw code', () => {
  const checklistAttention = {
    ...attention, recordId: '00000000-0000-4000-8000-000000000022', entityType: 'WorkOrderChecklist',
    entityId: '20000000-0000-4000-8000-000000000001', errorCode: 'CHECKLIST_CAS_CONFLICT',
  };
  const orphan = {
    ...attention, recordId: '00000000-0000-4000-8000-000000000023', entityId: '30000000-0000-4000-8000-000000000001',
    state: 'REJECTED' as const, errorCode: 'MOBILE_ENTITY_NOT_FOUND',
  };
  const work = {
    companyId: 'c', principalId: 'p', authzVersion: 1, facilityId: 'f', localId: 'l', baseVersion: '7',
    workOrderId: attention.entityId, title: 'Bilge pump check', assetName: 'Pump',
    checklistItems: [{ id: checklistAttention.entityId, description: 'Seal', expectedCompleted: false }],
    meteredPartId: null, meterExpectedVersion: null, updatedAt: '2026-08-05T10:00:00.000Z',
  };
  const view = render(<SyncCenter attentions={[attention, checklistAttention, orphan]} inbox={freshInbox} historyStatus="ready" workItems={[work]} />);
  expect(view.getByTestId(`sync-attention-job-${attention.recordId}`)).toHaveTextContent('Bilge pump check');
  expect(view.getByTestId(`sync-attention-job-${checklistAttention.recordId}`)).toHaveTextContent('Bilge pump check');
  expect(view.getByTestId(`sync-attention-reason-${checklistAttention.recordId}`))
    .toHaveTextContent(i18n.t('workExecution.sync.reasons.CHANGED'));
  expect(view.getByTestId(`sync-attention-job-${orphan.recordId}`)).toHaveTextContent(i18n.t('workExecution.sync.unknownJob'));
  expect(view.getByTestId(`sync-attention-reason-${orphan.recordId}`)).toHaveTextContent(i18n.t('workExecution.sync.reasons.NOT_FOUND'));
  expect(view.queryByText(/PRIVATE_SYNC_DETAIL|MOBILE_ENTITY_NOT_FOUND/)).toBeNull();
});
