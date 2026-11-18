import { describe, expect, it } from 'vitest';
import {
    AI_PROMPT_MAX_INPUT_TOKENS,
    budgetProviderPrompt,
    estimateProviderTextTokenUpperBound,
} from './promptBudget';

describe('provider prompt budget', () => {
    it('keeps the system prompt and current user message while dropping oldest history', () => {
        const result = budgetProviderPrompt({
            systemPrompt: 'system',
            currentUserMessage: 'current-user',
            history: Array.from({ length: 20 }, (_, index) => ({
                role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
                content: `${index}:${'x'.repeat(2_400)}`,
            })),
        });

        expect(result.estimatedInputTokens).toBeLessThanOrEqual(
            AI_PROMPT_MAX_INPUT_TOKENS,
        );
        expect(result.history.length).toBeLessThan(20);
        expect(result.history.at(-1)?.content).toContain('19:');
        expect(result.history.some(message => message.content.includes('0:'))).toBe(false);
        expect(result.history[0]?.role).toBe('user');
    });

    it('fails closed when mandatory system and current-user content exceed the cap', () => {
        expect(() => budgetProviderPrompt({
            systemPrompt: 's'.repeat(16_000),
            currentUserMessage: 'user',
            history: [],
        })).toThrow(`AI prompt mandatory content exceeds ${AI_PROMPT_MAX_INPUT_TOKENS} tokens`);
    });

    it.each([
        ['CJK', '海'.repeat(6_000)],
        ['emoji', '🚢'.repeat(5_000)],
        ['combining marks', 'e\u0301'.repeat(6_000)],
        ['mixed adversarial text', '海🚢e\u0301A'.repeat(1_500)],
    ])('fails closed for mandatory %s payloads that exceed the hard cap', (_label, value) => {
        expect(estimateProviderTextTokenUpperBound(value)).toBeGreaterThanOrEqual(
            Buffer.byteLength(value, 'utf8'),
        );
        expect(() => budgetProviderPrompt({
            systemPrompt: 'system',
            currentUserMessage: value,
            history: [],
        })).toThrow(`AI prompt mandatory content exceeds ${AI_PROMPT_MAX_INPUT_TOKENS} tokens`);
    });

    it('drops Unicode-heavy history before it can cross the hard input cap', () => {
        const result = budgetProviderPrompt({
            systemPrompt: 'system',
            currentUserMessage: '現在の質問',
            history: [
                { role: 'user', content: '海'.repeat(8_000) },
                { role: 'assistant', content: '🚢'.repeat(4_000) },
                { role: 'user', content: '正常な履歴' },
            ],
        });

        expect(result.history).toEqual([
            { role: 'user', content: '正常な履歴' },
        ]);
        expect(result.estimatedInputTokens).toBeLessThanOrEqual(
            AI_PROMPT_MAX_INPUT_TOKENS,
        );
    });

    it('rejects non-finite or mutable budget overrides', () => {
        expect(() => budgetProviderPrompt({
            systemPrompt: 'system',
            currentUserMessage: 'user',
            history: [],
            maxInputTokens: Number.NaN,
        })).toThrow('AI prompt token budget must be a positive safe integer');
        expect(() => budgetProviderPrompt({
            systemPrompt: 'system',
            currentUserMessage: 'user',
            history: [],
            maxInputTokens: AI_PROMPT_MAX_INPUT_TOKENS + 1,
        })).toThrow(`AI prompt token budget cannot exceed ${AI_PROMPT_MAX_INPUT_TOKENS} tokens`);
    });
});
