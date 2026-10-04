import type { NextFunction, Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  authenticateDeviceRecovery: vi.fn(),
}));

vi.mock('../services/mobileAuthService', async () => {
  const actual = await vi.importActual<typeof import('../services/mobileAuthService')>('../services/mobileAuthService');
  return {
    ...actual,
    mobileAuthService: {
      authenticate: mocks.authenticate,
      authenticateDeviceRecovery: mocks.authenticateDeviceRecovery,
    },
  };
});

import { MobileApiError } from '../services/mobileAuthService';
import {
  authenticateMobile,
  authenticateMobileDeviceRecovery,
  getMobileBearerToken,
  requireMobileDomainWrite,
  resolveMobileAuth,
  resolveMobileDeviceRecoveryAuth,
} from './mobileAuth';

function response() {
  const result = { status: vi.fn(), json: vi.fn() };
  result.status.mockReturnValue(result);
  return result;
}

describe('mobile authentication middleware', () => {
  beforeEach(() => vi.clearAllMocks());

  it('accepts only a non-empty Bearer credential', () => {
    expect(getMobileBearerToken({ headers: { authorization: 'Bearer access-token' } } as Request)).toBe('access-token');
    for (const authorization of [undefined, 'Basic access-token', 'Bearer', 'Bearer   ']) {
      expect(getMobileBearerToken({ headers: { authorization } } as Request)).toBeNull();
    }
  });

  it('fails closed without a token and reuses only the matching resolved context', async () => {
    await expect(resolveMobileAuth({ headers: {} } as Request)).rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_TOKEN_REQUIRED' });
    const cached = {
      accessToken: 'cached-token',
      authzFingerprint: 'authz-1',
      accountAccess: {
        state: 'ACTIVE', mode: 'FULL',
        dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
        support: { email: null, url: null }, checkoutEnabled: false,
      },
      user: { id: 'user-1', companyId: 'company-1', email: 'crew@example.test', name: 'Crew', role: 'TECHNICIAN', rank: null },
    };
    mocks.authenticate.mockResolvedValue(cached);
    const req = { headers: { authorization: 'Bearer cached-token' } } as Request;
    await expect(resolveMobileAuth(req)).resolves.toBe(cached);
    await expect(resolveMobileAuth(req)).resolves.toBe(cached);
    expect(mocks.authenticate).toHaveBeenCalledOnce();
  });

  it('binds the authenticated mobile principal onto the canonical request user', async () => {
    const context = {
      accessToken: 'new-token',
      authzFingerprint: 'authz-1',
      accountAccess: {
        state: 'ACTIVE', mode: 'FULL',
        dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
        support: { email: null, url: null }, checkoutEnabled: false,
      },
      user: { id: 'user-1', companyId: 'company-1', email: 'crew@example.test', name: 'Crew', role: 'TECHNICIAN', rank: null },
    };
    mocks.authenticate.mockResolvedValue(context);
    const req = { headers: { authorization: 'Bearer new-token' } } as Request;
    await expect(resolveMobileAuth(req)).resolves.toBe(context);
    expect(req.mobileAuth).toBe(context);
    expect(req.user).toEqual({ ...context.user, authzVersion: 'authz-1' });
  });

  it('preserves mobile errors and redacts unexpected authentication failures', async () => {
    const next = vi.fn() as NextFunction;
    const req = { headers: { authorization: 'Bearer bad-token' } } as Request;
    const knownResponse = response();
    mocks.authenticate.mockRejectedValueOnce(new MobileApiError(403, 'MOBILE_DEVICE_REVOKED', 'Device was revoked'));
    await authenticateMobile(req, knownResponse as unknown as Response, next);
    expect(knownResponse.status).toHaveBeenCalledWith(403);
    expect(knownResponse.json).toHaveBeenCalledWith({ error: { code: 'MOBILE_DEVICE_REVOKED', message: 'Device was revoked' } });
    expect(next).not.toHaveBeenCalled();

    const unexpectedResponse = response();
    mocks.authenticate.mockRejectedValueOnce(new Error('database secret'));
    await authenticateMobile(req, unexpectedResponse as unknown as Response, next);
    expect(unexpectedResponse.status).toHaveBeenCalledWith(500);
    expect(unexpectedResponse.json).toHaveBeenCalledWith({ error: { code: 'MOBILE_AUTH_UNAVAILABLE', message: 'Mobile authentication is unavailable' } });
  });

  it('continues only after authentication succeeds', async () => {
    mocks.authenticate.mockResolvedValue({
      accessToken: 'token',
      authzFingerprint: 'authz-1',
      accountAccess: {
        state: 'ACTIVE', mode: 'FULL',
        dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
        support: { email: null, url: null }, checkoutEnabled: false,
      },
      user: { id: 'user-1', companyId: 'company-1', email: 'crew@example.test', name: 'Crew', role: 'TECHNICIAN', rank: null },
    });
    const next = vi.fn() as NextFunction;
    await authenticateMobile({ headers: { authorization: 'Bearer token' } } as Request, response() as unknown as Response, next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('uses the dedicated recovery policy without making it reusable by standard authentication', async () => {
    const recoveryContext = {
      accessToken: 'token',
      authzFingerprint: 'authz-1',
      accountAccess: {
        state: 'READ_ONLY_GRACE', mode: 'READ_ONLY',
        dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
        support: { email: null, url: null }, checkoutEnabled: false,
      },
      user: { id: 'user-1', companyId: 'company-1', email: 'crew@example.test', name: 'Crew', role: 'TECHNICIAN', rank: null },
    };
    const standardContext = {
      ...recoveryContext,
      accountAccess: { ...recoveryContext.accountAccess, state: 'ACTIVE', mode: 'FULL' },
    };
    mocks.authenticateDeviceRecovery.mockResolvedValue(recoveryContext);
    mocks.authenticate.mockResolvedValue(standardContext);
    const req = { headers: { authorization: 'Bearer token' } } as Request;

    await expect(resolveMobileDeviceRecoveryAuth(req)).resolves.toBe(recoveryContext);
    await expect(resolveMobileAuth(req)).resolves.toBe(standardContext);

    expect(mocks.authenticateDeviceRecovery).toHaveBeenCalledOnce();
    expect(mocks.authenticate).toHaveBeenCalledOnce();
  });

  it('preserves recovery authentication errors and redacts unexpected failures', async () => {
    const next = vi.fn() as NextFunction;
    const knownResponse = response();
    mocks.authenticateDeviceRecovery.mockRejectedValueOnce(
      new MobileApiError(403, 'MOBILE_ACCOUNT_ACCESS_RESTRICTED', 'Mobile account access is restricted'),
    );

    await authenticateMobileDeviceRecovery(
      { headers: { authorization: 'Bearer token' } } as Request,
      knownResponse as unknown as Response,
      next,
    );

    expect(knownResponse.status).toHaveBeenCalledWith(403);
    expect(knownResponse.json).toHaveBeenCalledWith({
      error: {
        code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
        message: 'Mobile account access is restricted',
      },
    });
    expect(next).not.toHaveBeenCalled();

    const unexpectedResponse = response();
    mocks.authenticateDeviceRecovery.mockRejectedValueOnce(new Error('database secret'));
    await authenticateMobileDeviceRecovery(
      { headers: { authorization: 'Bearer token' } } as Request,
      unexpectedResponse as unknown as Response,
      next,
    );
    expect(unexpectedResponse.status).toHaveBeenCalledWith(500);
    expect(unexpectedResponse.json).toHaveBeenCalledWith({
      error: { code: 'MOBILE_AUTH_UNAVAILABLE', message: 'Mobile authentication is unavailable' },
    });
  });

  it('allows domain writes only for an authenticated full-access account', () => {
    const next = vi.fn() as NextFunction;
    const res = response();
    const req = {
      mobileAuth: {
        accountAccess: {
          state: 'ACTIVE', mode: 'FULL',
          dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
          support: { email: null, url: null }, checkoutEnabled: false,
        },
      },
    } as unknown as Request;

    requireMobileDomainWrite(req, res as unknown as Response, next);

    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('returns the canonical read-only denial without reaching domain work', () => {
    const next = vi.fn() as NextFunction;
    const res = response();
    const req = {
      mobileAuth: {
        accountAccess: {
          state: 'READ_ONLY_GRACE', mode: 'READ_ONLY',
          dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: '2026-08-27T00:00:00.000Z' },
          support: { email: null, url: null }, checkoutEnabled: false,
        },
      },
    } as unknown as Request;

    requireMobileDomainWrite(req, res as unknown as Response, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      error: {
        code: 'MOBILE_ACCOUNT_READ_ONLY',
        message: 'Mobile account is read-only; changes are unavailable',
      },
    });
    expect(next).not.toHaveBeenCalled();
  });

  it.each([
    ['blocked', {
      accountAccess: {
        state: 'SUSPENDED', mode: 'BLOCKED',
        dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
        support: { email: null, url: null }, checkoutEnabled: false,
      },
    }],
    ['missing policy', {}],
  ])('fails closed for %s account access', (_label, mobileAuth) => {
    const next = vi.fn() as NextFunction;
    const res = response();

    requireMobileDomainWrite({ mobileAuth } as unknown as Request, res as unknown as Response, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      error: {
        code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
        message: 'Mobile account access is restricted',
      },
    });
    expect(next).not.toHaveBeenCalled();
  });
});
