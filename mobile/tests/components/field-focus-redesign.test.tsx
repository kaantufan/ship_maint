import { fireEvent, render, within } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { ActionDock } from '@/components/ActionDock';
import { AssignedWorkList } from '@/components/AssignedWorkList';
import { RecordStatus, RECEIPT_PRESENTATION, receiptPresentation } from '@/components/RecordStatus';
import { OperationalContext } from '@/components/OperationalContext';
import type { CachedAssignedWork } from '@/features/work-execution';
import i18n from '@/i18n';

const item = (index: number): CachedAssignedWork => ({
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  authzVersion: 7,
  facilityId: '00000000-0000-4000-8000-000000000003',
  localId: `00000000-0000-4000-8000-${index.toString().padStart(12, '0')}`,
  workOrderId: `00000000-0000-4000-8000-${index.toString().padStart(12, '0')}`,
  baseVersion: '1',
  title: `Assigned work ${index}`,
  assetName: `Asset ${index}`,
  checklistItems: [],
  meteredPartId: null,
  meterExpectedVersion: null,
  updatedAt: '2026-09-22T09:00:00.000Z',
});

beforeEach(async () => { await i18n.changeLanguage('en'); });

test('Field Focus keeps all assigned cards equal until a real selection exists', () => {
  const items = [item(1), item(2), item(3)];
  const view = render(<AssignedWorkList onSelect={jest.fn()} selectedWorkLocalId={null} workItems={items} />);

  expect(view.getAllByRole('button')).toHaveLength(3);
  expect(view.getByTestId(`assigned-work-item-${items[0]!.workOrderId}`)).toBeOnTheScreen();
  expect(view.queryByText('Selected')).toBeNull();
  expect(StyleSheet.flatten(view.getByText(items[0]!.title).props.style).fontSize)
    .toBe(StyleSheet.flatten(view.getByText(items[1]!.title).props.style).fontSize);

  view.rerender(<AssignedWorkList onSelect={jest.fn()} selectedWorkLocalId={items[1]!.localId} workItems={items} />);
  expect(view.getByText('Selected')).toBeOnTheScreen();
  expect(view.getByTestId(`assigned-work-item-${items[1]!.workOrderId}`)).toBeOnTheScreen();
});

test('assigned cards show offline priority and due chips only when the snapshot carried them', () => {
  const items = [
    { ...item(1), priority: 'CRITICAL' as const, dueDate: '2020-01-01T00:00:00.000Z' },
    { ...item(2), priority: 'LOW' as const, dueDate: '2099-01-01T00:00:00.000Z' },
    item(3),
  ];
  const view = render(<AssignedWorkList onSelect={jest.fn()} selectedWorkLocalId={null} workItems={items} />);
  const card = (index: number) => within(view.getByTestId(`assigned-work-item-${items[index]!.workOrderId}`));
  expect(card(0).getByText('Critical')).toBeOnTheScreen();
  expect(card(0).getByText(/^Overdue since /)).toBeOnTheScreen();
  expect(card(1).getByText('Low')).toBeOnTheScreen();
  expect(card(1).getByText(/^Due /)).toBeOnTheScreen();
  expect(card(2).queryByText(/^(Due|Overdue since) /)).toBeNull();
  expect(card(2).queryByText('Low')).toBeNull();
});

test('RecordStatus preserves receipt truth and provides an unknown fallback', () => {
  const queued = render(<RecordStatus state="QUEUED" />);
  expect(within(queued.getByTestId('record-status')).getByText(i18n.t('workExecution.receipts.QUEUED.label'))).toBeOnTheScreen();
  expect(queued.queryByText('Saved to server')).toBeNull();

  const unknown = render(<RecordStatus state="FUTURE_RECEIPT" testID="unknown-status" />);
  expect(within(unknown.getByTestId('unknown-status')).getByText(i18n.t('states.unavailable.title'))).toBeOnTheScreen();
});

test.each(Object.keys(RECEIPT_PRESENTATION))('receipt %s preserves its actual state and announces updated detail', (state) => {
  const view = render(<RecordStatus state={state} />);
  expect(within(view.getByTestId('record-status')).getByText(i18n.t(`workExecution.receipts.${state}.label`))).toBeOnTheScreen();
  expect(view.getByTestId('receipt-description').props.accessibilityLiveRegion).toBe('polite');
  expect(receiptPresentation(state).tone === 'success').toBe(state === 'APPLIED');
});

test('unknown and object-prototype receipt names fail closed rather than becoming success', () => {
  for (const state of ['FUTURE', 'constructor', 'toString', '__proto__']) {
    expect(receiptPresentation(state)).toEqual({ id: 'unknown-record', tone: 'critical' });
  }
});

test('operational context prioritizes the exact receipt over generic pending without duplicating status', () => {
  const view = render(<OperationalContext context={{ facilityName: 'Facility', identityName: 'Technician', connection: 'offline', lastSuccessfulSync: null, saveState: null, recordState: 'LOCAL_DRAFT' }} />);
  expect(within(view.getByTestId('save-state-context')).getByText('Saved on this device')).toBeOnTheScreen();
  expect(view.getAllByTestId('save-state-context')).toHaveLength(1);
  expect(view.queryByText('Saved to server')).toBeNull();
});

test('ActionDock keeps the primary operation in flow and exposes busy/disabled semantics', () => {
  const onPrimary = jest.fn();
  const onSecondary = jest.fn();
  const view = render(<ActionDock
    onPrimaryPress={onPrimary}
    primaryBusy
    primaryLabel="Save"
    primaryTestID="save-action"
    onSecondaryPress={onSecondary}
    secondaryLabel="Back"
    secondaryTestID="back-action"
  />);

  expect(view.getByTestId('action-dock')).toBeOnTheScreen();
  expect(view.getByTestId('save-action')).toBeDisabled();
  fireEvent.press(view.getByTestId('back-action'));
  expect(onPrimary).not.toHaveBeenCalled();
  expect(onSecondary).toHaveBeenCalledTimes(1);
});
