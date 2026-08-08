import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import https from 'https';
import type { ClientRequest, IncomingMessage } from 'node:http';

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

import { requestPublicUrl, validatePublicUrl, validatePublicUrlEx } from './urlValidator';

function mockHttpsResponse(statusCode: number, remoteAddress = '93.184.216.34') {
  let requestOptions: https.RequestOptions | undefined;
  vi.spyOn(https, 'request').mockImplementation((
    _url: string | URL,
    options: https.RequestOptions,
    callback?: (response: IncomingMessage) => void,
  ) => {
    requestOptions = options;
    const request = new EventEmitter() as EventEmitter & {
      setTimeout: ReturnType<typeof vi.fn>;
      destroy: ReturnType<typeof vi.fn>;
      end: ReturnType<typeof vi.fn>;
    };
    request.setTimeout = vi.fn();
    request.destroy = vi.fn((error?: Error) => {
      if (error) request.emit('error', error);
    });
    request.end = vi.fn(() => {
      callback?.({
        statusCode,
        socket: { remoteAddress },
        resume: vi.fn(),
        destroy: vi.fn(),
      } as unknown as IncomingMessage);
    });
    return request as unknown as ClientRequest;
  });
  return () => {
    if (!requestOptions) throw new Error('HTTPS request options were not captured');
    return requestOptions;
  };
}

function mockHttpsStall() {
  let request: (EventEmitter & {
    setTimeout: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
  }) | undefined;
  vi.spyOn(https, 'request').mockImplementation(() => {
    request = new EventEmitter() as typeof request & EventEmitter;
    request.setTimeout = vi.fn();
    request.destroy = vi.fn((error?: Error) => {
      if (error) request?.emit('error', error);
    });
    request.end = vi.fn();
    return request as unknown as ClientRequest;
  });
  return () => {
    if (!request) throw new Error('HTTPS request was not captured');
    return request;
  };
}

describe('urlValidator SSRF defenses', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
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
    '192.0.2.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '255.255.255.255',
  ])('rejects private IPv4 literal %s', async (ip) => {
    await expect(validatePublicUrlEx(`http://${ip}`)).resolves.toEqual({
      error: 'URL must not point to non-public or internal IP addresses',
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
    '2001:db8::1',
    '2002:7f00:1::',
    'ff02::1',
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
    dnsState.v4 = ['93.184.216.34'];
    dnsState.v6Error = true;
    await expect(validatePublicUrlEx('https://v4.example.test')).resolves.toEqual({
      error: null,
      resolvedIps: ['93.184.216.34'],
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
    dnsState.v4 = ['93.184.216.34', '192.168.1.10'];
    dnsState.v6 = ['2001:4860:4860::8888'];
    await expect(validatePublicUrlEx('https://mixed.example.test')).resolves.toEqual({
      error: 'URL resolves to a non-public or internal IPv4 address',
    });
  });

  it('rejects a hostname when any AAAA record is private', async () => {
    dnsState.v4 = ['93.184.216.34'];
    dnsState.v6 = ['2001:4860:4860::8888', 'fd00::1'];
    await expect(validatePublicUrlEx('https://mixed.example.test')).resolves.toEqual({
      error: 'URL resolves to a non-public or internal IPv6 address',
    });
  });

  it('returns all public DNS answers and preserves the compatibility API', async () => {
    dnsState.v4 = ['93.184.216.34', '8.8.8.8'];
    dnsState.v6 = ['2001:4860:4860::8888'];
    await expect(validatePublicUrlEx('https://public.example.test')).resolves.toEqual({
      error: null,
      resolvedIps: ['93.184.216.34', '8.8.8.8', '2001:4860:4860::8888'],
    });
    await expect(validatePublicUrl('https://public.example.test')).resolves.toBeNull();
  });

  it('pins the validated DNS answer into the actual HTTPS connection', async () => {
    dnsState.v4 = ['93.184.216.34'];
    dnsState.v6Error = true;
    const getOptions = mockHttpsResponse(204);

    await expect(requestPublicUrl('https://hooks.example.test/delivery', {
      method: 'POST',
      body: '{}',
    })).resolves.toEqual({ status: 204 });

    const lookupResult = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      const lookup = getOptions().lookup;
      if (!lookup) {
        reject(new Error('Pinned lookup callback was not configured'));
        return;
      }
      lookup('hooks.example.test', {}, (error, address, family) => {
        if (error) {
          reject(error);
        } else if (typeof address !== 'string' || typeof family !== 'number') {
          reject(new Error('Pinned lookup returned an unexpected address shape'));
        } else {
          resolve({ address, family });
        }
      });
    });
    expect(lookupResult).toEqual({ address: '93.184.216.34', family: 4 });
  });

  it('rejects redirect responses instead of following an unvalidated target', async () => {
    dnsState.v4 = ['93.184.216.34'];
    dnsState.v6Error = true;
    mockHttpsResponse(302);

    await expect(requestPublicUrl('https://hooks.example.test/delivery', {
      method: 'POST',
      body: '{}',
    })).rejects.toThrow('Redirect responses are not allowed');
  });

  it('rejects a socket whose connected peer differs from the pinned address', async () => {
    dnsState.v4 = ['93.184.216.34'];
    dnsState.v6Error = true;
    mockHttpsResponse(204, '127.0.0.1');

    await expect(requestPublicUrl('https://hooks.example.test/delivery', {
      method: 'POST',
      body: '{}',
    })).rejects.toThrow('Connected peer did not match');
  });

  it('enforces a total deadline even when peer activity keeps the inactivity timeout alive', async () => {
    vi.useFakeTimers();
    try {
      dnsState.v4 = ['93.184.216.34'];
      dnsState.v6Error = true;
      const getRequest = mockHttpsStall();

      const outcome = requestPublicUrl('https://slow-drip.example.test/delivery', {
        method: 'POST',
        body: '{}',
        timeoutMs: 50,
      }).catch((error: Error) => error.message);

      // Do not invoke the ClientRequest inactivity callback: a peer that sends
      // periodic bytes continually postpones it. The independent total timer
      // must still destroy and settle the request.
      await vi.advanceTimersByTimeAsync(50);

      expect(getRequest().setTimeout).toHaveBeenCalledWith(50, expect.any(Function));
      expect(getRequest().destroy).toHaveBeenCalledWith(expect.objectContaining({
        message: 'Timeout (1s)',
      }));
      await expect(outcome).resolves.toBe('Timeout (1s)');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the total deadline after a legitimate direct response', async () => {
    vi.useFakeTimers();
    try {
      dnsState.v4 = ['93.184.216.34'];
      dnsState.v6Error = true;
      mockHttpsResponse(204);

      await expect(requestPublicUrl('https://hooks.example.test/delivery', {
        method: 'POST',
        body: '{}',
        timeoutMs: 50,
      })).resolves.toEqual({ status: 204 });

      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
