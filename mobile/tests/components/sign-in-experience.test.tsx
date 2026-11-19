import { act, fireEvent, render } from '@testing-library/react-native';
import { ActivityIndicator, StyleSheet } from 'react-native';

import { MobileSignIn } from '@/components/MobileSignIn';
import i18n from '@/i18n';

const mockOpenURL = jest.fn(async (_url: string) => true);
const mockSignIn = jest.fn(async (_input: unknown) => undefined);
const mockGetSnapshot = jest.fn((): { errorCode: string | null; phase: string } => ({ errorCode: null, phase: 'LOCKED' }));
const mockReadLastWorkspace = jest.fn(() => '');
const mockRememberWorkspace = jest.fn((_workspace: string) => undefined);
let mockSnapshot: { errorCode: string | null; phase: string } = { errorCode: null, phase: 'SIGNED_OUT' };

jest.mock('expo-linking', () => ({ openURL: (url: string) => mockOpenURL(url) }));
jest.mock('@/auth/lastWorkspace', () => ({
  readLastWorkspace: () => mockReadLastWorkspace(),
  rememberWorkspace: (workspace: string) => mockRememberWorkspace(workspace),
}));
jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({
    runtime: { signIn: mockSignIn, getSnapshot: mockGetSnapshot },
    snapshot: mockSnapshot,
  }),
}));

beforeEach(async () => {
  jest.clearAllMocks();
  delete process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN;
  delete process.env.EXPO_PUBLIC_NERYTH_PRIVACY_URL;
  mockSnapshot = { errorCode: null, phase: 'SIGNED_OUT' };
  mockGetSnapshot.mockReturnValue({ errorCode: null, phase: 'LOCKED' });
  mockReadLastWorkspace.mockReturnValue('');
  await i18n.changeLanguage('en');
});
afterAll(() => {
  delete process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN;
  delete process.env.EXPO_PUBLIC_NERYTH_PRIVACY_URL;
});

const fill = (view: ReturnType<typeof render>, workspace = 'acme-fleet') => {
  fireEvent.changeText(view.getByTestId('sign-in-workspace'), workspace);
  fireEvent.changeText(view.getByTestId('sign-in-identifier'), 'tech@example.com');
  fireEvent.changeText(view.getByTestId('sign-in-password'), 'private-password');
};

test('shows the brand header with the value line above the card', () => {
  const view = render(<MobileSignIn />);
  expect(view.getByTestId('sign-in-brand-mark')).toBeOnTheScreen();
  expect(view.getByText('Neryth CMMS')).toBeOnTheScreen();
  expect(view.getByTestId('sign-in-tagline')).toHaveTextContent('Maintenance work in your hand, even offline.');
  expect(view.getByTestId('sign-in-organisation-note')).toHaveTextContent('Your organisation provides your account.');
});

test('tells people where the workspace code comes from, before they have to ask', () => {
  const view = render(<MobileSignIn />);
  expect(view.getByTestId('sign-in-workspace-help')).toHaveTextContent('Your administrator gives you the workspace code');
});

test('the three fields are 56pt rows of one white borderless group; the title stays available to screen readers', () => {
  const view = render(<MobileSignIn />);
  const ancestor = (node: { parent: unknown; props: { style?: unknown } } | null, key: string) => {
    let current = node;
    while (current && (StyleSheet.flatten(current.props.style as never) as Record<string, unknown> | undefined)?.[key] === undefined) current = current.parent as typeof node;
    return current!;
  };
  const rows = ['workspace', 'identifier', 'password'].map((field) => ancestor(view.getByTestId(`sign-in-${field}`), 'borderColor'));
  for (const row of rows) expect(StyleSheet.flatten(row.props.style as never)).toMatchObject({ minHeight: 56, borderColor: 'transparent' });
  const groups = new Set(rows.map((row) => ancestor(row.parent as typeof row, 'borderRadius')));
  expect(groups.size).toBe(1);
  expect(StyleSheet.flatten([...groups][0]!.props.style as never)).toMatchObject({ backgroundColor: '#FFFFFF', borderRadius: 16 });
  expect(view.getByText('Neryth CMMS')).toHaveProp('accessibilityRole', 'header');
  expect(view.getByText('Neryth CMMS')).toHaveProp('accessibilityLabel', 'Sign in to Neryth');
  expect(view.getByTestId('sign-in-submit')).toBeOnTheScreen();
  expect((StyleSheet.flatten(view.getByTestId('sign-in-submit').props.style as never) as { minHeight?: number }).minHeight).toBe(54);
});

test('shows a small "remembered" hint only while the remembered workspace is in the field', () => {
  const empty = render(<MobileSignIn />);
  expect(empty.queryByTestId('sign-in-workspace-remembered')).toBeNull();
  empty.unmount();

  mockReadLastWorkspace.mockReturnValue('acme-fleet');
  const view = render(<MobileSignIn />);
  expect(view.getByTestId('sign-in-workspace-remembered')).toHaveTextContent('Remembered');
  fireEvent.changeText(view.getByTestId('sign-in-workspace'), 'harbour-yard');
  expect(view.queryByTestId('sign-in-workspace-remembered')).toBeNull();
  fireEvent.changeText(view.getByTestId('sign-in-workspace'), 'acme-fleet');
  expect(view.getByTestId('sign-in-workspace-remembered')).toBeOnTheScreen();
});

test('offers no sign-up, pricing or upgrade path', () => {
  process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN = 'https://app.example.com';
  process.env.EXPO_PUBLIC_NERYTH_PRIVACY_URL = 'https://example.com/privacy';
  const view = render(<MobileSignIn />);
  expect(view.queryByText(/sign up|register|create account|pricing|upgrade|subscribe/iu)).toBeNull();
});

test('prefills the remembered workspace and remembers it only after the runtime accepted the sign-in', async () => {
  mockReadLastWorkspace.mockReturnValue('acme-fleet');
  const view = render(<MobileSignIn />);
  expect(view.getByTestId('sign-in-workspace').props.value).toBe('acme-fleet');
  fireEvent.changeText(view.getByTestId('sign-in-workspace'), '  harbour-yard ');
  fireEvent.changeText(view.getByTestId('sign-in-identifier'), 'tech@example.com');
  fireEvent.changeText(view.getByTestId('sign-in-password'), 'private-password');

  mockGetSnapshot.mockReturnValue({ errorCode: 'MOBILE_AUTHENTICATION_FAILED', phase: 'SIGNED_OUT' });
  await act(async () => { fireEvent.press(view.getByTestId('sign-in-submit')); });
  expect(mockSignIn).toHaveBeenCalledTimes(1);
  expect(mockRememberWorkspace).not.toHaveBeenCalled();

  mockGetSnapshot.mockReturnValue({ errorCode: null, phase: 'LOCKED' });
  await act(async () => { fireEvent.press(view.getByTestId('sign-in-submit')); });
  expect(mockRememberWorkspace).toHaveBeenCalledWith('harbour-yard');
  expect(mockRememberWorkspace).toHaveBeenCalledTimes(1);
});

test('never remembers a workspace when sign-in throws', async () => {
  mockSignIn.mockRejectedValueOnce(new Error('private-detail'));
  const view = render(<MobileSignIn />);
  fill(view);
  await act(async () => { fireEvent.press(view.getByTestId('sign-in-submit')); });
  expect(mockRememberWorkspace).not.toHaveBeenCalled();
});

test('shows a message under each field on blur and clears it as soon as the value is fixed', () => {
  const view = render(<MobileSignIn />);
  fireEvent(view.getByTestId('sign-in-workspace'), 'blur');
  expect(view.getByTestId('sign-in-workspace-error').props.children).toBe('× Enter a workspace with at least 2 characters.');
  fireEvent.changeText(view.getByTestId('sign-in-workspace'), 'acme fleet');
  expect(view.getByTestId('sign-in-workspace-error').props.children).toBe('× Workspace names do not contain spaces.');
  fireEvent.changeText(view.getByTestId('sign-in-workspace'), 'acme-fleet');
  expect(view.queryByTestId('sign-in-workspace-error')).toBeNull();

  fireEvent.changeText(view.getByTestId('sign-in-identifier'), 'tech@example');
  fireEvent(view.getByTestId('sign-in-identifier'), 'blur');
  expect(view.getByTestId('sign-in-identifier-error').props.children).toBe('× Enter a complete email address, or a username without @.');
  fireEvent.changeText(view.getByTestId('sign-in-identifier'), 'technician-7');
  expect(view.queryByTestId('sign-in-identifier-error')).toBeNull();

  fireEvent(view.getByTestId('sign-in-password'), 'blur');
  expect(view.getByTestId('sign-in-password-error').props.children).toBe('× Enter your password.');
  expect(mockSignIn).not.toHaveBeenCalled();
});

test('submit shows every invalid field at once and keeps one assertive summary', () => {
  const view = render(<MobileSignIn />);
  fireEvent.press(view.getByTestId('sign-in-submit'));
  for (const field of ['workspace', 'identifier', 'password']) expect(view.getByTestId(`sign-in-${field}-error`)).toBeOnTheScreen();
  expect(view.getAllByRole('alert')).toHaveLength(1);
  expect(mockSignIn).not.toHaveBeenCalled();
});

test('the password toggle is an eye button inside the field and keeps its test ID and toggling label', () => {
  const view = render(<MobileSignIn />);
  const eye = view.getByTestId('sign-in-password-visibility');
  expect(eye).toHaveProp('accessibilityLabel', 'Show password');
  expect(StyleSheetFlat(eye).minHeight).toBeGreaterThanOrEqual(48);
  expect(StyleSheetFlat(eye).minWidth).toBeGreaterThanOrEqual(48);
  fireEvent.press(eye);
  expect(view.getByTestId('sign-in-password-visibility')).toHaveProp('accessibilityLabel', 'Hide password');
  expect(view.getByTestId('sign-in-password').props.secureTextEntry).toBe(false);
});

test('the keyboard chain goes next, next, go and submits from the last field', async () => {
  const view = render(<MobileSignIn />);
  expect(['workspace', 'identifier', 'password'].map((field) => view.getByTestId(`sign-in-${field}`).props.returnKeyType))
    .toEqual(['next', 'next', 'go']);
  expect(view.getByTestId('sign-in-workspace').props.selectTextOnFocus).toBe(true);
  expect(view.getByTestId('sign-in-identifier').props.textContentType).toBe('username');
  expect(view.getByTestId('sign-in-password').props.autoComplete).toBe('current-password');
  fill(view);
  await act(async () => { fireEvent(view.getByTestId('sign-in-password'), 'submitEditing'); });
  expect(mockSignIn).toHaveBeenCalledTimes(1);
});

test('the submit button shows a spinner and the busy label while signing in', () => {
  mockSnapshot = { errorCode: null, phase: 'AUTHENTICATING' };
  const view = render(<MobileSignIn />);
  expect(view.getByTestId('sign-in-submit')).toHaveTextContent('Signing in');
  expect(view.getByTestId('sign-in-submit')).toBeDisabled();
  expect(view.getByTestId('sign-in-submit').findAllByType(ActivityIndicator)).toHaveLength(1);
});

test('forgot password opens the web reset page from the configured origin in the system browser', async () => {
  process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN = 'https://app.example.com';
  const view = render(<MobileSignIn />);
  await act(async () => { fireEvent.press(view.getByTestId('sign-in-forgot-password')); });
  expect(mockOpenURL).toHaveBeenCalledWith('https://app.example.com/forgot-password');
});

test('forgot password and privacy links are omitted unless their https URLs are configured', () => {
  process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN = 'http://10.0.2.2:3000';
  process.env.EXPO_PUBLIC_NERYTH_PRIVACY_URL = 'javascript:alert(1)';
  const view = render(<MobileSignIn />);
  expect(view.queryByTestId('sign-in-forgot-password')).toBeNull();
  expect(view.queryByTestId('sign-in-privacy')).toBeNull();
});

test('the privacy link opens the configured privacy URL', async () => {
  process.env.EXPO_PUBLIC_NERYTH_PRIVACY_URL = 'https://example.com/privacy';
  const view = render(<MobileSignIn />);
  await act(async () => { fireEvent.press(view.getByTestId('sign-in-privacy')); });
  expect(mockOpenURL).toHaveBeenCalledWith('https://example.com/privacy');
});

test('the footer exposes exactly the Privacy link and no Terms link', () => {
  const view = render(<MobileSignIn />);
  const links = view.getAllByRole('link');
  expect(links.map((link) => link.props.testID).filter((id) => String(id).startsWith('sign-in-'))).toEqual(['sign-in-privacy']);
  expect(view.queryByTestId('sign-in-terms')).toBeNull();
  expect(view.queryByText(/terms|koşullar/iu)).toBeNull();
});

test('without an override, privacy opens the chrome-less in-app copy for the app language', async () => {
  const english = render(<MobileSignIn />);
  await act(async () => { fireEvent.press(english.getByTestId('sign-in-privacy')); });
  expect(mockOpenURL).toHaveBeenLastCalledWith('https://neryth.com/en/legal/app/privacy/');
  english.unmount();

  await act(async () => { await i18n.changeLanguage('tr'); });
  const turkish = render(<MobileSignIn />);
  await act(async () => { fireEvent.press(turkish.getByTestId('sign-in-privacy')); });
  expect(mockOpenURL).toHaveBeenLastCalledWith('https://neryth.com/tr/legal/app/gizlilik/');
  turkish.unmount();

  // Languages without a legal copy read the English one.
  await act(async () => { await i18n.changeLanguage('de'); });
  const german = render(<MobileSignIn />);
  await act(async () => { fireEvent.press(german.getByTestId('sign-in-privacy')); });
  expect(mockOpenURL).toHaveBeenLastCalledWith('https://neryth.com/en/legal/app/privacy/');
});

test('an unsafe privacy override removes the privacy link and leaves no legal link', () => {
  process.env.EXPO_PUBLIC_NERYTH_PRIVACY_URL = 'http://example.com/privacy';
  const view = render(<MobileSignIn />);
  expect(view.queryByTestId('sign-in-privacy')).toBeNull();
  expect(view.queryByTestId('sign-in-terms')).toBeNull();
  expect(view.queryByText(/sign up|register|create account|pricing|upgrade|subscribe/iu)).toBeNull();
});

function StyleSheetFlat(node: { props: { style?: unknown } }): { minHeight?: number; minWidth?: number } {
  return StyleSheet.flatten(node.props.style as never) as { minHeight?: number; minWidth?: number };
}
