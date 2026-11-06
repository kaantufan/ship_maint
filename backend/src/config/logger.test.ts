import { describe, it, expect } from 'vitest';
import logger from './logger';

function redact(info: Record<string, unknown>) {
    return logger.format.transform({ level: 'info', [Symbol.for('level')]: 'info', ...info } as never) as unknown as Record<string, unknown>;
}

describe('logger email redaction', () => {
    it('masks emails embedded in free-form strings', () => {
        const out = redact({ message: 'Login: john.doe@example.com ok', path: 'x kaan+t@mail.example.co.uk y' });
        expect(out.message).toBe('Login: jo***@example.com ok');
        expect(out.path).toBe('x ka***@mail.example.co.uk y');
    });

    it('stays linear on attacker-controlled dotted URLs logged on every 404', () => {
        const hostile = '/api/' + 'a.'.repeat(8000) + 'x';
        const started = Date.now();
        const out = redact({ message: '404 not found', path: hostile });
        expect(Date.now() - started).toBeLessThan(250);
        expect(out.path).toBe(hostile);
    });
});
