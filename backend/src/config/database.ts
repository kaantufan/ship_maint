import { PrismaClient } from '@prisma/client';

// Connection pool tuning via DATABASE_URL params:
// ?connection_limit=10&pool_timeout=20
// In production, set these in the DATABASE_URL env var.
// Prisma uses a built-in connection pool; default pool size = num_physical_cpus * 2 + 1

// Create a singleton instance of PrismaClient
const globalForPrisma = globalThis as unknown as {
    prisma: PrismaClient | undefined;
};

export const prisma = globalForPrisma.prisma ?? new PrismaClient({
    log: process.env.NODE_ENV === 'development'
        ? ['query', 'error', 'warn']
        : ['error'],
    // Datasource URL is configured via env var (DATABASE_URL)
    // Connection pool size can be tuned via ?connection_limit=N in the URL
});

if (process.env.NODE_ENV !== 'production') {
    globalForPrisma.prisma = prisma;
}

// Graceful shutdown
process.on('beforeExit', async () => {
    await prisma.$disconnect();
});
