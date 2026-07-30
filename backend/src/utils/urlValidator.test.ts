import { beforeEach, describe, expect, it, vi } from 'vitest';

const { dnsState } = vi.hoisted(() => ({
  dnsState: {
    v4: [] as string[],
    v6: [] as string[],
    v4Error: false,
    v6Error: false,
  },
}));

vi.mock('dns', () => {
  const resolve = (family: 'v4' | 'v6') => (
    _hostname: string,
    callback: (error: Error | null, addresses?: string[]) => void,
  ) => {
    const shouldFail = family === 'v4' ? dnsState.v4Error : dnsState.v6Error;
    if (shouldFail) {
      callback(new Error('ENODATA'));
      return;
    }
    callback(null, family === 'v4' ? dnsState.v4 : dnsState.v6);
  };
  return {
    default: {
      resolve4: resolve('v4'),
      resolve6: resolve('v6'),
    },
  };
});

import { validatePublicUrl, validatePublicUrlEx } from './urlValidator';

describe('urlValidator SSRF defenses', () => {
  beforeEach(() => {
    dnsState.v4 = [];
    dnsState.v6 = [];
    dnsState.v4Error = false;
    dnsState.v6Error = false;
  });

  it.each([
    ['not a URL', 'Invalid URL format'],
    ['file:///etc/passwd', 'URL must use https or http protocol'],
    ['http://localhost', 'URL must not point to localhost'],
    ['http://0.0.0.0', 'URL must not point to localhost'],
    ['http://[::1]', 'URL must not point to localhost'],
  ])('rejects malformed/internal URL %s', async (url, message) => {
    await expect(validatePublicUrlEx(url)).resolves.toEqual({
      error: expect.stringContaining(message),
    });
  });

  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '0.1.2.3',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '100.64.0.1',
    '100.127.255.255',
  ])('rejects private IPv4 literal %s', async (ip) => {
    await expect(validatePublicUrlEx(`http://${ip}`)).resolves.toEqual({
      error: 'URL must not point to private or internal IP addresses',
    });
  });

  it.each(['172.15.0.1', '172.32.0.1', '100.63.0.1', '100.128.0.1', '8.8.8.8'])(
    'allows public IPv4 literal %s and returns a pin target',
    async (ip) => {
      await expect(validatePublicUrlEx(`https://${ip}/hook`)).resolves.toEqual({
        error: null,
        resolvedIps: [ip],
      });
    },
  );

  it.each([
    'fc00::1',
    'fd12::1',
    'fe80::1',
    'fe90::1',
    'fea0::1',
    'feb0::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:0001',
    '64:ff9b::808:808',
    '::',
  ])('rejects private/reserved IPv6 literal %s', async (ip) => {
    await expect(validatePublicUrlEx(`http://[${ip}]`)).resolves.toEqual({
      error: expect.stringContaining('internal'),
    });
  });

  it('allows a public IPv6 literal and returns a pin target', async () => {
    await expect(validatePublicUrlEx('https://[2001:4860:4860::8888]/hook')).resolves.toEqual({
      error: null,
      resolvedIps: ['2001:4860:4860::8888'],
    });
  });

  it('returns an error when both DNS families are unavailable', async () => {
    dnsState.v4Error = true;
    dnsState.v6Error = true;
    await expect(validatePublicUrlEx('https://missing.example.test')).resolves.toEqual({
      error: 'Unable to resolve URL hostname',
    });
  });

  it('allows IPv4-only and IPv6-only hostnames', async () => {
    dnsState.v4 = ['203.0.113.10'];
    dnsState.v6Error = true;
    await expect(validatePublicUrlEx('https://v4.example.test')).resolves.toEqual({
      error: null,
      resolvedIps: ['203.0.113.10'],
    });

    dnsState.v4Error = true;
    dnsState.v6Error = false;
    dnsState.v6 = ['2001:4860:4860::8888'];
    await expect(validatePublicUrlEx('https://v6.example.test')).resolves.toEqual({
      error: null,
      resolvedIps: ['2001:4860:4860::8888'],
    });
  });

  it('rejects a hostname when any A record is private', async () => {
    dnsState.v4 = ['203.0.113.10', '192.168.1.10'];
    dnsState.v6 = ['2001:4860:4860::8888'];
    await expect(validatePublicUrlEx('https://mixed.example.test')).resolves.toEqual({
      error: 'URL resolves to a private or internal IPv4 address',
    });
  });

  it('rejects a hostname when any AAAA record is private', async () => {
    dnsState.v4 = ['203.0.113.10'];
    dnsState.v6 = ['2001:4860:4860::8888', 'fd00::1'];
    await expect(validatePublicUrlEx('https://mixed.example.test')).resolves.toEqual({
      error: 'URL resolves to a private or internal IPv6 address',
    });
  });

  it('returns all public DNS answers and preserves the compatibility API', async () => {
    dnsState.v4 = ['203.0.113.10', '198.51.100.2'];
    dnsState.v6 = ['2001:4860:4860::8888'];
    await expect(validatePublicUrlEx('https://public.example.test')).resolves.toEqual({
      error: null,
      resolvedIps: ['203.0.113.10', '198.51.100.2', '2001:4860:4860::8888'],
    });
    await expect(validatePublicUrl('https://public.example.test')).resolves.toBeNull();
  });
});
