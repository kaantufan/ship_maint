import { Router } from 'express';
import authRoutes from './auth';
import facilityRoutes from './facilities';
import facilityTypeRoutes from './facilityTypes';
import systemRoutes from './systems';
import partRoutes from './parts';
import maintenanceRoutes from './maintenance';
import maintenanceTypeRoutes from './maintenanceTypes';
import dashboardRoutes from './dashboard';
import documentRoutes from './documents';
import manualRoutes from './manuals';
import personnelRoutes from './personnel';
import rankRoutes from './ranks';
import inventoryRoutes from './inventory';
import supplierRoutes from './suppliers';
import notificationRoutes from './notifications';
import workOrderRoutes from './workOrders';

const router = Router();

// Health check
router.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// API routes
router.use('/auth', authRoutes);
router.use('/facilities', facilityRoutes);
router.use('/facility-types', facilityTypeRoutes);
router.use('/systems', systemRoutes);
router.use('/parts', partRoutes);
router.use('/maintenance', maintenanceRoutes);
router.use('/maintenance-types', maintenanceTypeRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/documents', documentRoutes);
router.use('/manuals', manualRoutes);
router.use('/personnel', personnelRoutes);
router.use('/ranks', rankRoutes);
router.use('/inventory', inventoryRoutes);
router.use('/suppliers', supplierRoutes);
router.use('/notifications', notificationRoutes);
router.use('/work-orders', workOrderRoutes);

export default router;
