import { useState, useCallback } from 'react';
import { useMutation } from '@tanstack/react-query';
import { aiAPI } from '../services/api';
import { useFacilityStore } from '../store/facilityStore';

type ChatbotType = 'HELP' | 'MANUAL' | 'MAINTENANCE';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
  sources?: Array<{ content: string; similarity: number }>;
  confidence?: number;
}

export function useAIChat(chatbotType: ChatbotType) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const currentFacilityId = useFacilityStore((s) => s.currentFacilityId);

  const mutation = useMutation({
    mutationFn: (message: string) =>
      aiAPI.chat({
        message,
        chatbotType,
        facilityId: currentFacilityId || undefined,
        conversationId: conversationId || undefined,
      }),
    onSuccess: (data) => {
      const result = data.data;
      setMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: result.answer,
          timestamp: new Date(),
          sources: result.sources,
          confidence: result.confidence,
        },
      ]);
      if (result.conversationId) setConversationId(result.conversationId);
    },
  });

  const sendMessage = useCallback(
    (text: string) => {
      setMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: 'user',
          content: text,
          timestamp: new Date(),
        },
      ]);
      mutation.mutate(text);
    },
    [mutation]
  );

  const clearChat = useCallback(() => {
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
    isLoading: mutation.isPending,
    error: mutation.error,
    conversationId,
  };
}
