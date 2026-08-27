import { render } from '@testing-library/react-native';
import type { Text } from 'react-native';

import { AccessibleStateMessage } from '@/components/AccessibleStateMessage';
import { focusAccessibilityTarget, focusFirstAccessibilityTarget } from '@/accessibility/focus';

const mockFindNodeHandle = jest.fn();
const mockSetAccessibilityFocus = jest.fn();

jest.mock('react-native/Libraries/ReactNative/RendererProxy', () => {
  const actual = jest.requireActual('react-native/Libraries/ReactNative/RendererProxy');
  return {
    ...actual,
    findNodeHandle: (target: unknown) => mockFindNodeHandle(target),
  };
});

jest.mock('react-native/Libraries/Components/AccessibilityInfo/AccessibilityInfo', () => {
  const actual = jest.requireActual('react-native/Libraries/Components/AccessibilityInfo/AccessibilityInfo');
  return {
    ...actual,
    default: {
      ...actual.default,
      setAccessibilityFocus: (node: number) => mockSetAccessibilityFocus(node),
    },
  };
});

beforeEach(() => {
  jest.clearAllMocks();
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
  expect(view.getByTestId('offline-state')).toHaveStyle({ borderWidth: 2 });
  expect(view.getByText('Connection unavailable')).toBeOnTheScreen();
  expect(view.getByText('Try again after reconnecting')).toBeOnTheScreen();
  expect(view.getByText('Connection unavailable').props.maxFontSizeMultiplier).toBe(2);
  expect(view.getByText('Try again after reconnecting')).toHaveStyle({
    textAlign: 'auto',
    writingDirection: 'auto',
  });
});

test('focuses one resolved native target and fails closed for missing targets', () => {
  const first = {} as Text;
  const second = {} as Text;
  mockFindNodeHandle.mockReturnValueOnce(null).mockReturnValueOnce(42);
  expect(focusFirstAccessibilityTarget([first, second])).toBe(true);
  expect(mockSetAccessibilityFocus).toHaveBeenCalledTimes(1);
  expect(mockSetAccessibilityFocus).toHaveBeenCalledWith(42);

  mockFindNodeHandle.mockReturnValueOnce(null);
  expect(focusAccessibilityTarget(null)).toBe(false);
  expect(mockSetAccessibilityFocus).toHaveBeenCalledTimes(1);
});

test('does not throw or move focus when native handle resolution fails', () => {
  mockFindNodeHandle.mockImplementationOnce(() => { throw new Error('unmounted'); });
  expect(focusAccessibilityTarget({} as Text)).toBe(false);
  expect(mockSetAccessibilityFocus).not.toHaveBeenCalled();
});
