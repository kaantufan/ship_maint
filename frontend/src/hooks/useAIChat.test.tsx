/**
 * useAIChat.test.tsx — Tier 2 AI chat hook suite
 *
 * Tests the non-streaming (fallback) path since streaming requires
 * ReadableStream infrastructure not available in happy-dom.
 *
 * Verifies:
 *  (1) Initial state: empty messages, isLoading=false, error=null
 *  (2) sendMessage() sets isLoading=true then false
 *  (3) On API success, both user + assistant messages appended
 *  (4) On API error, error state is set, isLoading=false, message count stays
 *  (5) clearChat() empties messages
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAIChat } from './useAIChat';
import { useAuthStore } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';

// ─── Mock the AI API service ──────────────────────────────────────────────────

const mockChatResponse = {
    data: {
        answer: 'Test answer from AI',
        sources: [{ content: 'source 1', similarity: 0.9 }],
        confidence: 0.95,
        conversationId: 'conv-123',
    },
};

const mockAiChat = vi.fn().mockResolvedValue(mockChatResponse);
const mockDeleteConversation = vi.fn().mockResolvedValue(undefined);
const mockAssertOnlineForMutation = vi.fn();

vi.mock('../services/api', () => ({
    aiAPI: {
        chat: (...args: any[]) => mockAiChat(...args),
        deleteConversation: (...args: any[]) => mockDeleteConversation(...args),
    },
}));

// ─── Mock client for API_BASE_URL / getCookie ─────────────────────────────────

vi.mock('../services/client', () => ({
    API_BASE_URL: 'http://localhost:3000/api',
    getCookie: vi.fn().mockReturnValue(null),
    default: {},
}));

vi.mock('../db/offlinePolicy', () => ({
    assertOnlineForMutation: (...args: unknown[]) => mockAssertOnlineForMutation(...args),
}));

// ─── Wrapper with QueryClient ─────────────────────────────────────────────────

function createWrapper() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return function Wrapper({ children }: { children: React.ReactNode }) {
        return React.createElement(QueryClientProvider, { client: qc }, children);
    };
}

// ─── Reset stores between tests ───────────────────────────────────────────────

beforeEach(() => {
    useAuthStore.setState({
                user: null,
        isAuthenticated: true,
                sessionEpoch: 0,
    });
    useFacilityStore.setState({ currentFacilityId: 'fac-1', currentFacility: null });
    mockAiChat.mockResolvedValue(mockChatResponse);
    vi.clearAllMocks();
    mockAiChat.mockResolvedValue(mockChatResponse);
    mockDeleteConversation.mockResolvedValue(undefined);
    mockAssertOnlineForMutation.mockReset();
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    useAuthStore.setState({
                user: null,
        isAuthenticated: false,
                sessionEpoch: 0,
    });
    useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
});

// ─────────────────────────────────────────────────────────────────────────────
// Initial state
// ─────────────────────────────────────────────────────────────────────────────

describe('useAIChat — initial state', () => {
    it('starts with empty messages array', () => {
        const { result } = renderHook(() => useAIChat('HELP', { streaming: false }), {
            wrapper: createWrapper(),
        });
        expect(result.current.messages).toEqual([]);
    });

    it('starts with isLoading=false', () => {
        const { result } = renderHook(() => useAIChat('HELP', { streaming: false }), {
            wrapper: createWrapper(),
        });
        expect(result.current.isLoading).toBe(false);
    });

    it('starts with error=null', () => {
        const { result } = renderHook(() => useAIChat('HELP', { streaming: false }), {
            wrapper: createWrapper(),
        });
        expect(result.current.error).toBeNull();
    });

    it('exposes sendMessage, clearChat, conversationId', () => {
        const { result } = renderHook(() => useAIChat('HELP', { streaming: false }), {
            wrapper: createWrapper(),
        });
        expect(typeof result.current.sendMessage).toBe('function');
        expect(typeof result.current.clearChat).toBe('function');
        expect(result.current.conversationId).toBeNull();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// sendMessage — success path
// ─────────────────────────────────────────────────────────────────────────────

describe('useAIChat — sendMessage() success', () => {
    it('appends user message immediately and assistant placeholder', async () => {
        const { result } = renderHook(() => useAIChat('HELP', { streaming: false }), {
            wrapper: createWrapper(),
        });

        act(() => {
            result.current.sendMessage('Hello AI');
        });

        // Immediately after call: user message + placeholder should be in messages
        await waitFor(() => {
            expect(result.current.messages.length).toBeGreaterThanOrEqual(1);
        });
        expect(result.current.messages[0].role).toBe('user');
        expect(result.current.messages[0].content).toBe('Hello AI');
    });

    it('resolves with assistant response replacing placeholder', async () => {
        const { result } = renderHook(() => useAIChat('HELP', { streaming: false }), {
            wrapper: createWrapper(),
        });

        await act(async () => {
            await result.current.sendMessage('Test question');
        });

        await waitFor(() => {
            expect(result.current.isLoading).toBe(false);
        });

        const assistantMsg = result.current.messages.find((m) => m.role === 'assistant');
        expect(assistantMsg).toBeDefined();
        expect(assistantMsg?.content).toBe('Test answer from AI');
        expect(assistantMsg?.isStreaming).toBe(false);
    });

    it('sets conversationId from API response', async () => {
        const { result } = renderHook(() => useAIChat('HELP', { streaming: false }), {
            wrapper: createWrapper(),
        });

        await act(async () => {
            await result.current.sendMessage('Conversation test');
        });

        await waitFor(() => {
            expect(result.current.conversationId).toBe('conv-123');
        });
    });

    it('calls aiAPI.chat with correct chatbotType and message', async () => {
        const { result } = renderHook(() => useAIChat('MAINTENANCE', { streaming: false }), {
            wrapper: createWrapper(),
        });

        await act(async () => {
            await result.current.sendMessage('Maintenance question');
        });

        expect(mockAiChat).toHaveBeenCalledWith(
            expect.objectContaining({
                message: 'Maintenance question',
                chatbotType: 'MAINTENANCE',
            })
        );
    });

    it('isLoading returns to false after response', async () => {
        const { result } = renderHook(() => useAIChat('HELP', { streaming: false }), {
            wrapper: createWrapper(),
        });

        await act(async () => {
            await result.current.sendMessage('Question');
        });

        await waitFor(() => {
            expect(result.current.isLoading).toBe(false);
        });
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// sendMessage — error path
// ─────────────────────────────────────────────────────────────────────────────

describe('useAIChat — sendMessage() error', () => {
    it('sets error state when API throws', async () => {
        const apiError = new Error('API unavailable');
        mockAiChat.mockRejectedValueOnce(apiError);

        const { result } = renderHook(() => useAIChat('HELP', { streaming: false }), {
            wrapper: createWrapper(),
        });

        await act(async () => {
            await result.current.sendMessage('Will fail');
        });

        await waitFor(() => {
            expect(result.current.error).toBeDefined();
        });
        expect(result.current.isLoading).toBe(false);
    });

    it('leaves user message in history on error', async () => {
        mockAiChat.mockRejectedValueOnce(new Error('Network error'));

        const { result } = renderHook(() => useAIChat('HELP', { streaming: false }), {
            wrapper: createWrapper(),
        });

        await act(async () => {
            await result.current.sendMessage('Error question');
        });

        await waitFor(() => {
            expect(result.current.isLoading).toBe(false);
        });

        const userMsg = result.current.messages.find((m) => m.role === 'user');
        expect(userMsg).toBeDefined();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// clearChat()
// ─────────────────────────────────────────────────────────────────────────────

describe('useAIChat — clearChat()', () => {
    it('empties messages array', async () => {
        const { result } = renderHook(() => useAIChat('HELP', { streaming: false }), {
            wrapper: createWrapper(),
        });

        await act(async () => {
            await result.current.sendMessage('Test');
        });

        act(() => {
            result.current.clearChat();
        });

        expect(result.current.messages).toEqual([]);
    });

    it('resets conversationId to null', async () => {
        const { result } = renderHook(() => useAIChat('HELP', { streaming: false }), {
            wrapper: createWrapper(),
        });

        await act(async () => {
            await result.current.sendMessage('Test');
        });

        act(() => {
            result.current.clearChat();
        });

        expect(result.current.conversationId).toBeNull();
    });
});

describe('useAIChat — session boundary', () => {
    it('uses HttpOnly cookies without adding an Authorization header to SSE', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: false,
            status: 401,
            body: null,
        });
        vi.stubGlobal('fetch', fetchMock);
        const { result } = renderHook(() => useAIChat('HELP'), {
            wrapper: createWrapper(),
        });

        await act(async () => {
            await result.current.sendMessage('Cookie session');
        });

        const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
        expect(init.credentials).toBe('include');
        expect(init.headers).not.toHaveProperty('Authorization');
    });

    function installPendingStream() {
        const aborted = vi.fn();
        const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
            const signal = init?.signal;
            const read = () => new Promise<never>((_resolve, reject) => {
                signal?.addEventListener('abort', () => {
                    aborted();
                    reject(new DOMException('Aborted', 'AbortError'));
                }, { once: true });
            });
            return Promise.resolve({
                ok: true,
                status: 200,
                body: { getReader: () => ({ read }) },
            });
        });
        vi.stubGlobal('fetch', fetchMock);
        return { aborted, fetchMock };
    }

    it('aborts and purges an active stream when authorization epoch changes', async () => {
        const { aborted, fetchMock } = installPendingStream();
        const { result } = renderHook(() => useAIChat('HELP'), {
            wrapper: createWrapper(),
        });

        act(() => {
            void result.current.sendMessage('Tenant A secret');
        });
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

        act(() => {
            useAuthStore.setState((state) => ({ sessionEpoch: state.sessionEpoch + 1 }));
        });

        await waitFor(() => expect(aborted).toHaveBeenCalledTimes(1));
        expect(result.current.messages).toEqual([]);
        expect(result.current.conversationId).toBeNull();
        expect(result.current.isLoading).toBe(false);
    });

    it('blocks the SSE mutation before fetch when the browser is offline', async () => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
        mockAssertOnlineForMutation.mockImplementation((isOnline: boolean) => {
            if (!isOnline) {
                const error = new Error('ONLINE_REQUIRED') as Error & { code: string };
                error.code = 'ONLINE_REQUIRED';
                throw error;
            }
        });
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        const { result } = renderHook(() => useAIChat('HELP'), {
            wrapper: createWrapper(),
        });

        await act(async () => {
            await result.current.sendMessage('Offline stream');
        });

        expect(mockAssertOnlineForMutation).toHaveBeenCalledWith(false);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(result.current.error).toMatchObject({ code: 'ONLINE_REQUIRED' });
        expect(result.current.isLoading).toBe(false);
    });

    it('aborts an active stream when the owning UI unmounts', async () => {
        const { aborted, fetchMock } = installPendingStream();
        const { result, unmount } = renderHook(() => useAIChat('HELP'), {
            wrapper: createWrapper(),
        });

        act(() => {
            void result.current.sendMessage('Pending request');
        });
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        unmount();

        expect(aborted).toHaveBeenCalledTimes(1);
    });
});
