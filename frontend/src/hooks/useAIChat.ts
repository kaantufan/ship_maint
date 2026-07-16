// B-10: AI Chat hook with streaming support.
// Uses fetch + ReadableStream to render LLM output chunk-by-chunk via SSE.
// Fallback: non-streaming POST /ai/chat if streaming unavailable.
import { useState, useCallback, useEffect, useRef } from 'react';
import { useAuthStore } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { aiAPI } from '../services/api';
import { API_BASE_URL, getCookie } from '../services/client';
import { assertOnlineForMutation } from '../db/offlinePolicy';

type ChatbotType = 'HELP' | 'MANUAL' | 'MAINTENANCE';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
  sources?: Array<{ content: string; similarity: number }>;
  confidence?: number;
  isStreaming?: boolean;
}

interface UseAIChatOptions {
  streaming?: boolean; // default true
}

export function useAIChat(chatbotType: ChatbotType, options: UseAIChatOptions = {}) {
  const streaming = options.streaming !== false;
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestGenerationRef = useRef(0);

  const token = useAuthStore((s) => s.token);
  const sessionEpoch = useAuthStore((s) => s.sessionEpoch);
  const currentFacilityId = useFacilityStore((s) => s.currentFacilityId);

  useEffect(() => {
    // Authorization changes invalidate both the conversation contents and any
    // response still streaming under the prior token/facility scope.
    requestGenerationRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setMessages([]);
    setConversationId(null);
    setIsLoading(false);
    setError(null);

    return () => {
      requestGenerationRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [sessionEpoch]);

  const sendMessage = useCallback(
    async (text: string) => {
      const requestGeneration = requestGenerationRef.current + 1;
      requestGenerationRef.current = requestGeneration;
      abortRef.current?.abort();
      abortRef.current = null;
      setError(null);
      const userMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'user',
        content: text,
        timestamp: new Date(),
      };
      const assistantId = crypto.randomUUID();
      const placeholder: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        timestamp: new Date(),
        isStreaming: true,
      };
      setMessages((prev) => [...prev, userMsg, placeholder]);
      setIsLoading(true);

      // Fallback path — no streaming
      if (!streaming) {
        try {
          const res = await aiAPI.chat({
            message: text,
            chatbotType,
            facilityId: currentFacilityId || undefined,
            conversationId: conversationId || undefined,
          });
          const r = res.data;
          if (requestGenerationRef.current !== requestGeneration) return;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    content: r.answer,
                    sources: r.sources,
                    confidence: r.confidence,
                    isStreaming: false,
                  }
                : m
            )
          );
          if (r.conversationId) setConversationId(r.conversationId);
        } catch (err: any) {
          if (requestGenerationRef.current !== requestGeneration) return;
          setError(err);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, content: '⚠️ Error — please try again.', isStreaming: false }
                : m
            )
          );
        } finally {
          if (requestGenerationRef.current === requestGeneration) {
            setIsLoading(false);
          }
        }
        return;
      }

      // Streaming path — fetch + ReadableStream SSE
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        // The SSE path uses raw fetch rather than the shared Axios client, so
        // it must enforce the same request-time online-only mutation boundary
        // before opening a POST that creates/saves a conversation.
        assertOnlineForMutation(typeof navigator === 'undefined' || navigator.onLine);

        // CSRF: backend csrfProtection requires X-CSRF-Token on POST/PUT/PATCH/DELETE.
        // axios interceptor handles this for normal API calls; raw fetch must do it manually.
        const csrfToken = getCookie('csrf-token');
        const res = await fetch(`${API_BASE_URL}/ai/chat/stream`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: token ? `Bearer ${token}` : '',
            ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
            ...(currentFacilityId ? { 'X-Facility-ID': currentFacilityId } : {}),
          },
          body: JSON.stringify({
            message: text,
            chatbotType,
            facilityId: currentFacilityId || undefined,
            conversationId: conversationId || undefined,
          }),
          signal: controller.signal,
          credentials: 'include',
        });

        if (!res.ok || !res.body) {
          throw new Error(`Stream failed: HTTP ${res.status}`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let accumulated = '';
        let finalSources: any[] | undefined;
        let finalConfidence: number | undefined;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          // Parse SSE events (separated by blank line)
          const events = buffer.split('\n\n');
          buffer = events.pop() ?? '';

          for (const evt of events) {
            const lines = evt.split('\n');
            const isEnd = lines.some((l) => l.startsWith('event: end'));
            const isError = lines.some((l) => l.startsWith('event: error'));
            const dataLine = lines.find((l) => l.startsWith('data: '));
            if (!dataLine) continue;

            if (isError) {
              throw new Error('Stream error event');
            }
            if (isEnd) continue;

            try {
              const chunk = JSON.parse(dataLine.slice(6));
              if (requestGenerationRef.current !== requestGeneration) return;
              if (chunk.content) {
                accumulated += chunk.content;
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantId ? { ...m, content: accumulated } : m
                  )
                );
              }
              if (chunk.sources) finalSources = chunk.sources;
              if (chunk.confidence !== undefined) finalConfidence = chunk.confidence;
              if (chunk.conversationId) setConversationId(chunk.conversationId);
            } catch {
              // Ignore malformed lines (heartbeats etc.)
            }
          }
        }

        if (requestGenerationRef.current !== requestGeneration) return;
        // Finalize — stop streaming indicator, attach metadata
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  content: accumulated || m.content,
                  sources: finalSources,
                  confidence: finalConfidence,
                  isStreaming: false,
                }
              : m
          )
        );
      } catch (err: any) {
        if (
          err.name !== 'AbortError'
          && requestGenerationRef.current === requestGeneration
        ) {
          setError(err);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    content: '⚠️ Connection lost — please try again.',
                    isStreaming: false,
                  }
                : m
            )
          );
        }
      } finally {
        if (requestGenerationRef.current === requestGeneration) {
          setIsLoading(false);
        }
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    [chatbotType, conversationId, currentFacilityId, streaming, token]
  );

  const clearChat = useCallback(() => {
    requestGenerationRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setMessages([]);
    setIsLoading(false);
    setError(null);
    if (conversationId) {
      aiAPI.deleteConversation(conversationId).catch(() => {});
    }
    setConversationId(null);
  }, [conversationId]);

  return {
    messages,
    sendMessage,
    clearChat,
    isLoading,
    error,
    conversationId,
  };
}
