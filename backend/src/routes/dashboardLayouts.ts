import { Router, Request, Response, NextFunction } from 'express';
import { body } from 'express-validator';
import { authenticate } from '../middleware/auth';
import { dashboardLayoutService } from '../services/dashboardLayoutService';

const router = Router();

// Validation rules
const validateLayout = [
  body('name').trim().notEmpty().withMessage('Layout name is required').isLength({ max: 100 }),
  body('facilityId').isUUID().withMessage('Valid facility ID is required'),
  body('widgets').isArray().withMessage('Widgets must be an array')
];

// Get all layouts for current user
router.get(
  '/',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const layouts = await dashboardLayoutService.getByUser(
        req.user!.id,
        req.query.facilityId as string | undefined
      );
      res.json({ success: true, data: layouts });
    } catch (error) {
      next(error);
    }
  }
);

// Get layout by ID
router.get(
  '/:id',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const layout = await dashboardLayoutService.getById(
        req.params.id,
        req.user!.id
      );
      res.json({ success: true, data: layout });
    } catch (error) {
      next(error);
    }
  }
);

// Create new layout
router.post(
  '/',
  authenticate,
  validateLayout,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const layout = await dashboardLayoutService.create(
        req.user!.id,
        req.body
      );
      res.status(201).json({ success: true, data: layout });
    } catch (error) {
      next(error);
    }
  }
);

// Update layout
router.put(
  '/:id',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const layout = await dashboardLayoutService.update(
        req.params.id,
        req.user!.id,
        req.body
      );
      res.json({ success: true, data: layout });
    } catch (error) {
      next(error);
    }
  }
);

// Delete layout
router.delete(
  '/:id',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await dashboardLayoutService.delete(
        req.params.id,
        req.user!.id
      );
      res.json({ success: true, message: 'Layout deleted' });
    } catch (error) {
      next(error);
    }
  }
);

// Set as default layout
router.patch(
  '/:id/default',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const layout = await dashboardLayoutService.setDefault(
        req.params.id,
        req.user!.id
      );
      res.json({ success: true, data: layout });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
