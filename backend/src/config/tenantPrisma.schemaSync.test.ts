import fs from 'fs';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./database', () => ({ prisma: { $extends: vi.fn() } }));

import { TENANT_SCOPED_MODELS } from './tenantPrisma';

/** Models that carry companyId but are deliberately NOT auto-scoped, with the reason. */
const UNSCOPED_WITH_COMPANY_ID: Record<string, string> = {
    loginattempt: 'companyId is nullable (attempts for an unknown tenant); base client only',
};
/** Models listed although they have no companyId column, with the reason. */
const SCOPED_WITHOUT_COMPANY_ID: Record<string, string> = {
    godauditlog: 'platform audit log; listing it makes every tenant-client query on it fail',
};

function modelsWithCompanyId(): Set<string> {
    const schema = fs.readFileSync(path.resolve(__dirname, '../../prisma/schema.prisma'), 'utf8');
    const result = new Set<string>();
    for (const [, name, body] of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
        if (/^\s+companyId\s/m.test(body)) result.add(name.toLowerCase());
    }
    return result;
}

describe('tenant-scoped model list matches the Prisma schema', () => {
    const schemaModels = modelsWithCompanyId();

    it('finds the models (guards the parser itself)', () => {
        expect(schemaModels.size).toBeGreaterThan(80);
        expect(schemaModels).toContain('workorder');
    });

    it('scopes every model that has a companyId column', () => {
        const missing = [...schemaModels].filter(
            (model) => !TENANT_SCOPED_MODELS.has(model) && !(model in UNSCOPED_WITH_COMPANY_ID),
        );
        // A new model with companyId must be added to TENANT_SCOPED_MODELS (config/tenantPrisma.ts),
        // or to UNSCOPED_WITH_COMPANY_ID above with the reason it must stay unscoped.
        expect(missing).toEqual([]);
    });

    it('lists no model without a companyId column unless documented', () => {
        const stray = [...TENANT_SCOPED_MODELS].filter(
            (model) => !schemaModels.has(model) && !(model in SCOPED_WITHOUT_COMPANY_ID),
        );
        expect(stray).toEqual([]);
    });

    it('keeps the documented exceptions true to the schema', () => {
        for (const model of Object.keys(UNSCOPED_WITH_COMPANY_ID)) expect(schemaModels).toContain(model);
        for (const model of Object.keys(SCOPED_WITHOUT_COMPANY_ID)) expect(schemaModels).not.toContain(model);
    });
});
