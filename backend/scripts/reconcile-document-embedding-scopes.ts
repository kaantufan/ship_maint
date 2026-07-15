import 'dotenv/config';
import { prisma } from '../src/config/database';
import { getTenantPrisma } from '../src/config/tenantPrisma';
import { reconcileDocumentEmbeddingScopes } from '../src/audits/documentEmbeddingScopeReconciliation';
import { parseDocumentEmbeddingScopeCliArgs } from '../src/audits/documentEmbeddingScopeCli';
import {
    checkRedisAvailability,
    closeQueues,
    initializeQueues,
    initializeRedisConnection,
    scheduleDocumentProcessing,
} from '../src/queues';

let queuesInitialized = false;

function printUsage(): void {
    console.log(`Usage:
  npm run audit:document-embedding-scopes -- --company-id <tenant-id>
  npm run audit:document-embedding-scopes -- --company-id <tenant-id> --apply --confirm-company-id <tenant-id>

Default mode is read-only. APPLY only writes deterministic sourceKey/facility
repairs and never merges or deletes embedding rows. Ambiguous, detached,
cross-tenant, and inactive rows remain in place and keep blocking the contract.
Redis is required in APPLY mode only when a canonical facility rescope queues a
document for deterministic re-embedding.`);
}

async function main(): Promise<void> {
    const options = parseDocumentEmbeddingScopeCliArgs(process.argv.slice(2));
    if (options.help) {
        printUsage();
        return;
    }

    const db = getTenantPrisma(options.companyId);
    if (options.apply) {
        if (!(await checkRedisAvailability())) {
            throw new Error('Redis is required in APPLY mode to queue deterministic re-embedding');
        }
        initializeRedisConnection();
        initializeQueues();
        queuesInitialized = true;
    }

    const result = await reconcileDocumentEmbeddingScopes(
        db,
        options.companyId,
        {
            apply: options.apply,
            confirmCompanyId: options.apply ? options.companyId : undefined,
            enqueueDocument: options.apply
                ? async (documentId, facilityId) => {
                    const document = await db.document.findFirst({
                        where: { id: documentId },
                    });
                    if (!document) return false;
                    const job = await scheduleDocumentProcessing({
                        documentId,
                        companyId: options.companyId,
                        facilityId,
                        filePath: document.filePath,
                        fileType: document.fileType,
                        fileName: document.title || document.fileName || 'untitled',
                        uploadedById: document.uploadedById || 'embedding-reconciliation',
                        category: document.category,
                    });
                    return Boolean(job);
                }
                : undefined,
        },
    );
    console.log(JSON.stringify(result, null, 2));
}

main()
    .catch((error) => {
        console.error(error instanceof Error ? error.message : 'Embedding scope reconciliation failed');
        process.exitCode = 1;
    })
    .finally(async () => {
        if (queuesInitialized) await closeQueues();
        await prisma.$disconnect();
    });
