import logger from '../../config/logger';
import {
  prepareProviderData,
  resolveProviderDataBoundaryPolicy,
} from './providerDataBoundary';

const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL || 'http://localhost:11434';
const EMBEDDING_MODEL = process.env.OLLAMA_EMBEDDING_MODEL || 'qwen3-embedding:8b';
const CHAT_MODEL = process.env.OLLAMA_CHAT_MODEL || 'llama3.3:8b';

// --- Rate limiting (simple semaphore) ---

let activeRequests = 0;
const MAX_CONCURRENT = 5;
const queue: Array<() => void> = [];

async function withRateLimit<T>(fn: () => Promise<T>): Promise<T> {
  if (activeRequests >= MAX_CONCURRENT) {
    await new Promise<void>(resolve => queue.push(resolve));
  }
  activeRequests++;
  try {
    return await fn();
  } finally {
    activeRequests--;
    if (queue.length > 0) queue.shift()!();
  }
}

// --- Embedding generation ---

const MOCK_EMBEDDING_SIZE = 1024;

export async function generateEmbedding(text: string): Promise<number[]> {
  return withRateLimit(async () => {
    try {
      const boundaryPolicy = resolveProviderDataBoundaryPolicy('ollama', 'embedding', {
        ollamaBaseUrl: OLLAMA_BASE_URL,
      });
      const providerText = prepareProviderData(text, boundaryPolicy);
      const response = await fetch(`${OLLAMA_BASE_URL}/api/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: EMBEDDING_MODEL, input: providerText }),
      });

      if (!response.ok) {
        throw new Error(`Ollama embed returned ${response.status}: ${response.statusText}`);
      }

      const data = await response.json() as { embeddings: number[][] };
      return data.embeddings[0];
    } catch {
      logger.warn('Ollama embedding request failed; returning a zero vector');
      return new Array(MOCK_EMBEDDING_SIZE).fill(0);
    }
  });
}

// --- Chat completion ---

export async function chatCompletion(
  messages: Array<{ role: string; content: string }>,
  systemPrompt?: string
): Promise<{ content: string; totalTokens: number }> {
  return withRateLimit(async () => {
    try {
      const boundaryPolicy = resolveProviderDataBoundaryPolicy('ollama', 'chat', {
        ollamaBaseUrl: OLLAMA_BASE_URL,
      });
      const allMessages: Array<{ role: string; content: string }> = [];

      if (systemPrompt) {
        allMessages.push({
          role: 'system',
          content: prepareProviderData(systemPrompt, boundaryPolicy),
        });
      }

      allMessages.push(...messages.map(message => ({
        ...message,
        content: prepareProviderData(message.content, boundaryPolicy),
      })));

      const response = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: CHAT_MODEL,
          messages: allMessages,
          stream: false,
        }),
      });

      if (!response.ok) {
        throw new Error(`Ollama chat returned ${response.status}: ${response.statusText}`);
      }

      const data = await response.json() as {
        message: { content: string };
        eval_count?: number;
        prompt_eval_count?: number;
      };

      const evalCount = data.eval_count ?? 0;
      const promptEvalCount = data.prompt_eval_count ?? 0;

      return {
        content: data.message.content,
        totalTokens: evalCount + promptEvalCount,
      };
    } catch {
      logger.warn('Ollama chat completion request failed');
      return {
        content: 'AI service temporarily unavailable. Please try again.',
        totalTokens: 0,
      };
    }
  });
}

// --- Health check ---

export async function isOllamaAvailable(): Promise<boolean> {
  try {
    const response = await fetch(`${OLLAMA_BASE_URL}/api/tags`, {
      method: 'GET',
    });
    return response.ok;
  } catch {
    return false;
  }
}
