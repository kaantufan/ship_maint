import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { getRedisConnection } from '../queues';

/**
 * One-time handoff from the admin host to the tenant app for god impersonation.
 *
 * The admin host never receives a tenant access token: it gets a random code
 * that the tenant app exchanges exactly once, within a minute, for the token.
 * Only the code's SHA-256 is stored, and the take is atomic (GETDEL) so a
 * replayed or leaked code is worthless after first use.
 */
export const IMPERSONATION_HANDOFF_TTL_MS = 60_000;
export const IMPERSONATION_TOKEN_TTL = '15m';
const KEY_PREFIX = 'impersonation:handoff:';
const CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export class ImpersonationHandoffUnavailableError extends Error {
    constructor() {
        super('Impersonation handoff store is unavailable');
        this.name = 'ImpersonationHandoffUnavailableError';
    }
}

export interface ImpersonationGrant {
    godAdminId: string;
    godSecurityVersion: number;
    companyId: string;
    companyName: string;
    user: { id: string; email: string; name: string; role: string; companyId: string };
}

interface HandoffStore {
    put(key: string, value: string, ttlMs: number): Promise<void>;
    take(key: string): Promise<string | null>;
}

const memoryEntries = new Map<string, { value: string; expiresAt: number }>();
const memoryStore: HandoffStore = {
    async put(key, value, ttlMs) {
        memoryEntries.set(key, { value, expiresAt: Date.now() + ttlMs });
    },
    async take(key) {
        const entry = memoryEntries.get(key);
        memoryEntries.delete(key);
        return entry && entry.expiresAt > Date.now() ? entry.value : null;
    },
};

// Production must share the store across instances; the in-memory fallback is for local development only.
function currentStore(): HandoffStore {
    const client = getRedisConnection();
    if (client && client.status === 'ready') {
        return {
            async put(key, value, ttlMs) {
                await client.set(key, value, 'PX', ttlMs);
            },
            take: (key) => client.getdel(key),
        };
    }
    if (config.nodeEnv === 'production') throw new ImpersonationHandoffUnavailableError();
    return memoryStore;
}

async function withStore<T>(work: (store: HandoffStore) => Promise<T>): Promise<T> {
    try {
        return await work(currentStore());
    } catch {
        throw new ImpersonationHandoffUnavailableError();
    }
}

const keyFor = (code: string) => KEY_PREFIX + crypto.createHash('sha256').update(code).digest('hex');

export async function issueImpersonationHandoff(grant: ImpersonationGrant): Promise<{ code: string; expiresAt: Date }> {
    const code = crypto.randomBytes(32).toString('base64url');
    await withStore((store) => store.put(keyFor(code), JSON.stringify(grant), IMPERSONATION_HANDOFF_TTL_MS));
    return { code, expiresAt: new Date(Date.now() + IMPERSONATION_HANDOFF_TTL_MS) };
}

/** Returns the grant once; any later, expired or malformed code yields null. */
export async function consumeImpersonationHandoff(code: unknown): Promise<ImpersonationGrant | null> {
    if (typeof code !== 'string' || !CODE_PATTERN.test(code)) return null;
    const raw = await withStore((store) => store.take(keyFor(code)));
    return raw ? JSON.parse(raw) as ImpersonationGrant : null;
}

export function signImpersonationToken(grant: ImpersonationGrant): string {
    return jwt.sign(
        {
            userId: grant.user.id,
            email: grant.user.email,
            role: grant.user.role,
            companyId: grant.companyId,
            type: 'impersonation',
            godAdminId: grant.godAdminId,
            godSecurityVersion: grant.godSecurityVersion,
            isGodSession: true,
        },
        config.jwtSecret,
        { expiresIn: IMPERSONATION_TOKEN_TTL },
    );
}

/** Tenant app entry point; the code travels in the fragment so it never reaches server or proxy logs. */
export function impersonationHandoffUrl(code: string): string {
    return `${config.appUrl.replace(/\/+$/, '')}/impersonate#code=${code}`;
}
