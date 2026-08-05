/**
 * Test data factories for creating realistic test objects.
 */
import { UserRole } from '@prisma/client';

let idCounter = 0;
function nextId(prefix = 'id'): string {
    return `${prefix}-${++idCounter}`;
}

export function resetFactoryCounters(): void {
    idCounter = 0;
}

/** Create a Company object */
export function buildCompany(overrides: Record<string, any> = {}) {
    const id = nextId('company');
    return {
        id,
        name: `Test Company ${id}`,
        subdomain: `test-${id}`,
        plan: 'PROFESSIONAL',
        status: 'active',
        isActive: true,
        customDomain: null,
        subscriptionEndDate: null,
        trialEndsAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
    };
}

/** Create a User object */
export function buildUser(overrides: Record<string, any> = {}) {
    const id = nextId('user');
    return {
        id,
        email: `user-${id}@test.com`,
        name: `User ${id}`,
        password: '$2a$10$dummyhashedpassword',
        role: UserRole.ADMIN,
        companyId: 'company-1',
        rankId: null,
        rank: null,
        isActive: true,
        deletedAt: null,
        mobileDeletionRequestedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
    };
}

/** Create a Personnel user with rank */
export function buildPersonnel(overrides: Record<string, any> = {}) {
    return buildUser({
        role: UserRole.TECHNICIAN,
        rankId: 'rank-1',
        rank: {
            id: 'rank-1',
            name: 'Tekniker',
            level: 2,
            canApprove: false,
            department: 'Maintenance',
            permissions: ['MAINTENANCE_VIEW', 'WORK_ORDER_VIEW'],
        },
        ...overrides,
    });
}

/** Create a Facility object */
export function buildFacility(overrides: Record<string, any> = {}) {
    const id = nextId('facility');
    return {
        id,
        name: `Facility ${id}`,
        description: 'Test facility',
        companyId: 'company-1',
        facilityTypeId: 'ft-1',
        location: 'Test Location',
        deletedAt: null,
        version: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
    };
}

/** Create a System object */
export function buildSystem(overrides: Record<string, any> = {}) {
    const id = nextId('system');
    return {
        id,
        name: `System ${id}`,
        description: 'Test system',
        facilityId: 'facility-1',
        companyId: 'company-1',
        status: 'ACTIVE',
        version: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
    };
}

/** Create a Part object */
export function buildPart(overrides: Record<string, any> = {}) {
    const id = nextId('part');
    return {
        id,
        name: `Part ${id}`,
        partNumber: `PN-${id}`,
        systemId: 'system-1',
        companyId: 'company-1',
        maintenanceIntervalDays: 90,
        lastMaintenanceDate: new Date('2025-01-01'),
        nextMaintenanceDate: new Date('2025-04-01'),
        status: 'ACTIVE',
        version: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
    };
}

/** Create a WorkOrder object */
export function buildWorkOrder(overrides: Record<string, any> = {}) {
    const id = nextId('wo');
    return {
        id,
        workOrderNumber: `WO-${id.toUpperCase()}`,
        title: `Work Order ${id}`,
        description: 'Test work order',
        type: 'PLANNED',
        status: 'DRAFT',
        priority: 'MEDIUM',
        companyId: 'company-1',
        facilityId: 'facility-1',
        systemId: null,
        partId: null,
        createdById: 'user-1',
        assignedToId: null,
        scheduledDate: new Date(),
        dueDate: new Date(Date.now() + 7 * 86400000),
        estimatedHours: 4,
        actualHours: null,
        completedDate: null,
        completedById: null,
        notes: null,
        version: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
    };
}

/** Create a MaintenanceRecord object */
export function buildMaintenanceRecord(overrides: Record<string, any> = {}) {
    const id = nextId('mr');
    return {
        id,
        partId: 'part-1',
        performedById: 'user-1',
        maintenanceTypeId: 'mt-1',
        companyId: 'company-1',
        performedDate: new Date(),
        description: 'Test maintenance',
        status: 'PENDING',
        version: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
    };
}

/** Create a RefreshToken object */
export function buildRefreshToken(overrides: Record<string, any> = {}) {
    const id = nextId('rt');
    return {
        id,
        token: `hashed-refresh-token-${id}`,
        userId: 'user-1',
        companyId: 'company-1',
        expiresAt: new Date(Date.now() + 7 * 86400000),
        revokedAt: null,
        userAgent: 'vitest/1.0',
        ipAddress: '127.0.0.1',
        createdAt: new Date(),
        ...overrides,
    };
}

/** Create an InventoryItem object */
export function buildInventoryItem(overrides: Record<string, any> = {}) {
    const id = nextId('inv');
    return {
        id,
        name: `Inventory Item ${id}`,
        sku: `SKU-${id}`,
        category: 'SPARE_PART',
        unit: 'PCS',
        quantity: 100,
        minQuantity: 10,
        maxQuantity: 500,
        facilityId: 'facility-1',
        companyId: 'company-1',
        version: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
    };
}
