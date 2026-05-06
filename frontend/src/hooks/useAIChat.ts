// B-10: AI Chat hook with streaming support.
// Uses fetch + ReadableStream to render LLM output chunk-by-chunk via SSE.
// Fallback: non-streaming POST /ai/chat if streaming unavailable.
import { useState, useCallback, useRef } from 'react';
import { useAuthStore } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { aiAPI } from '../services/api';
import { API_BASE_URL, getCookie } from '../services/client';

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

  const token = useAuthStore((s) => s.token);
  const currentFacilityId = useFacilityStore((s) => s.currentFacilityId);

  const sendMessage = useCallback(
    async (text: string) => {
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
          setError(err);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, content: '⚠️ Error — please try again.', isStreaming: false }
                : m
            )
          );
        } finally {
          setIsLoading(false);
        }
        return;
      }

      // Streaming path — fetch + ReadableStream SSE
      abortRef.current?.abort();
      abortRef.current = new AbortController();

      try {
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
          signal: abortRef.current.signal,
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
        if (err.name !== 'AbortError') {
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
        setIsLoading(false);
        abortRef.current = null;
      }
    },
    [chatbotType, conversationId, currentFacilityId, streaming, token]
  );

  const clearChat = useCallback(() => {
    abortRef.current?.abort();
    setMessages([]);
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
