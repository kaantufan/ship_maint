import crypto from 'crypto';
import {
    generateAuthenticationOptions,
    verifyAuthenticationResponse,
    type AuthenticationResponseJSON,
    type AuthenticatorTransportFuture,
} from '@simplewebauthn/server';
import { prisma } from '../config/database';
import { config } from '../config';
import { getRedisConnection } from '../queues';

const CHALLENGE_TTL_SECONDS = 5 * 60;
const CHALLENGE_PREFIX = 'admin:webauthn:login:';
const memoryChallenges = new Map<string, { adminUserId: string; challenge: string; expiresAt: number }>();

export interface AdminLoginChallenge {
    loginId: string;
    adminUserId: string;
    options: Awaited<ReturnType<typeof generateAuthenticationOptions>>;
}

function challengeKey(loginId: string): string {
    return `${CHALLENGE_PREFIX}${loginId}`;
}

async function storeChallenge(loginId: string, adminUserId: string, challenge: string): Promise<void> {
    const redis = getRedisConnection();
    if (redis) {
        await redis.set(challengeKey(loginId), JSON.stringify({ adminUserId, challenge }), 'EX', CHALLENGE_TTL_SECONDS);
        return;
    }
    memoryChallenges.set(loginId, { adminUserId, challenge, expiresAt: Date.now() + CHALLENGE_TTL_SECONDS * 1000 });
}

async function consumeChallenge(loginId: string): Promise<{ adminUserId: string; challenge: string } | null> {
    const redis = getRedisConnection();
    if (redis) {
        const getdel = (redis as unknown as { getdel?: (key: string) => Promise<string | null> }).getdel;
        const raw = getdel
            ? await getdel.call(redis, challengeKey(loginId))
            : await redis.get(challengeKey(loginId));
        if (!getdel && raw) await redis.del(challengeKey(loginId));
        return raw ? JSON.parse(raw) as { adminUserId: string; challenge: string } : null;
    }

    const entry = memoryChallenges.get(loginId);
    memoryChallenges.delete(loginId);
    if (!entry || entry.expiresAt <= Date.now()) return null;
    return { adminUserId: entry.adminUserId, challenge: entry.challenge };
}

export async function createAdminAuthenticationChallenge(adminUserId: string): Promise<AdminLoginChallenge> {
    const credentials = await prisma.adminWebAuthnCredential.findMany({
        where: { adminUserId },
        select: { credentialId: true, transports: true },
    });

    if (credentials.length === 0) {
        throw new Error('ADMIN_PASSKEY_NOT_ENROLLED');
    }

    const options = await generateAuthenticationOptions({
        rpID: config.adminWebAuthnRpId,
        userVerification: 'required',
        allowCredentials: credentials.map((credential) => ({
            id: credential.credentialId.toString('base64url'),
            transports: credential.transports as AuthenticatorTransportFuture[],
        })),
    });
    const loginId = crypto.randomUUID();
    await storeChallenge(loginId, adminUserId, options.challenge);
    return { loginId, adminUserId, options };
}

export async function verifyAdminAuthentication(
    loginId: string,
    response: AuthenticationResponseJSON,
): Promise<{ adminUserId: string; credentialId: string; newCounter: number }> {
    const challenge = await consumeChallenge(loginId);
    if (!challenge) throw new Error('ADMIN_WEBAUTHN_CHALLENGE_INVALID');

    const credentialId = Buffer.from(response.rawId, 'base64url');
    const credential = await prisma.adminWebAuthnCredential.findUnique({ where: { credentialId } });
    if (!credential || credential.adminUserId !== challenge.adminUserId) {
        throw new Error('ADMIN_WEBAUTHN_CREDENTIAL_INVALID');
    }

    const verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge.challenge,
        expectedOrigin: config.adminWebAuthnOrigin,
        expectedRPID: config.adminWebAuthnRpId,
        requireUserVerification: true,
        credential: {
            id: credential.credentialId.toString('base64url'),
            publicKey: new Uint8Array(credential.publicKey),
            counter: Number(credential.counter),
            transports: credential.transports as AuthenticatorTransportFuture[],
        },
    });

    if (!verification.verified || !verification.authenticationInfo.userVerified) {
        throw new Error('ADMIN_WEBAUTHN_VERIFICATION_FAILED');
    }

    const newCounter = verification.authenticationInfo.newCounter;
    await prisma.$transaction(async (tx) => {
        const updated = await tx.adminWebAuthnCredential.updateMany({
            where: { id: credential.id, counter: credential.counter },
            data: { counter: newCounter, lastUsedAt: new Date() },
        });
        if (updated.count !== 1) throw new Error('ADMIN_WEBAUTHN_COUNTER_CONFLICT');
    });

    return {
        adminUserId: challenge.adminUserId,
        credentialId: credential.id,
        newCounter,
    };
}

export function resetAdminPasskeyChallengesForTesting(): void {
    memoryChallenges.clear();
}

export const ADMIN_PASSKEY_INTERNALS = {
    storeChallenge,
    consumeChallenge,
    challengeKey,
    CHALLENGE_TTL_SECONDS,
};
