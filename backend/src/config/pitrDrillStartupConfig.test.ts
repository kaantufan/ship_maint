import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const originalEnv = process.env;

afterEach(() => {
    process.env = originalEnv;
});

describe('PITR recovered application startup contract', () => {
    it('generates an owner-only env accepted by the real production startup validator', async () => {
        const directory = mkdtempSync(resolve(tmpdir(), 'neryth-pitr-app-env-'));
        const output = resolve(directory, 'app.env');
        try {
            const library = resolve(__dirname, '../../../scripts/lib/pitr-app-env.sh');
            const generated = spawnSync('bash', ['-c', [
                'set -euo pipefail',
                'source "$1"',
                'write_pitr_app_env "$2" postgres neryth',
            ].join('; '), 'pitr-env-test', library, output], { encoding: 'utf8' });
            expect(generated.status, `${generated.stdout}\n${generated.stderr}`).toBe(0);
            expect(statSync(output).mode & 0o777).toBe(0o600);

            const env = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map((line) => {
                const separator = line.indexOf('=');
                return [line.slice(0, separator), line.slice(separator + 1)];
            }));
            process.env = { ...originalEnv, ...env };
            vi.resetModules();
            const { validateConfig } = await import('./index');

            expect(() => validateConfig()).not.toThrow();
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });
});
