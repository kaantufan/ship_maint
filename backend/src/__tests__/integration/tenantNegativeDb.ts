import type { PrismaClient } from '@prisma/client';

/**
 * The app's Prisma client, bound in beforeAll after the opt-in gate passed. Importing config/database at module
 * load would require DATABASE_URL/JWT_SECRET even for the unconfigured (skipped) run.
 */
let client: PrismaClient | undefined;

export function bindPrisma(bound: PrismaClient): void {
    client = bound;
}

export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
    get(_target, key) {
        if (!client) throw new Error('tenant negative suite: prisma used before bindPrisma()');
        return (client as unknown as Record<PropertyKey, unknown>)[key];
    },
});
