import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = path.resolve(__dirname, '../../scripts/check-raw-sql-scope.cjs');
const dirs: string[] = [];

function runGuard(files: Record<string, string>): { code: number; output: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'raw-sql-guard-'));
    dirs.push(root);
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
        fs.writeFileSync(path.join(root, name), content);
    }
    try {
        const output = execFileSync(process.execPath, [SCRIPT, root], { encoding: 'utf8', stdio: 'pipe' });
        return { code: 0, output };
    } catch (error) {
        const e = error as { status: number; stdout: string; stderr: string };
        return { code: e.status, output: `${e.stdout}${e.stderr}` };
    }
}

afterEach(() => {
    while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('check-raw-sql-scope guard (TEN-04)', () => {
    const unscoped = {
        tagged: 'export const a = (db: any) => db.$queryRaw`SELECT * FROM work_orders WHERE id = ${1}`;\n',
        generic: 'export const a = (db: any) => db.$queryRaw<Array<{ id: string }>>`SELECT id FROM parts`;\n',
        executeTag: 'export const a = (db: any) => db.$executeRaw`DELETE FROM parts`;\n',
        sqlCompose: 'import { Prisma } from "@prisma/client";\nexport const f = Prisma.sql`SELECT id FROM users`;\n',
        rawCompose: 'import { Prisma } from "@prisma/client";\nexport const f = Prisma.raw("SELECT id FROM users");\n',
        callWithSql: 'export const a = (db: any, P: any) => db.$queryRaw(P.sql`SELECT 1 FROM parts`);\n',
        unsafe: 'export const a = (db: any) => db.$queryRawUnsafe("SELECT * FROM parts");\n',
    };

    it.each(Object.entries(unscoped))('fails on unscoped %s SQL', (_name, source) => {
        const result = runGuard({ 'svc.ts': source });
        expect(result.code).toBe(1);
        expect(result.output).toContain('svc.ts:');
    });

    it('passes when the query is bound to companyId', () => {
        const result = runGuard({
            'svc.ts': 'export const a = (db: any, companyId: string) => db.$queryRaw`SELECT * FROM parts WHERE "companyId" = ${companyId}`;\n',
        });
        expect(result.code).toBe(0);
    });

    it('honours the inline exemption pragma, including for tagged templates', () => {
        const result = runGuard({
            'svc.ts': '// @neryth/raw-sql-scope -- platform singleton\nexport const a = (db: any) => db.$queryRaw`SELECT 1 FROM platform_state`;\n',
        });
        expect(result.code).toBe(0);
        expect(result.output).toContain('1 exempted');
    });

    it('ignores comment lines and test files', () => {
        const result = runGuard({
            'svc.ts': '/**\n * await prisma.$queryRaw`SELECT 1 FROM parts`;\n */\nexport const a = 1;\n',
            'svc.test.ts': unscoped.tagged,
            '__tests__/x.ts': unscoped.tagged,
        });
        expect(result.code).toBe(0);
    });

    it('passes on the current source tree (every tenant-agnostic callsite is exempted with a reason)', () => {
        const output = execFileSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
        expect(output).toContain('PASS');
        expect(output).not.toContain('WARN stale allowlist');
    });
});
