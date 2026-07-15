import { NextFunction, Request, Response } from 'express';

export type FacilityModule = 'SLA';

/** Gates opt-in facility modules after facilityResolver established authority. */
export function checkFacilityModule(module: FacilityModule) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.facility) {
      res.status(400).json({
        error: { code: 'NO_FACILITY_CONTEXT', message: 'Facility context is required' },
      });
      return;
    }

    if (module === 'SLA' && !req.facility.slaEnabled) {
      res.status(403).json({
        error: { code: 'FEATURE_DISABLED', message: 'SLA is not enabled for this facility' },
      });
      return;
    }

    next();
  };
}
