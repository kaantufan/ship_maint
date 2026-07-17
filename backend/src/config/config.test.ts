import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Hoisted mocks ─────────────────────────────────────────────────────

const { mockPrismaBase } = vi.hoisted(() => {
    return {
        mockPrismaBase: {
            $extends: vi.fn(),
            // Array-form transaction used by tenant ownership guards.
            $transaction: vi.fn(async (ops: any) =>
                Array.isArray(ops) ? Promise.all(ops) : ops({})
            ) as any,
            // Model mocks used by tenant extension callbacks (update/delete handlers)
            user: {
                findFirst: vi.fn(),
                findFirstOrThrow: vi.fn(),
                update: vi.fn(),
                delete: vi.fn(),
            },
            facility: {
                findFirst: vi.fn(),
                findFirstOrThrow: vi.fn(),
                update: vi.fn(),
                delete: vi.fn(),
            },
            part: {
                findFirst: vi.fn(),
                findFirstOrThrow: vi.fn(),
                update: vi.fn(),
                delete: vi.fn(),
            },
        },
    };
});

vi.mock('./database', () => ({
    prisma: mockPrismaBase,
}));

vi.mock('./logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// Import tenantPrisma after mocks are registered
import { getTenantPrisma, softDelete } from './tenantPrisma';

// =====================================================================
// config/index.ts — validateConfig
// =====================================================================

describe('validateConfig', () => {
    const originalEnv = process.env;

    beforeEach(() => {
        vi.resetModules();
        // Create a copy of the env to avoid leaking state
        process.env = { ...originalEnv };
        process.env.REDIS_URL = 'redis://shared-queues:6379/0';
        process.env.REDIS_RATE_LIMIT_URL = 'redis://dedicated-rate-limit:6379/0';
    });

    afterEach(() => {
        process.env = originalEnv;
    });

    it('throws when DATABASE_URL is missing', async () => {
        process.env.DATABASE_URL = '';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).toThrow('DATABASE_URL is required');
    });

    it('throws when JWT_SECRET is missing', async () => {
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = '';

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).toThrow('JWT_SECRET is required');
    });

    it('throws when JWT_SECRET is too short', async () => {
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'short';

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).toThrow('at least 32 characters');
    });

    it('does not throw when all required config is present', async () => {
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-sufficiently-long-secret-key-32chars';

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).not.toThrow();
    });

    it('reads PORT from env', async () => {
        process.env.PORT = '4000';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.port).toBe(4000);
    });

    it('defaults PORT to 3001', async () => {
        delete process.env.PORT;
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.port).toBe(3001);
    });

    it('reads NODE_ENV from env', async () => {
        process.env.NODE_ENV = 'production';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.nodeEnv).toBe('production');
    });

    it('defaults NODE_ENV to development', async () => {
        delete process.env.NODE_ENV;
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.nodeEnv).toBe('development');
    });

    it('reads JWT_ACCESS_EXPIRES_IN from env', async () => {
        process.env.JWT_ACCESS_EXPIRES_IN = '30m';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.jwtAccessExpiresIn).toBe('30m');
    });

    it('defaults JWT_ACCESS_EXPIRES_IN to 15m', async () => {
        delete process.env.JWT_ACCESS_EXPIRES_IN;
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.jwtAccessExpiresIn).toBe('15m');
    });

    it('reads MAX_FILE_SIZE from env', async () => {
        process.env.MAX_FILE_SIZE = '5242880';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.maxFileSize).toBe(5242880);
    });

    it('defaults MAX_FILE_SIZE to 10MB', async () => {
        delete process.env.MAX_FILE_SIZE;
        delete process.env.MAX_FILE_SIZE_MB;
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.maxFileSize).toBe(10485760);
    });

    it('reads MAX_FILE_SIZE_MB and converts it to bytes', async () => {
        process.env.MAX_FILE_SIZE = '';
        process.env.MAX_FILE_SIZE_MB = '52';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.maxFileSize).toBe(52 * 1024 * 1024);
    });

    it('prefers byte-based MAX_FILE_SIZE over MAX_FILE_SIZE_MB', async () => {
        process.env.MAX_FILE_SIZE = '5242880';
        process.env.MAX_FILE_SIZE_MB = '52';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.maxFileSize).toBe(5242880);
    });

    it('rejects invalid or non-positive file-size values safely', async () => {
        process.env.MAX_FILE_SIZE = '-1';
        process.env.MAX_FILE_SIZE_MB = 'not-a-number';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.maxFileSize).toBe(10485760);
    });

    it('falls back to MAX_FILE_SIZE_MB when MAX_FILE_SIZE is invalid', async () => {
        process.env.MAX_FILE_SIZE = 'invalid';
        process.env.MAX_FILE_SIZE_MB = '1.5';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.maxFileSize).toBe(1.5 * 1024 * 1024);
    });

    it('reads S3 config from env', async () => {
        process.env.S3_BUCKET = 'my-bucket';
        process.env.S3_REGION = 'us-west-2';
        process.env.S3_ENDPOINT = 'https://s3.example.com';
        process.env.S3_ACCESS_KEY_ID = 'AKID';
        process.env.S3_SECRET_ACCESS_KEY = 'SECRET';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.s3.bucket).toBe('my-bucket');
        expect(config.s3.region).toBe('us-west-2');
        expect(config.s3.endpoint).toBe('https://s3.example.com');
        expect(config.s3.accessKeyId).toBe('AKID');
        expect(config.s3.secretAccessKey).toBe('SECRET');
    });

    it('supports production S3 credential aliases', async () => {
        delete process.env.S3_ACCESS_KEY_ID;
        delete process.env.S3_SECRET_ACCESS_KEY;
        process.env.S3_ACCESS_KEY = 'LEGACY_AKID';
        process.env.S3_SECRET_KEY = 'LEGACY_SECRET';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.s3.accessKeyId).toBe('LEGACY_AKID');
        expect(config.s3.secretAccessKey).toBe('LEGACY_SECRET');
    });

    it('prefers standard S3 credential names over aliases', async () => {
        process.env.S3_ACCESS_KEY_ID = 'STANDARD_AKID';
        process.env.S3_SECRET_ACCESS_KEY = 'STANDARD_SECRET';
        process.env.S3_ACCESS_KEY = 'LEGACY_AKID';
        process.env.S3_SECRET_KEY = 'LEGACY_SECRET';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.s3.accessKeyId).toBe('STANDARD_AKID');
        expect(config.s3.secretAccessKey).toBe('STANDARD_SECRET');
    });

    it('sets cookieSecure true in production', async () => {
        process.env.NODE_ENV = 'production';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.cookieSecure).toBe(true);
    });

    it('sets cookieSecure false in development', async () => {
        process.env.NODE_ENV = 'development';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.cookieSecure).toBe(false);
    });

    it('provides correct default allowedFileTypes', async () => {
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.allowedFileTypes).toContain('application/pdf');
        expect(config.allowedFileTypes).toContain('image/jpeg');
        expect(config.allowedFileTypes).toContain('image/png');
        expect(config.allowedFileTypes).toContain('image/webp');
        expect(config.allowedFileTypes.length).toBe(6);
    });

    it('reads APP_URL from env', async () => {
        process.env.APP_URL = 'https://app.example.com';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.appUrl).toBe('https://app.example.com');
    });

    it('defaults APP_URL to localhost:5173 when env var is empty', async () => {
        process.env.APP_URL = '';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-valid-secret-key-1234';

        const { config } = await import('./index');
        expect(config.appUrl).toBe('http://localhost:5173');
    });

    it('accepts a JWT_SECRET of at least 32 characters', async () => {
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-sufficiently-long-secret-key-32chars'; // >= 32

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).not.toThrow();
    });

    it('rejects JWT_SECRET of 15 characters', async () => {
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = '123456789012345'; // 15

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).toThrow('at least 32 characters');
    });

    it('fails closed in production when dedicated admin secrets are missing', async () => {
        process.env.NODE_ENV = 'production';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-sufficiently-long-secret-key-32chars';
        process.env.TURNSTILE_SECRET_KEY = 'turnstile-secret';
        process.env.TURNSTILE_EXPECTED_HOSTNAME = 'admin.neryth.com';
        process.env.TURNSTILE_EXPECTED_ACTION = 'admin-login';

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).toThrow('ADMIN_JWT_SECRET must be set');
    });

    it('fails closed in production when the dedicated rate-limit Redis URL is missing', async () => {
        process.env.NODE_ENV = 'production';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-sufficiently-long-secret-key-32chars';
        delete process.env.REDIS_RATE_LIMIT_URL;

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).toThrow('REDIS_RATE_LIMIT_URL must reference a dedicated Redis');
    });

    it('rejects reusing the BullMQ Redis URL for production rate limits', async () => {
        process.env.NODE_ENV = 'production';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-sufficiently-long-secret-key-32chars';
        process.env.REDIS_RATE_LIMIT_URL = process.env.REDIS_URL;

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).toThrow('valid dedicated redis://');
    });

    it('compares effective Redis endpoints rather than credentials, DB or omitted default port', async () => {
        process.env.NODE_ENV = 'production';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-sufficiently-long-secret-key-32chars';
        process.env.REDIS_URL = 'redis://shared-redis';
        process.env.REDIS_RATE_LIMIT_URL = 'redis://:other-password@shared-redis:6379/12';

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).toThrow('valid dedicated redis://');
    });

    it('treats a terminal DNS dot as the same preliminary Redis endpoint', async () => {
        process.env.NODE_ENV = 'production';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-sufficiently-long-secret-key-32chars';
        process.env.REDIS_URL = 'redis://shared-redis:6379/0';
        process.env.REDIS_RATE_LIMIT_URL = 'redis://shared-redis.:6379/8';

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).toThrow('valid dedicated redis://');
    });

    it('rejects ambiguous numeric IPv4 syntax in the dedicated Redis URL', async () => {
        process.env.NODE_ENV = 'production';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-sufficiently-long-secret-key-32chars';
        process.env.REDIS_RATE_LIMIT_URL = 'redis://127.1:6379/0';

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).toThrow('valid dedicated redis://');
    });

    it.each([
        'redis://dedicated:6380/0?path=%2Frun%2Fredis.sock',
        'redis://dedicated:6380/0?tls=false',
        'rediss://dedicated:6380/0?rejectUnauthorized=false',
        'redis://dedicated:6380/0#socket-override',
    ])('rejects dedicated Redis URL option overrides in production: %s', async (redisUrl) => {
        process.env.NODE_ENV = 'production';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-sufficiently-long-secret-key-32chars';
        process.env.REDIS_RATE_LIMIT_URL = redisUrl;

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).toThrow('valid dedicated redis://');
    });

    it('compares the dedicated URL to REDIS_HOST and REDIS_PORT when REDIS_URL is absent', async () => {
        process.env.NODE_ENV = 'production';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-sufficiently-long-secret-key-32chars';
        delete process.env.REDIS_URL;
        process.env.REDIS_HOST = 'shared-redis';
        process.env.REDIS_PORT = '6381';
        process.env.REDIS_RATE_LIMIT_URL = 'redis://shared-redis:6381/4';

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).toThrow('valid dedicated redis://');
    });

    it('compares REDIS_HOST and REDIS_PORT even when REDIS_URL points to a decoy', async () => {
        process.env.NODE_ENV = 'production';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-sufficiently-long-secret-key-32chars';
        process.env.REDIS_URL = 'redis://decoy:6379/0';
        process.env.REDIS_HOST = 'actual-shared';
        process.env.REDIS_PORT = '6381';
        process.env.REDIS_RATE_LIMIT_URL = 'redis://actual-shared:6381/4';

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).toThrow('valid dedicated redis://');
    });

    it('accepts production admin security configuration when secrets are dedicated', async () => {
        process.env.NODE_ENV = 'production';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-sufficiently-long-secret-key-32chars';
        process.env.ADMIN_JWT_SECRET = 'a-dedicated-admin-jwt-secret-32chars';
        process.env.ADMIN_SESSION_HMAC_SECRET = 'a-dedicated-admin-hmac-secret-32chars';
        process.env.SECRET_ENCRYPTION_KEY = 'a-dedicated-data-encryption-key-32chars';
        process.env.TURNSTILE_SECRET_KEY = 'turnstile-secret';
        process.env.TURNSTILE_EXPECTED_HOSTNAME = 'admin.neryth.com';
        process.env.TURNSTILE_EXPECTED_ACTION = 'admin-login';

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).not.toThrow();
    });

    it('fails closed in production when the data-encryption key is missing', async () => {
        process.env.NODE_ENV = 'production';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-sufficiently-long-secret-key-32chars';
        process.env.ADMIN_JWT_SECRET = 'a-dedicated-admin-jwt-secret-32chars';
        process.env.ADMIN_SESSION_HMAC_SECRET = 'a-dedicated-admin-hmac-secret-32chars';
        process.env.TURNSTILE_SECRET_KEY = 'turnstile-secret';
        process.env.TURNSTILE_EXPECTED_HOSTNAME = 'admin.neryth.com';
        process.env.TURNSTILE_EXPECTED_ACTION = 'admin-login';
        delete process.env.SECRET_ENCRYPTION_KEY;
        delete process.env.ENCRYPTION_KEY;

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).toThrow('SECRET_ENCRYPTION_KEY must be set');
    });

    it('rejects reusing an authentication secret as the data-encryption key', async () => {
        process.env.NODE_ENV = 'production';
        process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
        process.env.JWT_SECRET = 'a-sufficiently-long-secret-key-32chars';
        process.env.ADMIN_JWT_SECRET = 'a-dedicated-admin-jwt-secret-32chars';
        process.env.ADMIN_SESSION_HMAC_SECRET = 'a-dedicated-admin-hmac-secret-32chars';
        process.env.SECRET_ENCRYPTION_KEY = process.env.JWT_SECRET;
        process.env.TURNSTILE_SECRET_KEY = 'turnstile-secret';
        process.env.TURNSTILE_EXPECTED_HOSTNAME = 'admin.neryth.com';
        process.env.TURNSTILE_EXPECTED_ACTION = 'admin-login';

        const { validateConfig } = await import('./index');
        expect(() => validateConfig()).toThrow('must be independent');
    });
});

// =====================================================================
// tenantPrisma.ts — getTenantPrisma
// =====================================================================

describe('getTenantPrisma', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('calls $extends on the base prisma client', () => {
        mockPrismaBase.$extends.mockReturnValue({ mocked: true });

        const result = getTenantPrisma('company-123');

        expect(mockPrismaBase.$extends).toHaveBeenCalledTimes(1);
        expect(result).toEqual({ mocked: true });
    });

    it('passes a query configuration with $allModels to $extends', () => {
        mockPrismaBase.$extends.mockImplementation((config: any) => config);

        const extensionConfig = getTenantPrisma('company-abc') as any;

        expect(extensionConfig).toHaveProperty('query');
        expect(extensionConfig.query).toHaveProperty('$allModels');
    });

    it('extension config contains all required query interceptors', () => {
        mockPrismaBase.$extends.mockImplementation((config: any) => config);

        const extensionConfig = getTenantPrisma('company-xyz') as any;
        const allModels = extensionConfig.query.$allModels;

        expect(allModels).toHaveProperty('findMany');
        expect(allModels).toHaveProperty('findFirst');
        expect(allModels).toHaveProperty('findUnique');
        expect(allModels).toHaveProperty('count');
        expect(allModels).toHaveProperty('aggregate');
        expect(allModels).toHaveProperty('groupBy');
        expect(allModels).toHaveProperty('update');
        expect(allModels).toHaveProperty('updateMany');
        expect(allModels).toHaveProperty('delete');
        expect(allModels).toHaveProperty('deleteMany');
        expect(allModels).toHaveProperty('create');
        expect(allModels).toHaveProperty('createMany');
    });

    // Test the actual interceptor logic by capturing and invoking the callbacks
    describe('query interceptor behavior', () => {
        let allModels: any;

        beforeEach(() => {
            vi.clearAllMocks();
            mockPrismaBase.$extends.mockImplementation((config: any) => config);
            const extensionConfig = getTenantPrisma('tenant-001') as any;
            allModels = extensionConfig.query.$allModels;
        });

        it('findMany injects companyId for tenant-scoped models', async () => {
            const mockQuery = vi.fn(async (args: any) => []);
            const args = { where: { name: 'Test' } };

            await allModels.findMany({ model: 'User', args, query: mockQuery });

            expect(args.where).toHaveProperty('companyId', 'tenant-001');
            expect(mockQuery).toHaveBeenCalledWith(args);
        });

        it('findMany adds deletedAt:null for soft-delete models', async () => {
            const mockQuery = vi.fn(async (args: any) => []);
            const args = { where: { name: 'Test' } };

            await allModels.findMany({ model: 'User', args, query: mockQuery });

            expect(args.where).toHaveProperty('deletedAt', null);
        });

        it('findMany respects _includeDeleted flag', async () => {
            const mockQuery = vi.fn(async (args: any) => []);
            const args = { where: { name: 'Test', _includeDeleted: true } } as any;

            await allModels.findMany({ model: 'User', args, query: mockQuery });

            expect(args.where).not.toHaveProperty('_includeDeleted');
            expect(args.where).not.toHaveProperty('deletedAt');
        });

        it('findMany does not inject companyId for non-scoped models', async () => {
            const mockQuery = vi.fn(async (args: any) => []);
            const args = { where: { name: 'Test' } };

            await allModels.findMany({ model: 'Company', args, query: mockQuery });

            expect(args.where).not.toHaveProperty('companyId');
        });

        it('findFirst injects companyId for tenant-scoped models', async () => {
            const mockQuery = vi.fn(async (args: any) => null);
            const args = { where: {} };

            await allModels.findFirst({ model: 'Facility', args, query: mockQuery });

            expect(args.where).toHaveProperty('companyId', 'tenant-001');
        });

        it('findFirst adds deletedAt:null for soft-delete models', async () => {
            const mockQuery = vi.fn(async (args: any) => null);
            const args = { where: {} };

            await allModels.findFirst({ model: 'Facility', args, query: mockQuery });

            expect(args.where).toHaveProperty('deletedAt', null);
        });

        it('findUnique blocks cross-tenant access', async () => {
            mockPrismaBase.user.findFirst.mockResolvedValue(null);
            const mockQuery = vi.fn();
            const args = { where: { id: 'x' } };

            const result = await allModels.findUnique({ model: 'User', args, query: mockQuery });

            expect(result).toBeNull();
            expect(mockPrismaBase.user.findFirst).toHaveBeenCalledWith({
                where: { id: 'x', companyId: 'tenant-001', deletedAt: null },
            });
        });

        it('findUnique allows same-tenant access', async () => {
            const record = { id: 'x', companyId: 'tenant-001', deletedAt: null };
            mockPrismaBase.user.findFirst.mockResolvedValue(record);
            const mockQuery = vi.fn();
            const args = { where: { id: 'x' } };

            const result = await allModels.findUnique({ model: 'User', args, query: mockQuery });

            expect(result).toEqual(record);
        });

        it('findUnique blocks soft-deleted records', async () => {
            mockPrismaBase.user.findFirst.mockResolvedValue(null);
            const mockQuery = vi.fn();
            const args = { where: { id: 'x' } };

            const result = await allModels.findUnique({ model: 'User', args, query: mockQuery });

            expect(result).toBeNull();
        });

        it('findUnique stays tenant-scoped when select omits companyId', async () => {
            mockPrismaBase.user.findFirst.mockResolvedValue({ id: 'x' });
            const args = { where: { id: 'x' }, select: { id: true } };

            const result = await allModels.findUnique({
                model: 'User',
                args,
                query: vi.fn(),
            });

            expect(result).toEqual({ id: 'x' });
            expect(mockPrismaBase.user.findFirst).toHaveBeenCalledWith({
                where: { id: 'x', companyId: 'tenant-001', deletedAt: null },
                select: { id: true },
            });
        });

        it('findUnique flattens compound unique selectors for findFirst', async () => {
            mockPrismaBase.user.findFirst.mockResolvedValue({ id: 'x' });
            const args = {
                where: {
                    username_companyId: {
                        username: 'technician',
                        companyId: 'different-tenant',
                    },
                },
            };

            await allModels.findUnique({ model: 'User', args, query: vi.fn() });

            expect(mockPrismaBase.user.findFirst).toHaveBeenCalledWith({
                where: {
                    username: 'technician',
                    companyId: 'tenant-001',
                    deletedAt: null,
                },
            });
        });

        it('findUnique passes through for non-scoped models', async () => {
            const record = { id: 'c1', name: 'Some Company' };
            const mockQuery = vi.fn(async () => record);
            const args = { where: { id: 'c1' } };

            const result = await allModels.findUnique({ model: 'Company', args, query: mockQuery });

            expect(result).toEqual(record);
        });

        it('count injects companyId for tenant-scoped models', async () => {
            const mockQuery = vi.fn(async () => 5);
            const args = { where: {} };

            await allModels.count({ model: 'WorkOrder', args, query: mockQuery });

            expect(args.where).toHaveProperty('companyId', 'tenant-001');
        });

        it('count adds deletedAt:null for soft-delete models', async () => {
            const mockQuery = vi.fn(async () => 5);
            const args = { where: {} };

            await allModels.count({ model: 'WorkOrder', args, query: mockQuery });

            expect(args.where).toHaveProperty('deletedAt', null);
        });

        it('create injects companyId into data for scoped models', async () => {
            const mockQuery = vi.fn(async (args: any) => ({ id: 'new', ...args.data }));
            const args = { data: { name: 'New Facility' } } as any;

            await allModels.create({ model: 'Facility', args, query: mockQuery });

            expect(args.data).toHaveProperty('companyId', 'tenant-001');
        });

        it('create does not inject companyId for non-scoped models', async () => {
            const mockQuery = vi.fn(async (args: any) => ({ id: 'new' }));
            const args = { data: { name: 'Company' } } as any;

            await allModels.create({ model: 'Company', args, query: mockQuery });

            expect(args.data).not.toHaveProperty('companyId');
        });

        it('createMany injects companyId into array data', async () => {
            const mockQuery = vi.fn(async () => ({ count: 2 }));
            const args = { data: [{ name: 'A' }, { name: 'B' }] } as any;

            await allModels.createMany({ model: 'Notification', args, query: mockQuery });

            expect(args.data[0]).toHaveProperty('companyId', 'tenant-001');
            expect(args.data[1]).toHaveProperty('companyId', 'tenant-001');
        });

        it('createMany injects companyId into single data object', async () => {
            const mockQuery = vi.fn(async () => ({ count: 1 }));
            const args = { data: { name: 'Single' } } as any;

            await allModels.createMany({ model: 'Notification', args, query: mockQuery });

            expect(args.data).toHaveProperty('companyId', 'tenant-001');
        });

        it('updateMany injects companyId into where clause', async () => {
            const mockQuery = vi.fn(async () => ({ count: 3 }));
            const args = { where: { status: 'OPEN' }, data: { status: 'CLOSED' } };

            await allModels.updateMany({ model: 'WorkOrder', args, query: mockQuery });

            expect(args.where).toHaveProperty('companyId', 'tenant-001');
        });

        it('deleteMany injects companyId into where clause', async () => {
            const mockQuery = vi.fn(async () => ({ count: 1 }));
            const args = { where: { id: 'del-1' } };

            await allModels.deleteMany({ model: 'Notification', args, query: mockQuery });

            expect(args.where).toHaveProperty('companyId', 'tenant-001');
        });

        it('update verifies record belongs to tenant before updating', async () => {
            // New behavior: ownership check + mutation are wrapped in $transaction (R2).
            // findFirstOrThrow resolves → $transaction succeeds → update result returned.
            mockPrismaBase.user.findFirstOrThrow.mockResolvedValue({ id: 'u1' });
            mockPrismaBase.user.update.mockResolvedValue({ id: 'u1', updated: true });
            const mockQuery = vi.fn(async (args: any) => mockPrismaBase.user.update(args));
            const args = { where: { id: 'u1' }, data: { name: 'Updated' } };

            const result = await allModels.update({ model: 'User', args, query: mockQuery });

            // findFirstOrThrow must have been called with tenant + soft-delete filter
            expect(mockPrismaBase.user.findFirstOrThrow).toHaveBeenCalledWith({
                where: { id: 'u1', companyId: 'tenant-001', deletedAt: null },
                select: { id: true },
            });
            // $transaction must have been used (not a direct findFirst+query sequence)
            expect(mockPrismaBase.$transaction).toHaveBeenCalledOnce();
            expect(result).toEqual({ id: 'u1', updated: true });
        });

        it('update throws when record belongs to different tenant', async () => {
            // findFirstOrThrow rejects (Prisma P2025) → $transaction propagates the error
            mockPrismaBase.user.findFirstOrThrow.mockRejectedValue(
                Object.assign(new Error('Record not found or access denied for tenant'), { code: 'P2025' })
            );
            const mockQuery = vi.fn();
            const args = { where: { id: 'u-foreign' }, data: { name: 'Hack' } };

            await expect(
                allModels.update({ model: 'User', args, query: mockQuery })
            ).rejects.toThrow(/access denied|not found/i);
        });

        it('delete verifies record belongs to tenant before deleting', async () => {
            // New behavior: ownership check + delete wrapped in $transaction (R2).
            mockPrismaBase.user.findFirstOrThrow.mockResolvedValue({ id: 'u-del' });
            mockPrismaBase.user.delete.mockResolvedValue({ id: 'u-del' });
            const mockQuery = vi.fn(async (args: any) => mockPrismaBase.user.delete(args));
            const args = { where: { id: 'u-del' } };

            await allModels.delete({ model: 'User', args, query: mockQuery });

            expect(mockPrismaBase.user.findFirstOrThrow).toHaveBeenCalledWith({
                where: { id: 'u-del', companyId: 'tenant-001' },
                select: { id: true },
            });
            expect(mockPrismaBase.$transaction).toHaveBeenCalledOnce();
        });

        it('delete throws when record belongs to different tenant', async () => {
            mockPrismaBase.user.findFirstOrThrow.mockRejectedValue(
                Object.assign(new Error('Record not found or access denied for tenant'), { code: 'P2025' })
            );
            const mockQuery = vi.fn();
            const args = { where: { id: 'u-foreign-del' } };

            await expect(
                allModels.delete({ model: 'User', args, query: mockQuery })
            ).rejects.toThrow(/access denied|not found/i);
        });

        it('aggregate injects companyId for scoped models', async () => {
            const mockQuery = vi.fn(async () => ({ _count: 10 }));
            const args = { where: {} };

            await allModels.aggregate({ model: 'Part', args, query: mockQuery });

            expect(args.where).toHaveProperty('companyId', 'tenant-001');
        });

        it('groupBy injects companyId for scoped models', async () => {
            const mockQuery = vi.fn(async () => []);
            const args = { where: {}, by: ['status'] };

            await allModels.groupBy({ model: 'WorkOrder', args, query: mockQuery });

            expect(args.where).toHaveProperty('companyId', 'tenant-001');
        });
    });
});

// =====================================================================
// tenantPrisma.ts — softDelete
// =====================================================================

describe('softDelete', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('calls update with deletedAt on the model', async () => {
        const mockUpdate = vi.fn().mockResolvedValue({ id: 'record-1', deletedAt: new Date() });
        const mockExtended = { facility: { update: mockUpdate } };
        mockPrismaBase.$extends.mockReturnValue(mockExtended);

        await softDelete('facility', 'record-1', 'comp-sd');

        expect(mockUpdate).toHaveBeenCalledWith({
            where: { id: 'record-1' },
            data: { deletedAt: expect.any(Date) },
        });
    });
});
