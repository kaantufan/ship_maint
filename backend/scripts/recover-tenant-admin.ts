import 'dotenv/config';
import { prisma } from '../src/config/database';
import { getTenantPrisma } from '../src/config/tenantPrisma';
import { recoverTenantAdmin } from '../src/services/tenantAdminRecoveryService';

interface RecoveryCliOptions {
    companyId: string;
    targetUserId: string;
    platformAdminId: string;
    reason: string;
    breakGlassConfirm: string;
}

function usage(): string {
    return `Usage:
  npm run recover:tenant-admin -- \
    --company-id <tenant-id> \
    --target-user-id <user-id> \
    --platform-admin-id <platform-admin-id> \
    --reason "<business reason>" \
    --break-glass-confirm "BREAK_GLASS_CONFIRM=<tenant-id>:<user-id>:ADMIN"

The target role is fixed to ADMIN. There is intentionally no --role flag.
The platform administrator password (and, when enabled, TOTP) is requested
through hidden TTY input. Neither credential may be passed via argv or env.
The command performs a live mutation only after the exact confirmation string
matches the supplied company and target IDs. Never run it against production
without an approved incident/change record.`;
}

function takeValue(args: string[], index: number, flag: string): { value: string; nextIndex: number } {
    const value = args[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
    return { value, nextIndex: index + 1 };
}

export function parseRecoveryArgs(args: string[]): RecoveryCliOptions | { help: true } {
    const values: Partial<Record<keyof RecoveryCliOptions, string>> = {};
    const flags: Record<string, keyof RecoveryCliOptions> = {
        '--company-id': 'companyId',
        '--target-user-id': 'targetUserId',
        '--platform-admin-id': 'platformAdminId',
        '--reason': 'reason',
        '--break-glass-confirm': 'breakGlassConfirm',
    };
    const seen = new Set<string>();

    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index];
        if (arg === '--help') return { help: true };
        if (arg === '--role') {
            throw new Error('--role is forbidden; recovery always promotes to ADMIN');
        }

        const inline = arg.match(/^(--company-id|--target-user-id|--platform-admin-id|--reason|--break-glass-confirm)=(.*)$/);
        if (inline) {
            const [, flag, value] = inline;
            if (!value) throw new Error(`${flag} requires a non-empty value`);
            if (seen.has(flag)) throw new Error(`Duplicate argument: ${flag}`);
            seen.add(flag);
            values[flags[flag]] = value;
            continue;
        }

        const key = flags[arg];
        if (!key) throw new Error(`Unknown argument: ${arg}`);
        if (seen.has(arg)) throw new Error(`Duplicate argument: ${arg}`);
        seen.add(arg);
        const value = takeValue(args, index, arg);
        index = value.nextIndex;
        values[key] = value.value;
    }

    const required: Array<[keyof RecoveryCliOptions, string]> = [
        ['companyId', '--company-id'],
        ['targetUserId', '--target-user-id'],
        ['platformAdminId', '--platform-admin-id'],
        ['reason', '--reason'],
        ['breakGlassConfirm', '--break-glass-confirm'],
    ];
    for (const [key, flag] of required) {
        if (!values[key]?.trim()) throw new Error(`${flag} is required`);
    }

    const options = values as RecoveryCliOptions;
    const expected = `BREAK_GLASS_CONFIRM=${options.companyId}:${options.targetUserId}:ADMIN`;
    if (options.breakGlassConfirm !== expected) {
        throw new Error(`Exact confirmation required: ${expected}`);
    }
    return {
        companyId: options.companyId.trim(),
        targetUserId: options.targetUserId.trim(),
        platformAdminId: options.platformAdminId.trim(),
        reason: options.reason.trim(),
        breakGlassConfirm: options.breakGlassConfirm,
    };
}

/** Read a credential from the controlling TTY without echoing or logging it. */
export function readHiddenTty(prompt: string): Promise<string> {
    if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
        throw new Error('A controlling TTY is required for hidden credential input; password/TOTP cannot come from argv or env');
    }

    const input = process.stdin;
    const output = process.stdout;
    return new Promise((resolve, reject) => {
        let value = '';
        let settled = false;
        const finish = (error?: Error) => {
            if (settled) return;
            settled = true;
            input.setRawMode?.(false);
            input.pause();
            input.removeListener('data', onData);
            output.write('\n');
            if (error) reject(error);
            else resolve(value);
        };
        const onData = (chunk: Buffer | string) => {
            const text = chunk.toString('utf8');
            for (const character of text) {
                if (character === '\u0003') {
                    finish(new Error('Credential prompt cancelled'));
                    return;
                }
                if (character === '\r' || character === '\n') {
                    finish();
                    return;
                }
                if (character === '\u007f' || character === '\b') {
                    value = value.slice(0, -1);
                    continue;
                }
                value += character;
            }
        };

        output.write(prompt);
        input.setRawMode(true);
        input.resume();
        input.on('data', onData);
    });
}

async function main(): Promise<void> {
    const parsed = parseRecoveryArgs(process.argv.slice(2));
    if ('help' in parsed) {
        console.log(usage());
        return;
    }

    // Confirmation is validated before any credential prompt or database read.
    const password = await readHiddenTty('Platform administrator password: ');
    const platformAdmin = await prisma.adminUser.findUnique({
        where: { id: parsed.platformAdminId },
        select: { totpEnabled: true },
    });
    const totpCode = platformAdmin?.totpEnabled
        ? await readHiddenTty('Platform administrator TOTP: ')
        : undefined;

    const tenantDb = getTenantPrisma(parsed.companyId);
    const result = await recoverTenantAdmin(tenantDb as any, {
        companyId: parsed.companyId,
        targetUserId: parsed.targetUserId,
        platformAdminId: parsed.platformAdminId,
        password,
        totpCode,
        reason: parsed.reason,
    });
    console.log(JSON.stringify(result, null, 2));
}

main()
    .catch((error) => {
        const code = error && typeof error === 'object' && 'code' in error
            ? String((error as { code: unknown }).code)
            : 'RECOVERY_FAILED';
        const message = error instanceof Error ? error.message : 'Tenant admin recovery failed';
        console.error(`${code}: ${message}`);
        process.exitCode = 1;
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
