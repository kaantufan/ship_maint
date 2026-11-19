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
import '../i18n';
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
        token: 'test-token',
        user: null,
        isAuthenticated: true,
        refreshToken: null,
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
        token: null,
        user: null,
        isAuthenticated: false,
        refreshToken: null,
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

    it('preserves document and page-range citations from the non-stream response', async () => {
        mockAiChat.mockResolvedValueOnce({
            data: {
                answer: 'Range answer',
                sources: [{
                    content: 'Exact cited substring',
                    similarity: 0.91,
                    sourceDocument: 'separator-manual.pdf',
                    pageStart: 53,
                    pageEnd: 54,
                }],
                confidence: 0.91,
                conversationId: 'conv-range',
            },
        });
        const { result } = renderHook(() => useAIChat('MANUAL', { streaming: false }), {
            wrapper: createWrapper(),
        });

        await act(async () => {
            await result.current.sendMessage('What is the interval?');
        });

        const assistant = result.current.messages.find(message => message.role === 'assistant');
        expect(assistant?.sources).toEqual([{
            content: 'Exact cited substring',
            similarity: 0.91,
            sourceDocument: 'separator-manual.pdf',
            pageStart: 53,
            pageEnd: 54,
        }]);
    });

    it('bounds untrusted citation count, source names and content without inventing pages', async () => {
        mockAiChat.mockResolvedValueOnce({
            data: {
                answer: 'Bounded answer',
                sources: Array.from({ length: 25 }, (_unused, index) => ({
                    content: `${index}:${'C'.repeat(7000)}`,
                    similarity: 0.8,
                    sourceDocument: `manual-${index}-${'S'.repeat(200)}`,
                    pageStart: 9,
                })),
                confidence: 0.8,
                conversationId: 'conv-bounded',
            },
        });
        const { result } = renderHook(() => useAIChat('MANUAL', { streaming: false }), {
            wrapper: createWrapper(),
        });

        await act(async () => {
            await result.current.sendMessage('Bound citations');
        });

        const sources = result.current.messages
            .find(message => message.role === 'assistant')
            ?.sources;
        expect(sources).toHaveLength(20);
        expect(sources?.[0].content).toHaveLength(6000);
        expect(sources?.[0].sourceDocument).toHaveLength(120);
        expect(sources?.[0]).not.toHaveProperty('pageNumber');
        expect(sources?.[0]).not.toHaveProperty('pageStart');
        expect(sources?.[0]).not.toHaveProperty('pageEnd');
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

    it('preserves typed legacy single-page citations from the terminal SSE chunk', async () => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
        const payload = [
            'data: {"content":"Stream answer","done":false}',
            'data: {"content":"","done":true,"sources":[{"content":"Page evidence","similarity":0.88,"sourceDocument":"generator.pdf","pageNumber":32}],"confidence":0.88,"conversationId":"conv-stream"}',
        ].join('\n\n') + '\n\n';
        const encoded = new TextEncoder().encode(payload);
        let delivered = false;
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            body: {
                getReader: () => ({
                    read: vi.fn(async () => {
                        if (delivered) return { done: true, value: undefined };
                        delivered = true;
                        return { done: false, value: encoded };
                    }),
                }),
            },
        });
        vi.stubGlobal('fetch', fetchMock);
        const { result } = renderHook(() => useAIChat('MANUAL'), {
            wrapper: createWrapper(),
        });

        await act(async () => {
            await result.current.sendMessage('Read the fault page');
        });

        const assistant = result.current.messages.find(message => message.role === 'assistant');
        expect(assistant?.sources).toEqual([{
            content: 'Page evidence',
            similarity: 0.88,
            sourceDocument: 'generator.pdf',
            pageNumber: 32,
            pageStart: 32,
            pageEnd: 32,
        }]);
        expect(result.current.conversationId).toBe('conv-stream');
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

    it('maps an HTTP quota error from the stream to the quota message instead of "connection lost"', async () => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: false,
            status: 403,
            json: async () => ({ error: { code: 'SUBSCRIPTION_AI_LIMIT_REACHED', message: 'AI limit reached' } }),
        }));
        const { result } = renderHook(() => useAIChat('HELP'), { wrapper: createWrapper() });

        await act(async () => { await result.current.sendMessage('How do I add a part?'); });

        const answer = result.current.messages.find((m) => m.role === 'assistant');
        expect(answer?.content).toContain('AI assist limit reached for the last 30 days');
        expect(answer?.content).not.toMatch(/connection lost/i);
        expect(answer?.isStreaming).toBe(false);
    });

    it('maps the per-minute burst limit (HTTP 429) and falls back to the generic error otherwise', async () => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
        const fetchMock = vi.fn()
            .mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({ error: { code: 'AI_BURST_LIMIT', message: 'x' } }) })
            .mockResolvedValueOnce({ ok: false, status: 502, json: async () => { throw new Error('not json'); } });
        vi.stubGlobal('fetch', fetchMock);
        const { result } = renderHook(() => useAIChat('HELP'), { wrapper: createWrapper() });

        await act(async () => { await result.current.sendMessage('one'); });
        await act(async () => { await result.current.sendMessage('two'); });

        const answers = result.current.messages.filter((m) => m.role === 'assistant').map((m) => m.content);
        expect(answers[0]).toContain('Too many questions at once');
        expect(answers[1]).toContain('An error occurred. Please try again.');
    });

    it('maps coded errors from the non-streaming path too', async () => {
        mockAiChat.mockRejectedValueOnce({ response: { data: { errorCode: 'AI_DAILY_LIMIT' } } });
        const { result } = renderHook(() => useAIChat('HELP', { streaming: false }), { wrapper: createWrapper() });

        await act(async () => { await result.current.sendMessage('q'); });

        expect(result.current.messages.find((m) => m.role === 'assistant')?.content)
            .toContain("today's AI question limit");
    });

    it('keeps a separate history and conversation per assistant type', async () => {
        mockAiChat
            .mockResolvedValueOnce({ data: { answer: 'help answer', sources: [], confidence: 0.9, conversationId: 'conv-help' } })
            .mockResolvedValueOnce({ data: { answer: 'manual answer', sources: [], confidence: 0.9, conversationId: 'conv-manual' } });
        const { result, rerender } = renderHook(
            ({ type }: { type: 'HELP' | 'MANUAL' | 'MAINTENANCE' }) => useAIChat(type, { streaming: false }),
            { wrapper: createWrapper(), initialProps: { type: 'HELP' as 'HELP' | 'MANUAL' | 'MAINTENANCE' } },
        );

        await act(async () => { await result.current.sendMessage('help question'); });
        expect(result.current.messages.map((m) => m.content)).toEqual(['help question', 'help answer']);

        rerender({ type: 'MANUAL' });
        expect(result.current.messages).toEqual([]);
        expect(result.current.conversationId).toBeNull();

        await act(async () => { await result.current.sendMessage('manual question'); });
        expect(result.current.messages.map((m) => m.content)).toEqual(['manual question', 'manual answer']);
        expect(mockAiChat).toHaveBeenLastCalledWith(expect.objectContaining({ chatbotType: 'MANUAL', conversationId: undefined }));

        rerender({ type: 'HELP' });
        expect(result.current.messages.map((m) => m.content)).toEqual(['help question', 'help answer']);
        expect(result.current.conversationId).toBe('conv-help');
    });

    it('clearing one assistant leaves the other histories alone', async () => {
        const { result, rerender } = renderHook(
            ({ type }: { type: 'HELP' | 'MANUAL' | 'MAINTENANCE' }) => useAIChat(type, { streaming: false }),
            { wrapper: createWrapper(), initialProps: { type: 'HELP' as 'HELP' | 'MANUAL' | 'MAINTENANCE' } },
        );
        await act(async () => { await result.current.sendMessage('help question'); });
        rerender({ type: 'MANUAL' });
        await act(async () => { await result.current.sendMessage('manual question'); });

        act(() => result.current.clearChat());
        expect(result.current.messages).toEqual([]);

        rerender({ type: 'HELP' });
        expect(result.current.messages.length).toBe(2);
    });
});
