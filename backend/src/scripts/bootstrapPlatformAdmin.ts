import 'dotenv/config';
import { prisma } from '../config/database';
import { bootstrapInitialPlatformAdmin } from '../services/initialAdminBootstrapService';
import { parseInitialAdminArgs, readHiddenTty } from '../services/initialAdminBootstrapCli';

function usage(): string {
    return 'Usage: npm run bootstrap:platform-admin -- --email <email> --name <name>\nPassword and confirmation are read from a hidden controlling-TTY prompt; password argv/env flags are forbidden.';
}

export async function main(): Promise<void> {
    const parsed = parseInitialAdminArgs(process.argv.slice(2));
    if ('help' in parsed) {
        console.log(usage());
        return;
    }
    const password = await readHiddenTty('Initial platform-admin password: ');
    const confirmation = await readHiddenTty('Confirm password: ');
    if (password !== confirmation) throw new Error('PASSWORD_CONFIRMATION_MISMATCH');
    const result = await bootstrapInitialPlatformAdmin({ ...parsed, password });
    console.log(JSON.stringify({
        created: result.created,
        adminId: result.adminId,
        email: result.email,
        nextRequiredSteps: ['enroll_passkey', 'generate_recovery_codes'],
    }));
}

export async function runInitialPlatformAdminBootstrap(): Promise<void> {
    try {
        await main();
    } catch (error) {
        const candidate = error instanceof Error ? error.message : '';
        const allowedCodes = new Set([
            'INVALID_ADMIN_EMAIL',
            'INVALID_ADMIN_NAME',
            'INVALID_ADMIN_PASSWORD',
            'CONTROL_PLANE_NOT_EMPTY',
            'INITIAL_ADMIN_ALREADY_EXISTS',
            'PASSWORD_CONFIRMATION_MISMATCH',
            'Credential prompt cancelled',
        ]);
        const code = allowedCodes.has(candidate) ? candidate : 'INITIAL_ADMIN_BOOTSTRAP_FAILED';
        console.error(JSON.stringify({ error: { code } }));
        process.exitCode = 1;
    } finally {
        await prisma.$disconnect();
    }
}

if (require.main === module) {
    void runInitialPlatformAdminBootstrap();
}
