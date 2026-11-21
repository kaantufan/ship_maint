import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AssignedWorkList } from '@/components/AssignedWorkList';
import { WorkExecutionRunner } from '@/components/WorkExecutionRunner';
import type { CachedAssignedWork } from '@/features/work-execution';
import i18n from '@/i18n';

const scope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  authzVersion: 7,
  facilityId: '00000000-0000-4000-8000-000000000003',
};

function work(index: number): CachedAssignedWork {
  const localId = `00000000-0000-4000-8000-${index.toString().padStart(12, '0')}`;
  return {
    ...scope, localId, workOrderId: localId, baseVersion: '1',
    title: `Assigned work ${index}`, assetName: `Asset ${index}`,
    checklistItems: [], meteredPartId: null, meterExpectedVersion: null,
    updatedAt: `2026-08-27T10:00:0${index}.000Z`,
  };
}

beforeEach(async () => i18n.changeLanguage('en'));

test('second and third assigned work items remain individually accessible with no implicit first selection', async () => {
  const onSelect = jest.fn();
  const items = [work(1), work(2), work(3)];
  const view = render(<AssignedWorkList
    onSelect={onSelect}
    selectedWorkLocalId={null}
    workItems={items}
  />);
  expect(view.getByTestId('assigned-work-selection-required')).toBeOnTheScreen();
  expect(view.getAllByRole('button')).toHaveLength(3);
  expect(view.getByText('Assigned work 2')).toBeOnTheScreen();
  expect(view.getByText('Assigned work 3')).toBeOnTheScreen();
  await act(async () => fireEvent.press(view.getByTestId(`assigned-work-item-${items[2]!.workOrderId}`)));
  expect(onSelect).toHaveBeenCalledWith(items[2]!.localId);
});

test('work runner resets all internal presentation state when the full selected scope changes', async () => {
  const first = work(1);
  const second = work(2);
  const props = {
    initialDraft: null,
    role: 'TECHNICIAN' as const,
    onDraftChange: jest.fn(async () => undefined),
    onDiscardEvidence: jest.fn(async () => undefined),
    onCaptureCleanupFailure: jest.fn(async () => undefined),
    onProtectPhoto: jest.fn(),
    onQueue: jest.fn(),
  };
  const view = render(<WorkExecutionRunner {...props} cachedWork={first} />);
  fireEvent.press(view.getByTestId('assigned-work-card'));
  await act(async () => fireEvent.press(view.getByTestId('start-work')));
  await waitFor(() => expect(view.getByTestId('work-runner')).toBeOnTheScreen());

  view.rerender(<WorkExecutionRunner {...props} cachedWork={second} />);
  expect(view.getByTestId('assigned-work-card')).toBeOnTheScreen();
  expect(view.getByText('Assigned work 2')).toBeOnTheScreen();
  expect(view.queryByText('Assigned work 1')).toBeNull();
  expect(view.queryByTestId('work-runner')).toBeNull();
});

test('selection failures are contained and announced without an unhandled press rejection', async () => {
  const view = render(<AssignedWorkList
    onSelect={async () => { throw new Error('simulated stale target'); }}
    selectedWorkLocalId={null}
    workItems={[work(1)]}
  />);
  await act(async () => fireEvent.press(view.getByTestId(`assigned-work-item-${work(1).workOrderId}`)));
  await waitFor(() => expect(view.getByTestId('assigned-work-selection-error')).toBeOnTheScreen());
  expect(view.getByTestId(`assigned-work-item-${work(1).workOrderId}`)).not.toBeDisabled();
});


test('synchronous selection rejection stays contained and the same-tick double press starts one selection', async () => {
  const onSelect = jest.fn(() => { throw new Error('synchronous stale target'); });
  const item = work(1);
  const view = render(<AssignedWorkList onSelect={onSelect} selectedWorkLocalId={null} workItems={[item]} />);
  await act(async () => {
    const row = view.getByTestId(`assigned-work-item-${item.workOrderId}`);
    fireEvent.press(row);
    fireEvent.press(row);
  });
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('assigned-work-selection-error')).toBeOnTheScreen();
  expect(view.getByTestId(`assigned-work-item-${item.workOrderId}`)).not.toBeDisabled();
});
