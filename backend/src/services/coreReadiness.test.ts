import { beforeEach, describe, expect, it, vi } from 'vitest';

const defaultMocks = vi.hoisted(() => ({
    queryDatabase: vi.fn(),
    isRevocationStoreAvailable: vi.fn(),
}));

vi.mock('../config/database', () => ({
    prisma: { $queryRaw: defaultMocks.queryDatabase },
}));
vi.mock('./cacheInvalidator', () => ({
    isRedisRevocationStoreAvailable: defaultMocks.isRevocationStoreAvailable,
}));

import { isCoreRequestPlaneReady } from './coreReadiness';

describe('isCoreRequestPlaneReady', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        defaultMocks.queryDatabase.mockResolvedValue([{ '?column?': 1 }]);
        defaultMocks.isRevocationStoreAvailable.mockReturnValue(true);
    });

    it('uses the production database and revocation probes by default', async () => {
        await expect(isCoreRequestPlaneReady()).resolves.toBe(true);
        expect(defaultMocks.queryDatabase).toHaveBeenCalledOnce();
        expect(defaultMocks.isRevocationStoreAvailable).toHaveBeenCalledOnce();
    });

    it('reports ready only when the database and revocation authority are healthy', async () => {
        const queryDatabase = vi.fn().mockResolvedValue(undefined);
        const isRevocationStoreAvailable = vi.fn().mockReturnValue(true);

        await expect(isCoreRequestPlaneReady({
            queryDatabase,
            isRevocationStoreAvailable,
        })).resolves.toBe(true);

        expect(queryDatabase).toHaveBeenCalledTimes(1);
        expect(isRevocationStoreAvailable).toHaveBeenCalledTimes(1);
    });

    it('fails closed when the revocation authority is unavailable', async () => {
        await expect(isCoreRequestPlaneReady({
            queryDatabase: vi.fn().mockResolvedValue(undefined),
            isRevocationStoreAvailable: vi.fn().mockReturnValue(false),
        })).resolves.toBe(false);
    });

    it('fails closed without consulting revocation state when the database probe fails', async () => {
        const isRevocationStoreAvailable = vi.fn().mockReturnValue(true);

        await expect(isCoreRequestPlaneReady({
            queryDatabase: vi.fn().mockRejectedValue(new Error('database unavailable')),
            isRevocationStoreAvailable,
        })).resolves.toBe(false);

        expect(isRevocationStoreAvailable).not.toHaveBeenCalled();
    });
});
