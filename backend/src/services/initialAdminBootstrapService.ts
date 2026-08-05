import bcrypt from 'bcryptjs';
import { AdminRole, Prisma } from '@prisma/client';
import { prisma } from '../config/database';

const INITIAL_ADMIN_LOCK_ID = 7_341_682_511;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function containsControlCharacters(value: string): boolean {
    for (const character of value) {
        const codePoint = character.codePointAt(0)!;
        if (codePoint <= 31 || codePoint === 127) return true;
    }
    return false;
}

export interface InitialAdminInput {
    email: string;
    name: string;
    password: string;
}

export interface InitialAdminResult {
    created: boolean;
    adminId: string;
    email: string;
}

type InitialAdminTransaction = Pick<Prisma.TransactionClient, '$executeRaw' | 'company' | 'adminUser' | 'adminAuditLog'>;
type InitialAdminDatabase = {
    $transaction<T>(
        callback: (tx: InitialAdminTransaction) => Promise<T>,
        options?: { isolationLevel: Prisma.TransactionIsolationLevel },
    ): Promise<T>;
};
type PasswordHasher = (password: string, rounds: number) => Promise<string>;

function validateInput(input: InitialAdminInput): { email: string; name: string; password: string } {
    const email = input.email.trim().toLowerCase();
    const name = input.name.trim();
    if (email.length > 254 || !EMAIL_PATTERN.test(email) || containsControlCharacters(email)) {
        throw new Error('INVALID_ADMIN_EMAIL');
    }
    if (name.length < 2 || name.length > 120 || containsControlCharacters(name)) {
        throw new Error('INVALID_ADMIN_NAME');
    }
    if (
        input.password.length < 16
        // bcrypt hashes only the first 72 UTF-8 bytes. Reject longer secrets
        // instead of silently accepting distinct passwords as equivalent.
        || Buffer.byteLength(input.password, 'utf8') > 72
        || containsControlCharacters(input.password)
        || !/[a-z]/.test(input.password)
        || !/[A-Z]/.test(input.password)
        || !/[0-9]/.test(input.password)
        || !/[^A-Za-z0-9]/.test(input.password)
        || input.password.toLowerCase().includes(email.split('@')[0])
    ) {
        throw new Error('INVALID_ADMIN_PASSWORD');
    }
    return { email, name, password: input.password };
}

export async function bootstrapInitialPlatformAdmin(
    input: InitialAdminInput,
    db: InitialAdminDatabase = prisma,
    hashPassword: PasswordHasher = bcrypt.hash,
): Promise<InitialAdminResult> {
    const validated = validateInput(input);

    return db.$transaction(async (tx) => {
        // A transaction-scoped advisory lock makes different-email races safe;
        // a unique email constraint alone would still allow two first admins.
        // @neryth/raw-sql-scope -- platform control plane before any tenant rows exist
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${INITIAL_ADMIN_LOCK_ID})`;

        const [companyCount, admins] = await Promise.all([
            tx.company.count(),
            tx.adminUser.findMany({ select: { id: true, email: true }, take: 2 }),
        ]);
        if (companyCount !== 0) throw new Error('CONTROL_PLANE_NOT_EMPTY');
        if (admins.length !== 0) {
            if (admins.length === 1 && admins[0].email.toLowerCase() === validated.email) {
                return { created: false, adminId: admins[0].id, email: validated.email };
            }
            throw new Error('INITIAL_ADMIN_ALREADY_EXISTS');
        }

        const passwordHash = await hashPassword(validated.password, 12);
        const admin = await tx.adminUser.create({
            data: {
                email: validated.email,
                name: validated.name,
                passwordHash,
                role: AdminRole.SUPER_ADMIN,
                isActive: true,
                passwordChangedAt: new Date(),
            },
        });
        await tx.adminAuditLog.create({
            data: {
                adminUserId: admin.id,
                action: 'INITIAL_PLATFORM_ADMIN_BOOTSTRAP',
                description: 'Initial platform administrator created on an empty control plane',
                result: { outcome: 'success', enrollmentRequired: ['passkey', 'recovery_codes'] },
            },
        });
        return { created: true, adminId: admin.id, email: admin.email };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
