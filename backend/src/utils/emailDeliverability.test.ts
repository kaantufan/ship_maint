import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    findUnique: vi.fn(),
    upsert: vi.fn(),
}));

vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('../config/database', () => ({
    prisma: { emailSuppression: { findUnique: mocks.findUnique, upsert: mocks.upsert } },
}));

import {
    createEmailDeliverabilityChecker,
    emailAddressHash,
    isDisposableDomain,
    recordEmailHardBounce,
    type EmailDeliverabilityDeps,
} from './emailDeliverability';

const dnsError = (code: string) => Object.assign(new Error(code), { code });
const GOOGLE_MX = [{ exchange: 'gmail-smtp-in.l.google.com.', priority: 5 }];
const PROBE_ENV = { EMAIL_MAILBOX_PROBE_ENABLED: 'true', APP_URL: 'https://app.neryth.test' };

interface FakeSmtp {
    port: number;
    commands: string[];
    connections: () => number;
    close(): Promise<void>;
}

/** Tiny in-process SMTP server on an ephemeral loopback port; `rcpt` is the reply to RCPT TO. */
async function startFakeSmtp(options: { banner?: string; rcpt?: string; silentAfterBanner?: boolean } = {}): Promise<FakeSmtp> {
    const commands: string[] = [];
    let connections = 0;
    const sockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
        connections += 1;
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        socket.on('error', () => undefined);
        socket.write(`${options.banner ?? '220 mx.fake.test ESMTP'}\r\n`);
        if (options.silentAfterBanner) return;
        let buffer = '';
        socket.on('data', (chunk) => {
            buffer += chunk.toString('utf8');
            let newline = buffer.indexOf('\r\n');
            while (newline >= 0) {
                const command = buffer.slice(0, newline);
                buffer = buffer.slice(newline + 2);
                commands.push(command);
                if (command.startsWith('EHLO')) socket.write('250-mx.fake.test\r\n250-SIZE 1000\r\n250 8BITMIME\r\n');
                else if (command.startsWith('MAIL FROM')) socket.write('250 2.1.0 OK\r\n');
                else if (command.startsWith('RCPT TO')) socket.write(`${options.rcpt ?? '250 2.1.5 OK'}\r\n`);
                else if (command === 'QUIT') socket.end('221 bye\r\n');
                newline = buffer.indexOf('\r\n');
            }
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return {
        port: (server.address() as net.AddressInfo).port,
        commands,
        connections: () => connections,
        close: () => new Promise<void>((resolve) => {
            sockets.forEach((socket) => socket.destroy());
            server.close(() => resolve());
        }),
    };
}

function checker(overrides: Partial<EmailDeliverabilityDeps> = {}) {
    const resolveMx = vi.fn().mockResolvedValue([{ exchange: 'mx.example.test', priority: 10 }]);
    const connect = vi.fn(() => { throw new Error('no socket expected'); });
    const check = createEmailDeliverabilityChecker({
        resolveMx,
        resolve4: vi.fn().mockRejectedValue(dnsError('ENODATA')),
        resolve6: vi.fn().mockRejectedValue(dnsError('ENODATA')),
        connect: connect as unknown as EmailDeliverabilityDeps['connect'],
        isSuppressed: vi.fn().mockResolvedValue(false),
        env: () => ({}),
        ...overrides,
    });
    return { check, resolveMx, connect };
}

describe('checkEmailDeliverability: syntax and disposable domains', () => {
    it.each(['', 'not-an-email', 'a@b', 'a b@example.test', 'a@@example.test'])('rejects %j as INVALID_SYNTAX', async (address) => {
        const { check, resolveMx } = checker();
        expect(await check(address)).toEqual({ ok: false, reason: 'INVALID_SYNTAX' });
        expect(resolveMx).not.toHaveBeenCalled();
    });

    it('rejects a disposable domain and its subdomains without any DNS lookup', async () => {
        const { check, resolveMx } = checker();
        expect(await check('x@0-mail.com')).toEqual({ ok: false, reason: 'DISPOSABLE_DOMAIN' });
        expect(await check('x@inbox.0-mail.com')).toEqual({ ok: false, reason: 'DISPOSABLE_DOMAIN' });
        expect(isDisposableDomain('example.test')).toBe(false);
        expect(resolveMx).not.toHaveBeenCalled();
    });

    it('never logs the full address', async () => {
        const { check } = checker();
        await check('secret.person@0-mail.com');
        const logged = JSON.stringify(mocks.logger.info.mock.calls);
        expect(logged).toContain('DISPOSABLE_DOMAIN');
        expect(logged).not.toContain('secret.person');
    });
});

describe('checkEmailDeliverability: domain mail routing', () => {
    it('accepts a domain with MX records', async () => {
        expect(await checker().check('a@example.test')).toEqual({ ok: true });
    });

    it('rejects NXDOMAIN as DOMAIN_NOT_FOUND', async () => {
        const { check } = checker({ resolveMx: vi.fn().mockRejectedValue(dnsError('ENOTFOUND')) });
        expect(await check('a@nope.test')).toEqual({ ok: false, reason: 'DOMAIN_NOT_FOUND' });
    });

    it('rejects a null MX (single "." record or empty exchange) as DOMAIN_NO_MAIL', async () => {
        for (const exchange of ['.', '']) {
            const { check } = checker({ resolveMx: vi.fn().mockResolvedValue([{ exchange, priority: 0 }]) });
            expect(await check('a@nomail.test')).toEqual({ ok: false, reason: 'DOMAIN_NO_MAIL' });
        }
    });

    it('does not treat a "." record next to real MX records as a null MX', async () => {
        const { check } = checker({
            resolveMx: vi.fn().mockResolvedValue([{ exchange: '.', priority: 0 }, { exchange: 'mx.example.test', priority: 10 }]),
        });
        expect(await check('a@example.test')).toEqual({ ok: true });
    });

    it.each([
        ['empty MX answer', vi.fn().mockResolvedValue([])],
        ['ENODATA for MX', vi.fn().mockRejectedValue(dnsError('ENODATA'))],
    ])('falls back to implicit MX (A record) on %s', async (_label, resolveMx) => {
        const { check } = checker({ resolveMx, resolve4: vi.fn().mockResolvedValue(['192.0.2.10']) });
        expect(await check('a@a-only.test')).toEqual({ ok: true });
    });

    it('falls back to an AAAA record when there is no A record', async () => {
        const { check } = checker({
            resolveMx: vi.fn().mockResolvedValue([]),
            resolve6: vi.fn().mockResolvedValue(['2001:db8::1']),
        });
        expect(await check('a@v6-only.test')).toEqual({ ok: true });
    });

    it.each([
        ['ENODATA', dnsError('ENODATA')],
        ['ENOTFOUND', dnsError('ENOTFOUND')],
    ])('rejects a domain with no MX and no address records (%s) as DOMAIN_NO_MAIL', async (_label, error) => {
        const { check } = checker({
            resolveMx: vi.fn().mockRejectedValue(dnsError('ENODATA')),
            resolve4: vi.fn().mockRejectedValue(error),
            resolve6: vi.fn().mockResolvedValue([]),
        });
        expect(await check('a@empty.test')).toEqual({ ok: false, reason: 'DOMAIN_NO_MAIL' });
    });

    it.each(['ETIMEOUT', 'ESERVFAIL', 'EREFUSED', 'ECONNREFUSED', 'EUNEXPECTED'])('fails open on MX error %s', async (code) => {
        const { check } = checker({ resolveMx: vi.fn().mockRejectedValue(dnsError(code)) });
        expect(await check('a@flaky.test')).toEqual({ ok: true });
    });

    it('fails open when the implicit-MX address lookup is inconclusive', async () => {
        const { check } = checker({
            resolveMx: vi.fn().mockResolvedValue([]),
            resolve4: vi.fn().mockRejectedValue(dnsError('ESERVFAIL')),
            resolve6: vi.fn().mockRejectedValue(dnsError('ENODATA')),
        });
        expect(await check('a@flaky.test')).toEqual({ ok: true });
    });

    it('fails open when DNS does not answer within the budget', async () => {
        const { check } = checker({ resolveMx: vi.fn(() => new Promise<never>(() => undefined)), dnsTimeoutMs: 20 });
        expect(await check('a@hung.test')).toEqual({ ok: true });
    });

    it('looks up IDN domains in punycode', async () => {
        const { check, resolveMx } = checker();
        expect(await check('user@münchen.de')).toEqual({ ok: true });
        expect(resolveMx).toHaveBeenCalledWith('xn--mnchen-3ya.de');
    });
});

describe('checkEmailDeliverability: caching', () => {
    afterEach(() => vi.useRealTimers());

    it('serves repeated lookups from cache and shares concurrent lookups', async () => {
        const { check, resolveMx } = checker();
        await Promise.all([check('a@example.test'), check('b@example.test'), check('c@example.test')]);
        await check('d@example.test');
        expect(resolveMx).toHaveBeenCalledTimes(1);
    });

    it('caches negative domain answers briefly and positive ones for an hour', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const resolveMx = vi.fn()
            .mockRejectedValueOnce(dnsError('ENOTFOUND'))
            .mockResolvedValue([{ exchange: 'mx.example.test', priority: 10 }]);
        const { check } = checker({ resolveMx });
        expect(await check('a@later.test')).toEqual({ ok: false, reason: 'DOMAIN_NOT_FOUND' });
        expect(await check('a@later.test')).toEqual({ ok: false, reason: 'DOMAIN_NOT_FOUND' });
        expect(resolveMx).toHaveBeenCalledTimes(1);
        vi.setSystemTime(Date.now() + 11 * 60 * 1000);
        expect(await check('a@later.test')).toEqual({ ok: true });
        vi.setSystemTime(Date.now() + 30 * 60 * 1000);
        await check('a@later.test');
        expect(resolveMx).toHaveBeenCalledTimes(2);
        vi.setSystemTime(Date.now() + 31 * 60 * 1000);
        await check('a@later.test');
        expect(resolveMx).toHaveBeenCalledTimes(3);
    });

    it('does not cache inconclusive (fail-open) DNS answers', async () => {
        const resolveMx = vi.fn().mockRejectedValue(dnsError('ESERVFAIL'));
        const { check } = checker({ resolveMx });
        await check('a@flaky.test');
        await check('a@flaky.test');
        expect(resolveMx).toHaveBeenCalledTimes(2);
    });

    it('stays bounded: the oldest entries are evicted', async () => {
        const { check, resolveMx } = checker();
        for (let i = 0; i < 5_002; i += 1) await check(`a@d${i}.test`);
        resolveMx.mockClear();
        await check('a@d5001.test');
        expect(resolveMx).not.toHaveBeenCalled();
        await check('a@d0.test');
        expect(resolveMx).toHaveBeenCalledTimes(1);
    }, 30_000);
});

describe('checkEmailDeliverability: previously bounced', () => {
    afterEach(() => vi.useRealTimers());

    it('rejects an address whose canonical hash is suppressed', async () => {
        const isSuppressed = vi.fn().mockResolvedValue(true);
        const { check } = checker({ isSuppressed });
        expect(await check('Bounced.User@Example.test')).toEqual({ ok: false, reason: 'PREVIOUSLY_BOUNCED' });
        expect(isSuppressed).toHaveBeenCalledWith(emailAddressHash('bounced.user@example.test'));
    });

    it('fails open when the lookup throws', async () => {
        const { check } = checker({ isSuppressed: vi.fn().mockRejectedValue(new Error('db down')) });
        expect(await check('a@example.test')).toEqual({ ok: true });
    });

    it('fails open when the lookup hangs', async () => {
        vi.useFakeTimers();
        const { check } = checker({ isSuppressed: vi.fn(() => new Promise<boolean>(() => undefined)) });
        const pending = check('a@example.test');
        await vi.advanceTimersByTimeAsync(2_500);
        expect(await pending).toEqual({ ok: true });
    });

    it('uses the suppression table by default and records hard bounces by hash only', async () => {
        mocks.findUnique.mockResolvedValueOnce({ addressHash: 'x' });
        const check = createEmailDeliverabilityChecker({
            resolveMx: vi.fn().mockResolvedValue([{ exchange: 'mx.example.test', priority: 10 }]),
        });
        expect(await check('a@example.test')).toEqual({ ok: false, reason: 'PREVIOUSLY_BOUNCED' });
        expect(mocks.findUnique).toHaveBeenCalledWith({
            where: { addressHash: emailAddressHash('a@example.test') },
            select: { addressHash: true },
        });
        mocks.findUnique.mockResolvedValueOnce(null);
        expect(await check('b@example.test')).toEqual({ ok: true });

        await recordEmailHardBounce('  Person@Example.TEST ', 'BOUNCED');
        const call = mocks.upsert.mock.calls[0][0];
        expect(call.where).toEqual({ addressHash: emailAddressHash('person@example.test') });
        expect(call.create).toEqual({ addressHash: emailAddressHash('person@example.test'), reason: 'BOUNCED' });
        expect(JSON.stringify(call)).not.toContain('person@');
        await recordEmailHardBounce('not-an-address', 'BOUNCED');
        expect(mocks.upsert).toHaveBeenCalledTimes(1);
    });
});

describe('checkEmailDeliverability: mailbox probe', () => {
    let smtp: FakeSmtp | undefined;
    const connectedHosts: string[] = [];

    afterEach(async () => {
        await smtp?.close();
        smtp = undefined;
        connectedHosts.length = 0;
    });

    function probing(mx: Array<{ exchange: string; priority: number }>, port: () => number, extra: Partial<EmailDeliverabilityDeps> = {}) {
        return checker({
            resolveMx: vi.fn().mockResolvedValue(mx),
            env: () => PROBE_ENV,
            connect: ((host: string) => {
                connectedHosts.push(host);
                return net.createConnection({ host: '127.0.0.1', port: port() });
            }) as EmailDeliverabilityDeps['connect'],
            probeTimeoutMs: 1_000,
            ...extra,
        });
    }

    it('is off unless EMAIL_MAILBOX_PROBE_ENABLED is exactly "true"', async () => {
        for (const value of [undefined, 'false', '1', 'TRUE']) {
            const connect = vi.fn();
            const { check } = checker({
                resolveMx: vi.fn().mockResolvedValue(GOOGLE_MX),
                env: () => ({ ...PROBE_ENV, EMAIL_MAILBOX_PROBE_ENABLED: value }),
                connect: connect as unknown as EmailDeliverabilityDeps['connect'],
            });
            expect(await check('someone@gmail.com')).toEqual({ ok: true });
            expect(connect).not.toHaveBeenCalled();
        }
    });

    it.each([
        'mx.attacker.example',
        'google.com.attacker.example',
        'evilgoogle.com',
        'google.com',
        'aspmx.l.google.com.attacker.example',
    ])('never opens a socket to a non-allow-listed MX host (%s)', async (exchange) => {
        const connect = vi.fn();
        const { check } = checker({
            resolveMx: vi.fn().mockResolvedValue([{ exchange, priority: 1 }]),
            env: () => PROBE_ENV,
            connect: connect as unknown as EmailDeliverabilityDeps['connect'],
        });
        expect(await check('victim@attacker-domain.test')).toEqual({ ok: true });
        expect(connect).not.toHaveBeenCalled();
    });

    it('probes only the lowest-preference MX and never an attacker host listed as primary', async () => {
        const connect = vi.fn();
        const { check } = checker({
            resolveMx: vi.fn().mockResolvedValue([
                { exchange: 'alt1.gmail-smtp-in.l.google.com', priority: 20 },
                { exchange: 'mx.attacker.example', priority: 10 },
            ]),
            env: () => PROBE_ENV,
            connect: connect as unknown as EmailDeliverabilityDeps['connect'],
        });
        expect(await check('victim@attacker-domain.test')).toEqual({ ok: true });
        expect(connect).not.toHaveBeenCalled();
    });

    it('does not probe without a usable EHLO hostname or for non-ASCII local parts', async () => {
        const connect = vi.fn();
        for (const [env, address] of [
            [{ EMAIL_MAILBOX_PROBE_ENABLED: 'true', APP_URL: 'http://localhost:5173' }, 'a@gmail.com'],
            [{ EMAIL_MAILBOX_PROBE_ENABLED: 'true', APP_URL: 'http://10.0.0.5' }, 'b@gmail.com'],
            [{ EMAIL_MAILBOX_PROBE_ENABLED: 'true' }, 'c@gmail.com'],
            [PROBE_ENV, 'jürgen@gmail.com'],
        ] as const) {
            const { check } = checker({
                resolveMx: vi.fn().mockResolvedValue(GOOGLE_MX),
                env: () => env,
                connect: connect as unknown as EmailDeliverabilityDeps['connect'],
            });
            expect(await check(address)).toEqual({ ok: true });
        }
        expect(connect).not.toHaveBeenCalled();
    });

    it('speaks EHLO / MAIL FROM:<> / RCPT TO / QUIT only and accepts on 250', async () => {
        smtp = await startFakeSmtp();
        const { check } = probing(GOOGLE_MX, () => smtp!.port);
        expect(await check('Real.Person@gmail.com')).toEqual({ ok: true });
        await vi.waitFor(() => expect(smtp!.commands).toContain('QUIT'));
        expect(connectedHosts).toEqual(['gmail-smtp-in.l.google.com']);
        expect(smtp.commands).toEqual([
            'EHLO app.neryth.test',
            'MAIL FROM:<>',
            'RCPT TO:<real.person@gmail.com>',
            'QUIT',
        ]);
        expect(smtp.commands.some((command) => command.startsWith('DATA'))).toBe(false);
    });

    it('probes a custom domain hosted at Google by its MX host', async () => {
        smtp = await startFakeSmtp({ rcpt: '550-5.1.1 The email account that you tried to reach does not exist.\r\n550 5.1.1 https://support.google.com/mail/?p=NoSuchUser' });
        const { check } = probing([{ exchange: 'aspmx.l.google.com.', priority: 1 }], () => smtp!.port);
        expect(await check('nobody@customer-company.test')).toEqual({ ok: false, reason: 'MAILBOX_NOT_FOUND' });
        expect(connectedHosts).toEqual(['aspmx.l.google.com']);
    });

    it.each([
        ['550 5.1.1 user unknown', 'MAILBOX_NOT_FOUND'],
        ['550 5.1.10 RESOLVER.ADR.RecipientNotFound; Recipient not found by SMTP address lookup', 'MAILBOX_NOT_FOUND'],
        ['550 5.2.1 The email account that you tried to reach is disabled', 'MAILBOX_NOT_FOUND'],
        ['554 delivery error: dd This user doesn\'t have a yahoo.com account', 'MAILBOX_NOT_FOUND'],
        ['550 No such user here', 'MAILBOX_NOT_FOUND'],
        ['550 5.7.1 Service unavailable; client host blocked using Spamhaus', 'ok'],
        ['550 5.7.1 Message rejected due to local policy', 'ok'],
        ['550 5.1.1 Blocked by reputation policy', 'ok'],
        ['550 5.2.2 Mailbox full', 'ok'],
        ['550 Relay access denied', 'ok'],
        ['451 4.7.1 Greylisted, please try again later', 'ok'],
        ['452 4.2.2 Over quota', 'ok'],
        ['250 2.1.5 OK', 'ok'],
    ])('maps RCPT reply %j to %s', async (rcpt, expected) => {
        smtp = await startFakeSmtp({ rcpt });
        const { check } = probing(GOOGLE_MX, () => smtp!.port);
        expect(await check('someone@gmail.com')).toEqual(expected === 'ok' ? { ok: true } : { ok: false, reason: expected });
    });

    it('allows when the banner is a 5xx refusal', async () => {
        smtp = await startFakeSmtp({ banner: '554 5.7.1 no SMTP service here' });
        const { check } = probing(GOOGLE_MX, () => smtp!.port);
        expect(await check('someone@gmail.com')).toEqual({ ok: true });
    });

    it('allows when the server never answers within the probe budget', async () => {
        smtp = await startFakeSmtp({ silentAfterBanner: true });
        const { check } = probing(GOOGLE_MX, () => smtp!.port, { probeTimeoutMs: 150 });
        expect(await check('someone@gmail.com')).toEqual({ ok: true });
    });

    it('allows when the connection is refused or cannot be created', async () => {
        const closed = net.createServer();
        await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
        const port = (closed.address() as net.AddressInfo).port;
        await new Promise<void>((resolve) => closed.close(() => resolve()));
        expect(await probing(GOOGLE_MX, () => port).check('someone@gmail.com')).toEqual({ ok: true });

        const throwing = checker({
            resolveMx: vi.fn().mockResolvedValue(GOOGLE_MX),
            env: () => PROBE_ENV,
            connect: (() => { throw new Error('boom'); }) as EmailDeliverabilityDeps['connect'],
        });
        expect(await throwing.check('someone@gmail.com')).toEqual({ ok: true });
    });

    it('allows on a malformed reply', async () => {
        smtp = await startFakeSmtp({ banner: 'hello there' });
        const { check } = probing(GOOGLE_MX, () => smtp!.port);
        expect(await check('someone@gmail.com')).toEqual({ ok: true });
    });

    it('caches mailbox verdicts and shares concurrent probes (one connection)', async () => {
        smtp = await startFakeSmtp({ rcpt: '550 5.1.1 user unknown' });
        const { check } = probing(GOOGLE_MX, () => smtp!.port);
        const results = await Promise.all([check('gone@gmail.com'), check('gone@gmail.com')]);
        expect(results).toEqual([
            { ok: false, reason: 'MAILBOX_NOT_FOUND' },
            { ok: false, reason: 'MAILBOX_NOT_FOUND' },
        ]);
        expect(await check('gone@gmail.com')).toEqual({ ok: false, reason: 'MAILBOX_NOT_FOUND' });
        expect(smtp.connections()).toBe(1);
    });

    it('fails open on an unexpected internal error', async () => {
        const { check } = checker({
            resolveMx: vi.fn().mockResolvedValue(GOOGLE_MX),
            env: () => { throw new Error('boom'); },
        });
        expect(await check('someone@gmail.com')).toEqual({ ok: true });
        expect(mocks.logger.warn).toHaveBeenCalledWith('Email deliverability gate failed open', { errorType: 'Error' });
    });
});

beforeEach(() => {
    vi.clearAllMocks();
});
