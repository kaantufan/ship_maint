import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import {
    generateRegistrationOptions,
    generateAuthenticationOptions,
    verifyRegistrationResponse,
    verifyAuthenticationResponse,
    type AuthenticationResponseJSON,
    type AuthenticatorTransportFuture,
    type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { prisma } from '../config/database';
import { config } from '../config';
import { getRedisConnection } from '../queues';

const CHALLENGE_TTL_SECONDS = 5 * 60;
const CHALLENGE_PREFIX = 'admin:webauthn:login:';
const REGISTRATION_CHALLENGE_PREFIX = 'admin:webauthn:registration:';
const memoryChallenges = new Map<string, { adminUserId: string; challenge: string; expiresAt: number }>();
const memoryRegistrationChallenges = new Map<string, { adminUserId: string; sessionId: string; challenge: string; expiresAt: number }>();

/**
 * A passkey assertion failed after its challenge was consumed. Carries the
 * administrator the challenge was issued to so callers can account the failed
 * MFA attempt against that administrator.
 */
export class AdminPasskeyAuthenticationError extends Error {
    constructor(message: string, readonly adminUserId: string) {
        super(message);
        this.name = 'AdminPasskeyAuthenticationError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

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
    if (config.nodeEnv === 'production') throw new Error('ADMIN_WEBAUTHN_UNAVAILABLE');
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

    if (config.nodeEnv === 'production') return null;

    const entry = memoryChallenges.get(loginId);
    memoryChallenges.delete(loginId);
    if (!entry || entry.expiresAt <= Date.now()) return null;
    return { adminUserId: entry.adminUserId, challenge: entry.challenge };
}

type RegistrationChallenge = { adminUserId: string; sessionId: string; challenge: string };
type AdminPasskeyWriteClient = Pick<Prisma.TransactionClient, 'adminWebAuthnCredential'>;

async function storeRegistrationChallenge(loginId: string, value: RegistrationChallenge): Promise<void> {
    const redis = getRedisConnection();
    if (redis) {
        await redis.set(`${REGISTRATION_CHALLENGE_PREFIX}${loginId}`, JSON.stringify(value), 'EX', CHALLENGE_TTL_SECONDS);
        return;
    }
    if (config.nodeEnv === 'production') throw new Error('ADMIN_WEBAUTHN_UNAVAILABLE');
    memoryRegistrationChallenges.set(loginId, { ...value, expiresAt: Date.now() + CHALLENGE_TTL_SECONDS * 1000 });
}

async function consumeRegistrationChallenge(loginId: string): Promise<RegistrationChallenge | null> {
    const redis = getRedisConnection();
    if (redis) {
        const key = `${REGISTRATION_CHALLENGE_PREFIX}${loginId}`;
        const getdel = (redis as unknown as { getdel?: (key: string) => Promise<string | null> }).getdel;
        const raw = getdel ? await getdel.call(redis, key) : await redis.get(key);
        if (!getdel && raw) await redis.del(key);
        return raw ? JSON.parse(raw) as RegistrationChallenge : null;
    }
    if (config.nodeEnv === 'production') return null;
    const entry = memoryRegistrationChallenges.get(loginId);
    memoryRegistrationChallenges.delete(loginId);
    if (!entry || entry.expiresAt <= Date.now()) return null;
    return { adminUserId: entry.adminUserId, sessionId: entry.sessionId, challenge: entry.challenge };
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
    db: AdminPasskeyWriteClient = prisma,
): Promise<{ adminUserId: string; credentialId: string; newCounter: number }> {
    const challenge = await consumeChallenge(loginId);
    if (!challenge) throw new Error('ADMIN_WEBAUTHN_CHALLENGE_INVALID');
    try {
        return await verifyAgainstChallenge(challenge, response, db);
    } catch (error) {
        throw new AdminPasskeyAuthenticationError(
            error instanceof Error ? error.message : 'ADMIN_WEBAUTHN_VERIFICATION_FAILED',
            challenge.adminUserId,
        );
    }
}

async function verifyAgainstChallenge(
    challenge: { adminUserId: string; challenge: string },
    response: AuthenticationResponseJSON,
    db: AdminPasskeyWriteClient,
): Promise<{ adminUserId: string; credentialId: string; newCounter: number }> {

    const credentialId = Buffer.from(response.rawId, 'base64url');
    const credential = await db.adminWebAuthnCredential.findUnique({ where: { credentialId } });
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
    const updated = await db.adminWebAuthnCredential.updateMany({
        where: { id: credential.id, counter: credential.counter },
        data: { counter: newCounter, lastUsedAt: new Date() },
    });
    if (updated.count !== 1) throw new Error('ADMIN_WEBAUTHN_COUNTER_CONFLICT');

    return {
        adminUserId: challenge.adminUserId,
        credentialId: credential.id,
        newCounter,
    };
}

export async function createAdminPasskeyRegistrationOptions(
    admin: { id: string; email: string; name: string },
    sessionId: string,
) {
    const credentials = await prisma.adminWebAuthnCredential.findMany({
        where: { adminUserId: admin.id },
        select: { credentialId: true, transports: true },
    });
    const options = await generateRegistrationOptions({
        rpName: 'Neryth Admin',
        rpID: config.adminWebAuthnRpId,
        userID: new TextEncoder().encode(admin.id),
        userName: admin.email,
        userDisplayName: admin.name,
        attestationType: 'none',
        excludeCredentials: credentials.map((credential) => ({
            id: credential.credentialId.toString('base64url'),
            transports: credential.transports as AuthenticatorTransportFuture[],
        })),
        authenticatorSelection: {
            residentKey: 'preferred',
            userVerification: 'required',
        },
    });
    const loginId = crypto.randomUUID();
    await storeRegistrationChallenge(loginId, {
        adminUserId: admin.id,
        sessionId,
        challenge: options.challenge,
    });
    return { loginId, options };
}

export async function verifyAdminPasskeyRegistration(
    loginId: string,
    sessionId: string,
    response: RegistrationResponseJSON,
    name: string,
    db: AdminPasskeyWriteClient = prisma,
) {
    const challenge = await consumeRegistrationChallenge(loginId);
    if (!challenge || challenge.sessionId !== sessionId) {
        throw new Error('ADMIN_WEBAUTHN_REGISTRATION_CHALLENGE_INVALID');
    }
    const verification = await verifyRegistrationResponse({
        response,
        expectedChallenge: challenge.challenge,
        expectedOrigin: config.adminWebAuthnOrigin,
        expectedRPID: config.adminWebAuthnRpId,
        requireUserVerification: true,
    });
    if (!verification.verified || !verification.registrationInfo) {
        throw new Error('ADMIN_WEBAUTHN_REGISTRATION_FAILED');
    }
    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    return db.adminWebAuthnCredential.create({
        data: {
            adminUserId: challenge.adminUserId,
            credentialId: Buffer.from(credential.id, 'base64url'),
            publicKey: Buffer.from(credential.publicKey),
            counter: credential.counter,
            transports: response.response.transports ?? [],
            deviceType: credentialDeviceType,
            backedUp: credentialBackedUp,
            name: name.trim().slice(0, 120) || 'Admin passkey',
        },
    });
}

export function resetAdminPasskeyChallengesForTesting(): void {
    memoryChallenges.clear();
    memoryRegistrationChallenges.clear();
}

export const ADMIN_PASSKEY_INTERNALS = {
    storeChallenge,
    consumeChallenge,
    challengeKey,
    CHALLENGE_TTL_SECONDS,
};
