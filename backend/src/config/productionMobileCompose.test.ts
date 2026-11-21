import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repositoryRoot = resolve(__dirname, '../../..');
const compose = readFileSync(resolve(repositoryRoot, 'docker-compose.prod.yml'), 'utf8');
const productionExample = readFileSync(resolve(repositoryRoot, '.env.production.example'), 'utf8');

function serviceBlock(serviceName: string): string {
    const marker = `  ${serviceName}:\n`;
    const start = compose.indexOf(marker);
    if (start < 0) throw new Error(`Missing Compose service: ${serviceName}`);
    const remainder = compose.slice(start + marker.length);
    const nextService = remainder.search(/^ {2}[A-Za-z0-9_-]+:\s*$/m);
    return nextService < 0 ? remainder : remainder.slice(0, nextService);
}

/** Every MOBILE_* variable a runtime module reads from its environment. */
function mobileVariablesReadBy(relativePath: string): string[] {
    const source = readFileSync(resolve(__dirname, '..', relativePath), 'utf8');
    const names = new Set<string>();
    for (const match of source.matchAll(/\b(?:environment|process\.env)\.(MOBILE_[A-Z0-9_]+)\b/g)) names.add(match[1]);
    // Provider variable lists (e.g. `const apnsNames = [...]`) are read via anyPresent().
    for (const list of source.matchAll(/const \w+Names = \[([\s\S]*?)\]/g)) {
        for (const match of list[1].matchAll(/'(MOBILE_[A-Z0-9_]+)'/g)) names.add(match[1]);
    }
    return [...names].filter((name) => !name.startsWith('MOBILE_E2E_')).sort();
}

describe('production mobile runtime configuration', () => {
    const pushVariables = mobileVariablesReadBy('config/mobilePushConfig.ts');
    const attachmentVariables = mobileVariablesReadBy('services/mobileAttachmentRuntime.ts');

    it('discovers the variables the mobile runtime actually reads', () => {
        expect(pushVariables).toContain('MOBILE_PUSH_ENABLED');
        expect(pushVariables).toContain('MOBILE_PUSH_APNS_PRIVATE_KEY');
        expect(pushVariables).toContain('MOBILE_PUSH_FCM_PRIVATE_KEY');
        expect(attachmentVariables).toEqual(expect.arrayContaining([
            'MOBILE_ATTACHMENT_PROVIDER',
            'MOBILE_ATTACHMENT_UPLOAD_ORIGIN',
            'MOBILE_ATTACHMENT_UPLOAD_HOSTS',
            'MOBILE_ATTACHMENT_CAPABILITY_SECRET',
        ]));
    });

    it.each(['backend', 'worker'])('passes every mobile push and attachment variable through to the %s with an inert default', (service) => {
        const block = serviceBlock(service);
        for (const name of [...pushVariables, ...attachmentVariables]) {
            const expected = name === 'MOBILE_PUSH_ENABLED'
                ? `${name}: \${${name}:-false}`
                : `${name}: \${${name}:-}`;
            expect(block, `${service} must pass ${name} through`).toContain(expected);
        }
        expect(block).toContain('CLAMAV_HOST: clamav');
    });

    it('documents every mobile push and attachment variable without real values', () => {
        for (const name of [...pushVariables, ...attachmentVariables]) {
            const expected = name === 'MOBILE_PUSH_ENABLED' ? `${name}=false` : `${name}=`;
            expect(productionExample.split(/\r?\n/), `.env.production.example must document ${name}`).toContain(expected);
        }
    });
});
