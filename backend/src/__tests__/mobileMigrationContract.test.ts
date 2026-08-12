import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const prismaRoot = path.resolve(__dirname, '../../prisma');

describe('mobile auth migration contract', () => {
    it('adds only the additive, tenant-composite device and push ownership migration', () => {
        const migrations = fs.readdirSync(path.join(prismaRoot, 'migrations')).filter((entry) => entry.includes('mobile_auth_device'));
        expect(migrations).toEqual(['20260804231000_mobile_auth_device']);
        const sql = fs.readFileSync(path.join(prismaRoot, 'migrations', migrations[0], 'migration.sql'), 'utf8');
        expect(sql).toContain('CREATE TABLE "mobile_devices"');
        expect(sql).toContain('CREATE TABLE "mobile_push_tokens"');
        expect(sql).toContain('"tokenCiphertext" TEXT NOT NULL');
        expect(sql).not.toContain('"token" TEXT NOT NULL');
        expect(sql).toMatch(/FOREIGN KEY \("deviceId", "companyId", "userId"\) REFERENCES "mobile_devices"\("id", "companyId", "userId"\)/);
    });
});
