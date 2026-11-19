import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockWorkOrderCopilot, mockUseSpeechInput } = vi.hoisted(() => ({
  mockWorkOrderCopilot: vi.fn(),
  mockUseSpeechInput: vi.fn(),
}));

let speechOptions: { onTranscript: (transcript: string) => void } | null = null;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (
      key === 'workOrders.copilot.sourceVersion'
        ? `Version ${values?.version}`
        : key
    ),
    i18n: { resolvedLanguage: 'en-US', language: 'en' },
  }),
}));
vi.mock('../../services/api', () => ({
  aiAPI: { workOrderCopilot: (...args: unknown[]) => mockWorkOrderCopilot(...args) },
}));
vi.mock('../../hooks/useSpeechInput', () => ({
  useSpeechInput: (...args: unknown[]) => mockUseSpeechInput(...args),
}));

import WorkOrderCopilot from './WorkOrderCopilot';

describe('WorkOrderCopilot', () => {
  beforeEach(() => {
    mockWorkOrderCopilot.mockReset();
    mockUseSpeechInput.mockReset();
    mockUseSpeechInput.mockReturnValue({
      isSupported: false,
      isListening: false,
      error: null,
      start: vi.fn(),
      stop: vi.fn(),
    });
    mockWorkOrderCopilot.mockResolvedValue({
      success: true,
      data: {
        answer: 'Isolate the equipment and follow the cited procedure.',
        sources: [{
          sourceType: 'SYSTEM_KB',
          sourceDocument: 'lockout procedure',
          version: '2026.08.12',
          pageStart: 3,
          pageEnd: 4,
        }],
      },
    });
  });

  it('sends an explicit user question only to the work-order-scoped endpoint and renders provenance', async () => {
    render(<WorkOrderCopilot workOrderId="work-order-1" />);

    expect(screen.getByText('workOrders.copilot.readOnly')).toBeInTheDocument();
    const input = screen.getByRole('textbox', { name: 'workOrders.copilot.inputLabel' });
    fireEvent.change(input, { target: { value: 'What is the safe next step?' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => expect(mockWorkOrderCopilot).toHaveBeenCalledWith({
      workOrderId: 'work-order-1',
      message: 'What is the safe next step?',
    }));
    expect(await screen.findByText('Isolate the equipment and follow the cited procedure.')).toBeInTheDocument();
    expect(screen.getByText('lockout procedure')).toBeInTheDocument();
    expect(screen.getByText('Version 2026.08.12')).toBeInTheDocument();
  });

  it('shows a translated failure without exposing a raw backend error', async () => {
    mockWorkOrderCopilot.mockRejectedValueOnce(new Error('private provider failure'));
    render(<WorkOrderCopilot workOrderId="work-order-1" />);

    const input = screen.getByRole('textbox', { name: 'workOrders.copilot.inputLabel' });
    fireEvent.change(input, { target: { value: 'Help' } });
    fireEvent.submit(input.closest('form')!);

    expect(await screen.findByText('workOrders.copilot.error')).toBeInTheDocument();
    expect(screen.queryByText('private provider failure')).not.toBeInTheDocument();
  });

  it('supports explicit speech controls and safely normalizes partial provenance', async () => {
    const start = vi.fn();
    mockUseSpeechInput.mockImplementation((options) => {
      speechOptions = options as { onTranscript: (transcript: string) => void };
      return {
        isSupported: true,
        isListening: false,
        error: 'UNSUPPORTED',
        start,
        stop: vi.fn(),
      };
    });
    mockWorkOrderCopilot.mockResolvedValueOnce({
      data: {
        answer: 'Use the system procedure.',
        sources: [
          null,
          {},
          { sourceType: 'SYSTEM_KB', sourceDocument: '   ', version: ' ', pageStart: 2, pageEnd: 2 },
        ],
      },
    });
    render(<WorkOrderCopilot workOrderId="work-order-voice" />);

    fireEvent.click(screen.getByRole('button', { name: 'workOrders.copilot.startVoice' }));
    expect(start).toHaveBeenCalledOnce();
    expect(screen.getByText('workOrders.copilot.voiceUnsupported')).toBeInTheDocument();

    act(() => speechOptions?.onTranscript('Inspect bearings'));
    const input = screen.getByRole('textbox', { name: 'workOrders.copilot.inputLabel' });
    expect(input).toHaveValue('Inspect bearings');
    fireEvent.submit(input.closest('form')!);

    expect(await screen.findByText('Use the system procedure.')).toBeInTheDocument();
    expect(screen.getAllByText('workOrders.copilot.systemKnowledgeBase')).toHaveLength(2);
    expect(screen.getByText('chat.citationPage')).toBeInTheDocument();
  });

  it('rejects a valid envelope with a missing answer', async () => {
    mockWorkOrderCopilot.mockResolvedValueOnce({ data: { answer: '', sources: 'not-an-array' } });
    render(<WorkOrderCopilot workOrderId="work-order-invalid" />);

    const input = screen.getByRole('textbox', { name: 'workOrders.copilot.inputLabel' });
    fireEvent.change(input, { target: { value: 'Question' } });
    fireEvent.submit(input.closest('form')!);

    expect(await screen.findByText('workOrders.copilot.error')).toBeInTheDocument();
  });

  it.each([
    ['SUBSCRIPTION_AI_LIMIT_REACHED', 'errors.SUBSCRIPTION_AI_LIMIT_REACHED'],
    ['AI_BURST_LIMIT', 'errors.AI_BURST_LIMIT'],
    ['AI_DAILY_LIMIT', 'errors.AI_DAILY_LIMIT'],
  ])('shows the %s message instead of the generic failure', async (code, key) => {
    mockWorkOrderCopilot.mockRejectedValueOnce({ response: { data: { errorCode: code } } });
    render(<WorkOrderCopilot workOrderId="work-order-quota" />);

    const input = screen.getByRole('textbox', { name: 'workOrders.copilot.inputLabel' });
    fireEvent.change(input, { target: { value: 'Help' } });
    fireEvent.submit(input.closest('form')!);

    expect(await screen.findByText(key)).toBeInTheDocument();
    expect(screen.queryByText('workOrders.copilot.error')).not.toBeInTheDocument();
  });
});
