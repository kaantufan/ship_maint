import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const prismaRoot = path.resolve(__dirname, '../../prisma');

describe('mobile auth migration contract', () => {
    it('adds tenant-composite mobile device and push ownership without editing the baseline', () => {
        const migrations = fs.readdirSync(path.join(prismaRoot, 'migrations'))
            .filter((entry) => entry.includes('mobile_auth_device'));
        expect(migrations).toHaveLength(1);
        const sql = fs.readFileSync(path.join(prismaRoot, 'migrations', migrations[0], 'migration.sql'), 'utf8');
        expect(sql).toContain('CREATE TABLE "mobile_devices"');
        expect(sql).toContain('CREATE TABLE "mobile_push_tokens"');
        expect(sql).toContain('"tokenCiphertext" TEXT NOT NULL');
        expect(sql).not.toContain('"token" TEXT NOT NULL');
        expect(sql).toContain('FOREIGN KEY ("userId", "companyId")');
        expect(sql).toContain('FOREIGN KEY ("deviceId", "companyId")');
        expect(sql).toContain('UNIQUE INDEX "mobile_devices_id_companyId_key"');
        expect(sql).toContain('UNIQUE INDEX "mobile_push_tokens_deviceId_platform_key"');
    });
});
