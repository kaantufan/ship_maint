import { describe, expect, it, vi } from 'vitest';
import { checkFacilityModule } from './checkFacilityModule';

function response() {
  const res: any = { status: vi.fn(), json: vi.fn() };
  res.status.mockReturnValue(res);
  return res;
}

describe('checkFacilityModule', () => {
  it('fails closed with the standard FEATURE_DISABLED error when SLA is disabled', () => {
    const req: any = { facility: { id: 'facility-1', slaEnabled: false } };
    const res = response();
    const next = vi.fn();

    checkFacilityModule('SLA')(req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      error: { code: 'FEATURE_DISABLED', message: 'SLA is not enabled for this facility' },
    });
    expect(next).not.toHaveBeenCalled();
  });

  it('allows an explicitly enabled facility and denies missing facility context', () => {
    const next = vi.fn();
    checkFacilityModule('SLA')(
      { facility: { id: 'facility-1', slaEnabled: true } } as any,
      response(),
      next,
    );
    expect(next).toHaveBeenCalledOnce();

    const res = response();
    checkFacilityModule('SLA')({} as any, res, vi.fn());
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error: { code: 'NO_FACILITY_CONTEXT', message: 'Facility context is required' },
    });
  });
});
