import { describe, expect, it } from 'vitest';
import { resolveRuntimeFeatures } from './runtimeFeatures';

describe('runtimeFeatures', () => {
    it('keeps backwards-compatible development behavior when unset', () => {
        expect(resolveRuntimeFeatures({})).toEqual({ ai: true });
    });

    it.each([
        ['true', true],
        ['false', false],
    ] as const)('parses VITE_AI_ENABLED=%s exactly', (value, expected) => {
        expect(resolveRuntimeFeatures({ VITE_AI_ENABLED: value })).toEqual({ ai: expected });
    });

    it.each(['TRUE', '0', 'yes', ''])('rejects ambiguous VITE_AI_ENABLED=%j', (value) => {
        expect(() => resolveRuntimeFeatures({ VITE_AI_ENABLED: value }))
            .toThrow('VITE_AI_ENABLED must be exactly true or false');
    });
});
