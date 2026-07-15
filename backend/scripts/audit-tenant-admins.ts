import 'dotenv/config';
import { UserRole, UserStatus } from '@prisma/client';
import { prisma } from '../src/config/database';
import { getTenantPrisma } from '../src/config/tenantPrisma';

interface CliOptions {
    companyId: string;
    targetEmail?: string;
    json: boolean;
}

const USER_SELECT = {
    id: true,
    name: true,
    email: true,
    role: true,
    status: true,
    isActive: true,
    emailVerified: true,
    deletedAt: true,
    updatedAt: true,
} as const;

function usage(): string {
    return `Usage:
  npm run audit:tenant-admins -- --company-id <tenant-id> [--target-email <email>] [--json]

Options:
  --company-id <tenant-id>     Required; never inferred from environment.
  --target-email <email>       Optional target lookup (case-insensitive).
  --json                       Emit machine-readable output.
  --help                       Show this help.

This command is strictly read-only. It reports active approved tenant ADMIN
rows, the target's canonical role, and legacy tenant SUPER_ADMIN rows.`;
}

function takeValue(args: string[], index: number, flag: string): { value: string; nextIndex: number } {
    const value = args[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
    return { value, nextIndex: index + 1 };
}

export function parseTenantAdminAuditArgs(args: string[]): CliOptions | { help: true } {
    let companyId = '';
    let targetEmail: string | undefined;
    let json = false;
    const seen = new Set<string>();

    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index];
        if (arg === '--help') return { help: true };
        if (arg === '--json') {
            if (seen.has(arg)) throw new Error(`Duplicate argument: ${arg}`);
            seen.add(arg);
            json = true;
            continue;
        }

        const inline = arg.match(/^(--company-id|--target-email)=(.+)$/);
        if (inline) {
            const [, flag, value] = inline;
            if (seen.has(flag)) throw new Error(`Duplicate argument: ${flag}`);
            seen.add(flag);
            if (flag === '--company-id') companyId = value;
            else targetEmail = value;
            continue;
        }

        if (arg === '--company-id' || arg === '--target-email') {
            if (seen.has(arg)) throw new Error(`Duplicate argument: ${arg}`);
            seen.add(arg);
            const value = takeValue(args, index, arg);
            index = value.nextIndex;
            if (arg === '--company-id') companyId = value.value;
            else targetEmail = value.value;
            continue;
        }

        throw new Error(`Unknown argument: ${arg}`);
    }

    if (!companyId.trim()) throw new Error('--company-id is required and must be explicit');
    if (targetEmail !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail.trim())) {
        throw new Error('--target-email must be a valid email address');
    }
    return {
        companyId: companyId.trim(),
        targetEmail: targetEmail?.trim().toLowerCase(),
        json,
    };
}

function canonicalRole(role: UserRole): string {
    return role === UserRole.SUPER_ADMIN ? 'LEGACY_SUPER_ADMIN' : role;
}

function publicUser(row: any) {
    return {
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role,
        canonicalRole: canonicalRole(row.role),
        status: row.status,
        isActive: row.isActive,
        emailVerified: row.emailVerified,
        deletedAt: row.deletedAt,
        updatedAt: row.updatedAt,
    };
}

export async function auditTenantAdmins(options: CliOptions) {
    // getTenantPrisma adds a company predicate and is read-only in this script;
    // no create/update/delete delegate is ever called here.
    const db = getTenantPrisma(options.companyId);
    const rows = await db.user.findMany({
        where: { role: { in: [UserRole.ADMIN, UserRole.SUPER_ADMIN] }, _includeDeleted: true } as any,
        select: USER_SELECT,
        orderBy: { email: 'asc' },
    });

    const activeApprovedAdmins = rows
        .filter((row: any) => row.role === UserRole.ADMIN
            && row.status === UserStatus.APPROVED
            && row.isActive === true
            && row.deletedAt === null)
        .map(publicUser);
    const legacyTenantSuperAdmins = rows
        .filter((row: any) => row.role === UserRole.SUPER_ADMIN)
        .map(publicUser);

    let target: ReturnType<typeof publicUser> | null = null;
    if (options.targetEmail) {
        const found = rows.find((row: any) => row.email.toLowerCase() === options.targetEmail);
        target = found ? publicUser(found) : null;
    }

    return {
        readOnly: true,
        companyId: options.companyId,
        targetEmail: options.targetEmail ?? null,
        activeApprovedAdmins,
        activeApprovedAdminCount: activeApprovedAdmins.length,
        target,
        targetCanonicalRole: target?.canonicalRole ?? null,
        legacyTenantSuperAdmins,
        legacyTenantSuperAdminCount: legacyTenantSuperAdmins.length,
    };
}

async function main(): Promise<void> {
    const parsed = parseTenantAdminAuditArgs(process.argv.slice(2));
    if ('help' in parsed) {
        console.log(usage());
        return;
    }
    const report = await auditTenantAdmins(parsed);
    if (parsed.json) {
        console.log(JSON.stringify(report, null, 2));
        return;
    }

    console.log(`Tenant admin audit (READ-ONLY): ${report.companyId}`);
    console.log(`Active approved ADMIN rows: ${report.activeApprovedAdminCount}`);
    if (report.activeApprovedAdmins.length > 0) console.table(report.activeApprovedAdmins);
    console.log(`Legacy tenant SUPER_ADMIN rows: ${report.legacyTenantSuperAdminCount}`);
    if (report.legacyTenantSuperAdmins.length > 0) console.table(report.legacyTenantSuperAdmins);
    if (parsed.targetEmail) {
        console.log(`Target canonical role (${parsed.targetEmail}): ${report.targetCanonicalRole ?? 'NOT_FOUND'}`);
        if (report.target) console.table([report.target]);
    }
}

main()
    .catch((error) => {
        console.error(error instanceof Error ? error.message : 'Tenant admin audit failed');
        process.exitCode = 1;
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
