import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    agentClose: vi.fn().mockResolvedValue(undefined),
    agentOptions: null as any,
    dispatcher: null as any,
    fetch: vi.fn(),
    validate: vi.fn(),
}));

vi.mock('undici', () => ({
    Agent: class Agent {
        constructor(options: unknown) {
            mocks.agentOptions = options;
            mocks.dispatcher = this;
        }

        close = mocks.agentClose;
    },
    fetch: mocks.fetch,
}));

vi.mock('./urlValidator', () => ({ validatePublicUrlEx: mocks.validate }));

import { postToPublicUrl } from './safeOutboundRequest';

function response(status: number) {
    return {
        body: { cancel: vi.fn().mockResolvedValue(undefined) },
        ok: status >= 200 && status < 300,
        status,
    };
}

describe('postToPublicUrl', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.agentOptions = null;
        mocks.dispatcher = null;
        mocks.validate.mockResolvedValue({ error: null, resolvedIps: ['203.0.113.10'] });
        mocks.fetch.mockResolvedValue(response(204));
    });

    it('pins the validated address while preserving the original URL and refusing redirects', async () => {
        await expect(postToPublicUrl('https://hooks.example/callback', {
            body: '{}',
            headers: { 'Content-Type': 'application/json' },
        })).resolves.toEqual({ ok: true, status: 204 });

        expect(mocks.fetch).toHaveBeenCalledWith(new URL('https://hooks.example/callback'), expect.objectContaining({
            dispatcher: mocks.dispatcher,
            redirect: 'manual',
        }));
        const callback = vi.fn();
        mocks.agentOptions.connect.lookup('hooks.example', { all: false }, callback);
        expect(callback).toHaveBeenCalledWith(null, '203.0.113.10', 4);
        expect(mocks.agentClose).toHaveBeenCalledOnce();
    });

    it('refuses redirects instead of following an unvalidated destination', async () => {
        mocks.fetch.mockResolvedValue(response(302));

        await expect(postToPublicUrl('https://hooks.example/callback', {
            body: '{}',
            headers: {},
        })).rejects.toThrow('redirect refused');
        expect(mocks.agentClose).toHaveBeenCalledOnce();
    });

    it('does not construct a dispatcher when URL validation fails', async () => {
        mocks.validate.mockResolvedValue({ error: 'private address' });

        await expect(postToPublicUrl('https://hooks.example/callback', {
            body: '{}',
            headers: {},
        })).rejects.toThrow('URL validation failed');
        expect(mocks.fetch).not.toHaveBeenCalled();
        expect(mocks.agentOptions).toBeNull();
    });

    it('refuses a caller-controlled Host header', async () => {
        await expect(postToPublicUrl('https://hooks.example/callback', {
            body: '{}',
            headers: { Host: 'internal.example' },
        })).rejects.toThrow('Host header');
        expect(mocks.validate).not.toHaveBeenCalled();
    });
});
