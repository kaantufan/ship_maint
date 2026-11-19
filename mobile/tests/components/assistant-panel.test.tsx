import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { AssistantPanel } from '@/components/AssistantPanel';
import i18n from '@/i18n';

const mockAskAssistant = jest.fn();
let mockOnline = true;

jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({
    runtime: { field: { askAssistant: mockAskAssistant } },
    snapshot: { online: mockOnline },
  }),
}));

const CONVERSATION_ID = '55555555-5555-4555-8555-555555555555';

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false, gcTime: Infinity } } });
  return render(<QueryClientProvider client={client}><AssistantPanel /></QueryClientProvider>);
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  mockOnline = true;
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
