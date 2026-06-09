/**
 * Mock Prisma client for unit testing.
 * Uses vitest mock system to create a deeply-mocked Prisma client.
 */
import { vi } from 'vitest';

// Create a chainable mock that returns itself for any property access
function createChainableMock(): any {
    const mock: any = vi.fn().mockResolvedValue(null);
    return new Proxy(mock, {
        get(target, prop) {
            if (prop in target) return target[prop];
            if (typeof prop === 'string' || typeof prop === 'symbol') {
                target[prop] = createChainableMock();
                return target[prop];
            }
            return undefined;
        },
    });
}

// Models used in the application
const MODELS = [
    'user', 'company', 'facility', 'system', 'part',
    'maintenanceRecord', 'inventoryItem', 'stockMovement',
    'workOrder', 'workOrderChecklist', 'notification',
    'refreshToken', 'adminUser', 'rank', 'supplier',
    'facilityAssignment', 'partAssignment', 'tenantDomain',
    'auditLog', 'document', 'facilityType', 'maintenanceType',
    'certificate',
] as const;

export type MockPrismaClient = {
    [K in typeof MODELS[number]]: {
        findUnique: ReturnType<typeof vi.fn>;
        findFirst: ReturnType<typeof vi.fn>;
        findMany: ReturnType<typeof vi.fn>;
        create: ReturnType<typeof vi.fn>;
        createMany: ReturnType<typeof vi.fn>;
        update: ReturnType<typeof vi.fn>;
        updateMany: ReturnType<typeof vi.fn>;
        delete: ReturnType<typeof vi.fn>;
        deleteMany: ReturnType<typeof vi.fn>;
        count: ReturnType<typeof vi.fn>;
        aggregate: ReturnType<typeof vi.fn>;
        groupBy: ReturnType<typeof vi.fn>;
    };
} & {
    $queryRaw: ReturnType<typeof vi.fn>;
    $queryRawUnsafe: ReturnType<typeof vi.fn>;
    $executeRaw: ReturnType<typeof vi.fn>;
    $executeRawUnsafe: ReturnType<typeof vi.fn>;
    $transaction: ReturnType<typeof vi.fn>;
    $connect: ReturnType<typeof vi.fn>;
    $disconnect: ReturnType<typeof vi.fn>;
};

/**
 * Create a fully mocked Prisma client.
 * All model methods return resolved promises with null by default.
 * Override specific methods in your tests using `.mockResolvedValue()` etc.
 */
export function createMockPrisma(): MockPrismaClient {
    const mockPrisma: any = {};

    for (const model of MODELS) {
        mockPrisma[model] = {
            findUnique: vi.fn().mockResolvedValue(null),
            findFirst: vi.fn().mockResolvedValue(null),
            findMany: vi.fn().mockResolvedValue([]),
            create: vi.fn().mockResolvedValue({}),
            createMany: vi.fn().mockResolvedValue({ count: 0 }),
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            delete: vi.fn().mockResolvedValue({}),
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
            count: vi.fn().mockResolvedValue(0),
            aggregate: vi.fn().mockResolvedValue({}),
            groupBy: vi.fn().mockResolvedValue([]),
        };
    }

    mockPrisma.$queryRaw = vi.fn().mockResolvedValue([]);
    mockPrisma.$queryRawUnsafe = vi.fn().mockResolvedValue([]);
    mockPrisma.$executeRaw = vi.fn().mockResolvedValue(0);
    mockPrisma.$executeRawUnsafe = vi.fn().mockResolvedValue(0);
    mockPrisma.$transaction = vi.fn().mockImplementation((fn: any) => {
        if (typeof fn === 'function') return fn(mockPrisma);
        return Promise.all(fn);
    });
    mockPrisma.$connect = vi.fn().mockResolvedValue(undefined);
    mockPrisma.$disconnect = vi.fn().mockResolvedValue(undefined);

    return mockPrisma as MockPrismaClient;
}

/**
 * Reset all mocks on a mock Prisma client.
 */
export function resetMockPrisma(mockPrisma: MockPrismaClient): void {
    for (const model of MODELS) {
        const m = mockPrisma[model] as any;
        for (const method of Object.keys(m)) {
            if (typeof m[method]?.mockReset === 'function') {
                m[method].mockReset();
                m[method].mockResolvedValue(method === 'findMany' || method === 'groupBy' ? [] : null);
            }
        }
    }
    (mockPrisma.$queryRaw as any).mockReset().mockResolvedValue([]);
    (mockPrisma.$queryRawUnsafe as any).mockReset().mockResolvedValue([]);
    (mockPrisma.$transaction as any).mockReset().mockImplementation((fn: any) => {
        if (typeof fn === 'function') return fn(mockPrisma);
        return Promise.all(fn);
    });
}
