import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { generateSecret, generateURI, verifySync } from 'otplib';
import { decryptSecret, encryptSecret, isEncrypted } from '../utils/encryption';

export const ADMIN_TOTP_PERIOD_SECONDS = 30;
export const ADMIN_TOTP_DIGITS = 6;
export const ADMIN_RECOVERY_CODE_COUNT = 16;
const ADMIN_TOTP_ISSUER = 'Neryth Admin';
const RECOVERY_CODE_BYTES = 8;
const RECOVERY_BCRYPT_ROUNDS = 12;

function assertAdminTotpEncryptionConfigured(): void {
    if (Buffer.byteLength(process.env.SECRET_ENCRYPTION_KEY ?? '', 'utf8') < 32) {
        throw new Error('SECRET_ENCRYPTION_KEY is required for administrator authenticator secrets');
    }
}

export interface AdminTotpEnrollment {
    secret: string;
    encryptedSecret: string;
    otpauthUrl: string;
}

export type AdminTotpVerification =
    | { valid: true; timeStep: number }
    | { valid: false };

export function createAdminTotpEnrollment(email: string): AdminTotpEnrollment {
    assertAdminTotpEncryptionConfigured();
    const secret = generateSecret({ length: 20 });
    const uri = new URL(generateURI({
        label: email.trim().toLowerCase(),
        issuer: ADMIN_TOTP_ISSUER,
        secret,
        strategy: 'totp',
        period: ADMIN_TOTP_PERIOD_SECONDS,
        digits: ADMIN_TOTP_DIGITS,
        algorithm: 'sha1',
    }));
    // otplib omits default values from its URI. Keep them explicit so the QR
    // and the manual fallback are reviewable and independent of app defaults.
    uri.searchParams.set('period', String(ADMIN_TOTP_PERIOD_SECONDS));
    uri.searchParams.set('digits', String(ADMIN_TOTP_DIGITS));
    uri.searchParams.set('algorithm', 'SHA1');
    return {
        secret,
        encryptedSecret: encryptSecret(secret),
        otpauthUrl: uri.toString(),
    };
}

export function decryptAdminTotpSecret(encryptedSecret: string): string {
    assertAdminTotpEncryptionConfigured();
    if (!isEncrypted(encryptedSecret)) {
        throw new Error('Administrator authenticator secret is not encrypted');
    }
    return decryptSecret(encryptedSecret);
}

export function verifyAdminTotp(input: {
    token: string;
    encryptedSecret: string;
    afterTimeStep?: number | null;
    epoch?: number;
}): AdminTotpVerification {
    const token = input.token.trim();
    if (!/^\d{6}$/.test(token)) return { valid: false };

    try {
        const result = verifySync({
            token,
            secret: decryptAdminTotpSecret(input.encryptedSecret),
            strategy: 'totp',
            digits: ADMIN_TOTP_DIGITS,
            period: ADMIN_TOTP_PERIOD_SECONDS,
            epoch: input.epoch ?? Math.floor(Date.now() / 1000),
            // Accept the current time step and a bounded past step for clock
            // skew; never accept a future code.
            epochTolerance: [ADMIN_TOTP_PERIOD_SECONDS, 0],
            ...(input.afterTimeStep === null || input.afterTimeStep === undefined
                ? {}
                : { afterTimeStep: input.afterTimeStep }),
        });
        if (!result.valid || !('timeStep' in result) || typeof result.timeStep !== 'number') {
            return { valid: false };
        }
        return { valid: true, timeStep: result.timeStep };
    } catch {
        // Corrupt encrypted material, invalid Base32 and invalid replay bounds
        // are all authentication failures. Do not expose which one occurred.
        return { valid: false };
    }
}

export function normalizeAdminRecoveryCode(value: string): string {
    return value.trim().toUpperCase().replace(/[^A-F0-9]/g, '');
}

function formatRecoveryCode(rawHex: string): string {
    return rawHex.match(/.{1,4}/g)!.join('-');
}

export async function createAdminRecoveryCodes(adminUserId: string): Promise<{
    codes: string[];
    rows: Array<{ adminUserId: string; codeHash: string }>;
}> {
    const uniqueCodes = new Set<string>();
    while (uniqueCodes.size < ADMIN_RECOVERY_CODE_COUNT) {
        uniqueCodes.add(formatRecoveryCode(crypto.randomBytes(RECOVERY_CODE_BYTES).toString('hex').toUpperCase()));
    }
    const codes = [...uniqueCodes];
    const rows = await Promise.all(codes.map(async (code) => ({
        adminUserId,
        codeHash: await bcrypt.hash(normalizeAdminRecoveryCode(code), RECOVERY_BCRYPT_ROUNDS),
    })));
    return { codes, rows };
}

export async function findMatchingAdminRecoveryCode<T extends { codeHash: string }>(
    codes: T[],
    candidate: string,
): Promise<T | null> {
    const normalized = normalizeAdminRecoveryCode(candidate);
    if (!/^[A-F0-9]{16}$/.test(normalized)) return null;
    // Compare every active hash so response time does not disclose a match
    // position in the recovery-code set.
    const results = await Promise.all(codes.map(async (code) => ({
        code,
        valid: await bcrypt.compare(normalized, code.codeHash),
    })));
    return results.find((entry) => entry.valid)?.code ?? null;
}
