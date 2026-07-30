import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    resolveMx: vi.fn(),
}));

vi.mock('dns', () => ({
    default: { promises: { resolveMx: mocks.resolveMx } },
}));

import { verifyEmailMx } from './emailVerifier';

describe('email MX verification', () => {
    const originalNodeEnv = process.env.NODE_ENV;

    beforeEach(() => {
        mocks.resolveMx.mockReset();
        process.env.NODE_ENV = 'test';
    });

    afterEach(() => {
        if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = originalNodeEnv;
    });

    it('rejects malformed addresses without a DNS request', async () => {
        await expect(verifyEmailMx('invalid')).resolves.toBe(false);
        expect(mocks.resolveMx).not.toHaveBeenCalled();
    });

    it.each(['example.com', 'test.com'])(
        'bypasses %s outside production',
        async (domain) => {
            await expect(verifyEmailMx(`crew@${domain.toUpperCase()}`)).resolves.toBe(true);
            expect(mocks.resolveMx).not.toHaveBeenCalled();
        },
    );

    it('does not bypass test domains in production', async () => {
        process.env.NODE_ENV = 'production';
        mocks.resolveMx.mockResolvedValue([{ exchange: 'mx.example.com', priority: 10 }]);

        await expect(verifyEmailMx('crew@example.com')).resolves.toBe(true);
        expect(mocks.resolveMx).toHaveBeenCalledWith('example.com');
    });

    it.each([
        [[], false],
        [[{ exchange: 'mx.company.test', priority: 10 }], true],
        [null, false],
    ])('maps MX response %j to %s', async (records, expected) => {
        mocks.resolveMx.mockResolvedValue(records);
        await expect(verifyEmailMx('crew@company.test')).resolves.toBe(expected);
    });

    it('fails closed when the DNS resolver rejects', async () => {
        mocks.resolveMx.mockRejectedValue(new Error('DNS timeout'));
        await expect(verifyEmailMx('crew@company.test')).resolves.toBe(false);
    });
});
