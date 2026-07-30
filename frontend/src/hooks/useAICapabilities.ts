import { useQuery } from '@tanstack/react-query';
import { aiAPI } from '../services/api';

const AI_CAPABILITY_STALE_TIME_MS = 30_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasGroundedChatCapability(value: unknown): boolean {
  if (!isRecord(value) || value.success !== true || !isRecord(value.data)) {
    return false;
  }
  const capabilities = value.data.capabilities;
  return isRecord(capabilities) && capabilities.groundedChat === true;
}

export function useAICapabilities() {
  const query = useQuery({
    queryKey: ['ai', 'capabilities'],
    queryFn: aiAPI.getStatus,
    retry: false,
    staleTime: AI_CAPABILITY_STALE_TIME_MS,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });

  return {
    groundedChatEnabled:
      query.isSuccess
      && !query.isStale
      && hasGroundedChatCapability(query.data),
    isPending: query.isPending,
    isError: query.isError,
  };
}
