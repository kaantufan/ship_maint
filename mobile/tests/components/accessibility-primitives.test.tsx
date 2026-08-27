import { render, waitFor } from '@testing-library/react-native';
import { Platform, type Text } from 'react-native';

import { AccessibleStateMessage } from '@/components/AccessibleStateMessage';
import { focusAccessibilityTarget, focusFirstAccessibilityTarget } from '@/accessibility/focus';

const mockSendAccessibilityEvent = jest.fn();
const mockAnnounceForAccessibility = jest.fn();
const mockAnnounceForAccessibilityWithOptions = jest.fn();

jest.mock('react-native/Libraries/Components/AccessibilityInfo/AccessibilityInfo', () => {
  const actual = jest.requireActual('react-native/Libraries/Components/AccessibilityInfo/AccessibilityInfo');
  return {
    ...actual,
    default: {
      ...actual.default,
      announceForAccessibility: (message: string) => mockAnnounceForAccessibility(message),
      announceForAccessibilityWithOptions: (message: string, options: unknown) => (
        mockAnnounceForAccessibilityWithOptions(message, options)
      ),
      sendAccessibilityEvent: (target: unknown, event: string) => (
        mockSendAccessibilityEvent(target, event)
      ),
    },
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  (Platform as { OS: string }).OS = 'ios';
});

test.each([
  ['polite', 'summary'],
  ['assertive', 'alert'],
] as const)('announces %s messages with an appropriate semantic role', (announcement, role) => {
  const view = render(
    <AccessibleStateMessage
      announcement={announcement}
      message="Already localized guidance"
      testID="critical-state"
      title="Already localized title"
      tone="critical"
    />,
  );
  const state = view.getByTestId('critical-state');
  expect(state.props.accessibilityLiveRegion).toBe(announcement);
  expect(state.props.accessibilityRole).toBe(role);
  expect(state.props.accessibilityLabel).toBe('Already localized title. Already localized guidance');
});

test('uses visible icon, border, title, and message so meaning is not color-only', () => {
  const view = render(
    <AccessibleStateMessage
      announcement="assertive"
      message="Try again after reconnecting"
      testID="offline-state"
      title="Connection unavailable"
      tone="warning"
    />,
  );
  expect(view.getByTestId('offline-state-icon', { includeHiddenElements: true })).toHaveTextContent('!');
  expect(view.getByTestId('offline-state-icon', { includeHiddenElements: true }).props.allowFontScaling)
    .toBe(false);
  expect(view.getByTestId('offline-state')).toHaveStyle({ borderWidth: 2 });
  expect(view.getByText('Connection unavailable')).toBeOnTheScreen();
  expect(view.getByText('Try again after reconnecting')).toBeOnTheScreen();
  expect(view.getByText('Connection unavailable').props.maxFontSizeMultiplier).toBe(2);
  expect(view.getByText('Try again after reconnecting')).toHaveStyle({
    textAlign: 'auto',
    writingDirection: 'auto',
  });
});

test('dispatches the RN 0.86 host-ref focus event without claiming native delivery', () => {
  (Platform as { OS: string }).OS = 'android';
  const target = {} as Text;
  expect(focusAccessibilityTarget(target)).toBeUndefined();
  expect(mockSendAccessibilityEvent).toHaveBeenCalledWith(target, 'focus');

  expect(focusAccessibilityTarget(null)).toBeUndefined();
  expect(mockSendAccessibilityEvent).toHaveBeenCalledTimes(1);

  mockSendAccessibilityEvent.mockImplementationOnce(() => { throw new Error('unmounted'); });
  expect(() => focusAccessibilityTarget(target)).not.toThrow();
  expect(mockSendAccessibilityEvent).toHaveBeenCalledTimes(2);
});

test('dispatches only to the first non-null target without interpreting void as success', () => {
  const first = {} as Text;
  const second = {} as Text;
  mockSendAccessibilityEvent.mockImplementationOnce(() => { throw new Error('detached'); });
  expect(focusFirstAccessibilityTarget([null, first, second])).toBeUndefined();
  expect(mockSendAccessibilityEvent).toHaveBeenCalledTimes(1);
  expect(mockSendAccessibilityEvent).toHaveBeenCalledWith(first, 'focus');
});

test('announces each changed iOS message once and ignores identical rerenders', async () => {
  (Platform as { OS: string }).OS = 'ios';
  const view = render(
    <AccessibleStateMessage
      announcement="assertive"
      message="First detail"
      testID="ios-state"
      title="First title"
      tone="critical"
    />,
  );
  await waitFor(() => expect(mockAnnounceForAccessibilityWithOptions).toHaveBeenCalledTimes(1));
  expect(mockAnnounceForAccessibilityWithOptions).toHaveBeenLastCalledWith(
    'First title. First detail',
    { priority: 'high', queue: false },
  );

  view.rerender(
    <AccessibleStateMessage
      announcement="assertive"
      message="First detail"
      testID="ios-state"
      title="First title"
      tone="critical"
    />,
  );
  expect(mockAnnounceForAccessibilityWithOptions).toHaveBeenCalledTimes(1);

  view.rerender(
    <AccessibleStateMessage
      announcement="polite"
      message="Second detail"
      testID="ios-state"
      title="Second title"
      tone="warning"
    />,
  );
  await waitFor(() => expect(mockAnnounceForAccessibilityWithOptions).toHaveBeenCalledTimes(2));
  expect(mockAnnounceForAccessibilityWithOptions).toHaveBeenLastCalledWith(
    'Second title. Second detail',
    { priority: 'default', queue: true },
  );
  expect(mockAnnounceForAccessibility).not.toHaveBeenCalled();
});

test('keeps Android on the live-region path without explicit announcement duplication', () => {
  (Platform as { OS: string }).OS = 'android';
  const view = render(
    <AccessibleStateMessage
      announcement="polite"
      message="Android detail"
      testID="android-state"
      title="Android title"
      tone="warning"
    />,
  );
  expect(view.getByTestId('android-state').props.accessibilityLiveRegion).toBe('polite');
  expect(mockAnnounceForAccessibilityWithOptions).not.toHaveBeenCalled();
  expect(mockAnnounceForAccessibility).not.toHaveBeenCalled();
});
