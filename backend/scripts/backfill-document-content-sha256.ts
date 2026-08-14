import 'dotenv/config';
import { getTenantPrisma } from '../src/config/tenantPrisma';
import { prisma } from '../src/config/database';
import { getStorageService } from '../src/services/storageService';
import {
    backfillDocumentContentSha256,
    parseDocumentHashBackfillArgs,
} from '../src/services/documentContentHashBackfillService';

async function main(): Promise<void> {
    const options = parseDocumentHashBackfillArgs(process.argv.slice(2));
    const receipt = await backfillDocumentContentSha256(
        getTenantPrisma(options.companyId),
        getStorageService(),
        options,
    );
    process.stdout.write(`${JSON.stringify(receipt)}\n`);
    if (receipt.failed > 0 || receipt.conflicts > 0) process.exitCode = 2;
}

if (require.main === module) {
    void main()
        .catch((error) => {
            process.stderr.write(`${error instanceof Error ? error.message : 'BACKFILL_FAILED'}\n`);
            process.exitCode = 1;
        })
        .finally(async () => prisma.$disconnect());
}
