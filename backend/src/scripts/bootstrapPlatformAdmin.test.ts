import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    disconnect: vi.fn().mockResolvedValue(undefined),
    bootstrap: vi.fn(),
    parse: vi.fn(),
    readHiddenTty: vi.fn(),
}));

vi.mock('../config/database', () => ({ prisma: { $disconnect: mocks.disconnect } }));
vi.mock('../services/initialAdminBootstrapService', () => ({
    bootstrapInitialPlatformAdmin: mocks.bootstrap,
}));
vi.mock('../services/initialAdminBootstrapCli', () => ({
    parseInitialAdminArgs: mocks.parse,
    readHiddenTty: mocks.readHiddenTty,
}));

import { main, runInitialPlatformAdminBootstrap } from './bootstrapPlatformAdmin';

describe('bootstrap platform-admin executable', () => {
    const originalArgv = process.argv;
    const originalExitCode = process.exitCode;

    afterEach(() => {
        process.argv = originalArgv;
        process.exitCode = originalExitCode;
        vi.restoreAllMocks();
        mocks.disconnect.mockClear();
        mocks.bootstrap.mockReset();
        mocks.parse.mockReset();
        mocks.readHiddenTty.mockReset();
    });

    it('prints safe usage without opening a credential prompt', async () => {
        mocks.parse.mockReturnValue({ help: true });
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

        await main();

        expect(mocks.parse).toHaveBeenCalledWith(process.argv.slice(2));
        expect(mocks.readHiddenTty).not.toHaveBeenCalled();
        expect(mocks.bootstrap).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(expect.stringContaining('Password and confirmation are read from a hidden controlling-TTY prompt'));
    });

    it('reads both secrets only from the TTY and logs no secret on success', async () => {
        process.argv = ['node', 'bootstrapPlatformAdmin.ts', '--email', 'owner@neryth.com', '--name', 'Owner'];
        mocks.parse.mockReturnValue({ email: 'owner@neryth.com', name: 'Owner' });
        mocks.readHiddenTty.mockResolvedValueOnce('Str0ng-bootstrap-password!').mockResolvedValueOnce('Str0ng-bootstrap-password!');
        mocks.bootstrap.mockResolvedValue({ created: true, adminId: 'admin-1', email: 'owner@neryth.com' });
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

        await main();

        expect(mocks.readHiddenTty).toHaveBeenNthCalledWith(1, 'Initial platform-admin password: ');
        expect(mocks.readHiddenTty).toHaveBeenNthCalledWith(2, 'Confirm password: ');
        expect(mocks.bootstrap).toHaveBeenCalledWith({
            email: 'owner@neryth.com',
            name: 'Owner',
            password: 'Str0ng-bootstrap-password!',
        });
        const output = String(log.mock.calls[0][0]);
        expect(output).toContain('admin-1');
        expect(output).not.toContain('Str0ng-bootstrap-password!');
    });

    it('fails before bootstrap when the hidden password confirmation differs', async () => {
        mocks.parse.mockReturnValue({ email: 'owner@neryth.com', name: 'Owner' });
        mocks.readHiddenTty.mockResolvedValueOnce('Str0ng-bootstrap-password!').mockResolvedValueOnce('different-password');

        await expect(main()).rejects.toThrow('PASSWORD_CONFIRMATION_MISMATCH');
        expect(mocks.bootstrap).not.toHaveBeenCalled();
    });

    it.each([
        ['INVALID_ADMIN_EMAIL', 'INVALID_ADMIN_EMAIL'],
        ['untrusted failure containing Str0ng-bootstrap-password!', 'INITIAL_ADMIN_BOOTSTRAP_FAILED'],
    ])('maps executable error output to the safe public code', async (failure, expectedCode) => {
        mocks.parse.mockImplementation(() => { throw new Error(failure); });
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        await runInitialPlatformAdminBootstrap();

        expect(error).toHaveBeenCalledWith(JSON.stringify({ error: { code: expectedCode } }));
        expect(String(error.mock.calls[0][0])).not.toContain('Str0ng-bootstrap-password!');
        expect(mocks.disconnect).toHaveBeenCalledOnce();
        expect(process.exitCode).toBe(1);
    });
});
