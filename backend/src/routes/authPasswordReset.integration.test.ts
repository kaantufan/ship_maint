import { createHash, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import router from './auth';
import {
    buildSecurityActionToken,
    digestSecurityActionToken,
    SECURITY_PASSWORD_RESET,
} from '../services/securityEventOutboxService';

const integrationUrl = process.env.NERYTH_PASSWORD_RESET_TEST_DATABASE_URL;

function isDisposableLoopbackUrl(value: string | undefined): value is string {
    if (!value) return false;
    try {
        const parsed = new URL(value);
        return parsed.protocol === 'postgresql:'
            && ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname)
            && /^\d+$/.test(parsed.port)
            && parsed.port !== '5432';
    } catch {
        return false;
    }
}

const integrationDescribe = isDisposableLoopbackUrl(integrationUrl) ? describe : describe.skip;

function route(path: string) {
    const layer = (router as any).stack.find((candidate: any) => (
        candidate.route?.path === path && candidate.route?.methods.post
    ));
    if (!layer) throw new Error(`Missing POST ${path} route`);
    const handlers = layer.route.stack.map((entry: any) => entry.handle);
    return async (req: any, res: any) => {
        for (const middleware of handlers.slice(0, -1)) {
            await new Promise<void>((resolve, reject) => {
                Promise.resolve(middleware(req, res, (error?: unknown) => {
                    if (error) reject(error);
                    else resolve();
                })).catch(reject);
            });
        }
        await handlers.at(-1)(req, res);
    };
}

function request(overrides: Record<string, unknown> = {}) {
    return {
        method: 'POST',
        path: '/api/auth',
        originalUrl: '/api/auth',
        ip: '127.0.0.1',
        socket: { remoteAddress: '127.0.0.1' },
        body: {},
        cookies: {},
        headers: { 'content-type': 'application/json', 'user-agent': 'Neryth reset lifecycle test' },
        ...overrides,
    };
}

function response() {
    const result: any = {
        statusCode: 200,
        body: undefined,
        cookies: new Map<string, string>(),
        status(code: number) {
            this.statusCode = code;
            return this;
        },
        json(payload: unknown) {
            this.body = payload;
            return this;
        },
        cookie(name: string, value: string) {
            this.cookies.set(name, value);
            return this;
        },
        clearCookie() {
            return this;
        },
    };
    return result;
}

integrationDescribe('password reset lifecycle against an owned disposable PostgreSQL database', () => {
    const companyId = randomUUID();
    const userId = randomUUID();
    const suffix = randomUUID();
    const email = `reset-lifecycle-${suffix}@example.test`;
    const oldPassword = 'OldPassword123';
    const newPassword = 'NewPassword123';
    let db: PrismaClient;

    beforeAll(async () => {
        if (process.env.DATABASE_URL !== integrationUrl) {
            throw new Error('Password reset integration requires DATABASE_URL to equal the named disposable URL.');
        }
        db = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
        await db.company.create({
            data: {
                id: companyId,
                name: 'Password reset lifecycle tenant',
                subdomain: `reset-lifecycle-${suffix}`,
            },
        });
        await db.user.create({
            data: {
                id: userId,
                companyId,
                email,
                name: 'Password reset lifecycle user',
                role: 'TECHNICIAN',
                status: 'APPROVED',
                emailVerified: true,
                passwordHash: await bcrypt.hash(oldPassword, 12),
            },
        });
    });

    afterAll(async () => {
        if (!db) return;
        await db.loginAttempt.deleteMany({ where: { companyId } });
        await db.notificationOutbox.deleteMany({ where: { companyId } });
        await db.deviceSession.deleteMany({ where: { companyId } });
        await db.refreshToken.deleteMany({ where: { companyId } });
        await db.user.deleteMany({ where: { companyId } });
        await db.company.deleteMany({ where: { id: companyId } });
        await expect(db.user.count({ where: { companyId } })).resolves.toBe(0);
        await expect(db.refreshToken.count({ where: { companyId } })).resolves.toBe(0);
        await expect(db.deviceSession.count({ where: { companyId } })).resolves.toBe(0);
        await expect(db.notificationOutbox.count({ where: { companyId } })).resolves.toBe(0);
        await db.$disconnect();
    });

    it('creates a real reset intent, consumes it once, revokes the prior session, and authenticates only the new password', async () => {
        const login = route('/login');
        const forgotPassword = route('/forgot-password');
        const resetPassword = route('/reset-password');
        const refresh = route('/refresh');

        const beforeResetLogin = response();
        await login(request({
            tenantId: companyId,
            body: { identifier: email, password: oldPassword },
        }), beforeResetLogin);
        expect(beforeResetLogin.statusCode).toBe(200);
        const preResetRefreshToken = beforeResetLogin.body.data.refreshToken as string;
        expect(preResetRefreshToken).toMatch(/^[a-f0-9]{128}$/);

        const forgotPasswordResponse = response();
        await forgotPassword(request({
            tenantId: companyId,
            body: { email },
        }), forgotPasswordResponse);
        expect(forgotPasswordResponse.statusCode).toBe(200);
        expect(forgotPasswordResponse.body).toMatchObject({ success: true });

        const afterRequest = await db.user.findUniqueOrThrow({ where: { id: userId } });
        const resetEvent = await db.notificationOutbox.findFirstOrThrow({
            where: {
                companyId,
                recipientId: userId,
                eventType: SECURITY_PASSWORD_RESET,
                invitationExpiresAt: afterRequest.passwordResetExpires!,
            },
            select: { invitationId: true, invitationExpiresAt: true, recipientEmailSnapshot: true, actionUrl: true },
        });
        expect(afterRequest.passwordResetToken).toMatch(/^[a-f0-9]{64}$/);
        expect(resetEvent.invitationId).toEqual(expect.any(String));
        expect(resetEvent.recipientEmailSnapshot).toBeNull();
        expect(resetEvent.actionUrl).toBe('/');

        // The route created the intent and expiry. This derives its bearer only
        // from that durable reset state, then proves the stored route digest.
        const resetToken = buildSecurityActionToken({
            purpose: 'password-reset',
            companyId,
            userId,
            subjectId: userId,
            intentId: resetEvent.invitationId!,
            expiresAt: resetEvent.invitationExpiresAt!,
        });
        expect(digestSecurityActionToken(resetToken)).toBe(afterRequest.passwordResetToken);

        const resetResponse = response();
        await resetPassword(request({
            body: { token: resetToken, newPassword },
        }), resetResponse);
        expect(resetResponse.statusCode).toBe(200);
        expect(resetResponse.body).toMatchObject({ success: true });

        const afterReset = await db.user.findUniqueOrThrow({ where: { id: userId } });
        expect(afterReset.passwordResetToken).toBeNull();
        expect(afterReset.passwordResetExpires).toBeNull();
        expect(await bcrypt.compare(newPassword, afterReset.passwordHash)).toBe(true);
        expect(await bcrypt.compare(oldPassword, afterReset.passwordHash)).toBe(false);

        const storedPreResetRefresh = await db.refreshToken.findUniqueOrThrow({
            where: { token: createHash('sha256').update(preResetRefreshToken).digest('hex') },
        });
        expect(storedPreResetRefresh.revokedAt).toBeInstanceOf(Date);
        expect(await db.deviceSession.count({
            where: { companyId, userId, isActive: true },
        })).toBe(0);

        const revokedRefreshResponse = response();
        await refresh(request({ body: { refreshToken: preResetRefreshToken } }), revokedRefreshResponse);
        expect(revokedRefreshResponse.statusCode).toBe(401);

        const oldPasswordLogin = response();
        await login(request({
            tenantId: companyId,
            body: { identifier: email, password: oldPassword },
        }), oldPasswordLogin);
        expect(oldPasswordLogin.statusCode).toBe(401);

        const newPasswordLogin = response();
        await login(request({
            tenantId: companyId,
            body: { identifier: email, password: newPassword },
        }), newPasswordLogin);
        expect(newPasswordLogin.statusCode).toBe(200);
        expect(newPasswordLogin.body).toMatchObject({ success: true });

        const replayResponse = response();
        await resetPassword(request({
            body: { token: resetToken, newPassword: 'AnotherPassword123' },
        }), replayResponse);
        expect(replayResponse.statusCode).toBe(400);
        expect(replayResponse.body).toMatchObject({
            error: { code: 'RESET_TOKEN_INVALID_OR_EXPIRED' },
        });
    });
});
