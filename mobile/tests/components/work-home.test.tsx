import { act, fireEvent, render, within } from '@testing-library/react-native';
import { Animated, StyleSheet } from 'react-native';

import { AnswerTile } from '@/components/AnswerTile';
import { AssignedWorkList } from '@/components/AssignedWorkList';
import { MotionContext } from '@/components/motion';
import { StepProgress } from '@/components/StepProgress';
import { WorkHomeHeader } from '@/components/WorkHome';
import { startDraft, type CachedAssignedWork } from '@/features/work-execution';
import i18n from '@/i18n';

const item = (index: number, dueDate?: Date): CachedAssignedWork => ({
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  authzVersion: 7,
  facilityId: '00000000-0000-4000-8000-000000000003',
  localId: `00000000-0000-4000-8000-${index.toString().padStart(12, '0')}`,
  workOrderId: `00000000-0000-4000-8000-${index.toString().padStart(12, '0')}`,
  baseVersion: '1',
  title: `Assigned work ${index}`,
  assetName: `Asset ${index}`,
  checklistItems: [
    { id: `check-${index}-a`, description: 'First', expectedCompleted: true },
    { id: `check-${index}-b`, description: 'Second', expectedCompleted: true },
  ],
  meteredPartId: null,
  meterExpectedVersion: null,
  updatedAt: '2026-09-22T09:00:00.000Z',
  ...(dueDate ? { dueDate: dueDate.toISOString() } : {}),
});

// A fixed local noon: "later today" is 18:00 the same local day, "overdue" is the previous morning.
const NOON = new Date(2026, 10, 14, 12, 0, 0);

beforeEach(async () => {
  await i18n.changeLanguage('en');
  jest.spyOn(Date, 'now').mockReturnValue(NOON.getTime());
});
afterEach(() => jest.restoreAllMocks());

test('summary tiles count only the assigned work whose due dates say so, and filter the list when pressed', () => {
  const today = item(1, new Date(2026, 10, 14, 18, 0, 0));
  const overdue = item(2, new Date(2026, 10, 13, 9, 0, 0));
  const later = item(3, new Date(2026, 10, 16, 9, 0, 0));
  const undated = item(4);
  const view = render(<AssignedWorkList onSelect={jest.fn()} selectedWorkLocalId={null} workItems={[today, overdue, later, undated]} />);

  expect(view.getByTestId('work-summary-today')).toHaveProp('accessibilityLabel', 'Today: 1');
  expect(view.getByTestId('work-summary-overdue')).toHaveProp('accessibilityLabel', 'Overdue: 1');
  expect(view.getAllByTestId(/^assigned-work-item-/)).toHaveLength(4);

  fireEvent.press(view.getByTestId('work-summary-overdue'));
  expect(view.getAllByTestId(/^assigned-work-item-/)).toHaveLength(1);
  expect(view.getByTestId(`assigned-work-item-${overdue.workOrderId}`)).toBeOnTheScreen();
  expect(view.getByTestId('work-summary-overdue')).toHaveProp('accessibilityState', expect.objectContaining({ selected: true }));

  fireEvent.press(view.getByTestId('work-summary-overdue'));
  expect(view.getAllByTestId(/^assigned-work-item-/)).toHaveLength(4);
});

test('a tile that filters looks like it does (funnel, then a clearing cross); a tile with nothing behind it stays plain', () => {
  const today = item(1, new Date(2026, 10, 14, 18, 0, 0));
  const view = render(<AssignedWorkList onSelect={jest.fn()} selectedWorkLocalId={null} workItems={[today]} />);

  const icons = (testID: string) => view.getByTestId(testID).findAllByProps({ name: 'funnel-outline' }).length
    + view.getByTestId(testID).findAllByProps({ name: 'close-circle' }).length;
  expect(view.getByTestId('work-summary-today').findAllByProps({ name: 'funnel-outline' }).length).toBeGreaterThan(0);
  expect(icons('work-summary-overdue')).toBe(0);
  fireEvent.press(view.getByTestId('work-summary-today'));
  expect(view.getByTestId('work-summary-today').findAllByProps({ name: 'close-circle' }).length).toBeGreaterThan(0);
});

test('rows are sorted by due date: overdue first, undated last, ties keep the incoming order', () => {
  const undatedA = item(1);
  const later = item(2, new Date(2026, 10, 16, 9, 0, 0));
  const overdue = item(3, new Date(2026, 10, 13, 9, 0, 0));
  const undatedB = item(4);
  const view = render(<AssignedWorkList onSelect={jest.fn()} selectedWorkLocalId={null} workItems={[undatedA, later, overdue, undatedB]} />);
  expect(view.getAllByTestId(/^assigned-work-item-[0-9a-f-]+$/).map((row) => row.props.testID)).toEqual(
    [overdue, later, undatedA, undatedB].map((work) => `assigned-work-item-${work.workOrderId}`),
  );
});

test('a tile with nothing behind it is a plain summary, not a button', () => {
  const view = render(<AssignedWorkList onSelect={jest.fn()} selectedWorkLocalId={null} workItems={[item(1), item(2)]} />);
  for (const key of ['today', 'overdue']) {
    expect(view.getByTestId(`work-summary-${key}`).props.accessibilityRole).toBeUndefined();
  }
  expect(view.queryByRole('button', { name: /^(Today|Overdue): 0$/ })).toBeNull();
});

test('overdue rows use the critical tile and chip; a row with draft progress shows the bar and "n / total" instead of a chip', () => {
  const overdue = item(1, new Date(2026, 10, 13, 9, 0, 0));
  const draft = { ...startDraft(item(2, new Date(2026, 10, 16, 9, 0, 0)), '2026-11-14T09:00:00.000Z') };
  const answered = { ...draft, checklist: draft.checklist.map((entry, index) => (index === 0 ? { ...entry, answer: 'YES' as const } : entry)) };
  const work = item(2, new Date(2026, 10, 16, 9, 0, 0));
  const view = render(<AssignedWorkList onSelect={jest.fn()} selectedDraft={answered} selectedWorkLocalId={work.localId} workItems={[overdue, work]} />);

  expect(within(view.getByTestId(`assigned-work-item-${overdue.workOrderId}`)).getByText('1 day overdue')).toBeOnTheScreen();
  const progressRow = within(view.getByTestId(`assigned-work-item-${work.workOrderId}`));
  expect(progressRow.getByText('1 / 2')).toBeOnTheScreen();
  expect(progressRow.queryByText(/^Due /)).toBeNull();
  expect(progressRow.getByTestId(`assigned-work-item-${work.workOrderId}-progress`, { includeHiddenElements: true })).toBeOnTheScreen();
});

test('the home header shows the locale-formatted current date above the large title', () => {
  const view = render(<WorkHomeHeader />);
  const expected = new Intl.DateTimeFormat('en', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  expect(view.getByTestId('work-home-date')).toHaveTextContent(expected);
  expect(view.getByText('My Work')).toHaveProp('accessibilityRole', 'header');
});

test('segmented step progress marks done, current and pending steps and speaks one summary', () => {
  const view = render(<StepProgress current={3} total={6} />);
  const bar = view.getByTestId('step-progress');
  expect(bar).toHaveProp('accessibilityRole', 'progressbar');
  expect(bar).toHaveProp('accessibilityLabel', 'Step 3 of 6');
  expect(bar).toHaveProp('accessibilityValue', { min: 0, max: 6, now: 2 });
  expect(bar.children).toHaveLength(6);
  view.rerender(<StepProgress current={7} total={6} />);
  expect(view.getByTestId('step-progress')).toHaveProp('accessibilityValue', { min: 0, max: 6, now: 6 });
  // Past the segment limit it falls back to one continuous track.
  view.rerender(<StepProgress current={2} total={40} />);
  expect(view.getByTestId('step-progress').children).toHaveLength(1);
});

test('answer tiles keep radio semantics, are at least 120pt tall, and animate their fill and pop on selection', () => {
  const spring = jest.spyOn(Animated, 'spring');
  const timing = jest.spyOn(Animated, 'timing');
  const tile = (selected: boolean) => (
    <MotionContext.Provider value={{ reduceMotion: false, active: true }}>
      <AnswerTile accessibilityLabel="Checklist item 1: Yes" label="Yes" onPress={jest.fn()} selected={selected} testID="tile" />
    </MotionContext.Provider>
  );
  const view = render(tile(false));
  const node = view.getByTestId('tile');
  expect(node).toHaveProp('accessibilityRole', 'radio');
  expect(node).toHaveProp('accessibilityState', { checked: false, disabled: false });
  const style = StyleSheet.flatten(node.props.style as never) as { minHeight: number; borderRadius: number };
  expect(style.minHeight).toBeGreaterThanOrEqual(120);
  expect(style.borderRadius).toBe(22);
  act(() => { view.rerender(tile(true)); });
  expect(view.getByTestId('tile')).toHaveProp('accessibilityState', { checked: true, disabled: false });
  expect(timing.mock.calls.some(([, config]) => (config as { duration?: number }).duration === 180)).toBe(true);
  expect(spring).toHaveBeenCalled();
});
