import { describe, expect, it } from 'vitest';
import { __adminAuditInternals } from './adminAuditService';

describe('adminAuditService', () => {
    it('redacts secrets and sensitive payload keys recursively', () => {
        const result = __adminAuditInternals.redact({ email: 'a@example.test', passwordHash: 'secret', nested: { accessToken: 'token' } });
        expect(result).toEqual({ email: 'a@example.test', passwordHash: '[REDACTED]', nested: { accessToken: '[REDACTED]' } });
    });
});
