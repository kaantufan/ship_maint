import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockLogger } = vi.hoisted(() => ({
  mockLogger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('../../config/logger', () => ({
  default: mockLogger,
}));

const originalOllamaBaseUrl = process.env.OLLAMA_BASE_URL;
const originalAIProvider = process.env.AI_PROVIDER;

describe('legacy Ollama service provider boundary', () => {
  beforeEach(() => {
    vi.resetModules();
    mockLogger.warn.mockClear();
    process.env.AI_PROVIDER = 'ollama';
  });

  afterEach(() => {
    if (originalOllamaBaseUrl === undefined) {
      delete process.env.OLLAMA_BASE_URL;
    } else {
      process.env.OLLAMA_BASE_URL = originalOllamaBaseUrl;
    }
    if (originalAIProvider === undefined) {
      delete process.env.AI_PROVIDER;
    } else {
      process.env.AI_PROVIDER = originalAIProvider;
    }
    vi.unstubAllGlobals();
  });

  it('masks provider-bound embedding text for remote Ollama', async () => {
    process.env.OLLAMA_BASE_URL = 'http://10.20.30.40:11434';
    const sentinel = 'remote-owner@example.com';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ embeddings: [Array(1536).fill(0.1)] }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const { generateEmbedding } = await import('./ollamaService');

    await generateEmbedding(`Inspect pump P-101 for ${sentinel}`);

    const request = fetchMock.mock.calls[0][1] as RequestInit;
    const providerInput = JSON.parse(String(request.body)).input as string;
    expect(providerInput).toContain('pump P-101');
    expect(providerInput).not.toContain(sentinel);
  });

  it.each([1535, 1537])(
    'fails closed when Ollama returns a %i-dimensional embedding',
    async dimensions => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ embeddings: [Array(dimensions).fill(0.1)] }),
      }));
      const { generateEmbedding } = await import('./ollamaService');

      await expect(generateEmbedding('Inspect pump P-101'))
        .rejects.toThrow(/1536-dimensional/);
    },
  );

  it('fails closed when Ollama returns a non-finite embedding value', async () => {
    const vector = Array(1536).fill(0.1);
    vector[9] = Number.POSITIVE_INFINITY;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ embeddings: [vector] }),
    }));
    const { generateEmbedding } = await import('./ollamaService');

    await expect(generateEmbedding('Inspect pump P-101'))
      .rejects.toThrow(/finite numeric values/);
  });

  it('preserves input only for loopback Ollama chat', async () => {
    process.env.OLLAMA_BASE_URL = 'http://[::1]:11434';
    const input = 'Inspect pump P-101 for engineer@example.com';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ message: { content: 'ok' } }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const { chatCompletion } = await import('./ollamaService');

    await chatCompletion([{ role: 'user', content: input }]);

    const request = fetchMock.mock.calls[0][1] as RequestInit;
    const providerMessages = JSON.parse(String(request.body)).messages as Array<{ content: string }>;
    expect(providerMessages[0].content).toBe(input);
  });

  it('does not reflect provider errors or submitted content into logs', async () => {
    process.env.OLLAMA_BASE_URL = 'http://172.16.0.10:11434';
    const sentinel = 'provider rejected secret-owner@example.com';
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error(sentinel)));
    const { chatCompletion } = await import('./ollamaService');

    await chatCompletion([{ role: 'user', content: sentinel }]);

    expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain(sentinel);
    expect(mockLogger.warn).toHaveBeenCalledWith('Ollama chat completion request failed');
  });
});
