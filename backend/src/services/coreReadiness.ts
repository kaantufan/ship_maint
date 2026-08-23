import { isRedisRevocationStoreAvailable } from './cacheInvalidator';
import { prisma } from '../config/database';

export interface CoreReadinessDependencies {
    queryDatabase: () => Promise<unknown>;
    isRevocationStoreAvailable: () => boolean;
}

const defaultDependencies: CoreReadinessDependencies = {
    queryDatabase: async () => {
        await prisma.$queryRaw`SELECT 1`;
    },
    isRevocationStoreAvailable: isRedisRevocationStoreAvailable,
};

/**
 * The request plane is ready only when both durable tenant data and the
 * fail-closed access-token revocation authority are reachable.
 */
export async function isCoreRequestPlaneReady(
    dependencies: CoreReadinessDependencies = defaultDependencies,
): Promise<boolean> {
    try {
        await dependencies.queryDatabase();
        return dependencies.isRevocationStoreAvailable();
    } catch {
        return false;
    }
}
