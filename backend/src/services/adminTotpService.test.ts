import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { generateSync } from 'otplib';

describe('adminTotpService', () => {
    const encryptionKey = 'a'.repeat(64);

    beforeEach(() => {
        process.env.SECRET_ENCRYPTION_KEY = encryptionKey;
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-08-25T06:30:15.000Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
        delete process.env.SECRET_ENCRYPTION_KEY;
    });

    it('fails closed instead of persisting plaintext when the dedicated encryption key is missing', async () => {
        delete process.env.SECRET_ENCRYPTION_KEY;
        const { createAdminTotpEnrollment } = await import('./adminTotpService');
        expect(() => createAdminTotpEnrollment('admin@neryth.test')).toThrow(/SECRET_ENCRYPTION_KEY/);
    });

    it('creates a 30-second six-digit authenticator enrollment and encrypts the stored secret', async () => {
        const { createAdminTotpEnrollment, decryptAdminTotpSecret } = await import('./adminTotpService');
        const enrollment = createAdminTotpEnrollment('owner@neryth.com');

        expect(enrollment.secret).toMatch(/^[A-Z2-7]{32}$/);
        expect(enrollment.encryptedSecret).toMatch(/^enc:v1:/);
        expect(enrollment.encryptedSecret).not.toContain(enrollment.secret);
        expect(decryptAdminTotpSecret(enrollment.encryptedSecret)).toBe(enrollment.secret);
        expect(enrollment.otpauthUrl).toContain('otpauth://totp/');
        expect(new URL(enrollment.otpauthUrl).searchParams.get('issuer')).toBe('Neryth Admin');
        expect(enrollment.otpauthUrl).toContain('period=30');
        expect(enrollment.otpauthUrl).toContain('digits=6');
    });

    it('rejects legacy plaintext authenticator secrets even when they contain valid Base32', async () => {
        const { decryptAdminTotpSecret, verifyAdminTotp } = await import('./adminTotpService');
        const plaintextSecret = 'JBSWY3DPEHPK3PXP';

        expect(() => decryptAdminTotpSecret(plaintextSecret)).toThrow(/not encrypted/);
        expect(verifyAdminTotp({
            token: '123456',
            encryptedSecret: plaintextSecret,
        })).toEqual({ valid: false });
    });

    it('returns the accepted time step and rejects replay of the same rotating code', async () => {
        const { createAdminTotpEnrollment, verifyAdminTotp } = await import('./adminTotpService');
        const enrollment = createAdminTotpEnrollment('owner@neryth.com');
        const token = generateSync({
            secret: enrollment.secret,
            strategy: 'totp',
            epoch: Math.floor(Date.now() / 1000),
            period: 30,
            digits: 6,
        });

        expect(token).toMatch(/^\d{6}$/);
        const first = verifyAdminTotp({ token, encryptedSecret: enrollment.encryptedSecret });
        expect(first).toEqual({ valid: true, timeStep: expect.any(Number) });
        const replay = verifyAdminTotp({
            token,
            encryptedSecret: enrollment.encryptedSecret,
            afterTimeStep: first.valid ? first.timeStep : undefined,
        });
        expect(replay).toEqual({ valid: false });
    });

    it('generates exactly 16 unique one-time recovery codes and stores bcrypt hashes only', async () => {
        const {
            ADMIN_RECOVERY_CODE_COUNT,
            createAdminRecoveryCodes,
            normalizeAdminRecoveryCode,
        } = await import('./adminTotpService');
        const recovery = await createAdminRecoveryCodes('admin-1');

        expect(ADMIN_RECOVERY_CODE_COUNT).toBe(16);
        expect(recovery.codes).toHaveLength(16);
        expect(new Set(recovery.codes).size).toBe(16);
        expect(recovery.rows).toHaveLength(16);
        expect(recovery.codes.every((code) => /^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/.test(code))).toBe(true);
        expect(JSON.stringify(recovery.rows)).not.toContain(recovery.codes[0]);
        expect(await bcrypt.compare(normalizeAdminRecoveryCode(recovery.codes[0]), recovery.rows[0].codeHash)).toBe(true);
    });

    it('checks every recovery hash without leaking match position and rejects malformed codes', async () => {
        const { findMatchingAdminRecoveryCode } = await import('./adminTotpService');
        const first = { id: 'first', codeHash: await bcrypt.hash('AAAAAAAAAAAAAAAA', 4) };
        const second = { id: 'second', codeHash: await bcrypt.hash('BBBBBBBBBBBBBBBB', 4) };

        await expect(findMatchingAdminRecoveryCode([first, second], 'BBBB-BBBB-BBBB-BBBB'))
            .resolves.toBe(second);
        await expect(findMatchingAdminRecoveryCode([first, second], 'not-a-code'))
            .resolves.toBeNull();
        await expect(findMatchingAdminRecoveryCode([], 'AAAA-AAAA-AAAA-AAAA'))
            .resolves.toBeNull();
    });
});
