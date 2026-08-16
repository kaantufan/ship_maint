import { afterEach, describe, expect, it } from 'vitest';
import {
    getAIConfig,
    isAIConfigured,
    isAIRuntimeEnabled,
    resetAIConfig,
    validateAIQueueConfigEnvironment,
} from './aiConfig';

const originalEnvironment = { ...process.env };

afterEach(() => {
    process.env = { ...originalEnvironment };
    resetAIConfig();
});

describe('AI runtime availability', () => {
    it('defaults to enabled for backwards-compatible non-production callers', () => {
        expect(isAIRuntimeEnabled({} as NodeJS.ProcessEnv)).toBe(true);
    });

    it('fails closed in production when the paid-provider decision is omitted', () => {
        expect(isAIRuntimeEnabled({ NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toBe(false);
    });

    it.each([
        ['true', true],
        ['false', false],
    ] as const)('parses AI_ENABLED=%s exactly', (value, expected) => {
        expect(isAIRuntimeEnabled({ AI_ENABLED: value } as NodeJS.ProcessEnv)).toBe(expected);
    });

    it.each(['TRUE', 'False', '1', 'yes', ''])('rejects ambiguous AI_ENABLED=%j', (value) => {
        expect(() => isAIRuntimeEnabled({ AI_ENABLED: value } as NodeJS.ProcessEnv))
            .toThrow('AI_ENABLED must be exactly true or false');
    });

    it('rejects provider access before reading an available OpenAI credential when disabled', () => {
        process.env.AI_ENABLED = 'false';
        process.env.AI_PROVIDER = 'openai';
        process.env.OPENAI_API_KEY = 'must-never-be-used';

        expect(() => getAIConfig()).toThrow('AI_RUNTIME_DISABLED');
        expect(isAIConfigured()).toBe(false);
    });

    it('keeps provider credential validation when explicitly enabled', () => {
        process.env.AI_ENABLED = 'true';
        process.env.AI_PROVIDER = 'openai';
        delete process.env.OPENAI_API_KEY;

        expect(() => getAIConfig()).toThrow(
            'OPENAI_API_KEY is required when AI_PROVIDER=openai',
        );
    });

    it('validates the kill switch during bootstrap queue validation', () => {
        expect(() => validateAIQueueConfigEnvironment({ AI_ENABLED: 'invalid' } as NodeJS.ProcessEnv))
            .toThrow('AI_ENABLED must be exactly true or false');
    });
});
