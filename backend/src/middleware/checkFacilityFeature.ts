import { Request, Response, NextFunction } from 'express';
import { isSectorFeatureEnabled, SectorFeature } from '../config/sectorPresets';

/**
 * Middleware that gates routes by facility-level sector features.
 * Requires `facilityResolver` to have run first (sets `req.facility`).
 *
 * Usage:
 *   router.get('/sla', facilityResolver, checkFacilityFeature('SLA'), getSLA);
 *   router.get('/certificates', facilityResolver, checkFacilityFeature('CERTIFICATES'), getCertificates);
 */
export function checkFacilityFeature(feature: SectorFeature) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const facility = req.facility;

    if (!facility) {
      res.status(400).json({
        error: {
          code: 'NO_FACILITY_CONTEXT',
          message: 'Facility context is required for this endpoint. Provide facilityId query param or X-Facility-ID header.',
        },
      });
      return;
    }

    if (!isSectorFeatureEnabled(facility.sector, feature)) {
      res.status(403).json({
        error: {
          code: 'FEATURE_DISABLED',
          message: `Feature "${feature}" is not available for this facility's sector (${facility.sector})`,
        },
      });
      return;
    }

    next();
  };
}
