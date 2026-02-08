import { Router } from 'express';
import authRoutes from './auth';
import vesselRoutes from './vessels';
import systemRoutes from './systems';
import machineRoutes from './machines';
import partRoutes from './parts';
import maintenanceRoutes from './maintenance';
import dashboardRoutes from './dashboard';
import documentRoutes from './documents';
import personnelRoutes from './personnel';
import syncRoutes from './sync';

const router = Router();

// Health check
router.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// API routes
router.use('/auth', authRoutes);
router.use('/vessels', vesselRoutes);
router.use('/systems', systemRoutes);
router.use('/machines', machineRoutes);
router.use('/parts', partRoutes);
router.use('/maintenance', maintenanceRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/documents', documentRoutes);
router.use('/personnel', personnelRoutes);
router.use('/sync', syncRoutes);

export default router;
