import { PrismaClient } from '@prisma/client';
import { decryptSecret, encryptSecret, isEncrypted } from '../utils/encryption';

const LOCK_ID = 'neryth:encrypt-existing-secrets:v1';
const MINIMUM_KEY_BYTES = 32;

type SecretRow = { id: string; secretHash?: string; secret?: string };
type DatabaseOwnerRow = {
    currentUser: string;
    externalIntegrationOwner: string;
    webhookSubscriptionOwner: string;
};
type PlaintextCountRow = {
    externalIntegrations: number | bigint;
    webhookSubscriptions: number | bigint;
};

export type SecretEncryptionMigrationResult = {
    version: 1;
    kind: 'existing-secret-encryption';
    externalIntegrationsEncrypted: number;
    webhookSubscriptionsEncrypted: number;
    plaintextRemaining: 0;
};

type SecretMigrationTransaction = {
    // @neryth/raw-sql-scope -- type-only owner migration contract; no tenant request path
    $queryRawUnsafe<T>(query: string, ...values: unknown[]): Promise<T>;
    // @neryth/raw-sql-scope -- type-only owner migration contract; no tenant request path
    $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
    externalIntegration: {
        findMany(args: { select: { id: true; secretHash: true } }): Promise<SecretRow[]>;
        update(args: {
            where: { id: string };
            data: { secretHash: string };
            select: { id: true };
        }): Promise<unknown>;
    };
    webhookSubscription: {
        findMany(args: { select: { id: true; secret: true } }): Promise<SecretRow[]>;
        update(args: {
            where: { id: string };
            data: { secret: string };
            select: { id: true };
        }): Promise<unknown>;
    };
};

export type SecretMigrationClient = {
    $transaction<T>(
        action: (transaction: SecretMigrationTransaction) => Promise<T>,
        options: { maxWait: number; timeout: number },
    ): Promise<T>;
};

export type SecretMigrationCliClient = SecretMigrationClient & {
    $disconnect(): Promise<void>;
};

export type SecretMigrationCliIo = {
    stdout: { write(value: string): unknown };
    stderr: { write(value: string): unknown };
    processState: { exitCode?: string | number | null };
};

function requireDedicatedEncryptionKey(env: NodeJS.ProcessEnv): void {
    const key = env.SECRET_ENCRYPTION_KEY;
    if (!key || Buffer.byteLength(key, 'utf8') < MINIMUM_KEY_BYTES) {
        throw new Error('SECRET_ENCRYPTION_KEY must be a dedicated 32+ byte secret');
    }
}

function assertDatabaseOwner(rows: DatabaseOwnerRow[]): void {
    if (rows.length !== 1) {
        throw new Error('Secret tables or their ownership metadata are unavailable');
    }
    const [row] = rows;
    if (row.currentUser !== row.externalIntegrationOwner
        || row.currentUser !== row.webhookSubscriptionOwner) {
        throw new Error('Secret migration requires the database table-owner credential');
    }
}

function validateExistingCiphertext(value: string): void {
    if (isEncrypted(value)) {
        // This is also a key-rotation guard: a wrong key or malformed envelope
        // aborts the enclosing transaction before any restore evidence is signed.
        decryptSecret(value);
    }
}

export async function runSecretEncryptionMigration(
    client: SecretMigrationClient,
): Promise<SecretEncryptionMigrationResult> {
    requireDedicatedEncryptionKey(process.env);

    return client.$transaction(async (transaction) => {
        // @neryth/raw-sql-scope -- owner-only target restore advisory lock across all tenant rows
        await transaction.$executeRawUnsafe(
            'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
            LOCK_ID,
        );

        // @neryth/raw-sql-scope -- owner-only PostgreSQL catalog check; no tenant data is read
        const owners = await transaction.$queryRawUnsafe<DatabaseOwnerRow[]>(`
            SELECT current_user::text AS "currentUser",
                   pg_get_userbyid(integrations.relowner)::text AS "externalIntegrationOwner",
                   pg_get_userbyid(webhooks.relowner)::text AS "webhookSubscriptionOwner"
            FROM pg_class integrations
            JOIN pg_namespace integration_namespace
              ON integration_namespace.oid = integrations.relnamespace
            JOIN pg_class webhooks ON webhooks.relname = 'webhook_subscriptions'
            JOIN pg_namespace webhook_namespace
              ON webhook_namespace.oid = webhooks.relnamespace
            WHERE integration_namespace.nspname = 'public'
              AND integrations.relname = 'external_integrations'
              AND webhook_namespace.nspname = 'public'
        `);
        assertDatabaseOwner(owners);

        // @neryth/raw-sql-scope -- owner-only target restore table lock across all tenant rows
        await transaction.$executeRawUnsafe(
            'LOCK TABLE "external_integrations", "webhook_subscriptions" IN ACCESS EXCLUSIVE MODE',
        );

        const integrations = await transaction.externalIntegration.findMany({
            select: { id: true, secretHash: true },
        });
        const subscriptions = await transaction.webhookSubscription.findMany({
            select: { id: true, secret: true },
        });

        let externalIntegrationsEncrypted = 0;
        for (const integration of integrations) {
            const secret = integration.secretHash;
            if (typeof secret !== 'string') {
                throw new Error('External integration secret is missing');
            }
            if (isEncrypted(secret)) {
                validateExistingCiphertext(secret);
                continue;
            }
            const encrypted = encryptSecret(secret);
            validateExistingCiphertext(encrypted);
            await transaction.externalIntegration.update({
                where: { id: integration.id },
                data: { secretHash: encrypted },
                select: { id: true },
            });
            externalIntegrationsEncrypted += 1;
        }

        let webhookSubscriptionsEncrypted = 0;
        for (const subscription of subscriptions) {
            const secret = subscription.secret;
            if (typeof secret !== 'string') {
                throw new Error('Webhook subscription secret is missing');
            }
            if (isEncrypted(secret)) {
                validateExistingCiphertext(secret);
                continue;
            }
            const encrypted = encryptSecret(secret);
            validateExistingCiphertext(encrypted);
            await transaction.webhookSubscription.update({
                where: { id: subscription.id },
                data: { secret: encrypted },
                select: { id: true },
            });
            webhookSubscriptionsEncrypted += 1;
        }

        // @neryth/raw-sql-scope -- owner-only post-restore proof must cover every tenant row
        const remainingRows = await transaction.$queryRawUnsafe<PlaintextCountRow[]>(`
            SELECT
              (SELECT count(*) FROM "external_integrations"
               WHERE "secretHash" NOT LIKE 'enc:v1:%') AS "externalIntegrations",
              (SELECT count(*) FROM "webhook_subscriptions"
               WHERE "secret" NOT LIKE 'enc:v1:%') AS "webhookSubscriptions"
        `);
        if (remainingRows.length !== 1
            || Number(remainingRows[0].externalIntegrations) !== 0
            || Number(remainingRows[0].webhookSubscriptions) !== 0) {
            throw new Error('Plaintext secret verification failed');
        }

        return {
            version: 1,
            kind: 'existing-secret-encryption',
            externalIntegrationsEncrypted,
            webhookSubscriptionsEncrypted,
            plaintextRemaining: 0,
        };
    }, { maxWait: 10_000, timeout: 600_000 });
}

export async function runSecretEncryptionMigrationCli(
    migrationClient: SecretMigrationCliClient,
    io: SecretMigrationCliIo,
): Promise<void> {
    try {
        const result = await runSecretEncryptionMigration(migrationClient);
        io.stdout.write(`${JSON.stringify(result)}\n`);
    } catch {
        // Do not serialize database errors: driver diagnostics can contain query
        // values. The caller receives a fail-closed status without secret data.
        io.stderr.write('Existing-secret encryption migration failed.\n');
        io.processState.exitCode = 1;
    } finally {
        await migrationClient.$disconnect();
    }
}

if (require.main === module) {
    // Use a dedicated no-query-log client: even driver diagnostics must not
    // serialize secret-bearing mutation arguments.
    const migrationClient = new PrismaClient({ log: [] }) as unknown as SecretMigrationCliClient;
    void runSecretEncryptionMigrationCli(migrationClient, {
        stdout: process.stdout,
        stderr: process.stderr,
        processState: process,
    });
}
