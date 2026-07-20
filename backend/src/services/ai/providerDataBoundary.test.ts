import { describe, expect, it } from 'vitest';
import {
    prepareProviderData,
    resolveProviderDataBoundaryPolicy,
    type ProviderDataBoundaryPolicy,
} from './providerDataBoundary';

describe('providerDataBoundary', () => {
    const externalChat = resolveProviderDataBoundaryPolicy('openai', 'chat');

    it('masks high-confidence PII and secrets before external transmission', () => {
        const input = [
            'Email: engineer@example.com',
            'phone=+90 532 123 45 67',
            'backup: 415-555-0199',
            'Authorization: Bearer bearer-secret-value',
            'Authorization: Basic dXNlcjpwYXNzd29yZA==',
            'api_key="api-secret-value"',
            'password=hunter2-secret',
            '"AWS_SECRET_ACCESS_KEY": "aws-secret-value"',
            'DATABASE_URL=postgres://db-user:db-password@db.internal/neryth',
            'REDIS_URL="redis://:redis-password@cache.internal:6379"',
            'JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123',
            'OpenAI sk-proj-abcdefghijklmnopqrstuvwxyz012345',
        ].join('\n');

        const result = prepareProviderData(input, externalChat);

        for (const sentinel of [
            'engineer@example.com',
            '+90 532 123 45 67',
            '415-555-0199',
            'bearer-secret-value',
            'dXNlcjpwYXNzd29yZA==',
            'api-secret-value',
            'hunter2-secret',
            'aws-secret-value',
            'db-password',
            'redis-password',
            'eyJhbGciOiJIUzI1NiJ9',
            'sk-proj-abcdefghijklmnopqrstuvwxyz012345',
        ]) {
            expect(result).not.toContain(sentinel);
        }
        expect(result.match(/\[REDACTED:[a-f0-9]{16}\]/g)?.length).toBeGreaterThanOrEqual(12);
        expect(result).toMatch(/Authorization: Bearer \[REDACTED:[a-f0-9]{16}\]/);
        expect(result).toMatch(/Authorization: Basic \[REDACTED:[a-f0-9]{16}\]/);
    });

    it('masks labeled personnel names and employee identifiers before external transmission', () => {
        const input = [
            'Technician: Ayşe Yılmaz',
            'employeeId=EMP-00421',
            'Personnel Name: Mehmet Can Kaya',
            'assignedToId: usr_01J4Z8NQ6M5V2K7R9T3W',
            'Completed by: Zeynep Demir',
            'Technician Name: Elif Aksoy inspected pump P-101',
            'full_name="John Michael Smith"',
            'Personel ID: PRS-9087',
            'Teknisyen: Çağrı Öztürk',
        ].join('\n');

        const result = prepareProviderData(input, externalChat);

        for (const sentinel of [
            'Ayşe Yılmaz',
            'EMP-00421',
            'Mehmet Can Kaya',
            'usr_01J4Z8NQ6M5V2K7R9T3W',
            'Zeynep Demir',
            'Elif Aksoy',
            'John Michael Smith',
            'PRS-9087',
            'Çağrı Öztürk',
        ]) {
            expect(result).not.toContain(sentinel);
        }
        expect(result.match(/\[REDACTED:[a-f0-9]{16}\]/g)).toHaveLength(9);
        expect(result).toContain('inspected pump P-101');
    });

    it('masks personnel names and identifiers in contextual prose', () => {
        const input = [
            'Ask technician Ayşe Yılmaz to inspect pump P-101.',
            'The work order was assigned to John Michael Smith for Main Engine maintenance.',
            'Employee ID EMP-00421 completed the inspection.',
            'Tamamlayan Çağrı Öztürk, bearing 6205-2RS değişimini kaydetti.',
        ].join('\n');

        const result = prepareProviderData(input, externalChat);

        for (const sentinel of [
            'Ayşe Yılmaz',
            'John Michael Smith',
            'EMP-00421',
            'Çağrı Öztürk',
        ]) {
            expect(result).not.toContain(sentinel);
        }
        expect(result).toContain('pump P-101');
        expect(result).toContain('Main Engine maintenance');
        expect(result).toContain('bearing 6205-2RS');
    });

    it.each(['chat', 'embedding'] as const)(
        'masks maritime and lowercase personnel identity for external %s transmission',
        operation => {
            const policy = resolveProviderDataBoundaryPolicy('openai', operation);
            const input = [
                'Chief Engineer Kaan Tufan inspected pump P-101',
                'Crew member Ece Demir completed the inspection',
                'crew_id=CRW-007 signed off work order WO-12',
                'technician ayşe yılmaz inspected pump P-101',
            ].join('\n');

            const result = prepareProviderData(input, policy);

            for (const sentinel of ['Kaan Tufan', 'Ece Demir', 'CRW-007', 'ayşe yılmaz']) {
                expect(result).not.toContain(sentinel);
            }
            expect(result.match(/\[REDACTED:[a-f0-9]{16}\]/g)).toHaveLength(4);
            expect(result).toContain('pump P-101');
            expect(result).toContain('work order WO-12');
        },
    );

    it('masks narrowly structured maritime personnel names and identifiers', () => {
        const input = [
            'Chief Engineer: Kaan Tufan',
            'Crew member=Ece Demir',
            'Chief Engineer ID: CE-009',
            'crew-member-id=CRW-007',
            'Chief Engineer Full Name: Deniz Kaya',
            'crew_member_name=Selin Aksoy',
        ].join('\n');

        const result = prepareProviderData(input, externalChat);

        for (const sentinel of [
            'Kaan Tufan',
            'Ece Demir',
            'CE-009',
            'CRW-007',
            'Deniz Kaya',
            'Selin Aksoy',
        ]) {
            expect(result).not.toContain(sentinel);
        }
        expect(result.match(/\[REDACTED:[a-f0-9]{16}\]/g)).toHaveLength(6);
    });

    it('does not mistake role actions or company and equipment context for personnel names', () => {
        const input = [
            'Company: Neryth Maritime',
            'company_id=company-maritime-01',
            'Facility: MV Bosphorus',
            'facility_id=facility-vessel-07',
            'System: Main Engine',
            'system_id=system-main-engine-01',
            'Asset: Cooling Pump P-101',
            'asset_id=AST-404',
            'Part: bearing 6205-2RS',
            'part_id=PART-6205',
            'Chief Engineer inspected Main Engine ME-01',
            'Crew member completed checklist CL-7',
            'technician inspected pump P-101',
            'Technician Main Engine inspected auxiliary system AUX-2',
            'Technician Cooling Pump checked bearing 6205-2RS',
        ].join('\n');

        expect(prepareProviderData(input, externalChat)).toBe(input);
    });

    it('preserves company, facility and technical identifiers while masking personnel identity', () => {
        const input = [
            'Company: Neryth Maritime',
            'companyId=company-maritime-01',
            'Facility: MV Bosphorus',
            'facilityId=facility-vessel-07',
            'System: Main Engine',
            'Asset: Cooling Pump P-101',
            'Part: bearing 6205-2RS',
            'Technician ID: TECH-771',
            'Technician Name: Elif Aksoy',
        ].join('\n');

        const result = prepareProviderData(input, externalChat);

        for (const operationalContext of [
            'Neryth Maritime',
            'company-maritime-01',
            'MV Bosphorus',
            'facility-vessel-07',
            'Main Engine',
            'Cooling Pump P-101',
            'bearing 6205-2RS',
        ]) {
            expect(result).toContain(operationalContext);
        }
        expect(result).not.toContain('TECH-771');
        expect(result).not.toContain('Elif Aksoy');
    });

    it('masks apostrophes inside double-quoted JSON credentials without consuming delimiters', () => {
        const input = '{"password":"don\'tsharethis","asset":"P-101"}';
        const result = prepareProviderData(input, externalChat);

        expect(result).not.toContain("don'tsharethis");
        expect(result).toContain('"asset":"P-101"');
        expect(result.match(/\[REDACTED:[a-f0-9]{16}\]/g)).toHaveLength(1);
    });

    it('does not accept a same-quote closer followed by more JSON credential value characters', () => {
        const input = '{"password":"very"remainingSecret","asset":"P-101"}';
        const result = prepareProviderData(input, externalChat);

        expect(result).not.toContain('very"remainingSecret');
        expect(result).not.toContain('remainingSecret');
        expect(result).toContain('"asset":"P-101"');
        expect(result.match(/\[REDACTED:[a-f0-9]{16}\]/g)).toHaveLength(1);
    });

    it('does not accept an apostrophe as a single-quote closer when the value continues', () => {
        const input = "password='don'tsharethis'; asset=P-101";
        const result = prepareProviderData(input, externalChat);

        expect(result).not.toContain("don'tsharethis");
        expect(result).toContain('; asset=P-101');
        expect(result).toMatch(/password='\[REDACTED:[a-f0-9]{16}\]'/);
    });

    it('masks apostrophes inside unquoted credential assignments', () => {
        const result = prepareProviderData(
            "password=don'tsharethis asset=P-101 bearing=6205-2RS",
            externalChat,
        );

        expect(result).not.toContain("don'tsharethis");
        expect(result).toContain('asset=P-101 bearing=6205-2RS');
    });

    it('masks multi-word unquoted credentials through a trustworthy assignment boundary', () => {
        const password = ['correct', 'horse', 'battery', 'staple'].join(' ');
        const passphrase = ['violet', 'river', 'sunset'].join(' ');
        const input = `password: ${password} asset=P-101\npassphrase=${passphrase}; bearing=6205-2RS`;
        const result = prepareProviderData(input, externalChat);

        for (const segment of [...password.split(' '), ...passphrase.split(' ')]) {
            expect(result).not.toContain(segment);
        }
        expect(result).toContain(' asset=P-101');
        expect(result).toContain('; bearing=6205-2RS');
        expect(result.match(/\[REDACTED:[a-f0-9]{16}\]/g)).toHaveLength(2);
    });

    it('masks JSON credentials containing escaped quotes and backslashes', () => {
        const escapedQuoteSecret = 'verySecret"remainingSecret';
        const escapedBackslashSecret = 'path\\remainingSecret';
        const input = JSON.stringify({
            password: escapedQuoteSecret,
            api_key: escapedBackslashSecret,
            asset: 'P-101',
        });
        const result = prepareProviderData(input, externalChat);

        expect(result).not.toContain('verySecret');
        expect(result).not.toContain('remainingSecret');
        expect(result).not.toContain('path');
        expect(result).toContain('"asset":"P-101"');
        expect(result.match(/\[REDACTED:[a-f0-9]{16}\]/g)).toHaveLength(2);
    });

    it('uses the opening quote type for single-quoted credential values', () => {
        const input = 'password=\'very"secret\'; asset=P-101; bearing=6205-2RS';
        const result = prepareProviderData(input, externalChat);

        expect(result).not.toContain('very"secret');
        expect(result).toContain('asset=P-101; bearing=6205-2RS');
        expect(result).toMatch(/password='\[REDACTED:[a-f0-9]{16}\]'/);
    });

    it('fails safe for malformed or unclosed quoted credential values', () => {
        const input = 'password="unterminated-secret\nInspect pump P-101 and bearing 6205-2RS';
        const result = prepareProviderData(input, externalChat);

        expect(result).not.toContain('unterminated-secret');
        expect(result).toContain('Inspect pump P-101 and bearing 6205-2RS');
        expect(result).toMatch(/password="\[REDACTED:[a-f0-9]{16}\]"\n/);
    });

    it('uses stable per-process placeholders without retaining the original value', () => {
        const result = prepareProviderData(
            'engineer@example.com then engineer@example.com',
            externalChat,
        );
        const placeholders = result.match(/\[REDACTED:[a-f0-9]{16}\]/g) ?? [];

        expect(placeholders).toHaveLength(2);
        expect(new Set(placeholders).size).toBe(1);
        expect(result).not.toContain('engineer@example.com');
    });

    it('preserves ordinary maintenance terminology and operational asset identifiers', () => {
        const input = 'Inspect pump P-101, bearing 6205-2RS, 24 VDC relay, API 610 seal and torque to 45 Nm.';

        expect(prepareProviderData(input, externalChat)).toBe(input);
    });

    it('normalizes control characters and caps provider-bound data', () => {
        const policy = resolveProviderDataBoundaryPolicy('openai', 'embedding', { maxLength: 32 });
        const result = prepareProviderData('pump\u0000manual\r\n' + 'x'.repeat(100), policy);

        expect(result).not.toContain('\u0000');
        expect(result).not.toContain('\r');
        expect(result).toHaveLength(32);
        expect(result.endsWith('[TRUNCATED]')).toBe(true);
    });

    it('normalizes Unicode compatibility forms and removes format characters before masking', () => {
        const obfuscatedEmail = 'ｅｎｇｉｎｅｅｒ\u200B＠ｅｘａｍｐｌｅ．ｃｏｍ';
        const obfuscatedToken = 'ｓｋ－ｐｒｏｊ－ａｂｃｄｅｆｇｈｉｊ\u2060ｋｌｍｎｏｐｑｒｓｔｕｖｗｘｙｚ０１２３４５';
        const fullwidthPhone = 'ｐｈｏｎｅ：＋９０ ５３２ １２３ ４５ ６７';
        const result = prepareProviderData(
            `${obfuscatedEmail}\n${obfuscatedToken}\n${fullwidthPhone}`,
            externalChat,
        );

        expect(result).not.toContain('engineer@example.com');
        expect(result).not.toContain('sk-proj-abcdefghijklmnopqrstuvwxyz012345');
        expect(result).not.toContain('+90 532 123 45 67');
        expect(result).not.toContain('\u200B');
        expect(result).not.toContain('\u2060');
        expect(result.match(/\[REDACTED:[a-f0-9]{16}\]/g)).toHaveLength(3);
    });

    it('bypasses masking only for verified loopback Ollama endpoints', () => {
        const local = resolveProviderDataBoundaryPolicy('ollama', 'chat', {
            ollamaBaseUrl: 'http://127.0.0.1:11434',
        });
        const localhost = resolveProviderDataBoundaryPolicy('ollama', 'chat', {
            ollamaBaseUrl: 'http://localhost:11434',
        });
        const remote = resolveProviderDataBoundaryPolicy('ollama', 'chat', {
            ollamaBaseUrl: 'http://10.0.0.25:11434',
        });
        const unspecified = resolveProviderDataBoundaryPolicy('ollama', 'chat');
        const external = resolveProviderDataBoundaryPolicy('anthropic', 'chat');
        const input = 'Contact engineer@example.com about pump P-101.';

        expect(local.transmissionMode).toBe('local-ollama');
        expect(prepareProviderData(input, local)).toContain('engineer@example.com');
        expect(localhost.transmissionMode).toBe('local-ollama');
        expect(remote.transmissionMode).toBe('external-masked');
        expect(prepareProviderData(input, remote)).not.toContain('engineer@example.com');
        expect(unspecified.transmissionMode).toBe('external-masked');
        expect(external.transmissionMode).toBe('external-masked');
        expect(prepareProviderData(input, external)).not.toContain('engineer@example.com');
    });

    it('classifies Anthropic embedding fallback by the actual backend', () => {
        const external = resolveProviderDataBoundaryPolicy('anthropic', 'embedding', {
            anthropicEmbeddingBackend: 'openai',
        });
        const local = resolveProviderDataBoundaryPolicy('anthropic', 'embedding', {
            anthropicEmbeddingBackend: 'ollama',
            ollamaBaseUrl: 'http://[::1]:11434',
        });
        const remoteOllama = resolveProviderDataBoundaryPolicy('anthropic', 'embedding', {
            anthropicEmbeddingBackend: 'ollama',
            ollamaBaseUrl: 'http://192.168.1.50:11434',
        });

        expect(external.destinationProvider).toBe('openai');
        expect(external.transmissionMode).toBe('external-masked');
        expect(local.destinationProvider).toBe('ollama');
        expect(local.transmissionMode).toBe('local-ollama');
        expect(remoteOllama.destinationProvider).toBe('ollama');
        expect(remoteOllama.transmissionMode).toBe('external-masked');
    });

    it('issues frozen opaque policies and rejects forged or derived objects', () => {
        expect(Object.isFrozen(externalChat)).toBe(true);
        expect(Reflect.set(externalChat as unknown as Record<string, unknown>, 'transmissionMode', 'local-ollama'))
            .toBe(false);

        const fullyForged = {
            configuredProvider: 'openai',
            destinationProvider: 'openai',
            operation: 'chat',
            transmissionMode: 'external-masked',
            maxLength: 16_000,
        } as unknown as ProviderDataBoundaryPolicy;
        const mutatedClone = {
            ...externalChat,
            transmissionMode: 'local-ollama',
        } as unknown as ProviderDataBoundaryPolicy;

        expect(() => prepareProviderData('engineer@example.com', fullyForged)).toThrow(
            'Untrusted provider data boundary policy',
        );
        expect(() => prepareProviderData('engineer@example.com', mutatedClone)).toThrow(
            'Untrusted provider data boundary policy',
        );
    });

    it('truncates without splitting Unicode code points', () => {
        const policy = resolveProviderDataBoundaryPolicy('openai', 'chat', { maxLength: 16 });
        const result = prepareProviderData('🔧'.repeat(30), policy);

        expect(Array.from(result)).toHaveLength(16);
        expect(Buffer.from(result).toString('utf8')).toBe(result);
        expect(result.endsWith('[TRUNCATED]')).toBe(true);
    });

    it('fails closed for unsupported runtime policies and invalid limits', () => {
        expect(() => resolveProviderDataBoundaryPolicy('unknown' as 'openai', 'chat')).toThrow(
            'Unsupported AI provider boundary policy',
        );
        expect(() => resolveProviderDataBoundaryPolicy('openai', 'chat', { maxLength: 0 })).toThrow(
            'Invalid provider data boundary length',
        );
    });
});
