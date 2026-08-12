import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockWorkOrderCopilot, mockUseSpeechInput } = vi.hoisted(() => ({
  mockWorkOrderCopilot: vi.fn(),
  mockUseSpeechInput: vi.fn(),
}));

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
    vi.clearAllMocks();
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
});
