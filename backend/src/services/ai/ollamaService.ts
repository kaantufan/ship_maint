import logger from '../../config/logger';
import { AI_PROVIDER_RUNTIME_LIMITS, withRateLimit } from './aiProviderService';
import {
  prepareProviderData,
  resolveProviderDataBoundaryPolicy,
} from './providerDataBoundary';

const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL || 'http://localhost:11434';
const EMBEDDING_MODEL = process.env.OLLAMA_EMBEDDING_MODEL || 'qwen3-embedding:8b';
const CHAT_MODEL = process.env.OLLAMA_CHAT_MODEL || 'llama3.3:8b';

// --- Embedding generation ---

const EMBEDDING_DIMENSIONS = 1536;

class OllamaEmbeddingContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OllamaEmbeddingContractError';
  }
}

function assertOllamaEmbedding(value: unknown): asserts value is number[] {
  if (!Array.isArray(value) || value.length !== EMBEDDING_DIMENSIONS) {
    throw new OllamaEmbeddingContractError(
      `Ollama embedding must be exactly ${EMBEDDING_DIMENSIONS}-dimensional`,
    );
  }
  if (!value.every(component => typeof component === 'number' && Number.isFinite(component))) {
    throw new OllamaEmbeddingContractError(
      'Ollama embedding must contain only finite numeric values',
    );
  }
}

function estimateProviderTokens(value: string): number {
  return Math.max(1, Buffer.byteLength(value, 'utf8'));
}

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
      const embedding = data.embeddings?.[0];
      assertOllamaEmbedding(embedding);
      return embedding;
    } catch (error) {
      logger.warn('Ollama embedding request failed');
      if (error instanceof OllamaEmbeddingContractError) throw error;
      throw new Error('Ollama embedding request failed');
    }
  }, estimateProviderTokens(text));
}

// --- Chat completion ---

export async function chatCompletion(
  messages: Array<{ role: string; content: string }>,
  systemPrompt?: string
): Promise<{ content: string; totalTokens: number }> {
  const estimatedTokens = estimateProviderTokens([
    systemPrompt ?? '',
    ...messages.map(message => message.content),
  ].join('\n')) + AI_PROVIDER_RUNTIME_LIMITS.maxOutputTokens;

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
  }, estimatedTokens);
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
