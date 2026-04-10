import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';

interface LayoutInput {
  name: string;
  facilityId: string;
  widgets: any[];
  isDefault?: boolean;
}

// Note: This service requires the DashboardLayout model to be added to Prisma schema
// and migrations to be run before it's fully functional.
// For now, it returns mock data to allow frontend development.

const MOCK_LAYOUTS: any[] = [
  {
    id: 'default',
    userId: 'mock-user',
    facilityId: 'mock-facility',
    name: 'Default Dashboard',
    isDefault: true,
    widgets: [
      { i: 'wo-status-1', x: 0, y: 0, w: 4, h: 4, widgetId: 'workorder-status-pie', config: {} },
      { i: 'sla-1', x: 4, y: 0, w: 6, h: 3, widgetId: 'sla-performance-bar', config: {} },
      { i: 'tasks-1', x: 0, y: 4, w: 4, h: 6, widgetId: 'daily-tasks-list', config: {} }
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }
];

export const dashboardLayoutService = {
  async getByUser(
    userId: string,
    facilityId?: string
  ) {
    // Return mock data until Prisma migration is run
    return MOCK_LAYOUTS.filter(l => 
      l.userId === 'mock-user' && 
      (!facilityId || l.facilityId === facilityId)
    );
    
    /* TODO: Enable after Prisma migration
    const prisma = getTenantPrisma();
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true }
    });
    
    if (!user) throw new Error('User not found');
    const db = getTenantPrisma(user.companyId);
    
    const where: any = { userId };
    if (facilityId) where.facilityId = facilityId;

    const layouts = await db.dashboardLayout.findMany({
      where,
      orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }]
    });

    return layouts.map(l => ({
      ...l,
      widgets: typeof l.widgets === 'string' ? JSON.parse(l.widgets) : l.widgets
    }));
    */
  },

  async getById(id: string, userId: string) {
    const layout = MOCK_LAYOUTS.find(l => l.id === id && l.userId === 'mock-user');
    if (!layout) throw new Error('Layout not found');
    return layout;
    
    /* TODO: Enable after Prisma migration
    const prisma = getTenantPrisma();
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true }
    });
    if (!user) throw new Error('User not found');
    const db = getTenantPrisma(user.companyId);
    
    const layout = await db.dashboardLayout.findFirst({
      where: { id, userId }
    });

    if (!layout) throw new Error('Layout not found');

    return {
      ...layout,
      widgets: typeof layout.widgets === 'string' ? JSON.parse(layout.widgets) : layout.widgets
    };
    */
  },

  async create(userId: string, data: LayoutInput) {
    const newLayout = {
      id: `layout-${Date.now()}`,
      userId: 'mock-user',
      ...data,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    MOCK_LAYOUTS.push(newLayout);
    logger.info('Dashboard layout created (mock)', { layoutId: newLayout.id, userId });
    return newLayout;
    
    /* TODO: Enable after Prisma migration
    // ... actual implementation
    */
  },

  async update(id: string, userId: string, data: Partial<LayoutInput>) {
    const index = MOCK_LAYOUTS.findIndex(l => l.id === id && l.userId === 'mock-user');
    if (index === -1) throw new Error('Layout not found');
    
    MOCK_LAYOUTS[index] = {
      ...MOCK_LAYOUTS[index],
      ...data,
      updatedAt: new Date().toISOString()
    };
    return MOCK_LAYOUTS[index];
  },

  async delete(id: string, userId: string) {
    const index = MOCK_LAYOUTS.findIndex(l => l.id === id && l.userId === 'mock-user');
    if (index === -1) throw new Error('Layout not found');
    if (MOCK_LAYOUTS.length <= 1) throw new Error('Cannot delete the last layout');
    
    MOCK_LAYOUTS.splice(index, 1);
    logger.info('Dashboard layout deleted (mock)', { layoutId: id, userId });
    return { success: true };
  },

  async setDefault(id: string, userId: string) {
    const index = MOCK_LAYOUTS.findIndex(l => l.id === id && l.userId === 'mock-user');
    if (index === -1) throw new Error('Layout not found');
    
    MOCK_LAYOUTS.forEach(l => l.isDefault = false);
    MOCK_LAYOUTS[index].isDefault = true;
    
    logger.info('Dashboard layout set as default (mock)', { layoutId: id, userId });
    return MOCK_LAYOUTS[index];
  }
};
