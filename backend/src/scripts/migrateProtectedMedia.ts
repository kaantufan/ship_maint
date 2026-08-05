import path from 'path';
import { config } from '../config';
import { prisma } from '../config/database';
import { getTenantPrisma } from '../config/tenantPrisma';
import {
    PROTECTED_MEDIA_SOURCE_CLEANUP_APPROVAL,
    runProtectedMediaMigration,
} from '../services/protectedMediaMigrationService';
import { getStorageService } from '../services/storageService';

export type ProtectedMediaCliOptions = {
    mode: 'dry-run' | 'apply' | 'cleanup-source';
    sourceRoot: string;
    cleanupApproval?: string;
};

function readOption(args: string[], name: string): string | undefined {
    const index = args.indexOf(name);
    if (index === -1) return undefined;
    const value = args[index + 1];
    if (!value || value.startsWith('--')) {
        throw new Error(`${name} requires a value`);
    }
    return value;
}

export function parseProtectedMediaMigrationArgs(args: string[]): ProtectedMediaCliOptions {
    const modes = [
        ['--dry-run', 'dry-run'],
        ['--apply', 'apply'],
        ['--cleanup-source', 'cleanup-source'],
    ] as const;
    const selected = modes.filter(([flag]) => args.includes(flag));
    if (selected.length !== 1) {
        throw new Error('Select exactly one of --dry-run, --apply, or --cleanup-source');
    }
    const known = new Set([
        '--dry-run',
        '--apply',
        '--cleanup-source',
        '--source-root',
        '--approval',
    ]);
    const seen = new Set<string>();
    for (let index = 0; index < args.length; index += 1) {
        const argument = args[index];
        if (!known.has(argument)) throw new Error('Unknown command-line argument');
        if (seen.has(argument)) throw new Error(`Duplicate option: ${argument}`);
        seen.add(argument);
        if (argument === '--source-root' || argument === '--approval') index += 1;
    }

    const sourceRoot = path.resolve(readOption(args, '--source-root') || config.uploadDir);
    const cleanupApproval = readOption(args, '--approval');
    if (selected[0][1] === 'cleanup-source'
        && cleanupApproval !== PROTECTED_MEDIA_SOURCE_CLEANUP_APPROVAL) {
        throw new Error(
            `--cleanup-source requires --approval ${PROTECTED_MEDIA_SOURCE_CLEANUP_APPROVAL}`,
        );
    }
    if (selected[0][1] !== 'cleanup-source' && cleanupApproval !== undefined) {
        throw new Error('--approval is only valid with --cleanup-source');
    }
    return { mode: selected[0][1], sourceRoot, cleanupApproval };
}

export async function main(args: string[] = process.argv.slice(2)): Promise<number> {
    try {
        const options = parseProtectedMediaMigrationArgs(args);
        const summary = await runProtectedMediaMigration({
            ...options,
            platformDb: prisma,
            getTenantDb: getTenantPrisma,
            storage: getStorageService(),
        });
        process.stdout.write(`${JSON.stringify(summary)}\n`);
        return summary.failures.length === 0 ? 0 : 1;
    } catch {
        process.stderr.write(`${JSON.stringify({
            error: {
                code: 'PROTECTED_MEDIA_MIGRATION_ABORTED',
                message: 'Protected media migration aborted',
            },
        })}\n`);
        return 1;
    } finally {
        await prisma.$disconnect();
    }
}

if (require.main === module) {
    void main().then((exitCode) => {
        process.exitCode = exitCode;
    });
}
