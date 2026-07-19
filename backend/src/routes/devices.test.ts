import { beforeEach, describe, expect, it, vi } from 'vitest';

const { authServiceMock } = vi.hoisted(() => ({
  authServiceMock: {
    requestDeviceSessionRemoval: vi.fn(),
    confirmDeviceSessionRemoval: vi.fn(),
    removeDeviceSession: vi.fn(),
  },
}));

vi.mock('../services/authService', () => ({ authService: authServiceMock }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn() }));
vi.mock('../middleware', () => ({ authenticate: vi.fn((_req, _res, next) => next()) }));
vi.mock('../middleware/auth', () => ({ invalidateUserCache: vi.fn() }));
vi.mock('../socket/socketServer', () => ({ disconnectPersonnelSockets: vi.fn() }));
vi.mock('../config/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import router from './devices';
import { SecurityEmailSuppressedError } from '../services/securityEventOutboxService';

function handler(method: string, path: string) {
  const layer = (router as any).stack.find((entry: any) => (
    entry.route?.path === path && entry.route?.methods?.[method]
  ));
  const stack = layer.route.stack;
  return stack[stack.length - 1].handle;
}

function response() {
  const res: any = {
    statusCode: 200,
    body: undefined,
    status: vi.fn((code: number) => { res.statusCode = code; return res; }),
    json: vi.fn((body: unknown) => { res.body = body; return res; }),
  };
  return res;
}

describe('device security event routes', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns a truthful 202 only after the durable deletion intent is queued', async () => {
    authServiceMock.requestDeviceSessionRemoval.mockResolvedValue(true);
    const res = response();
    await handler('delete', '/:id')({
      params: { id: 'device-1' },
      user: { id: 'user-1', companyId: 'company-1' },
    }, res);
    expect(authServiceMock.requestDeviceSessionRemoval).toHaveBeenCalledWith(
      'company-1', 'user-1', 'device-1',
    );
    expect(res.statusCode).toBe(202);
    expect(res.body).toEqual({ success: true, message: 'Device removal confirmation queued.' });
  });

  it('returns the deterministic complaint suppression contract', async () => {
    authServiceMock.requestDeviceSessionRemoval.mockRejectedValue(new SecurityEmailSuppressedError());
    const res = response();
    await handler('delete', '/:id')({
      params: { id: 'device-1' },
      user: { id: 'user-1', companyId: 'company-1' },
    }, res);
    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'SECURITY_EMAIL_COMPLAINT_SUPPRESSED',
        message: 'Security email delivery requires recipient re-consent after a complaint',
      },
    });
  });

  it('does not claim confirmation for forged or expired tokens', async () => {
    authServiceMock.confirmDeviceSessionRemoval.mockResolvedValue(null);
    const res = response();
    await handler('post', '/confirm-delete')({ body: { token: 'forged' } }, res);
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('DEVICE_CONFIRMATION_INVALID');
  });
});
