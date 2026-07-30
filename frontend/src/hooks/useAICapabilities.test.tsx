import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockGetStatus = vi.fn();

vi.mock('../services/api', () => ({
  aiAPI: {
    getStatus: (...args: unknown[]) => mockGetStatus(...args),
  },
}));

import { useAICapabilities } from './useAICapabilities';

function wrapper(queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        {children}
      </QueryClientProvider>
    );
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('useAICapabilities', () => {
  it('fails closed while loading', () => {
    mockGetStatus.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useAICapabilities(), { wrapper: wrapper() });
    expect(result.current.groundedChatEnabled).toBe(false);
  });

  it.each([
    undefined,
    null,
    {},
    { success: true, data: {} },
    { success: true, data: { capabilities: { groundedChat: 'true' } } },
    { success: true, data: { capabilities: { groundedChat: false } } },
  ])('fails closed for malformed or disabled payload %#', async payload => {
    mockGetStatus.mockResolvedValue(payload);
    const { result } = renderHook(() => useAICapabilities(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(result.current.groundedChatEnabled).toBe(false);
  });

  it('enables grounded chat only for a fresh authenticated server capability', async () => {
    mockGetStatus.mockResolvedValue({
      success: true,
      data: { capabilities: { groundedChat: true } },
    });
    const { result } = renderHook(() => useAICapabilities(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.groundedChatEnabled).toBe(true));
  });

  it('fails closed when the capability request errors', async () => {
    mockGetStatus.mockRejectedValue(new Error('status unavailable'));
    const { result } = renderHook(() => useAICapabilities(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.groundedChatEnabled).toBe(false);
  });

  it('fails closed for stale cached capability while a refresh is pending', () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(
      ['ai', 'capabilities'],
      {
        success: true,
        data: { capabilities: { groundedChat: true } },
      },
      { updatedAt: Date.now() - 31_000 },
    );
    mockGetStatus.mockReturnValue(new Promise(() => {}));

    const { result } = renderHook(() => useAICapabilities(), {
      wrapper: wrapper(queryClient),
    });

    expect(result.current.groundedChatEnabled).toBe(false);
  });
});
