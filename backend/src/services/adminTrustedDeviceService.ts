import crypto from 'crypto';

export const ADMIN_TRUSTED_DEVICE_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const TRUSTED_DEVICE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface AdminTrustedDeviceRecord {
    id: string;
    adminUserId: string;
    tokenHash: string;
    securityVersionAtIssue: number;
    userAgent: string | null;
    userAgentHash: string | null;
    lastUsedAt: Date;
    expiresAt: Date;
    revokedAt: Date | null;
    revokeReason: string | null;
    createdAt: Date;
    updatedAt: Date;
}

export interface AdminTrustedDeviceDatabase {
    adminTrustedDevice: {
        create(args: { data: Omit<AdminTrustedDeviceRecord, 'id' | 'revokedAt' | 'revokeReason' | 'createdAt' | 'updatedAt'> }): Promise<AdminTrustedDeviceRecord>;
        findUnique(args: { where: { tokenHash: string } }): Promise<AdminTrustedDeviceRecord | null>;
        updateMany(args: {
            where: {
                id: string;
                adminUserId: string;
                tokenHash: string;
                securityVersionAtIssue: number;
                revokedAt: null;
                expiresAt: { gt: Date };
            };
            data: Partial<AdminTrustedDeviceRecord>;
        }): Promise<{ count: number }>;
        findMany?(args: unknown): Promise<AdminTrustedDeviceRecord[]>;
    };
}

function createRawToken(): string {
    return crypto.randomBytes(32).toString('base64url');
}

function hashToken(token: string): string {
    return crypto.createHash('sha256').update(`neryth-admin-trusted:v1:${token}`, 'utf8').digest('hex');
}

function normalizeUserAgent(userAgent: string | null | undefined): string | null {
    const normalized = userAgent?.trim();
    return normalized ? normalized.slice(0, 512) : null;
}

function hashUserAgent(userAgent: string | null): string | null {
    return userAgent
        ? crypto.createHash('sha256').update(`neryth-admin-ua:v1:${userAgent}`, 'utf8').digest('hex')
        : null;
}

export async function issueAdminTrustedDevice(
    db: AdminTrustedDeviceDatabase,
    input: {
        adminUserId: string;
        securityVersion: number;
        userAgent?: string | null;
        now?: Date;
    },
): Promise<{ token: string; device: AdminTrustedDeviceRecord }> {
    const now = input.now ?? new Date();
    const token = createRawToken();
    const userAgent = normalizeUserAgent(input.userAgent);
    const device = await db.adminTrustedDevice.create({
        data: {
            adminUserId: input.adminUserId,
            tokenHash: hashToken(token),
            securityVersionAtIssue: input.securityVersion,
            userAgent,
            userAgentHash: hashUserAgent(userAgent),
            lastUsedAt: now,
            expiresAt: new Date(now.getTime() + ADMIN_TRUSTED_DEVICE_MAX_AGE_MS),
        },
    });
    return { token, device };
}

export type ConsumeAdminTrustedDeviceResult =
    | { accepted: true; token: string; device: AdminTrustedDeviceRecord }
    | {
        accepted: false;
        reason: 'invalid_or_replayed' | 'expired' | 'revoked' | 'security_version_mismatch' | 'user_agent_mismatch';
    };

export async function consumeAdminTrustedDevice(
    db: AdminTrustedDeviceDatabase,
    input: {
        token: string;
        adminUserId: string;
        securityVersion: number;
        userAgent?: string | null;
        now?: Date;
    },
): Promise<ConsumeAdminTrustedDeviceResult> {
    if (!TRUSTED_DEVICE_TOKEN_PATTERN.test(input.token)) {
        return { accepted: false, reason: 'invalid_or_replayed' };
    }
    const now = input.now ?? new Date();
    const tokenHash = hashToken(input.token);
    const device = await db.adminTrustedDevice.findUnique({ where: { tokenHash } });
    if (!device || device.adminUserId !== input.adminUserId) {
        return { accepted: false, reason: 'invalid_or_replayed' };
    }
    if (device.revokedAt) return { accepted: false, reason: 'revoked' };
    if (device.expiresAt <= now) return { accepted: false, reason: 'expired' };
    if (device.securityVersionAtIssue !== input.securityVersion) {
        return { accepted: false, reason: 'security_version_mismatch' };
    }
    const presentedUserAgent = normalizeUserAgent(input.userAgent);
    if (device.userAgentHash && hashUserAgent(presentedUserAgent) !== device.userAgentHash) {
        return { accepted: false, reason: 'user_agent_mismatch' };
    }

    const nextToken = createRawToken();
    const nextTokenHash = hashToken(nextToken);
    const userAgent = presentedUserAgent ?? device.userAgent;
    const rotated = await db.adminTrustedDevice.updateMany({
        where: {
            id: device.id,
            adminUserId: input.adminUserId,
            tokenHash,
            securityVersionAtIssue: input.securityVersion,
            revokedAt: null,
            expiresAt: { gt: now },
        },
        data: {
            tokenHash: nextTokenHash,
            userAgent,
            userAgentHash: hashUserAgent(userAgent),
            lastUsedAt: now,
        },
    });
    if (rotated.count !== 1) {
        return { accepted: false, reason: 'invalid_or_replayed' };
    }
    return {
        accepted: true,
        token: nextToken,
        device: {
            ...device,
            tokenHash: nextTokenHash,
            userAgent,
            userAgentHash: hashUserAgent(userAgent),
            lastUsedAt: now,
            updatedAt: now,
        },
    };
}

export const __adminTrustedDeviceInternals = {
    hashToken,
    hashUserAgent,
    normalizeUserAgent,
};
