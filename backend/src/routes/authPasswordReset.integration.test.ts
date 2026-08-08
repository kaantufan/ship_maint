import { createHash, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma, PrismaClient } from '@prisma/client';
import router from './auth';
import {
    buildSecurityActionToken,
    digestSecurityActionToken,
    SECURITY_PASSWORD_RESET,
} from '../services/securityEventOutboxService';

const DISPOSABLE_DATABASE = 'neryth_reset_test';
const DISPOSABLE_USER = 'neryth_reset_test';
const DISPOSABLE_ACK = 'NERYTH_DISPOSABLE_PASSWORD_RESET';
const DISPOSABLE_COMMENT_PREFIX = 'NERYTH_DISPOSABLE_PASSWORD_RESET:';
const SENTINEL_PATTERN = /^[a-f0-9]{64}$/;

type DisposableDatabaseGuard = {
    url: string;
    expectedComment: string;
};

type DatabaseIdentity = {
    databaseName: string;
    currentUser: string;
    serverVersion: string;
    databaseComment: string | null;
};

function validateDisposableDatabaseEnvironment(env: NodeJS.ProcessEnv): DisposableDatabaseGuard | null {
    const url = env.NERYTH_PASSWORD_RESET_TEST_DATABASE_URL;
    const sentinel = env.NERYTH_PASSWORD_RESET_TEST_SENTINEL;

    if (!url
        || env.DATABASE_URL !== url
        || env.DIRECT_URL !== url
        || env.NERYTH_PASSWORD_RESET_TEST_ACK !== DISPOSABLE_ACK
        || !sentinel
        || !SENTINEL_PATTERN.test(sentinel)) {
        return null;
    }

    try {
        const parsed = new URL(url);
        const query = [...parsed.searchParams.entries()];
        const hasOnlyPublicSchema = query.length === 1
            && query[0][0] === 'schema'
            && query[0][1] === 'public';

        if (parsed.protocol !== 'postgresql:'
            || parsed.hostname !== '127.0.0.1'
            || !/^\d+$/.test(parsed.port)
            || parsed.port === '5432'
            || parsed.port === '5433'
            || parsed.pathname !== `/${DISPOSABLE_DATABASE}`
            || parsed.username !== DISPOSABLE_USER
            || !hasOnlyPublicSchema) {
            return null;
        }

        return { url, expectedComment: `${DISPOSABLE_COMMENT_PREFIX}${sentinel}` };
    } catch {
        return null;
    }
}

function matchesDatabaseIdentity(identity: DatabaseIdentity | null, expectedComment: string): boolean {
    return identity?.databaseName === DISPOSABLE_DATABASE
        && identity.currentUser === DISPOSABLE_USER
        && identity.databaseComment === expectedComment
        && identity.serverVersion.trim().length > 0;
}

async function readDatabaseIdentity(db: PrismaClient): Promise<DatabaseIdentity | null> {
    const rows = await db.$queryRaw<DatabaseIdentity[]>(Prisma.sql`
        SELECT
            current_database() AS "databaseName",
            current_user AS "currentUser",
            current_setting('server_version') AS "serverVersion",
            shobj_description(
                (SELECT oid FROM pg_database WHERE datname = current_database()),
                'pg_database'
            ) AS "databaseComment"
    `);
    return rows[0] ?? null;
}

const disposableDatabaseGuard = validateDisposableDatabaseEnvironment(process.env);
const integrationDescribe = disposableDatabaseGuard ? describe : describe.skip;
const lifecycleOnly = process.env.NERYTH_PASSWORD_RESET_LIFECYCLE_ONLY === 'NERYTH_GUARDED_RELEASE'
    && process.env.NERYTH_GUARDED_TEST_NETWORK === 'NERYTH_DISPOSABLE_RELEASE'
    && Boolean(disposableDatabaseGuard);

if (!lifecycleOnly) describe('password reset disposable database guard', () => {
    const sentinel = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const url = `postgresql://${DISPOSABLE_USER}:password@127.0.0.1:55432/${DISPOSABLE_DATABASE}?schema=public`;
    const validEnvironment: NodeJS.ProcessEnv = {
        DATABASE_URL: url,
        DIRECT_URL: url,
        NERYTH_PASSWORD_RESET_TEST_DATABASE_URL: url,
        NERYTH_PASSWORD_RESET_TEST_ACK: DISPOSABLE_ACK,
        NERYTH_PASSWORD_RESET_TEST_SENTINEL: sentinel,
    };

    it('accepts only the fully attested disposable environment', () => {
        expect(validateDisposableDatabaseEnvironment(validEnvironment)).toEqual({
            url,
            expectedComment: `${DISPOSABLE_COMMENT_PREFIX}${sentinel}`,
        });
    });

    it.each([
        ['localhost', `postgresql://${DISPOSABLE_USER}:password@localhost:55432/${DISPOSABLE_DATABASE}?schema=public`],
        ['IPv6 loopback', `postgresql://${DISPOSABLE_USER}:password@[::1]:55432/${DISPOSABLE_DATABASE}?schema=public`],
        ['default PostgreSQL port', `postgresql://${DISPOSABLE_USER}:password@127.0.0.1:5432/${DISPOSABLE_DATABASE}?schema=public`],
        ['development tunnel port', `postgresql://${DISPOSABLE_USER}:password@127.0.0.1:5433/${DISPOSABLE_DATABASE}?schema=public`],
        ['wrong database', `postgresql://${DISPOSABLE_USER}:password@127.0.0.1:55432/another_database?schema=public`],
        ['wrong user', `postgresql://another_user:password@127.0.0.1:55432/${DISPOSABLE_DATABASE}?schema=public`],
        ['unsafe query parameters', `postgresql://${DISPOSABLE_USER}:password@127.0.0.1:55432/${DISPOSABLE_DATABASE}?schema=public&connection_limit=1`],
    ])('rejects %s before any fixture can be created', (_reason, unsafeUrl) => {
        expect(validateDisposableDatabaseEnvironment({ ...validEnvironment,
            DATABASE_URL: unsafeUrl,
            DIRECT_URL: unsafeUrl,
            NERYTH_PASSWORD_RESET_TEST_DATABASE_URL: unsafeUrl,
        })).toBeNull();
    });

    it.each([
        ['absent acknowledgement', { NERYTH_PASSWORD_RESET_TEST_ACK: undefined }],
        ['wrong acknowledgement', { NERYTH_PASSWORD_RESET_TEST_ACK: 'I_ACKNOWLEDGE' }],
        ['absent sentinel', { NERYTH_PASSWORD_RESET_TEST_SENTINEL: undefined }],
        ['malformed sentinel', { NERYTH_PASSWORD_RESET_TEST_SENTINEL: 'NOT-LOWERCASE-HEX' }],
        ['DATABASE_URL mismatch', { DATABASE_URL: `${url}&different=database` }],
        ['DIRECT_URL mismatch', { DIRECT_URL: `${url}&different=direct` }],
    ])('rejects %s before any connection or fixture mutation', (_reason, override) => {
        expect(validateDisposableDatabaseEnvironment({ ...validEnvironment, ...override })).toBeNull();
    });

    it.each<DatabaseIdentity | null>([
        null,
        { databaseName: DISPOSABLE_DATABASE, currentUser: DISPOSABLE_USER, serverVersion: '16.4', databaseComment: null },
        { databaseName: DISPOSABLE_DATABASE, currentUser: DISPOSABLE_USER, serverVersion: '16.4', databaseComment: `${DISPOSABLE_COMMENT_PREFIX}${'f'.repeat(64)}` },
        { databaseName: DISPOSABLE_DATABASE, currentUser: DISPOSABLE_USER, serverVersion: '16.4', databaseComment: `${DISPOSABLE_COMMENT_PREFIX}not-a-sentinel` },
        { databaseName: 'another_database', currentUser: DISPOSABLE_USER, serverVersion: '16.4', databaseComment: `${DISPOSABLE_COMMENT_PREFIX}${sentinel}` },
        { databaseName: DISPOSABLE_DATABASE, currentUser: 'another_user', serverVersion: '16.4', databaseComment: `${DISPOSABLE_COMMENT_PREFIX}${sentinel}` },
        { databaseName: DISPOSABLE_DATABASE, currentUser: DISPOSABLE_USER, serverVersion: '', databaseComment: `${DISPOSABLE_COMMENT_PREFIX}${sentinel}` },
    ])('rejects an absent, wrong, or incomplete database attestation', (identity) => {
        expect(matchesDatabaseIdentity(identity, `${DISPOSABLE_COMMENT_PREFIX}${sentinel}`)).toBe(false);
    });
});

type TestRequest = {
    method: string;
    path: string;
    originalUrl: string;
    ip: string;
    socket: { remoteAddress: string };
    body: unknown;
    cookies: Record<string, string>;
    headers: Record<string, string>;
    [key: string]: unknown;
};

type TestResponse = {
    statusCode: number;
    body: unknown;
    cookies: Map<string, string>;
    status(code: number): TestResponse;
    json(payload: unknown): TestResponse;
    cookie(name: string, value: string): TestResponse;
    clearCookie(): TestResponse;
};

type TestRouteHandler = (
    req: TestRequest,
    res: TestResponse,
    next: (error?: unknown) => void,
) => unknown | Promise<unknown>;

type RouterLayer = {
    route?: {
        path: string;
        methods: Record<string, boolean>;
        stack: Array<{ handle: TestRouteHandler }>;
    };
};

type RouterWithStack = {
    stack: RouterLayer[];
};

function route(path: string) {
    const layer = (router as unknown as RouterWithStack).stack.find((candidate) => (
        candidate.route?.path === path && candidate.route?.methods.post
    ));
    const matchedRoute = layer?.route;
    if (!matchedRoute) throw new Error(`Missing POST ${path} route`);
    const handlers = matchedRoute.stack.map((entry) => entry.handle);
    const routeHandler = handlers.at(-1);
    if (!routeHandler) throw new Error(`Missing handler for POST ${path} route`);
    return async (req: TestRequest, res: TestResponse) => {
        for (const middleware of handlers.slice(0, -1)) {
            await new Promise<void>((resolve, reject) => {
                Promise.resolve(middleware(req, res, (error?: unknown) => {
                    if (error) reject(error);
                    else resolve();
                })).catch(reject);
            });
        }
        await routeHandler(req, res, () => undefined);
    };
}

function request(overrides: Record<string, unknown> = {}): TestRequest {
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

function response(): TestResponse {
    const result: TestResponse = {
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
    let cleanupEligible = false;

    beforeAll(async () => {
        if (!disposableDatabaseGuard) {
            throw new Error('Password reset integration requires a fully attested disposable database environment.');
        }
        db = new PrismaClient({ datasources: { db: { url: disposableDatabaseGuard.url } } });
        const identity = await readDatabaseIdentity(db);
        if (!matchesDatabaseIdentity(identity, disposableDatabaseGuard.expectedComment)) {
            await db.$disconnect();
            throw new Error('Password reset integration refused an unattested database before fixture creation.');
        }
        // Mark cleanup eligible before the first write so a partial fixture is
        // still removed when company creation succeeds but a later setup step fails.
        cleanupEligible = true;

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
        try {
            if (!cleanupEligible) return;
            await db.loginAttempt.deleteMany({ where: { companyId } });
            await db.notificationOutbox.deleteMany({ where: { companyId } });
            await db.deviceSession.deleteMany({ where: { companyId } });
            await db.refreshToken.deleteMany({ where: { companyId } });
            await db.user.deleteMany({ where: { companyId } });
            await db.company.deleteMany({ where: { id: companyId } });
            await expect(db.loginAttempt.count({ where: { companyId } })).resolves.toBe(0);
            await expect(db.user.count({ where: { companyId } })).resolves.toBe(0);
            await expect(db.refreshToken.count({ where: { companyId } })).resolves.toBe(0);
            await expect(db.deviceSession.count({ where: { companyId } })).resolves.toBe(0);
            await expect(db.notificationOutbox.count({ where: { companyId } })).resolves.toBe(0);
            await expect(db.company.count({ where: { id: companyId } })).resolves.toBe(0);
        } finally {
            await db.$disconnect();
        }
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
        expect(
            beforeResetLogin.statusCode,
            `pre-reset login response: ${JSON.stringify(beforeResetLogin.body)}`,
        ).toBe(200);
        const preResetRefreshToken = (
            beforeResetLogin.body as { data: { refreshToken: string } }
        ).data.refreshToken;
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
