import { createHash } from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { domainToASCII } from 'node:url';
import disposableDomains from '../data/disposableEmailDomains.json';
import logger from '../config/logger';
import { canonicalizeEmail } from './emailCanonicalization';

export type EmailDeliverabilityReason =
    | 'INVALID_SYNTAX'
    | 'DISPOSABLE_DOMAIN'
    | 'DOMAIN_NOT_FOUND'
    | 'DOMAIN_NO_MAIL'
    | 'MAILBOX_NOT_FOUND'
    | 'PREVIOUSLY_BOUNCED';

export type EmailDeliverabilityResult = { ok: true } | { ok: false; reason: EmailDeliverabilityReason };

/**
 * The mailbox probe connects to an MX host. It is restricted to the MX hostnames of the
 * large providers below so that an attacker who registers with a domain whose MX they control
 * cannot make this server connect to them and learn the application server's origin IP.
 * Matching is by SUFFIX on the lowest-preference MX hostname, never on the e-mail domain, so a
 * custom domain hosted at Google or Microsoft is covered and an attacker's own host is not.
 * Apple's MX hosts are mx01/mx02.mail.icloud.com even for me.com and custom iCloud domains.
 */
const PROBE_MX_SUFFIXES = [
    '.google.com', '.googlemail.com',
    '.outlook.com', '.protection.outlook.com',
    '.yahoodns.net',
    '.icloud.com', '.me.com',
    '.yandex.net', '.yandex.ru',
    '.zoho.com', '.zoho.eu',
    '.protonmail.ch',
    '.mail.ru',
    '.gmx.net', '.web.de',
] as const;

const DNS_TIMEOUT_MS = 3_000;
const PROBE_TIMEOUT_MS = 8_000;
const SUPPRESSION_LOOKUP_TIMEOUT_MS = 2_000;
const DOMAIN_OK_TTL_MS = 60 * 60 * 1000;
const DOMAIN_BAD_TTL_MS = 10 * 60 * 1000;
const MAILBOX_TTL_MS = 24 * 60 * 60 * 1000;
const MAILBOX_UNKNOWN_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 5_000;
const MAX_REPLY_BYTES = 16 * 1024;

const DISPOSABLE = new Set<string>(disposableDomains.domains);

const NOT_FOUND_ENHANCED_CODES = new Set(['5.1.1', '5.1.10', '5.2.1']);
const NOT_FOUND_TEXT = /(no such (user|mailbox|recipient)|user (unknown|not found)|unknown (user|recipient)|mailbox (not found|unavailable|does not exist|doesn'?t exist)|(user|recipient|account|address) (does not|doesn'?t) exist|recipient (not found|address rejected: user unknown)|doesn'?t have a .{1,30} account)/i;
const POLICY_TEXT = /(block|blacklist|blocklist|spamhaus|policy|reputation|try again|temporar|greylist|too many)/i;

export interface EmailDeliverabilityDeps {
    resolveMx(domain: string): Promise<Array<{ exchange: string; priority: number }>>;
    resolve4(domain: string): Promise<string[]>;
    resolve6(domain: string): Promise<string[]>;
    connect(host: string, port: number): net.Socket;
    isSuppressed(addressHash: string): Promise<boolean>;
    env(): NodeJS.ProcessEnv;
    dnsTimeoutMs: number;
    probeTimeoutMs: number;
}

type DomainVerdict = { ok: true; mxHost: string | null } | { ok: false; reason: EmailDeliverabilityReason };
type ProbeVerdict = 'exists' | 'not_found' | 'unknown';

export function isDisposableDomain(domain: string): boolean {
    const labels = (domainToASCII(domain) || domain).toLowerCase().split('.');
    for (let i = 0; i <= labels.length - 2; i += 1) {
        if (DISPOSABLE.has(labels.slice(i).join('.'))) return true;
    }
    return false;
}

export function emailAddressHash(canonicalAddress: string): string {
    return createHash('sha256').update(canonicalAddress, 'utf8').digest('hex');
}

/** Bounded insertion-ordered cache: expired entries drop on read, oldest entries drop on overflow. */
class TtlCache<V> {
    private readonly entries = new Map<string, { value: V; expiresAt: number }>();

    constructor(private readonly maxEntries: number) {}

    get(key: string): V | undefined {
        const entry = this.entries.get(key);
        if (!entry) return undefined;
        if (entry.expiresAt <= Date.now()) {
            this.entries.delete(key);
            return undefined;
        }
        this.entries.delete(key);
        this.entries.set(key, entry);
        return entry.value;
    }

    set(key: string, value: V, ttlMs: number): void {
        this.entries.delete(key);
        this.entries.set(key, { value, expiresAt: Date.now() + ttlMs });
        if (this.entries.size > this.maxEntries) {
            const oldest = this.entries.keys().next().value;
            if (oldest !== undefined) this.entries.delete(oldest);
        }
    }
}

function withTimeout<T>(work: Promise<T>, ms: number, onTimeout: T): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(onTimeout), ms);
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

function errorCode(error: unknown): string | undefined {
    return error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : undefined;
}

const NO_RECORD_CODES = new Set(['ENODATA', 'ENOTFOUND']);

function hostMatchesProbeAllowList(host: string): boolean {
    return PROBE_MX_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

function ehloHostname(env: NodeJS.ProcessEnv): string | null {
    try {
        const hostname = new URL(env.APP_URL || '').hostname;
        return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(hostname) && !net.isIP(hostname) ? hostname : null;
    } catch {
        return null;
    }
}

interface SmtpReply { code: number; text: string }

/** Minimal line-oriented SMTP reply reader (handles multi-line `250-` replies). */
function smtpReader(socket: net.Socket) {
    let buffer = '';
    let lines: string[] = [];
    const replies: SmtpReply[] = [];
    let failure: Error | null = null;
    let waiter: { resolve(reply: SmtpReply): void; reject(error: Error): void } | null = null;

    const settle = () => {
        if (!waiter) return;
        if (replies.length > 0) {
            const { resolve } = waiter;
            waiter = null;
            resolve(replies.shift() as SmtpReply);
        } else if (failure) {
            const { reject } = waiter;
            waiter = null;
            reject(failure);
        }
    };
    const fail = (error: Error) => {
        failure ??= error;
        settle();
    };
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
        buffer += chunk;
        if (buffer.length > MAX_REPLY_BYTES) {
            fail(new Error('SMTP_REPLY_TOO_LARGE'));
            return;
        }
        let newline = buffer.indexOf('\n');
        while (newline >= 0) {
            const line = buffer.slice(0, newline).replace(/\r$/, '');
            buffer = buffer.slice(newline + 1);
            lines.push(line);
            const match = /^(\d{3})([ -])/.exec(line);
            if (match && match[2] === ' ') {
                replies.push({ code: Number(match[1]), text: lines.join('\n') });
                lines = [];
            } else if (!match) {
                fail(new Error('SMTP_REPLY_MALFORMED'));
                return;
            }
            newline = buffer.indexOf('\n');
        }
        settle();
    });
    socket.on('error', (error) => fail(error));
    socket.on('close', () => fail(new Error('SMTP_CONNECTION_CLOSED')));

    return {
        next(): Promise<SmtpReply> {
            return new Promise((resolve, reject) => {
                waiter = { resolve, reject };
                settle();
            });
        },
    };
}

function classifyRcptReply(reply: SmtpReply): ProbeVerdict {
    if (reply.code >= 200 && reply.code < 300) return 'exists';
    if (reply.code < 500 || reply.code >= 600) return 'unknown';
    if (POLICY_TEXT.test(reply.text)) return 'unknown';
    const enhanced = /\b(5\.\d{1,3}\.\d{1,3})\b/.exec(reply.text)?.[1];
    if (enhanced) return NOT_FOUND_ENHANCED_CODES.has(enhanced) ? 'not_found' : 'unknown';
    return NOT_FOUND_TEXT.test(reply.text) ? 'not_found' : 'unknown';
}

export function createEmailDeliverabilityChecker(overrides: Partial<EmailDeliverabilityDeps> = {}) {
    const deps: EmailDeliverabilityDeps = {
        resolveMx: (domain) => dns.resolveMx(domain),
        resolve4: (domain) => dns.resolve4(domain),
        resolve6: (domain) => dns.resolve6(domain),
        connect: (host, port) => net.createConnection({ host, port }),
        isSuppressed: defaultIsSuppressed,
        env: () => process.env,
        dnsTimeoutMs: DNS_TIMEOUT_MS,
        probeTimeoutMs: PROBE_TIMEOUT_MS,
        ...overrides,
    };
    const domainCache = new TtlCache<DomainVerdict>(CACHE_MAX_ENTRIES);
    const mailboxCache = new TtlCache<ProbeVerdict>(CACHE_MAX_ENTRIES);
    const inFlight = new Map<string, Promise<unknown>>();

    function shared<T>(key: string, start: () => Promise<T>): Promise<T> {
        const existing = inFlight.get(key);
        if (existing) return existing as Promise<T>;
        const promise = start().finally(() => inFlight.delete(key));
        inFlight.set(key, promise);
        return promise;
    }

    async function lookupDomain(domain: string): Promise<{ verdict: DomainVerdict; cacheable: boolean }> {
        try {
            const records = await deps.resolveMx(domain);
            if (records.length === 1 && (records[0].exchange === '' || records[0].exchange === '.')) {
                return { verdict: { ok: false, reason: 'DOMAIN_NO_MAIL' }, cacheable: true };
            }
            if (records.length > 0) {
                const lowest = [...records].sort((a, b) => a.priority - b.priority)[0];
                return { verdict: { ok: true, mxHost: lowest.exchange.replace(/\.$/, '').toLowerCase() }, cacheable: true };
            }
        } catch (error) {
            const code = errorCode(error);
            if (code === 'ENOTFOUND') return { verdict: { ok: false, reason: 'DOMAIN_NOT_FOUND' }, cacheable: true };
            if (code !== 'ENODATA') return { verdict: { ok: true, mxHost: null }, cacheable: false };
        }
        // RFC 5321 section 5.1: without MX records the domain's own address records act as the mail host.
        const [v4, v6] = await Promise.allSettled([deps.resolve4(domain), deps.resolve6(domain)]);
        const hasAddress = [v4, v6].some((result) => result.status === 'fulfilled' && result.value.length > 0);
        if (hasAddress) return { verdict: { ok: true, mxHost: null }, cacheable: true };
        const definitiveEmpty = [v4, v6].every((result) => (
            result.status === 'fulfilled' || NO_RECORD_CODES.has(errorCode(result.reason) ?? '')
        ));
        return definitiveEmpty
            ? { verdict: { ok: false, reason: 'DOMAIN_NO_MAIL' }, cacheable: true }
            : { verdict: { ok: true, mxHost: null }, cacheable: false };
    }

    function checkDomain(domain: string): Promise<DomainVerdict> {
        const cached = domainCache.get(domain);
        if (cached) return Promise.resolve(cached);
        return shared(`domain:${domain}`, async () => {
            const unknown: { verdict: DomainVerdict; cacheable: boolean } = { verdict: { ok: true, mxHost: null }, cacheable: false };
            const { verdict, cacheable } = await withTimeout(lookupDomain(domain), deps.dnsTimeoutMs, unknown)
                .catch(() => unknown);
            if (cacheable) domainCache.set(domain, verdict, verdict.ok ? DOMAIN_OK_TTL_MS : DOMAIN_BAD_TTL_MS);
            return verdict;
        });
    }

    async function isSuppressed(hash: string): Promise<boolean> {
        try {
            return await withTimeout(deps.isSuppressed(hash), SUPPRESSION_LOOKUP_TIMEOUT_MS, false);
        } catch {
            return false; // fail open: a database problem must never block mail
        }
    }

    async function runProbe(socket: net.Socket, address: string, ehlo: string): Promise<ProbeVerdict> {
        const reader = smtpReader(socket);
        const send = (command: string) => { socket.write(`${command}\r\n`); };
        try {
            const banner = await reader.next();
            if (banner.code !== 220) return 'unknown';
            send(`EHLO ${ehlo}`);
            if ((await reader.next()).code !== 250) return 'unknown';
            send('MAIL FROM:<>');
            const mailFrom = await reader.next();
            if (mailFrom.code < 200 || mailFrom.code >= 300) return 'unknown';
            send(`RCPT TO:<${address}>`);
            const verdict = classifyRcptReply(await reader.next());
            send('QUIT');
            return verdict;
        } catch {
            return 'unknown';
        }
    }

    async function probeOnce(mxHost: string, address: string): Promise<ProbeVerdict> {
        const ehlo = ehloHostname(deps.env());
        if (!ehlo) return 'unknown';
        let socket: net.Socket | undefined;
        try {
            socket = deps.connect(mxHost, 25);
            return await withTimeout(runProbe(socket, address, ehlo), deps.probeTimeoutMs, 'unknown' as ProbeVerdict);
        } catch {
            return 'unknown';
        } finally {
            socket?.destroy();
        }
    }

    function probeMailbox(mxHost: string, address: string, hash: string): Promise<ProbeVerdict> {
        const cached = mailboxCache.get(hash);
        if (cached) return Promise.resolve(cached);
        return shared(`mailbox:${hash}`, async () => {
            const verdict = await probeOnce(mxHost, address);
            mailboxCache.set(hash, verdict, verdict === 'unknown' ? MAILBOX_UNKNOWN_TTL_MS : MAILBOX_TTL_MS);
            return verdict;
        });
    }

    async function evaluate(address: string): Promise<EmailDeliverabilityResult> {
        const canonical = canonicalizeEmail(address);
        const at = canonical ? canonical.lastIndexOf('@') : -1;
        const domain = canonical ? domainToASCII(canonical.slice(at + 1)) : '';
        if (!canonical || !domain) return { ok: false, reason: 'INVALID_SYNTAX' };
        const hash = emailAddressHash(canonical);
        const reject = (reason: EmailDeliverabilityReason): EmailDeliverabilityResult => {
            // Never log the address itself: a short hash prefix is enough to correlate.
            logger.info('Email deliverability gate rejected recipient', { reason, recipientDomain: domain, addressRef: hash.slice(0, 12) });
            return { ok: false, reason };
        };

        if (isDisposableDomain(domain)) return reject('DISPOSABLE_DOMAIN');

        const domainVerdict = await checkDomain(domain);
        if (!domainVerdict.ok) return reject(domainVerdict.reason);

        if (await isSuppressed(hash)) return reject('PREVIOUSLY_BOUNCED');

        const localPart = canonical.slice(0, at);
        if (
            deps.env().EMAIL_MAILBOX_PROBE_ENABLED === 'true'
            && domainVerdict.mxHost
            && hostMatchesProbeAllowList(domainVerdict.mxHost)
            && /^[\x21-\x7e]+$/.test(localPart)
            && (await probeMailbox(domainVerdict.mxHost, `${localPart}@${domain}`, hash)) === 'not_found'
        ) {
            return reject('MAILBOX_NOT_FOUND');
        }
        return { ok: true };
    }

    return async function checkEmailDeliverability(address: string): Promise<EmailDeliverabilityResult> {
        try {
            return await evaluate(address);
        } catch (error) {
            // Fail open: an unexpected defect here must never block all outgoing mail.
            logger.warn('Email deliverability gate failed open', { errorType: error instanceof Error ? error.name : typeof error });
            return { ok: true };
        }
    };
}

async function defaultIsSuppressed(addressHash: string): Promise<boolean> {
    // Loaded lazily so importing this module never opens a database client.
    const { prisma } = await import('../config/database');
    const row = await prisma.emailSuppression.findUnique({ where: { addressHash }, select: { addressHash: true } });
    return row !== null;
}

/** Records a provider-reported hard bounce/drop. Stores only the SHA-256 of the canonical address. */
export async function recordEmailHardBounce(address: string, reason: string): Promise<void> {
    const canonical = canonicalizeEmail(address);
    if (!canonical) return;
    const { prisma } = await import('../config/database');
    const addressHash = emailAddressHash(canonical);
    // @neryth/upsert-scope -- platform-admin scope: an address that hard-bounced is undeliverable for every tenant; the row holds only a hash
    await prisma.emailSuppression.upsert({
        where: { addressHash },
        create: { addressHash, reason },
        update: { reason, lastSeenAt: new Date() },
    });
}

export const checkEmailDeliverability: (address: string) => Promise<EmailDeliverabilityResult> =
    createEmailDeliverabilityChecker();
