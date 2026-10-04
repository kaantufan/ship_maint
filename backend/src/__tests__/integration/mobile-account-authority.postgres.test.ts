import crypto from 'node:crypto';
import { PrismaClient, SubscriptionSource, SubscriptionStatus, UserRole, UserStatus } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
    lockMobileAccountAuthority,
    readMobileAccountAuthority,
} from '../../services/mobileAccountAuthorityService';

const integrationUrl = process.env.NERYTH_MOBILE_ACCOUNT_AUTHORITY_TEST_DATABASE_URL;
const integrationSentinel = process.env.NERYTH_MOBILE_ACCOUNT_AUTHORITY_TEST_SENTINEL;
const integrationConfigured = integrationUrl !== undefined || integrationSentinel !== undefined;
const integrationDescribe = integrationConfigured ? describe : describe.skip;
const EXPECTED_SENTINEL = 'DISPOSABLE_MOBILE_ACCOUNT_AUTHORITY_V1';

function assertDisposableDatabase(urlValue: string | undefined, sentinel: string | undefined): string {
    if (!urlValue || sentinel !== EXPECTED_SENTINEL) {
        throw new Error('Mobile account authority PostgreSQL test requires its exact disposable sentinel and URL');
    }
    const parsed = new URL(urlValue);
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
        throw new Error('Mobile account authority integration URL must use PostgreSQL');
    }
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) {
        throw new Error('Mobile account authority integration database must be loopback-only');
    }
    const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
    if (!databaseName.startsWith('neryth_mobile_account_authority')) {
        throw new Error('Mobile account authority integration database must use the disposable name prefix');
    }
    return urlValue;
}

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => { resolve = done; });
    return { promise, resolve };
}

async function expectStillPending(promise: Promise<unknown>): Promise<void> {
    const state = await Promise.race([
        promise.then(() => 'settled', () => 'settled'),
        new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 100)),
    ]);
    expect(state).toBe('pending');
}

integrationDescribe('mobile account authority linearization on disposable PostgreSQL', () => {
    let setupDb: PrismaClient;
    let fixtureCreated = false;
    let authorityDb: PrismaClient;
    let transitionDb: PrismaClient;
    const companyId = crypto.randomUUID();
    const principalId = crypto.randomUUID();
    const subscriptionId = crypto.randomUUID();
    const suffix = `mobile-account-authority-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const scope = { companyId, principalId };

    beforeAll(async () => {
        const url = assertDisposableDatabase(integrationUrl, integrationSentinel);
        setupDb = new PrismaClient({ datasources: { db: { url } } });
        authorityDb = new PrismaClient({ datasources: { db: { url } } });
        transitionDb = new PrismaClient({ datasources: { db: { url } } });
        const [identity] = await setupDb.$queryRaw<Array<{ database: string; serverAddress: string | null }>>`
            SELECT current_database() AS database, host(inet_server_addr()) AS "serverAddress"
        `;
        expect(identity?.database.startsWith('neryth_mobile_account_authority')).toBe(true);
        expect(['127.0.0.1', '::1', null]).toContain(identity?.serverAddress ?? null);

        await setupDb.company.create({
            data: {
                id: companyId,
                name: 'Disposable Mobile Account Authority',
                subdomain: suffix,
                status: 'active',
                isActive: true,
                features: { disposableMobileAccountAuthority: true },
            },
        });
        fixtureCreated = true;
        await setupDb.subscription.create({
            data: {
                id: subscriptionId,
                companyId,
                planCode: 'evaluation',
                status: SubscriptionStatus.ACTIVE,
                source: SubscriptionSource.ADMIN,
                version: 1,
            },
        });
        await setupDb.user.create({
            data: {
                id: principalId,
                companyId,
                email: `${suffix}@example.test`,
                passwordHash: 'disposable-authority-password-hash',
                name: 'Disposable Authority Principal',
                role: UserRole.TECHNICIAN,
                status: UserStatus.APPROVED,
                isActive: true,
                emailVerified: true,
            },
        });
    });

    afterAll(async () => {
        if (!setupDb) return;
        try {
            if (fixtureCreated) await setupDb.company.delete({ where: { id: companyId } });
        } finally {
            await Promise.all([
                setupDb.$disconnect(),
                authorityDb.$disconnect(),
                transitionDb.$disconnect(),
            ]);
        }
    });

    it('observes a transition committed before the read and evaluates grace boundaries with the same statement clock', async () => {
        const [clock] = await transitionDb.$queryRaw<Array<{ databaseNow: Date }>>`
            SELECT clock_timestamp() AS "databaseNow"
        `;
        const periodEnd = new Date(clock!.databaseNow.getTime() - 1_000);
        const readOnlyEndsAt = new Date(clock!.databaseNow.getTime() + 60_000);
        await transitionDb.$transaction(async (tx) => {
            await tx.subscription.update({
                where: { id: subscriptionId },
                data: {
                    status: SubscriptionStatus.PAST_DUE,
                    currentPeriodEnd: periodEnd,
                    readOnlyEndsAt,
                    version: { increment: 1 },
                },
            });
            await tx.company.update({
                where: { id: companyId },
                data: { status: 'past_due', subscriptionEndDate: periodEnd },
            });
        });

        await expect(readMobileAccountAuthority(authorityDb, scope)).resolves.toMatchObject({
            accountAccess: { state: 'READ_ONLY_GRACE', mode: 'READ_ONLY' },
        });

        await transitionDb.subscription.update({
            where: { id: subscriptionId },
            data: { readOnlyEndsAt: periodEnd, version: { increment: 1 } },
        });
        await expect(readMobileAccountAuthority(authorityDb, scope)).resolves.toMatchObject({
            accountAccess: { state: 'SUSPENDED', mode: 'BLOCKED' },
        });
    });

    it('serializes a locked read behind a concurrent suspension and returns only the post-transition graph', async () => {
        await setupDb.$transaction(async (tx) => {
            await tx.subscription.update({
                where: { id: subscriptionId },
                data: {
                    status: SubscriptionStatus.ACTIVE,
                    currentPeriodEnd: null,
                    readOnlyEndsAt: null,
                    version: { increment: 1 },
                },
            });
            await tx.company.update({
                where: { id: companyId },
                data: { isActive: true, status: 'active', suspendedAt: null, subscriptionEndDate: null },
            });
        });

        const transitionLocked = deferred();
        const releaseTransition = deferred();
        const transition = transitionDb.$transaction(async (tx) => {
            await tx.subscription.update({
                where: { id: subscriptionId },
                data: { status: SubscriptionStatus.SUSPENDED, version: { increment: 1 } },
            });
            await tx.company.update({
                where: { id: companyId },
                data: { isActive: false, status: 'suspended', suspendedAt: new Date() },
            });
            transitionLocked.resolve();
            await releaseTransition.promise;
        }, { timeout: 10_000 });
        await transitionLocked.promise;

        const authority = authorityDb.$transaction(
            (tx) => lockMobileAccountAuthority(tx, scope),
            { timeout: 10_000 },
        );
        await expectStillPending(authority);
        releaseTransition.resolve();
        await transition;

        await expect(authority).resolves.toMatchObject({
            graphStatus: 'SCOPED',
            accountAccess: { state: 'SUSPENDED', mode: 'BLOCKED' },
        });
    });
});
