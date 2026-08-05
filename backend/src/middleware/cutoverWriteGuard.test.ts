import { describe, expect, it, vi } from 'vitest';
import { createCutoverWriteGuard } from './cutoverWriteGuard';

function responseDouble() {
    const response = {
        status: vi.fn(),
        setHeader: vi.fn(),
        json: vi.fn(),
    };
    response.status.mockReturnValue(response);
    return response;
}

describe('cutoverWriteGuard', () => {
    it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('returns the canonical retryable 503 for %s', (method) => {
        const guard = createCutoverWriteGuard(() => 'blocked');
        const response = responseDouble();
        const next = vi.fn();

        guard({ method } as any, response as any, next);

        expect(next).not.toHaveBeenCalled();
        expect(response.status).toHaveBeenCalledWith(503);
        expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '60');
        expect(response.json).toHaveBeenCalledWith({
            error: {
                code: 'CUTOVER_WRITES_BLOCKED',
                message: 'Writes are temporarily blocked during production cutover.',
            },
        });
    });

    it.each(['GET', 'HEAD', 'OPTIONS'])('allows %s health and read probes', (method) => {
        const guard = createCutoverWriteGuard(() => 'blocked');
        const next = vi.fn();
        guard({ method } as any, responseDouble() as any, next);
        expect(next).toHaveBeenCalledOnce();
    });

    it('allows writes only in enabled mode', () => {
        const next = vi.fn();
        createCutoverWriteGuard(() => 'enabled')({ method: 'POST' } as any, responseDouble() as any, next);
        expect(next).toHaveBeenCalledOnce();
    });
});
