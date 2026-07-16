import 'dotenv/config';
import { getTenantPrisma } from '../src/config/tenantPrisma';
import { prisma } from '../src/config/database';
import {
    executeInventoryScopeCli,
    type InventoryScopeCliDependencies,
    type InventoryScopeReadClient,
} from '../src/services/inventoryScopeService';

const dependencies: InventoryScopeCliDependencies = {
    createTenantClient: (companyId) => getTenantPrisma(companyId) as unknown as InventoryScopeReadClient,
    disconnect: () => prisma.$disconnect(),
    stdout: (value) => console.log(value),
    stderr: (value) => console.error(value),
};

async function main(): Promise<void> {
    process.exitCode = await executeInventoryScopeCli(
        process.argv.slice(2),
        process.env.AUDIT_COMPANY_ID,
        dependencies,
    );
}

if (require.main === module) {
    void main();
}
