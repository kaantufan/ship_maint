import { describe, expect, it } from 'vitest';
import { safeExternalUrl, safeNavigationPath } from './safeNavigation';

const ORIGIN = 'https://app.neryth.example';

describe('safeNavigationPath', () => {
    it.each([
        'https://evil.example/work-orders',
        'http://evil.example/work-orders',
        'javascript:alert(1)',
        'data:text/html,payload',
        '//evil.example/work-orders',
        '///evil.example/work-orders',
        '/\\evil.example/work-orders',
        '/%2f%2fevil.example/work-orders',
        '/%252f%252fevil.example/work-orders',
        '/%5c%5cevil.example/work-orders',
        '/%255c%255cevil.example/work-orders',
        '/work-orders/..//evil.example/work-orders',
        '/%2e%2e//evil.example/work-orders',
    ])('rejects external or separator-confused target %s', (target) => {
        expect(safeNavigationPath(target, ORIGIN)).toBeNull();
    });

    it.each([
        '/work-orders\u0000/1',
        '/work-orders\u007f/1',
        '/work-orders\u0085/1',
        '/work-orders/%00/1',
        '/work-orders/%2500/1',
        '/work-orders/%7f/1',
        '/work-orders/%c2%85/1',
        '/work-orders/%',
        '/work-orders/%zz',
        '/work-orders/%e0%a4%a',
    ])('rejects raw, encoded, or malformed control payload %s', (target) => {
        expect(safeNavigationPath(target, ORIGIN)).toBeNull();
    });

    it.each([
        '/constructor',
        '/work-orders/constructor/1',
        '/work-orders/CONSTRUCTOR/1',
        '/work-orders/%63onstructor/1',
        '/__proto__',
        '/work-orders/%5f%5fproto%5f%5f',
        '/prototype',
        '/work-orders/%70rototype/1',
    ])('rejects prototype-chain path segment %s', (target) => {
        expect(safeNavigationPath(target, ORIGIN)).toBeNull();
    });

    it.each([
        ['/work-orders/123', '/work-orders/123'],
        ['/work-orders/123?tab=parts#used', '/work-orders/123?tab=parts#used'],
        ['/work-orders/../purchase-orders/42', '/purchase-orders/42'],
        ['/manuals/Alfa%20Laval?view=reader', '/manuals/Alfa%20Laval?view=reader'],
        ['/search?q=100%25', '/search?q=100%25'],
        ['/search?returnTo=%2Fwork-orders', '/search?returnTo=%2Fwork-orders'],
        ['/manuals#chapter%2Fsection', '/manuals#chapter%2Fsection'],
        ['/search?q=https%3A%2F%2Fdocs.example.com', '/search?q=https%3A%2F%2Fdocs.example.com'],
        ['/search?q=C%3A%5Cmanuals', '/search?q=C%3A%5Cmanuals'],
    ])('returns canonical same-origin path %s', (target, expected) => {
        expect(safeNavigationPath(target, ORIGIN)).toBe(expected);
    });

    it('normalizes the configured origin before comparing origins', () => {
        expect(safeNavigationPath('/work-orders/1', `${ORIGIN}/`)).toBe('/work-orders/1');
    });

    it.each([null, undefined, 1, {}, '', 'work-orders/1'])(
        'rejects non-path value %s',
        (target) => {
            expect(safeNavigationPath(target, ORIGIN)).toBeNull();
        },
    );
});

describe('safeExternalUrl', () => {
    it.each([
        ['https://docs.example.com/cert.pdf', 'https://docs.example.com/cert.pdf'],
        ['http://docs.example.com/a b', 'http://docs.example.com/a%20b'],
        ['  https://docs.example.com  ', 'https://docs.example.com/'],
    ])('accepts %s', (value, expected) => {
        expect(safeExternalUrl(value)).toBe(expected);
    });

    it.each([
        'javascript:alert(1)',
        'JaVaScRiPt:alert(1)',
        'java\tscript:alert(1)',
        'data:text/html,payload',
        'file:///etc/passwd',
        'uploads/cert.pdf',
        '//evil.example/x',
        '',
        null,
        undefined,
        42,
    ])('rejects %s', (value) => {
        expect(safeExternalUrl(value)).toBeNull();
    });
});
