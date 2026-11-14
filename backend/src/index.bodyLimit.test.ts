import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('global JSON body parser wiring', () => {
    const source = fs.readFileSync(path.join(__dirname, 'index.ts'), 'utf8');

    it('uses the capped pre-auth limit, never 10 MB, and translates the parser overflow error', () => {
        expect(source).not.toMatch(/express\.json\(\{\s*limit:\s*'10mb'/);
        expect(source).toMatch(
            /app\.use\(express\.json\(\{ limit: JSON_BODY_LIMIT \}\)\);\n\s*app\.use\(rejectOversizedJsonBody\);/,
        );
    });

    it('matches CORS wildcard and custom-domain origins over https only (APP-10)', () => {
        expect(source).toContain("origin.startsWith('https://') && origin.endsWith(`.${domain}`)");
        expect(source).toMatch(/parsedOrigin\.protocol === 'https:'\s*\?\s*await prisma\.tenantDomain\.findFirst/);
    });
});
