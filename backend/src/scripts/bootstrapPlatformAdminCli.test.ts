import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseInitialAdminArgs, readHiddenTty } from '../services/initialAdminBootstrapCli';
import backendPackage from '../../package.json';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('bootstrap platform-admin CLI arguments', () => {
    it('accepts only non-secret identity arguments', () => {
        expect(parseInitialAdminArgs(['--email', 'owner@neryth.com', '--name', 'Owner'])).toEqual({
            email: 'owner@neryth.com',
            name: 'Owner',
        });
        expect(parseInitialAdminArgs(['--email', 'password-owner@neryth.com', '--name', 'Password Custodian'])).toEqual({
            email: 'password-owner@neryth.com',
            name: 'Password Custodian',
        });
    });

    it.each(['--password', '--password-stdin', '--password-env'])('forbids password exposure through %s', (flag) => {
        expect(() => parseInitialAdminArgs([
            '--email', 'owner@neryth.com', '--name', 'Owner', flag, 'secret',
        ])).toThrow('forbidden');
    });

    it('rejects duplicate and unknown arguments', () => {
        expect(() => parseInitialAdminArgs(['--email', 'a@b.co', '--email', 'c@d.co', '--name', 'Owner'])).toThrow('Duplicate');
        expect(() => parseInitialAdminArgs(['--email', 'a@b.co', '--name', 'Owner', '--role', 'SUPER_ADMIN'])).toThrow('Unknown');
        expect(() => parseInitialAdminArgs(['--help', '--password', 'secret'])).toThrow('forbidden');
    });

    it.each([
        [[], '--email and --name are required'],
        [['--email'], '--email requires a value'],
        [['--email', 'owner@neryth.com'], '--email and --name are required'],
        [['--name', 'Owner'], '--email and --name are required'],
        [['--name', '--email', 'owner@neryth.com'], '--name requires a value'],
    ])('rejects incomplete identity arguments %#', (args, message) => {
        expect(() => parseInitialAdminArgs(args)).toThrow(message);
    });

    it('recognizes help only when it is the sole argument', () => {
        expect(parseInitialAdminArgs(['--help'])).toEqual({ help: true });
        expect(() => parseInitialAdminArgs(['--help', '--name', 'Owner'])).toThrow('Unknown');
    });

    it('reads a password from a hidden TTY without echoing it', async () => {
        let onData: ((chunk: Buffer | string) => void) | undefined;
        const input = {
            isTTY: true,
            setRawMode: vi.fn(),
            pause: vi.fn(),
            resume: vi.fn(),
            on: vi.fn((_event: string, handler: (chunk: Buffer | string) => void) => {
                onData = handler;
            }),
            removeListener: vi.fn(),
        };
        vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as never);
        const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

        const password = readHiddenTty('Password: ');
        expect(input.setRawMode).toHaveBeenCalledWith(true);
        expect(input.resume).toHaveBeenCalledOnce();
        expect(output).toHaveBeenCalledWith('Password: ');

        onData?.(Buffer.from('hunter2\u007f3\r'));
        await expect(password).resolves.toBe('hunter3');
        expect(input.setRawMode).toHaveBeenLastCalledWith(false);
        expect(input.pause).toHaveBeenCalledOnce();
        expect(input.removeListener).toHaveBeenCalledWith('data', expect.any(Function));
        expect(output).toHaveBeenLastCalledWith('\n');
    });

    it('refuses non-TTY credential input and supports cancellation', async () => {
        vi.spyOn(process, 'stdin', 'get').mockReturnValue({ isTTY: false } as never);
        expect(() => readHiddenTty('Password: ')).toThrow('controlling TTY');

        let onData: ((chunk: Buffer | string) => void) | undefined;
        const input = {
            isTTY: true,
            setRawMode: vi.fn(),
            pause: vi.fn(),
            resume: vi.fn(),
            on: vi.fn((_event: string, handler: (chunk: Buffer | string) => void) => {
                onData = handler;
            }),
            removeListener: vi.fn(),
        };
        vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as never);
        vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

        const password = readHiddenTty('Password: ');
        onData?.('\u0003');
        await expect(password).rejects.toThrow('Credential prompt cancelled');
        expect(input.setRawMode).toHaveBeenLastCalledWith(false);
    });

    it('runs the compiled entrypoint that exists in the production image', () => {
        expect(backendPackage.scripts['bootstrap:platform-admin']).toBe(
            'node dist/scripts/bootstrapPlatformAdmin.js',
        );
    });
});
