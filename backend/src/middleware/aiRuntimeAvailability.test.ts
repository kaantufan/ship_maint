import { afterEach, describe, expect, it, vi } from 'vitest';
import { requireAIRuntimeEnabled } from './aiRuntimeAvailability';

const original = process.env.AI_ENABLED;

afterEach(() => {
    if (original === undefined) delete process.env.AI_ENABLED;
    else process.env.AI_ENABLED = original;
});

describe('requireAIRuntimeEnabled', () => {
    it('returns a stable fail-closed response without calling downstream AI code', () => {
        process.env.AI_ENABLED = 'false';
        const next = vi.fn();
        const json = vi.fn();
        const status = vi.fn(() => ({ json }));

        requireAIRuntimeEnabled({} as never, { status } as never, next);

        expect(next).not.toHaveBeenCalled();
        expect(status).toHaveBeenCalledWith(503);
        expect(json).toHaveBeenCalledWith({
            error: {
                code: 'AI_RUNTIME_DISABLED',
                message: 'AI services are not enabled for this deployment',
            },
        });
    });

    it('continues only when explicitly enabled', () => {
        process.env.AI_ENABLED = 'true';
        const next = vi.fn();

        requireAIRuntimeEnabled({} as never, {} as never, next);

        expect(next).toHaveBeenCalledWith();
    });

    it('forwards malformed configuration to the canonical error boundary', () => {
        process.env.AI_ENABLED = 'yes';
        const next = vi.fn();

        requireAIRuntimeEnabled({} as never, {} as never, next);

        expect(next).toHaveBeenCalledWith(expect.objectContaining({
            message: 'AI_ENABLED must be exactly true or false',
        }));
    });
});
