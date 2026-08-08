import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    runSecretEncryptionMigrationCli,
    runSecretEncryptionMigration,
    type SecretMigrationCliIo,
    type SecretMigrationClient,
} from './encryptExistingSecrets';
import { decryptSecret, isEncrypted } from '../utils/encryption';

type IntegrationRow = { id: string; secretHash?: string };
type SubscriptionRow = { id: string; secret?: string };

class FakeSecretMigrationClient implements SecretMigrationClient {
    integrations: IntegrationRow[];
    subscriptions: SubscriptionRow[];
    currentUser = 'postgres';
    integrationOwner = 'postgres';
    subscriptionOwner = 'postgres';
    ownerMetadataAvailable = true;
    failWebhookUpdate = false;
    forcePlaintextPostCount = false;
    disconnectCount = 0;
    calls: string[] = [];

    constructor(
        integrations: IntegrationRow[] = [],
        subscriptions: SubscriptionRow[] = [],
    ) {
        this.integrations = structuredClone(integrations);
        this.subscriptions = structuredClone(subscriptions);
    }

    async $transaction<T>(
        action: (transaction: Parameters<SecretMigrationClient['$transaction']>[0] extends
            (transaction: infer Transaction) => Promise<unknown> ? Transaction : never) => Promise<T>,
        options: { maxWait: number; timeout: number },
    ): Promise<T> {
        expect(options).toEqual({ maxWait: 10_000, timeout: 600_000 });
        const integrationSnapshot = structuredClone(this.integrations);
        const subscriptionSnapshot = structuredClone(this.subscriptions);
        const transaction = {
            $queryRawUnsafe: async <Result>(query: string, ...values: unknown[]): Promise<Result> => {
                if (query.includes('pg_get_userbyid')) {
                    this.calls.push('owner-check');
                    if (!this.ownerMetadataAvailable) return [] as Result;
                    return [{
                        currentUser: this.currentUser,
                        externalIntegrationOwner: this.integrationOwner,
                        webhookSubscriptionOwner: this.subscriptionOwner,
                    }] as Result;
                }
                if (query.includes('plaintextRemaining') || query.includes('NOT LIKE')) {
                    this.calls.push('post-count');
                    const externalIntegrations = this.forcePlaintextPostCount
                        ? 1
                        : this.integrations.filter((row) => !isEncrypted(row.secretHash)).length;
                    const webhookSubscriptions = this.subscriptions
                        .filter((row) => !isEncrypted(row.secret)).length;
                    return [{ externalIntegrations, webhookSubscriptions }] as Result;
                }
                throw new Error('Unexpected query');
            },
            $executeRawUnsafe: async (query: string, ...values: unknown[]): Promise<number> => {
                if (query.includes('pg_advisory_xact_lock')) {
                    this.calls.push(`advisory-lock:${String(values[0])}`);
                    return 0;
                }
                expect(query).toContain('ACCESS EXCLUSIVE');
                this.calls.push('table-lock');
                return 0;
            },
            externalIntegration: {
                findMany: async () => structuredClone(this.integrations),
                update: async ({ where, data, select }: {
                    where: { id: string };
                    data: { secretHash: string };
                    select: { id: true };
                }) => {
                    expect(select).toEqual({ id: true });
                    const row = this.integrations.find((candidate) => candidate.id === where.id);
                    if (!row) throw new Error('missing integration');
                    row.secretHash = data.secretHash;
                    this.calls.push(`integration-update:${where.id}`);
                    return row;
                },
            },
            webhookSubscription: {
                findMany: async () => structuredClone(this.subscriptions),
                update: async ({ where, data, select }: {
                    where: { id: string };
                    data: { secret: string };
                    select: { id: true };
                }) => {
                    expect(select).toEqual({ id: true });
                    if (this.failWebhookUpdate) throw new Error('simulated database failure');
                    const row = this.subscriptions.find((candidate) => candidate.id === where.id);
                    if (!row) throw new Error('missing subscription');
                    row.secret = data.secret;
                    this.calls.push(`webhook-update:${where.id}`);
                    return row;
                },
            },
        };
        try {
            return await action(transaction);
        } catch (error) {
            this.integrations = integrationSnapshot;
            this.subscriptions = subscriptionSnapshot;
            throw error;
        }
    }

    async $disconnect(): Promise<void> {
        this.disconnectCount += 1;
    }
}

function createCliIo() {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const processState: { exitCode?: string | number | null } = {};
    const io: SecretMigrationCliIo = {
        stdout: { write: (value) => { stdout.push(value); } },
        stderr: { write: (value) => { stderr.push(value); } },
        processState,
    };
    return { io, stdout, stderr, processState };
}

describe.sequential('existing secret encryption migration', () => {
    const key = 'a'.repeat(64);
    let previousKey: string | undefined;
    let previousAlias: string | undefined;
    let previousNodeEnv: string | undefined;

    beforeEach(() => {
        previousKey = process.env.SECRET_ENCRYPTION_KEY;
        previousAlias = process.env.ENCRYPTION_KEY;
        previousNodeEnv = process.env.NODE_ENV;
        process.env.SECRET_ENCRYPTION_KEY = key;
        process.env.NODE_ENV = 'production';
        delete process.env.ENCRYPTION_KEY;
    });

    afterEach(() => {
        if (previousKey === undefined) delete process.env.SECRET_ENCRYPTION_KEY;
        else process.env.SECRET_ENCRYPTION_KEY = previousKey;
        if (previousAlias === undefined) delete process.env.ENCRYPTION_KEY;
        else process.env.ENCRYPTION_KEY = previousAlias;
        if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previousNodeEnv;
    });

    it('rejects a missing or short dedicated key without opening a transaction', async () => {
        const client = new FakeSecretMigrationClient();
        delete process.env.SECRET_ENCRYPTION_KEY;
        process.env.ENCRYPTION_KEY = 'legacy-alias-that-must-not-authorize-the-migration';

        await expect(runSecretEncryptionMigration(client)).rejects.toThrow('SECRET_ENCRYPTION_KEY');
        expect(client.calls).toEqual([]);

        process.env.SECRET_ENCRYPTION_KEY = 'too-short';
        await expect(runSecretEncryptionMigration(client)).rejects.toThrow('32+ byte');
        expect(client.calls).toEqual([]);
    });

    it('rejects an application or non-owner database role before reading secrets', async () => {
        const client = new FakeSecretMigrationClient(
            [{ id: 'integration-1', secretHash: 'plain-integration-secret' }],
            [{ id: 'webhook-1', secret: 'plain-webhook-secret' }],
        );
        client.currentUser = 'neryth_app';

        await expect(runSecretEncryptionMigration(client)).rejects.toThrow('table-owner credential');
        expect(client.integrations[0].secretHash).toBe('plain-integration-secret');
        expect(client.subscriptions[0].secret).toBe('plain-webhook-secret');
        expect(client.calls).toEqual([
            'advisory-lock:neryth:encrypt-existing-secrets:v1',
            'owner-check',
        ]);
    });

    it('rejects missing table ownership metadata before reading secrets', async () => {
        const client = new FakeSecretMigrationClient();
        client.ownerMetadataAvailable = false;

        await expect(runSecretEncryptionMigration(client)).rejects.toThrow(
            'ownership metadata are unavailable',
        );
        expect(client.calls).toEqual([
            'advisory-lock:neryth:encrypt-existing-secrets:v1',
            'owner-check',
        ]);
    });

    it('rejects missing integration and webhook secrets atomically', async () => {
        const missingIntegration = new FakeSecretMigrationClient(
            [{ id: 'integration-missing' }],
        );
        await expect(runSecretEncryptionMigration(missingIntegration)).rejects.toThrow(
            'External integration secret is missing',
        );

        const missingWebhook = new FakeSecretMigrationClient(
            [],
            [{ id: 'webhook-missing' }],
        );
        await expect(runSecretEncryptionMigration(missingWebhook)).rejects.toThrow(
            'Webhook subscription secret is missing',
        );
        expect(missingIntegration.calls).not.toContain('post-count');
        expect(missingWebhook.calls).not.toContain('post-count');
    });

    it('rolls back every update when any row fails and reports no partial success', async () => {
        const client = new FakeSecretMigrationClient(
            [{ id: 'integration-1', secretHash: 'plain-integration-secret' }],
            [{ id: 'webhook-1', secret: 'plain-webhook-secret' }],
        );
        client.failWebhookUpdate = true;

        await expect(runSecretEncryptionMigration(client)).rejects.toThrow('simulated database failure');
        expect(client.integrations[0].secretHash).toBe('plain-integration-secret');
        expect(client.subscriptions[0].secret).toBe('plain-webhook-secret');
        expect(client.calls).not.toContain('post-count');
    });

    it('encrypts all plaintext rows, proves zero remaining, and is idempotent', async () => {
        const client = new FakeSecretMigrationClient(
            [{ id: 'integration-1', secretHash: 'plain-integration-secret' }],
            [{ id: 'webhook-1', secret: 'plain-webhook-secret' }],
        );

        const first = await runSecretEncryptionMigration(client);
        expect(first).toEqual({
            version: 1,
            kind: 'existing-secret-encryption',
            externalIntegrationsEncrypted: 1,
            webhookSubscriptionsEncrypted: 1,
            plaintextRemaining: 0,
        });
        expect(decryptSecret(client.integrations[0].secretHash!)).toBe('plain-integration-secret');
        expect(decryptSecret(client.subscriptions[0].secret!)).toBe('plain-webhook-secret');
        const encryptedSnapshot = structuredClone({
            integrations: client.integrations,
            subscriptions: client.subscriptions,
        });

        const second = await runSecretEncryptionMigration(client);
        expect(second.externalIntegrationsEncrypted).toBe(0);
        expect(second.webhookSubscriptionsEncrypted).toBe(0);
        expect(second.plaintextRemaining).toBe(0);
        expect({ integrations: client.integrations, subscriptions: client.subscriptions })
            .toEqual(encryptedSnapshot);
    });

    it('rolls back when the post-count proof reports any plaintext row', async () => {
        const client = new FakeSecretMigrationClient(
            [{ id: 'integration-1', secretHash: 'plain-integration-secret' }],
        );
        client.forcePlaintextPostCount = true;

        await expect(runSecretEncryptionMigration(client)).rejects.toThrow(
            'Plaintext secret verification failed',
        );
        expect(client.integrations[0].secretHash).toBe('plain-integration-secret');
        expect(client.calls).toContain('post-count');
    });

    it('rejects the wrong key for existing ciphertext without changing any row', async () => {
        const client = new FakeSecretMigrationClient(
            [{ id: 'integration-1', secretHash: 'plain-integration-secret' }],
        );
        await runSecretEncryptionMigration(client);
        const ciphertext = client.integrations[0].secretHash;
        process.env.SECRET_ENCRYPTION_KEY = 'b'.repeat(64);

        await expect(runSecretEncryptionMigration(client)).rejects.toThrow();
        expect(client.integrations[0].secretHash).toBe(ciphertext);
    });

    it('emits only the machine-readable proof and disconnects on CLI success', async () => {
        const client = new FakeSecretMigrationClient(
            [{ id: 'integration-1', secretHash: 'plain-integration-secret' }],
        );
        const { io, stdout, stderr, processState } = createCliIo();

        await runSecretEncryptionMigrationCli(client, io);

        expect(stdout).toHaveLength(1);
        expect(JSON.parse(stdout[0])).toEqual({
            version: 1,
            kind: 'existing-secret-encryption',
            externalIntegrationsEncrypted: 1,
            webhookSubscriptionsEncrypted: 0,
            plaintextRemaining: 0,
        });
        expect(stderr).toEqual([]);
        expect(processState.exitCode).toBeUndefined();
        expect(client.disconnectCount).toBe(1);
        expect(stdout.join('')).not.toContain('plain-integration-secret');
    });

    it('emits a generic secret-free CLI error and disconnects on failure', async () => {
        const client = new FakeSecretMigrationClient(
            [{ id: 'integration-1', secretHash: 'must-never-be-logged' }],
        );
        const { io, stdout, stderr, processState } = createCliIo();
        delete process.env.SECRET_ENCRYPTION_KEY;

        await runSecretEncryptionMigrationCli(client, io);

        expect(stdout).toEqual([]);
        expect(stderr).toEqual(['Existing-secret encryption migration failed.\n']);
        expect(stderr.join('')).not.toContain('must-never-be-logged');
        expect(processState.exitCode).toBe(1);
        expect(client.disconnectCount).toBe(1);
    });
});
