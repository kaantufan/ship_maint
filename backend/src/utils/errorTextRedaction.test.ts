import { describe, expect, it } from 'vitest';
import { sanitizeErrorText } from './errorTextRedaction';

describe('sanitizeErrorText secret pairs', () => {
    it.each([
        ['password=hun"ter2 next', 'hun', 'ter2'],
        ['api_key: ab"cd"ef', 'ab', 'cd"ef'],
        ['password: "unterminated hunter2', 'unterminated', 'hunter2'],
        ['body: {"password":"x1y2z3"}', 'x1y2z3', 'x1y2z3'],
    ])('leaves no part of the secret in %s', (input, part1, part2) => {
        const out = sanitizeErrorText(input, 2000) ?? '';
        expect(out).toContain('[REDACTED]');
        expect(out).not.toContain(part1);
        expect(out).not.toContain(part2);
    });

    it('leaves ordinary pairs alone', () => {
        expect(sanitizeErrorText('monkey: banana', 2000)).toBe('monkey: banana');
        expect(sanitizeErrorText('data: {"a":1}', 2000)).toBe('data: {"a":1}');
    });
});
