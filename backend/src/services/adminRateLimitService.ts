import crypto from 'crypto';

const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 5;
const entries = new Map<string, { failures: number; resetAt: number }>();

function keyFor(email: string, ipAddress: string): string {
    return crypto.createHash('sha256').update(`${email.trim().toLowerCase()}|${ipAddress}`).digest('hex');
}

export function checkAdminLoginLimit(email: string, ipAddress: string, now = Date.now()): { allowed: boolean; retryAfterMs: number } {
    const entry = entries.get(keyFor(email, ipAddress));
    if (!entry || entry.resetAt <= now) {
        return { allowed: true, retryAfterMs: 0 };
    }
    if (entry.failures < MAX_FAILURES) {
        return { allowed: true, retryAfterMs: 0 };
    }
    return { allowed: false, retryAfterMs: entry.resetAt - now };
}

export function recordAdminLoginFailure(email: string, ipAddress: string, now = Date.now()): void {
    const key = keyFor(email, ipAddress);
    const existing = entries.get(key);
    if (!existing || existing.resetAt <= now) {
        entries.set(key, { failures: 1, resetAt: now + WINDOW_MS });
        return;
    }
    existing.failures += 1;
}

export function clearAdminLoginFailures(email: string, ipAddress: string): void {
    entries.delete(keyFor(email, ipAddress));
}

export function resetAdminRateLimitsForTesting(): void {
    entries.clear();
}
