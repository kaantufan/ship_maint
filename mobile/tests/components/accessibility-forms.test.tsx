import fs from 'node:fs';
import path from 'node:path';

import { fireEvent, render } from '@testing-library/react-native';
import { Platform, type TextInput } from 'react-native';

import { MobileSignIn, focusSignInInput } from '@/components/MobileSignIn';
import { WorkspacePreviewForm, focusWorkspaceInput } from '@/components/WorkspacePreviewForm';
import i18n from '@/i18n';

const mockFocusAccessibilityTarget = jest.fn();
const mockSignIn = jest.fn(async () => undefined);
let mockSignInErrorCode: string | null = null;

jest.mock('@/accessibility/focus', () => ({
  focusAccessibilityTarget: (target: unknown) => mockFocusAccessibilityTarget(target),
}));

jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({
    runtime: { signIn: mockSignIn },
    snapshot: { errorCode: mockSignInErrorCode, phase: 'SIGNED_OUT' },
  }),
}));

beforeEach(async () => {
  jest.clearAllMocks();
  mockSignInErrorCode = null;
  (Platform as { OS: string }).OS = 'android';
  await i18n.changeLanguage('en');
});

test('sign-in submit focuses only the first invalid input and emits one safe assertive summary', () => {
  mockSignInErrorCode = 'PRIVATE_PREVIOUS_FAILURE';
  const focusInput = jest.fn();
  const view = render(<MobileSignIn focusInput={focusInput} />);
  expect(view.getByTestId('sign-in-password')).toHaveProp('secureTextEntry', true);
  fireEvent.changeText(view.getByTestId('sign-in-password'), 'never-announce-this-secret');
  fireEvent.press(view.getByTestId('sign-in-submit'));
  expect(focusInput).toHaveBeenCalledTimes(1);
  const target = focusInput.mock.calls[0]?.[0] as { props?: { testID?: string } } | undefined;
  expect(target?.props?.testID).toBe('sign-in-workspace');
  expect(view.getByTestId('sign-in-validation-summary')).toHaveProp(
    'accessibilityLiveRegion',
    'assertive',
  );
  expect(view.getAllByRole('alert')).toHaveLength(1);
  expect(view.getByTestId('sign-in-validation-summary').props.accessibilityLabel)
    .not.toContain('never-announce-this-secret');
  expect(mockSignIn).not.toHaveBeenCalled();
});

test('workspace submit focuses its invalid input and exposes a visible non-color error', () => {
  const focusInput = jest.fn();
  const view = render(<WorkspacePreviewForm focusInput={focusInput} />);
  expect(view.getByTestId('workspace-domain-input')).toHaveProp('autoCorrect', false);
  fireEvent.changeText(view.getByTestId('workspace-domain-input'), 'not a domain');
  fireEvent.press(view.getByTestId('workspace-preview-submit'));
  expect(focusInput).toHaveBeenCalledTimes(1);
  const target = focusInput.mock.calls[0]?.[0] as { props?: { testID?: string } } | undefined;
  expect(target?.props?.testID).toBe('workspace-domain-input');
  expect(String(view.getByTestId('workspace-domain-error').props.children)).toContain('×');
  expect(view.getByTestId('workspace-validation-summary')).toHaveProp(
    'accessibilityLiveRegion',
    'assertive',
  );
  expect(view.getAllByRole('alert')).toHaveLength(1);
});

test.each([focusSignInInput, focusWorkspaceInput])(
  'form focus helper calls native focus before exactly one accessibility dispatch',
  (focusTarget) => {
    const calls: string[] = [];
    const target = { focus: () => calls.push('native') } as unknown as TextInput;
    mockFocusAccessibilityTarget.mockImplementationOnce(() => calls.push('accessibility'));

    focusTarget(target);

    expect(calls).toEqual(['native', 'accessibility']);
    expect(mockFocusAccessibilityTarget).toHaveBeenCalledTimes(1);
    expect(mockFocusAccessibilityTarget).toHaveBeenCalledWith(target);
  },
);

test('both production helpers keep native focus before accessibility dispatch in source', () => {
  const root = path.resolve(__dirname, '../..');
  for (const file of ['MobileSignIn.tsx', 'WorkspacePreviewForm.tsx']) {
    const source = fs.readFileSync(path.join(root, 'src/components', file), 'utf8');
    const nativeFocus = source.indexOf('.focus()');
    const accessibilityFocus = source.lastIndexOf('focusAccessibilityTarget');
    expect(nativeFocus).toBeGreaterThan(-1);
    expect(accessibilityFocus).toBeGreaterThan(nativeFocus);
  }
});
