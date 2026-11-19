// B-10: AI Chat hook with streaming support.
// Uses fetch + ReadableStream to render LLM output chunk-by-chunk via SSE.
// Fallback: non-streaming POST /ai/chat if streaming unavailable.
import { useState, useCallback, useEffect, useRef } from 'react';
import { useAuthStore } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { aiAPI } from '../services/api';
import { API_BASE_URL, getCookie } from '../services/client';
import { assertOnlineForMutation } from '../db/offlinePolicy';
import i18next from 'i18next';
import { aiFailureKey, apiErrorCode } from '../lib/apiError';

type ChatbotType = 'HELP' | 'MANUAL' | 'MAINTENANCE';

export interface ChatSourceCitation {
  content: string;
  similarity: number;
  sourceDocument?: string;
  pageNumber?: number;
  pageStart?: number;
  pageEnd?: number;
}

export interface AIChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
  sources?: ChatSourceCitation[];
  confidence?: number;
  isStreaming?: boolean;
}

interface UseAIChatOptions {
  streaming?: boolean; // default true
}

const MAX_CITATION_COUNT = 20;
const MAX_CITATION_CONTENT_LENGTH = 6000;
const MAX_CITATION_SOURCE_LENGTH = 120;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : undefined;
}

function parseCitation(value: unknown): ChatSourceCitation | null {
  if (!isRecord(value) || typeof value.content !== 'string') return null;
  const similarity = finiteNumber(value.similarity);
  if (similarity === undefined) return null;

  const pageStart = positiveInteger(value.pageStart);
  const pageEnd = positiveInteger(value.pageEnd);
  const legacyPage = positiveInteger(value.pageNumber);
  const pages = pageStart !== undefined && pageEnd !== undefined && pageStart <= pageEnd
    ? {
        pageStart,
        pageEnd,
        ...(pageStart === pageEnd ? { pageNumber: pageStart } : {}),
      }
    : legacyPage !== undefined
      ? {
          pageNumber: legacyPage,
          pageStart: legacyPage,
          pageEnd: legacyPage,
        }
      : {};

  return {
    content: value.content.slice(0, MAX_CITATION_CONTENT_LENGTH),
    similarity,
    ...(typeof value.sourceDocument === 'string' && value.sourceDocument.trim()
      ? {
          sourceDocument: value.sourceDocument
            .trim()
            .slice(0, MAX_CITATION_SOURCE_LENGTH),
        }
      : {}),
    ...pages,
  };
}

function parseCitations(value: unknown): ChatSourceCitation[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const citations = value
    .slice(0, MAX_CITATION_COUNT)
    .map(parseCitation)
    .filter((citation): citation is ChatSourceCitation => citation !== null);
  return citations.length > 0 ? citations : [];
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error('AI chat request failed');
}

/** Error carrying the API `error.code` so the UI can tell quota limits from a dropped connection. */
class ChatHttpError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super(`Stream failed: HTTP ${status}`);
  }
}

async function readErrorCode(res: Response): Promise<string | undefined> {
  try {
    const body: unknown = await res.json();
    const error = isRecord(body) ? body.error : undefined;
    return isRecord(error) && typeof error.code === 'string' ? error.code : undefined;
  } catch {
    return undefined;
  }
}

type ChatState = { messages: AIChatMessage[]; conversationId: string | null };
const EMPTY_CHAT: ChatState = { messages: [], conversationId: null };

export function useAIChat(chatbotType: ChatbotType, options: UseAIChatOptions = {}) {
  const streaming = options.streaming !== false;
  // One history per assistant: Help, Manual and Maintenance never share messages or a conversation.
  const [chats, setChats] = useState<Partial<Record<ChatbotType, ChatState>>>({});
  const { messages, conversationId } = chats[chatbotType] ?? EMPTY_CHAT;
  const patchChat = useCallback(
    (type: ChatbotType, fn: (chat: ChatState) => ChatState) =>
      setChats((prev) => ({ ...prev, [type]: fn(prev[type] ?? EMPTY_CHAT) })),
    []
  );
  const setMessages = useCallback(
    (type: ChatbotType, fn: (messages: AIChatMessage[]) => AIChatMessage[]) =>
      patchChat(type, (chat) => ({ ...chat, messages: fn(chat.messages) })),
    [patchChat]
  );
  const setConversationId = useCallback(
    (type: ChatbotType, id: string | null) => patchChat(type, (chat) => ({ ...chat, conversationId: id })),
    [patchChat]
  );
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
    setChats({});
    setIsLoading(false);
    setError(null);

    return () => {
      requestGenerationRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [sessionEpoch]);

  const previousTypeRef = useRef(chatbotType);
  useEffect(() => {
    if (previousTypeRef.current === chatbotType) return;
    // Switching assistants abandons an in-flight answer: keep what streamed so far, drop an empty placeholder.
    const left = previousTypeRef.current;
    previousTypeRef.current = chatbotType;
    requestGenerationRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setMessages(left, (prev) =>
      prev
        .filter((m) => !(m.isStreaming && !m.content))
        .map((m) => (m.isStreaming ? { ...m, isStreaming: false } : m))
    );
    setIsLoading(false);
  }, [chatbotType, setMessages]);

  const sendMessage = useCallback(
    async (text: string) => {
      const requestGeneration = requestGenerationRef.current + 1;
      requestGenerationRef.current = requestGeneration;
      abortRef.current?.abort();
      abortRef.current = null;
      setError(null);
      const userMsg: AIChatMessage = {
        id: crypto.randomUUID(),
        role: 'user',
        content: text,
        timestamp: new Date(),
      };
      const assistantId = crypto.randomUUID();
      const placeholder: AIChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        timestamp: new Date(),
        isStreaming: true,
      };
      setMessages(chatbotType, (prev) => [...prev, userMsg, placeholder]);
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
          const response = isRecord(res) && isRecord(res.data) ? res.data : {};
          if (requestGenerationRef.current !== requestGeneration) return;
          setMessages(chatbotType, (prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    content: typeof response.answer === 'string' ? response.answer : '',
                    sources: parseCitations(response.sources),
                    confidence: finiteNumber(response.confidence),
                    isStreaming: false,
                  }
                : m
            )
          );
          if (typeof response.conversationId === 'string') {
            setConversationId(chatbotType, response.conversationId);
          }
        } catch (caught: unknown) {
          if (requestGenerationRef.current !== requestGeneration) return;
          setError(toError(caught));
          setMessages(chatbotType, (prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, content: `⚠️ ${i18next.t(aiFailureKey(apiErrorCode(caught), 'chat.error'))}`, isStreaming: false }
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
          throw new ChatHttpError(res.status, await readErrorCode(res));
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let accumulated = '';
        let finalSources: ChatSourceCitation[] | undefined;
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
              const parsed = JSON.parse(dataLine.slice(6)) as unknown;
              if (!isRecord(parsed)) continue;
              if (requestGenerationRef.current !== requestGeneration) return;
              if (typeof parsed.content === 'string' && parsed.content) {
                accumulated += parsed.content;
                setMessages(chatbotType, (prev) =>
                  prev.map((m) =>
                    m.id === assistantId ? { ...m, content: accumulated } : m
                  )
                );
              }
              if (Array.isArray(parsed.sources)) finalSources = parseCitations(parsed.sources);
              const confidence = finiteNumber(parsed.confidence);
              if (confidence !== undefined) finalConfidence = confidence;
              if (typeof parsed.conversationId === 'string') {
                setConversationId(chatbotType, parsed.conversationId);
              }
            } catch {
              // Ignore malformed lines (heartbeats etc.)
            }
          }
        }

        if (requestGenerationRef.current !== requestGeneration) return;
        // Finalize — stop streaming indicator, attach metadata
        setMessages(chatbotType, (prev) =>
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
      } catch (caught: unknown) {
        const err = toError(caught);
        if (
          err.name !== 'AbortError'
          && requestGenerationRef.current === requestGeneration
        ) {
          setError(err);
          setMessages(chatbotType, (prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    content: `⚠️ ${i18next.t(aiFailureKey(err instanceof ChatHttpError ? err.code : undefined, 'chat.error'))}`,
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
    [chatbotType, conversationId, currentFacilityId, setConversationId, setMessages, streaming, token]
  );

  const clearChat = useCallback(() => {
    requestGenerationRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    patchChat(chatbotType, () => EMPTY_CHAT);
    setIsLoading(false);
    setError(null);
    if (conversationId) {
      aiAPI.deleteConversation(conversationId).catch(() => {});
    }
  }, [chatbotType, conversationId, patchChat]);

  return {
    messages,
    sendMessage,
    clearChat,
    isLoading,
    error,
    conversationId,
  };
}
