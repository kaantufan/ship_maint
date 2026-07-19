import { Department, PrismaClient, Sector, UserRole, UserStatus } from '@prisma/client';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';

const prisma = new PrismaClient();
const COMPANY_ID = process.env.AUDIT_COMPANY_ID || '';
const PASSWORD = process.env.AUDIT_USER_PASSWORD || '';
const RUN_NONCE = process.env.AUDIT_RUN_NONCE || '';
const EMAIL_SUFFIX = process.env.AUDIT_EMAIL_SUFFIX || '';

async function databaseFingerprint(): Promise<string> {
    const [identity] = await prisma.$queryRaw<Array<{
        database: string;
        username: string;
        serverAddress: string | null;
        serverPort: number | null;
    }>>`SELECT
        current_database() AS database,
        current_user AS username,
        inet_server_addr()::text AS "serverAddress",
        inet_server_port() AS "serverPort"`;
    return crypto
        .createHash('sha256')
        .update(JSON.stringify(identity))
        .digest('hex');
}

async function assertSafeEnvironment(mode: string | undefined) {
    if (process.env.NODE_ENV !== 'development') {
        throw new Error('User-testing fixtures require NODE_ENV=development.');
    }
    if (process.env.ALLOW_AUDIT_FIXTURE !== 'NERYTH_DISPOSABLE_AUDIT') {
        throw new Error('Set ALLOW_AUDIT_FIXTURE=NERYTH_DISPOSABLE_AUDIT explicitly.');
    }
    const expectedFingerprint = process.env.AUDIT_DB_FINGERPRINT;
    const actualFingerprint = await databaseFingerprint();
    if (!expectedFingerprint || expectedFingerprint !== actualFingerprint) {
        throw new Error('AUDIT_DB_FINGERPRINT does not match the connected database. Run the read-only fingerprint command first.');
    }
    if (!COMPANY_ID.startsWith('codex-audit-') || COMPANY_ID.length < 20) {
        throw new Error('AUDIT_COMPANY_ID must start with codex-audit-.');
    }
    if (!/^[a-z0-9-]+$/.test(EMAIL_SUFFIX)) {
        throw new Error('AUDIT_EMAIL_SUFFIX must contain lowercase letters, numbers, or hyphens.');
    }
    if (RUN_NONCE.length < 24) {
        throw new Error('AUDIT_RUN_NONCE must contain at least 24 characters.');
    }
    if (mode === 'create' && PASSWORD.length < 16) {
        throw new Error('AUDIT_USER_PASSWORD must contain at least 16 characters.');
    }
}

async function cleanup() {
    const company = await prisma.company.findUnique({
        where: { id: COMPANY_ID },
        select: { features: true },
    });
    if (!company) return;
    const features = company.features as Record<string, unknown>;
    if (features.disposableAuditFixture !== true || features.runNonce !== RUN_NONCE) {
        throw new Error('Refusing cleanup: fixture ownership nonce does not match.');
    }
    // Delivery evidence intentionally uses RESTRICT relations in production.
    // A disposable fixture owns its synthetic delivery rows, so remove those
    // explicitly before relying on Company cascade relations for business data.
    await prisma.$transaction(async (tx) => {
        await tx.emailDeliveryEvent.deleteMany({ where: { companyId: COMPANY_ID } });
        await tx.notificationOutbox.deleteMany({ where: { companyId: COMPANY_ID } });
        await tx.company.delete({ where: { id: COMPANY_ID } });
    });
}

async function create() {
    await cleanup();
    const passwordHash = await bcrypt.hash(PASSWORD, 12);
    await prisma.company.create({
        data: {
            id: COMPANY_ID,
            name: 'Codex User Testing',
            subdomain: COMPANY_ID,
            status: 'trial',
            plan: 'enterprise',
            maxUsers: 30,
            maxFacilities: 20,
            features: { disposableAuditFixture: true, runNonce: RUN_NONCE },
        },
    });

    const facilityType = await prisma.facilityType.create({
        data: {
            name: 'Audit Facility',
            description: 'Disposable user-testing fixture',
            companyId: COMPANY_ID,
        },
    });
    const managerRank = await prisma.rank.create({
        data: {
            name: 'Audit Manager',
            level: 1,
            canApprove: true,
            canManagePersonnel: true,
            maxManageableLevel: 5,
            canAssignPermissions: true,
            department: Department.MANAGEMENT,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE', 'MAINTENANCE_APPROVE',
                'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE', 'WORK_ORDER_MANAGE',
                'INVENTORY_VIEW', 'INVENTORY_MANAGE', 'DOCUMENT_MANAGE',
                'PERSONNEL_VIEW', 'PERSONNEL_CREATE', 'PERSONNEL_UPDATE', 'RANK_VIEW',
            ],
            companyId: COMPANY_ID,
        },
    });
    const technicianRank = await prisma.rank.create({
        data: {
            name: 'Audit Technician',
            level: 2,
            department: Department.TECHNICAL,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE',
                'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE', 'INVENTORY_VIEW',
            ],
            companyId: COMPANY_ID,
        },
    });
    await prisma.maintenanceType.createMany({
        data: [
            { name: 'Planned Audit Maintenance', color: '#2563EB', companyId: COMPANY_ID },
            { name: 'Corrective Audit Maintenance', color: '#DC2626', companyId: COMPANY_ID },
        ],
    });

    const userSpecs: Array<{ slug: string; role: UserRole; rankId?: string }> = [
        { slug: 'superadmin', role: UserRole.SUPER_ADMIN },
        { slug: 'admin', role: UserRole.ADMIN },
        { slug: 'manager', role: UserRole.MANAGER, rankId: managerRank.id },
        { slug: 'technician', role: UserRole.TECHNICIAN, rankId: technicianRank.id },
        { slug: 'viewer', role: UserRole.VIEWER },
        { slug: 'requester', role: UserRole.REQUESTER },
    ];
    const users = await Promise.all(userSpecs.map(({ slug, role, rankId }) => prisma.user.create({
        data: {
            email: `audit.${slug}.${EMAIL_SUFFIX}@neryth.test`,
            username: `audit_${slug}`,
            passwordHash,
            name: `Audit ${slug[0].toUpperCase()}${slug.slice(1)}`,
            role,
            rankId,
            status: UserStatus.APPROVED,
            emailVerified: true,
            onboardingCompleted: true,
            companyId: COMPANY_ID,
        },
    })));

    const facilities = await Promise.all(Object.values(Sector).map((sector, index) => prisma.facility.create({
        data: {
            name: `Audit ${sector.replace(/_/g, ' ')}`,
            identifier: `AUD-${String(index + 1).padStart(2, '0')}`,
            sector,
            slaEnabled: sector === Sector.DEFAULT,
            companyId: COMPANY_ID,
            facilityTypeId: facilityType.id,
        },
    })));

    const assignments = users.flatMap((user) => {
        const count = user.role === UserRole.SUPER_ADMIN || user.role === UserRole.ADMIN
            ? facilities.length
            : user.role === UserRole.MANAGER
                ? 3
                : 1;
        const offset = user.role === UserRole.VIEWER ? 1 : 0;
        return facilities.slice(offset, offset + count).map((facility) => ({
            userId: user.id,
            facilityId: facility.id,
            companyId: COMPANY_ID,
        }));
    });
    await prisma.facilityAssignment.createMany({ data: assignments });

    for (const facility of facilities) {
        const system = await prisma.system.create({
            data: { name: `${facility.name} Core System`, facilityId: facility.id, companyId: COMPANY_ID },
        });
        await prisma.part.create({
            data: {
                name: `${facility.name} Audit Asset`,
                partNumber: `${facility.identifier}-ASSET`,
                systemId: system.id,
                companyId: COMPANY_ID,
                maintenanceIntervalDays: 30,
            },
        });
    }

    console.log(JSON.stringify({
        companyId: COMPANY_ID,
        users: users.map((user) => user.email),
        facilityCount: facilities.length,
    }));
}

async function main() {
    const mode = process.argv[2];
    if (mode === 'fingerprint') {
        console.log(await databaseFingerprint());
        return;
    }
    await assertSafeEnvironment(mode);
    if (mode === 'create') return create();
    if (mode === 'cleanup') return cleanup();
    throw new Error('Usage: ts-node prisma/user-testing-fixture.ts <fingerprint|create|cleanup>');
}

main()
    .finally(async () => prisma.$disconnect());
