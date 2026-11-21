import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('cache invalidator startup contract', () => {
    it('starts revocation-authority recovery independently while keeping queues Redis-gated', () => {
        const source = fs.readFileSync(path.join(__dirname, 'index.ts'), 'utf8');
        const startupStart = source.indexOf('const redisOk = await checkRedisAvailability();');
        const invalidatorInit = source.indexOf('await initCacheInvalidator();', startupStart);
        const redisGate = source.indexOf('if (redisOk) {', startupStart);
        const queueInit = source.indexOf('initializeQueues();', startupStart);
        const redisElse = source.indexOf("logger.warn('Redis is not running", startupStart);

        expect(startupStart).toBeGreaterThan(-1);
        expect(invalidatorInit).toBeGreaterThan(startupStart);
        expect(invalidatorInit).toBeLessThan(redisGate);
        expect(queueInit).toBeGreaterThan(redisGate);
        expect(queueInit).toBeLessThan(redisElse);
    });
});
