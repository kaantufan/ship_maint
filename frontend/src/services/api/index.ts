export { authAPI } from './auth';
export { facilitiesAPI, facilityTypesAPI } from './facilities';
export { systemsAPI } from './systems';
export { partsAPI, runningHoursAPI, bomAPI } from './parts';
export { maintenanceAPI, maintenanceTypesAPI } from './maintenance';
export { workOrdersAPI } from './workOrders';
export { inventoryAPI, suppliersAPI } from './inventory';
export { personnelAPI, ranksAPI } from './personnel';
export { dashboardAPI, fleetAPI } from './dashboard';
export { complianceAPI } from './compliance';
export { certificatesAPI } from './certificates';
export { surveysAPI } from './surveys';
export { notificationsAPI } from './notifications';
export { documentsAPI, manualsAPI } from './documents';
export { brandingAPI } from './branding';
export { apiKeysAPI, webhooksAPI } from './integrations';
export { qrAPI } from './qr';
export { registrationAPI } from './registration';
export { demoAPI } from './demo';
export { devicesAPI } from './devices';

// Re-export the axios instance as default for backward compatibility
export { default } from '../client';
