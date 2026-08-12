import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  resolve4: vi.fn(),
  resolve6: vi.fn(),
}));
vi.mock('dns', () => ({ default: { resolve4: mocks.resolve4, resolve6: mocks.resolve6 } }));

import { validatePublicUrlEx } from './urlValidator';

describe('public webhook URL validation', () => {
  beforeEach(() => {
    mocks.resolve4.mockImplementation((_host: string, callback: (error: Error) => void) => callback(new Error('no A record')));
    mocks.resolve6.mockImplementation((_host: string, callback: (error: Error) => void) => callback(new Error('no AAAA record')));
  });
  it.each([
    ['http://user:password@8.8.8.8/hook', 'credentials'],
    ['http://127.0.0.1/hook', 'private'],
    ['http://169.254.169.254/latest/meta-data', 'private'],
    ['http://224.0.0.1/hook', 'public'],
    ['http://[::1]/hook', 'internal'],
    ['http://[fc00::1]/hook', 'internal'],
    ['http://[ff02::1]/hook', 'public'],
  ])('rejects special-use target %s', async (url, expectedFragment) => {
    const result = await validatePublicUrlEx(url);
    expect(result.error?.toLowerCase()).toContain(expectedFragment);
  });

  it('returns a concrete pinned address for a public literal', async () => {
    await expect(validatePublicUrlEx('https://8.8.8.8/hook')).resolves.toEqual({ error: null, resolvedIps: ['8.8.8.8'] });
  });

  it('fails closed when any DNS answer rebinds to a private address', async () => {
    mocks.resolve4.mockImplementation((_host: string, callback: (error: null, addresses: string[]) => void) => callback(null, ['8.8.8.8', '10.0.0.7']));
    const result = await validatePublicUrlEx('https://hooks.example.test/neryth');
    expect(result.error).toMatch(/private|internal/i);
    expect(mocks.resolve4).toHaveBeenCalledWith('hooks.example.test', expect.any(Function));
    expect(mocks.resolve6).toHaveBeenCalledWith('hooks.example.test', expect.any(Function));
  });
});
