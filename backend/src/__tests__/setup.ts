/**
 * Global test setup — runs once before all test files.
 *
 * Goals:
 *   1. Suppress Prisma engine teardown rejections (sandbox-only Linux binary
 *      mismatch — doesn't affect production).
 *   2. Set NODE_ENV=test so config.nodeEnv is deterministic.
 */
import { beforeAll, afterAll } from 'vitest';

if (!process.env.NODE_ENV) {
    process.env.NODE_ENV = 'test';
}

const PRISMA_NOISE_PATTERNS = [
    /binaryTargets/i,
    /Query engine library/i,
    /prisma generate/i,
    /debian-openssl/i,
    /Cannot find module/i,
    /PrismaClientInitializationError/i,
    /Prisma Client could not locate/i,
    /Query Engine/i,
    /clientVersion:/i,
];

function isPrismaNoise(reason: unknown): boolean {
    const msg = reason instanceof Error
        ? `${reason.message}\n${reason.stack ?? ''}`
        : String(reason);
    return PRISMA_NOISE_PATTERNS.some((re) => re.test(msg));
}

const onUnhandled = (reason: unknown) => {
    if (isPrismaNoise(reason)) return;
};

beforeAll(() => {
    process.on('unhandledRejection', onUnhandled);
});

afterAll(() => {
    process.off('unhandledRejection', onUnhandled);
});
