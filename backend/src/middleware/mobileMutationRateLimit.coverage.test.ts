import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rateLimit: vi.fn((options: unknown) => options),
  ipKeyGenerator: vi.fn((ip: string) => `ip:${ip}`),
}));

vi.mock('express-rate-limit', () => ({ default: mocks.rateLimit, ipKeyGenerator: mocks.ipKeyGenerator }));

import { apiRateLimitHandler, createMobileMutationLimiter, mobileMutationLimiter } from './mobileMutationRateLimit';

type LimiterOptions = {
  max: number;
  skip: (req: Request) => boolean;
  keyGenerator: (req: Request) => string;
  handler: typeof apiRateLimitHandler;
};

function response() {
  const result = { status: vi.fn(), json: vi.fn() };
  result.status.mockReturnValue(result);
  return result;
}

describe('mobile mutation limiter configuration', () => {
  it('returns the canonical mobile error without generic limiter details', () => {
    const mobile = response();
    apiRateLimitHandler({ originalUrl: '/api/v1/mobile/sync/batches' } as Request, mobile as unknown as Response);
    expect(mobile.status).toHaveBeenCalledWith(429);
    expect(mobile.json).toHaveBeenCalledWith({ error: { code: 'MOBILE_RATE_LIMITED', message: 'Too many mobile requests; try again later' } });
    const generic = response();
    apiRateLimitHandler({ originalUrl: '/api/work-orders' } as Request, generic as unknown as Response);
    expect(generic.json).toHaveBeenCalledWith({ success: false, error: 'Too many requests, please try again later' });
  });

  it('limits writes only and keys requests through the normalized IP helper', () => {
    const options = createMobileMutationLimiter(7) as unknown as LimiterOptions;
    const { skip: shouldSkip } = options;
    expect(options.max).toBe(7);
    for (const method of ['GET', 'HEAD', 'OPTIONS']) expect(shouldSkip({ method } as Request)).toBe(true);
    expect(shouldSkip({ method: 'POST' } as Request)).toBe(false);
    expect(options.keyGenerator({ ip: '203.0.113.9' } as Request)).toBe('ip:203.0.113.9');
    expect(options.keyGenerator({ socket: { remoteAddress: '2001:db8::9' } } as Request)).toBe('ip:2001:db8::9');
    expect(options.keyGenerator({ socket: {} } as Request)).toBe('ip:unknown');
    const limited = response();
    options.handler({} as Request, limited as unknown as Response);
    expect(limited.json).toHaveBeenCalledWith({ error: { code: 'MOBILE_RATE_LIMITED', message: 'Too many mobile requests; try again later' } });
    expect(mobileMutationLimiter).toBeDefined();
  });
});
