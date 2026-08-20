import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHATBOT_SYSTEM_PROMPTS, loadAIConfig } from './aiConfig';

describe('AI chatbot system prompts', () => {
    it('requires MANUAL answers to be complete, exact, evidence-bound, and citation-safe', () => {
        const prompt = CHATBOT_SYSTEM_PROMPTS.MANUAL;

        expect(prompt).toMatch(/answer every clause/i);
        expect(prompt).toMatch(/exact values and units/i);
        expect(prompt).toMatch(/distinguish similar/i);
        expect(prompt).toMatch(/never infer missing numeric or safety/i);
        expect(prompt).toMatch(/abstain/i);
        expect(prompt).toMatch(/provider-visible source/i);
    });

    it('does not apply MANUAL-only evidence wording to HELP or MAINTENANCE', () => {
        expect(CHATBOT_SYSTEM_PROMPTS.HELP).not.toMatch(/provider-visible source/i);
        expect(CHATBOT_SYSTEM_PROMPTS.MAINTENANCE).not.toMatch(/provider-visible source/i);
    });
});

describe('AI numeric environment contract', () => {
    afterEach(() => vi.unstubAllEnvs());

    function loadOllamaConfig(overrides: Record<string, string | undefined> = {}) {
        vi.stubEnv('AI_PROVIDER', 'ollama');
        vi.stubEnv('AI_ENABLED', 'true');
        for (const [name, value] of Object.entries(overrides)) {
            if (value === undefined) delete process.env[name];
            else vi.stubEnv(name, value);
        }
        return loadAIConfig();
    }

    it.each([
        ['EMBEDDING_DIMENSIONS', '1536oops'],
        ['EMBEDDING_DIMENSIONS', '1536.0'],
        ['EMBEDDING_BATCH_SIZE', '1.5'],
        ['CHUNK_SIZE', 'NaN'],
        ['CHUNK_OVERLAP', '-1'],
        ['AI_MAX_CONCURRENT', '2workers'],
        ['AI_MAX_REQUESTS_PER_MINUTE', 'Infinity'],
        ['AI_TOKEN_BUDGET_PER_DAY', '1000.5'],
    ])('fails closed for malformed %s=%s', (name, value) => {
        expect(() => loadOllamaConfig({ [name]: value })).toThrow(name);
    });

    it.each(['0', '1535', '1537', '3072'])(
        'requires the pgvector embedding dimension contract instead of %s',
        dimensions => {
            expect(() => loadOllamaConfig({
                EMBEDDING_DIMENSIONS: dimensions,
            })).toThrow('EMBEDDING_DIMENSIONS must equal 1536');
        },
    );

    it('rejects chunk overlap that is not smaller than the chunk size', () => {
        expect(() => loadOllamaConfig({
            CHUNK_SIZE: '512',
            CHUNK_OVERLAP: '512',
        })).toThrow('CHUNK_OVERLAP must be smaller than CHUNK_SIZE');
    });
});
