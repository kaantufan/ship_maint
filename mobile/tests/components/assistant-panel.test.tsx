import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { AssistantPanel } from '@/components/AssistantPanel';
import i18n from '@/i18n';

const mockAskAssistant = jest.fn();
let mockOnline = true;
let mockPrincipal: { companyId: string; principalId: string } | null = null;
const mockRows = new Map<string, string>();
const mockSetItemSync = jest.fn((key: string, value: string): void => { mockRows.set(key, value); });

jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({
    runtime: { field: { askAssistant: mockAskAssistant } },
    snapshot: { online: mockOnline, principal: mockPrincipal },
  }),
}));
jest.mock('expo-sqlite/kv-store', () => ({
  SQLiteStorage: jest.fn(() => ({ getItemSync: (key: string) => mockRows.get(key) ?? null, setItemSync: mockSetItemSync })),
}));

const ALICE = { companyId: '11111111-1111-4111-8111-111111111111', principalId: '22222222-2222-4222-8222-222222222222' };
const BOB = { companyId: ALICE.companyId, principalId: '33333333-3333-4333-8333-333333333333' };
const consentRow = (who: typeof ALICE) => `ai-assist-consent-v1:${who.companyId}:${who.principalId}`;
const grantConsent = (who: typeof ALICE) => mockRows.set(consentRow(who), JSON.stringify({ version: 1, acceptedAt: '2026-11-20T00:00:00.000Z' }));

const CONVERSATION_ID = '55555555-5555-4555-8555-555555555555';

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false, gcTime: Infinity } } });
  return render(<QueryClientProvider client={client}><AssistantPanel /></QueryClientProvider>);
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  mockOnline = true;
  mockPrincipal = ALICE;
  mockRows.clear();
  grantConsent(ALICE);
  mockSetItemSync.mockClear();
  mockAskAssistant.mockReset();
});

test('a double press sends one request; the answer and its sources render and the draft clears', async () => {
  let resolve!: (value: unknown) => void;
  mockAskAssistant.mockReturnValue(new Promise((r) => { resolve = r; }));
  const view = renderPanel();
  fireEvent.changeText(view.getByTestId('assistant-input'), 'How do I clean the filter?');
  fireEvent.press(view.getByTestId('assistant-send'));
  fireEvent.press(view.getByTestId('assistant-send'));
  await waitFor(() => expect(mockAskAssistant).toHaveBeenCalledTimes(1));
  expect(mockAskAssistant).toHaveBeenCalledWith(expect.objectContaining({ message: 'How do I clean the filter?', chatbotType: 'MANUAL' }));
  await act(async () => {
    resolve({ answer: '## Cleaning\n**Rinse** it `weekly` [Source 1: Pump manual (page 4)].', code: null, conversationId: CONVERSATION_ID, sources: [{ title: 'Pump manual', page: 4 }] });
  });
  await waitFor(() => expect(view.getByText('Cleaning\nRinse it weekly [1].')).toBeOnTheScreen());
  expect(view.getByText('[1] Pump manual · 4')).toBeOnTheScreen();
  expect(view.getByTestId('assistant-input')).toHaveProp('value', '');
});

test('a quota failure shows the quota message and keeps the draft', async () => {
  mockAskAssistant.mockRejectedValue(Object.assign(new Error('limit'), { code: 'SUBSCRIPTION_AI_LIMIT_REACHED' }));
  const view = renderPanel();
  fireEvent.changeText(view.getByTestId('assistant-input'), 'Why is it leaking?');
  fireEvent.press(view.getByTestId('assistant-send'));
  await waitFor(() => expect(view.getByTestId('assistant-error')).toHaveTextContent(/usage limit has been reached/));
  expect(view.getByTestId('assistant-input')).toHaveProp('value', 'Why is it leaking?');
});

test('offline shows the hint and disables send', () => {
  mockOnline = false;
  const view = renderPanel();
  fireEvent.changeText(view.getByTestId('assistant-input'), 'Hello');
  expect(view.getByTestId('assistant-offline-hint')).toBeOnTheScreen();
  fireEvent.press(view.getByTestId('assistant-send'));
  expect(mockAskAssistant).not.toHaveBeenCalled();
});

describe('third-party AI consent', () => {
  beforeEach(() => mockRows.clear());

  test('the disclosure replaces the assistant until the person agrees, so no question can be sent', () => {
    const view = renderPanel();
    expect(view.getByRole('header', { name: 'Before you use the assistant' })).toBeOnTheScreen();
    expect(view.getByText(/sent to OpenAI, our AI provider/)).toBeOnTheScreen();
    expect(view.getByTestId('assistant-consent-accept')).toBeOnTheScreen();
    expect(view.getByTestId('assistant-consent-privacy')).toBeOnTheScreen();
    expect(view.queryByTestId('assistant-input')).toBeNull();
    expect(view.queryByTestId('assistant-send')).toBeNull();
    expect(view.queryByTestId('assistant-mode-manual')).toBeNull();
    expect(mockAskAssistant).not.toHaveBeenCalled();
  });

  test('agreeing persists consent, reveals the assistant and shows the provider notice', async () => {
    mockAskAssistant.mockResolvedValue({ answer: 'Done', code: null, conversationId: CONVERSATION_ID, sources: [] });
    const view = renderPanel();
    fireEvent.press(view.getByTestId('assistant-consent-accept'));
    expect(JSON.parse(mockRows.get(consentRow(ALICE))!)).toEqual({ version: 1, acceptedAt: expect.any(String) });
    expect(view.queryByTestId('assistant-consent')).toBeNull();
    expect(view.getByTestId('assistant-provider-notice')).toHaveTextContent('Answers are generated by OpenAI from your question.');
    fireEvent.changeText(view.getByTestId('assistant-input'), 'Hello');
    fireEvent.press(view.getByTestId('assistant-send'));
    await waitFor(() => expect(mockAskAssistant).toHaveBeenCalledTimes(1));
  });

  test('a later visit by the same person skips the disclosure', () => {
    grantConsent(ALICE);
    const view = renderPanel();
    expect(view.getByTestId('assistant-input')).toBeOnTheScreen();
  });

  test('not now keeps the assistant off, sends nothing, and the notice can be shown again', () => {
    const view = renderPanel();
    fireEvent.press(view.getByTestId('assistant-consent-decline'));
    expect(view.getByTestId('assistant-consent-declined')).toHaveTextContent(/stays off until you agree/);
    expect(view.queryByTestId('assistant-consent-accept')).toBeNull();
    expect(view.queryByTestId('assistant-input')).toBeNull();
    expect(mockRows.size).toBe(0);
    fireEvent.press(view.getByTestId('assistant-consent-review'));
    expect(view.getByTestId('assistant-consent-accept')).toBeOnTheScreen();
    expect(mockAskAssistant).not.toHaveBeenCalled();
  });

  test('a failed write keeps the gate and shows the generic failure copy', () => {
    mockSetItemSync.mockImplementationOnce(() => { throw new Error('disk full'); });
    const view = renderPanel();
    fireEvent.press(view.getByTestId('assistant-consent-accept'));
    expect(view.getByTestId('assistant-consent-error')).toBeOnTheScreen();
    expect(view.queryByTestId('assistant-input')).toBeNull();
    expect(mockRows.size).toBe(0);
  });

  test('consent given by another person on this device does not unlock the assistant', () => {
    grantConsent(BOB);
    const view = renderPanel();
    expect(view.getByTestId('assistant-consent')).toBeOnTheScreen();
    expect(view.queryByTestId('assistant-input')).toBeNull();
  });

  test('without a signed-in identity the assistant stays gated and agreeing fails', () => {
    mockPrincipal = null;
    const view = renderPanel();
    fireEvent.press(view.getByTestId('assistant-consent-accept'));
    expect(view.getByTestId('assistant-consent-error')).toBeOnTheScreen();
    expect(view.queryByTestId('assistant-input')).toBeNull();
    expect(mockRows.size).toBe(0);
  });

  test('stored consent unlocks once the identity arrives after the first render', () => {
    grantConsent(ALICE);
    mockPrincipal = null;
    const view = renderPanel();
    expect(view.getByTestId('assistant-consent')).toBeOnTheScreen();
    mockPrincipal = ALICE;
    view.rerender(<QueryClientProvider client={new QueryClient()}><AssistantPanel /></QueryClientProvider>);
    expect(view.getByTestId('assistant-input')).toBeOnTheScreen();
  });
});
