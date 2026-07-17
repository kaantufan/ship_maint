import { Prisma } from '@prisma/client';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { domainToASCII, domainToUnicode } from 'node:url';
import { parse } from 'tldts';
import { prisma } from '../config/database';
import { HttpError } from '../utils/errors';
import {
    lockAndRevalidateAdminMutationActor,
    type AdminMutationAuthorizationContext,
} from './adminMutationAuthorizationService';
import { writeAdminAudit } from './adminAuditService';

const RESERVED_REGISTRABLE_DOMAINS = new Set(['example.com', 'example.net', 'example.org']);
const RESERVED_SUFFIXES = new Set([
    'localhost',
    'local',
    'internal',
    'test',
    'invalid',
    'home.arpa',
    'onion',
]);
const DNS_TIMEOUT_MS = 5_000;
const DNS_MAX_RECORDS = 8;
const DNS_MAX_SEGMENTS_PER_RECORD = 16;
const DNS_MAX_SEGMENT_BYTES = 255;
const DNS_MAX_TOTAL_BYTES = 1_024;
// Domain registration is a low-frequency platform-admin path. A complete,
// keyset-paginated legacy reconciliation is intentionally preferred over a
// false-negative identity match; memory remains bounded to one page.
const LEGACY_SCAN_PAGE_SIZE = 250;
const LEGACY_SCAN_MAX_ROWS_PER_TABLE = 50_000;

export const DOMAIN_VERIFY_FAILURE_REASONS = [
    'DNS_TIMEOUT',
    'DNS_LOOKUP_FAILED',
    'DNS_RESPONSE_LIMIT_EXCEEDED',
    'DNS_RECORD_COUNT_INVALID',
    'CHALLENGE_MISMATCH',
] as const;

export type DomainVerifyFailureReason = typeof DOMAIN_VERIFY_FAILURE_REASONS[number];

export interface AdminDomainContext extends AdminMutationAuthorizationContext {
    requestId?: string;
    method: 'POST' | 'DELETE';
    ipAddress?: string;
}

interface SafeTenantDomain {
    id: string;
    domain: string;
    type: string;
    isPrimary: boolean;
    verified: boolean;
    verifiedAt: Date | null;
}

interface DomainInstructions {
    txt: { type: 'TXT'; name: string; value: string };
    cname: { type: 'CNAME'; name: string; value: string };
}

interface AdminDomainServiceDependencies {
    db?: any;
    resolveTxt?: (hostname: string) => Promise<string[][]>;
    randomChallenge?: () => string;
    dnsTimeoutMs?: number;
    legacyScanMaxRowsPerTable?: number;
}

interface RequestedVerification {
    state: 'requested';
    domain: SafeTenantDomain;
    challenge: string;
    updatedAt: Date;
}

interface CompletedVerification {
    state: 'verified';
    domain: SafeTenantDomain;
}

function invalidDomain(message = 'The custom domain is invalid'): never {
    throw new HttpError(400, 'CUSTOM_DOMAIN_INVALID', message);
}

function containsControlOrWhitespace(value: string): boolean {
    return [...value].some((character) => {
        const codePoint = character.codePointAt(0) ?? 0;
        return codePoint <= 0x20 || codePoint === 0x7f;
    });
}

function parseHostname(value: unknown): string {
    if (typeof value !== 'string') invalidDomain();
    const trimmed = value.trim();
    if (
        trimmed.length < 4
        || trimmed.length > 253
        || containsControlOrWhitespace(trimmed)
        || /[%/:@?#*\\]/.test(trimmed)
        || trimmed.endsWith('.')
    ) {
        invalidDomain();
    }
    const ascii = domainToASCII(trimmed);
    if (!ascii || ascii.length > 253 || ascii !== ascii.trim()) invalidDomain();
    const normalized = ascii.toLowerCase();
    if (isIP(normalized) !== 0) invalidDomain();
    const labels = normalized.split('.');
    if (
        labels.length < 2
        || labels.some((label) => (
            label.length === 0
            || label.length > 63
            || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
        ))
    ) {
        invalidDomain();
    }
    const parsed = parse(normalized, { allowPrivateDomains: true });
    if (
        !parsed.domain
        || parsed.isIp
        || !parsed.publicSuffix
        || !parsed.domainWithoutSuffix
        || (parsed.isIcann !== true && parsed.isPrivate !== true)
    ) invalidDomain();
    if (RESERVED_SUFFIXES.has(parsed.publicSuffix) || RESERVED_REGISTRABLE_DOMAINS.has(parsed.domain)) {
        invalidDomain('The custom domain is reserved');
    }
    return normalized;
}

export function validatePlatformAppDomain(value: unknown): string {
    let normalized: string;
    try {
        normalized = parseHostname(value);
    } catch {
        throw new HttpError(
            503,
            'CUSTOM_DOMAIN_CONFIGURATION_INVALID',
            'Custom domain management is temporarily unavailable',
        );
    }
    if (value !== normalized) {
        throw new HttpError(
            503,
            'CUSTOM_DOMAIN_CONFIGURATION_INVALID',
            'Custom domain management is temporarily unavailable',
        );
    }
    return normalized;
}

export function normalizeDomainHostname(value: unknown): string {
    return parseHostname(value);
}

export function assertCustomerDomainAllowed(normalized: string, appDomain: string): void {
    if (normalized === appDomain || normalized.endsWith(`.${appDomain}`)) {
        invalidDomain('The platform domain cannot be registered as a custom domain');
    }
}

export function domainEquivalenceValues(canonicalAsciiDomain: string): string[] {
    const unicode = domainToUnicode(canonicalAsciiDomain);
    const equivalents = new Set<string>([canonicalAsciiDomain]);
    for (const form of ['NFC', 'NFD', 'NFKC', 'NFKD'] as const) {
        const value = unicode.normalize(form).toLowerCase();
        if (
            value.length > 0
            && value.length <= 253
            && Buffer.byteLength(value, 'utf8') <= 1_024
        ) equivalents.add(value);
    }
    return [canonicalAsciiDomain, ...[...equivalents].filter((value) => value !== canonicalAsciiDomain).sort()];
}

function equivalentDomainWhere(field: 'domain' | 'customDomain', values: string[]): Record<string, unknown> {
    return {
        OR: values.map((value) => ({ [field]: { equals: value, mode: 'insensitive' } })),
    };
}

function canonicalStoredDomain(value: unknown): string {
    try {
        return normalizeDomainHostname(value);
    } catch {
        throw new Error('Stored custom domain is invalid');
    }
}

function lenientLegacyCanonicalDomain(value: unknown): string | null {
    if (typeof value !== 'string' || value.length === 0 || value.length > 1_024) return null;
    const trimmed = value.trim().toLowerCase();
    if (
        trimmed.length === 0
        || Buffer.byteLength(trimmed, 'utf8') > 4_096
        || [...trimmed].some((character) => {
            const codePoint = character.codePointAt(0) ?? 0;
            return codePoint < 0x20 || codePoint === 0x7f;
        })
    ) return null;
    const ascii = domainToASCII(trimmed).toLowerCase();
    return ascii.length > 0 && ascii.length <= 253 ? ascii : null;
}

function invalidLegacyDeleteAdvisoryKey(value: unknown): string {
    if (typeof value !== 'string' || value.length === 0 || value.length > 1_024) {
        throw new HttpError(409, 'CUSTOM_DOMAIN_NOT_VERIFIABLE', 'Custom domain cannot be verified');
    }
    const normalized = value.trim().toLowerCase().normalize('NFKC');
    if (
        normalized.length === 0
        || Buffer.byteLength(normalized, 'utf8') > 4_096
        || [...normalized].some((character) => {
            const codePoint = character.codePointAt(0) ?? 0;
            return codePoint < 0x20 || codePoint === 0x7f;
        })
    ) {
        throw new HttpError(409, 'CUSTOM_DOMAIN_NOT_VERIFIABLE', 'Custom domain cannot be verified');
    }
    const digest = createHash('sha256')
        .update(`legacy-domain-delete:${normalized}`, 'utf8')
        .digest('hex');
    return `legacy-domain-delete:${digest}`;
}

async function scanLegacyDomainIdentities(
    tx: any,
    canonicalCandidate: string,
    maxRowsPerTable: number,
): Promise<boolean> {
    const scan = async (
        model: { findMany(args: Record<string, unknown>): Promise<any[]> },
        valueField: 'domain' | 'customDomain',
        select: Record<string, boolean>,
        where?: Record<string, unknown>,
    ): Promise<boolean> => {
        let lastSeenId: string | undefined;
        let scanned = 0;
        while (true) {
            const remaining = maxRowsPerTable - scanned;
            if (remaining <= 0) {
                throw new HttpError(
                    503,
                    'CUSTOM_DOMAIN_LEGACY_SCAN_INCOMPLETE',
                    'Custom domain identity reconciliation is temporarily unavailable',
                );
            }
            const capacity = Math.min(LEGACY_SCAN_PAGE_SIZE, remaining);
            const pageWhere = lastSeenId
                ? (where
                    ? { AND: [where, { id: { gt: lastSeenId } }] }
                    : { id: { gt: lastSeenId } })
                : where;
            const rows = await model.findMany({
                ...(pageWhere ? { where: pageWhere } : {}),
                select,
                orderBy: { id: 'asc' },
                take: capacity + 1,
            });
            const page = rows.slice(0, capacity);
            if (page.some((row) => lenientLegacyCanonicalDomain(row[valueField]) === canonicalCandidate)) {
                return true;
            }
            scanned += page.length;
            if (rows.length <= capacity) return false;
            if (scanned >= maxRowsPerTable || page.length === 0) {
                throw new HttpError(
                    503,
                    'CUSTOM_DOMAIN_LEGACY_SCAN_INCOMPLETE',
                    'Custom domain identity reconciliation is temporarily unavailable',
                );
            }
            lastSeenId = page[page.length - 1].id;
        }
    };

    if (await scan(
        tx.tenantDomain,
        'domain',
        { id: true, companyId: true, domain: true },
    )) return true;
    return scan(
        tx.company,
        'customDomain',
        { id: true, customDomain: true },
        { customDomain: { not: null } },
    );
}

function requireCanonicalEquivalence(value: unknown, expected: string): void {
    if (canonicalStoredDomain(value) !== expected) {
        throw new HttpError(409, 'CUSTOM_DOMAIN_STATE_CHANGED', 'Custom domain state changed');
    }
}

function safeDomain(domain: any, canonicalDomain = domain.domain): SafeTenantDomain {
    return {
        id: domain.id,
        domain: canonicalDomain,
        type: domain.type,
        isPrimary: domain.isPrimary,
        verified: domain.verified,
        verifiedAt: domain.verifiedAt ?? null,
    };
}

function challengeName(domain: string): string {
    return `_neryth-challenge.${domain}`;
}

function makeAuditInput(
    context: AdminDomainContext,
    actor: { id: string; role: any; authLevel: any },
    companyId: string,
    domainId: string,
    action: 'DOMAIN_ADD' | 'DOMAIN_VERIFY' | 'DOMAIN_DELETE',
    result: Record<string, unknown>,
) {
    return {
        actor: {
            id: actor.id,
            role: actor.role,
            authLevel: actor.authLevel,
            ipAddress: context.ipAddress,
        },
        sessionId: context.sessionId,
        requestId: context.requestId,
        action,
        request: { method: context.method, ipAddress: context.ipAddress },
        target: { companyId, metadata: { domainId } },
        result,
    } as const;
}

async function lockDomainKey(tx: any, normalizedDomain: string): Promise<void> {
    await tx.$queryRaw(Prisma.sql`
        SELECT pg_advisory_xact_lock(hashtextextended(${normalizedDomain}, 704228521))
    `);
}

async function lockDomainRow(tx: any, companyId: string, domainId: string): Promise<void> {
    await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "tenant_domains"
        WHERE "id" = ${domainId}
          AND "companyId" = ${companyId}
        FOR UPDATE
    `);
}

async function lockCompany(tx: any, companyId: string): Promise<void> {
    await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "companies"
        WHERE "id" = ${companyId}
        FOR UPDATE
    `);
}

async function requireCompany(tx: any, companyId: string): Promise<void> {
    const company = await tx.company.findUnique({ where: { id: companyId }, select: { id: true } });
    if (!company) throw new HttpError(404, 'CUSTOM_DOMAIN_NOT_FOUND', 'Custom domain not found');
}

async function requireLockedDomain(tx: any, companyId: string, domainId: string): Promise<any> {
    const domain = await tx.tenantDomain.findFirst({ where: { id: domainId, companyId } });
    if (!domain) throw new HttpError(404, 'CUSTOM_DOMAIN_NOT_FOUND', 'Custom domain not found');
    return domain;
}

function generateChallenge(): string {
    return randomBytes(32).toString('base64url');
}

function hasExactChallenge(answer: string, challenge: string): boolean {
    const answerBytes = Buffer.from(answer, 'utf8');
    const challengeBytes = Buffer.from(challenge, 'utf8');
    return answerBytes.length === challengeBytes.length && timingSafeEqual(answerBytes, challengeBytes);
}

async function boundedResolveTxt(
    resolveTxt: (hostname: string) => Promise<string[][]>,
    hostname: string,
    challenge: string,
    timeoutMs: number,
): Promise<{ ok: true } | { ok: false; reason: DomainVerifyFailureReason; unavailable: boolean }> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('DNS_TIMEOUT')), timeoutMs);
    });
    let records: string[][];
    try {
        records = await Promise.race([resolveTxt(hostname), timeout]);
    } catch (error) {
        return {
            ok: false,
            reason: error instanceof Error && error.message === 'DNS_TIMEOUT' ? 'DNS_TIMEOUT' : 'DNS_LOOKUP_FAILED',
            unavailable: true,
        };
    } finally {
        if (timer) clearTimeout(timer);
    }

    if (!Array.isArray(records) || records.length > DNS_MAX_RECORDS) {
        return { ok: false, reason: 'DNS_RESPONSE_LIMIT_EXCEEDED', unavailable: false };
    }
    if (records.length !== 1) {
        return { ok: false, reason: 'DNS_RECORD_COUNT_INVALID', unavailable: false };
    }
    const record = records[0];
    if (!Array.isArray(record) || record.length === 0 || record.length > DNS_MAX_SEGMENTS_PER_RECORD) {
        return { ok: false, reason: 'DNS_RESPONSE_LIMIT_EXCEEDED', unavailable: false };
    }
    let totalBytes = 0;
    for (const segment of record) {
        if (typeof segment !== 'string') {
            return { ok: false, reason: 'DNS_RESPONSE_LIMIT_EXCEEDED', unavailable: false };
        }
        const bytes = Buffer.byteLength(segment, 'utf8');
        totalBytes += bytes;
        if (bytes > DNS_MAX_SEGMENT_BYTES || totalBytes > DNS_MAX_TOTAL_BYTES) {
            return { ok: false, reason: 'DNS_RESPONSE_LIMIT_EXCEEDED', unavailable: false };
        }
    }
    return hasExactChallenge(record.join(''), challenge)
        ? { ok: true }
        : { ok: false, reason: 'CHALLENGE_MISMATCH', unavailable: false };
}

export function createAdminDomainService(dependencies: AdminDomainServiceDependencies = {}) {
    const db = dependencies.db ?? prisma;
    const resolveTxt = dependencies.resolveTxt ?? ((hostname: string) => import('node:dns/promises').then((dns) => dns.resolveTxt(hostname)));
    const randomChallenge = dependencies.randomChallenge ?? generateChallenge;
    const dnsTimeoutMs = dependencies.dnsTimeoutMs ?? DNS_TIMEOUT_MS;
    const legacyScanMaxRowsPerTable = dependencies.legacyScanMaxRowsPerTable ?? LEGACY_SCAN_MAX_ROWS_PER_TABLE;
    if (!Number.isSafeInteger(legacyScanMaxRowsPerTable) || legacyScanMaxRowsPerTable < 1) {
        throw new Error('Legacy domain scan ceiling is invalid');
    }

    async function addDomain(
        companyId: string,
        normalizedDomain: string,
        appDomain: string,
        context: AdminDomainContext,
    ): Promise<{ domain: SafeTenantDomain; instructions: DomainInstructions }> {
        const challenge = randomChallenge();
        if (Buffer.byteLength(challenge, 'utf8') < 32 || Buffer.byteLength(challenge, 'utf8') > 256) {
            throw new Error('Custom domain challenge generator returned an invalid challenge');
        }
        const equivalentDomains = domainEquivalenceValues(normalizedDomain);
        const created = await db.$transaction(async (tx: any) => {
            const actor = await lockAndRevalidateAdminMutationActor(tx, context, 'tenant.manage');
            await lockDomainKey(tx, normalizedDomain);
            const discoveredDuplicate = await tx.tenantDomain.findFirst({
                where: equivalentDomainWhere('domain', equivalentDomains),
                select: { id: true, companyId: true },
            });
            if (discoveredDuplicate) {
                await lockDomainRow(tx, discoveredDuplicate.companyId, discoveredDuplicate.id);
            }
            await lockCompany(tx, companyId);
            await requireCompany(tx, companyId);

            const [tenantDuplicate, legacyDuplicate] = await Promise.all([
                tx.tenantDomain.findFirst({
                    where: equivalentDomainWhere('domain', equivalentDomains),
                    select: { id: true },
                }),
                tx.company.findFirst({
                    where: equivalentDomainWhere('customDomain', equivalentDomains),
                    select: { id: true },
                }),
            ]);
            if (tenantDuplicate || legacyDuplicate) {
                throw new HttpError(409, 'CUSTOM_DOMAIN_CONFLICT', 'Custom domain is already registered');
            }
            if (await scanLegacyDomainIdentities(tx, normalizedDomain, legacyScanMaxRowsPerTable)) {
                throw new HttpError(409, 'CUSTOM_DOMAIN_CONFLICT', 'Custom domain is already registered');
            }

            const domain = await tx.tenantDomain.create({
                data: {
                    companyId,
                    domain: normalizedDomain,
                    type: 'custom',
                    isPrimary: false,
                    verified: false,
                    dnsChallenge: challenge,
                },
            });
            await writeAdminAudit(
                makeAuditInput(context, actor, companyId, domain.id, 'DOMAIN_ADD', { status: 'committed' }),
                tx,
            );
            return domain;
        }, {
            // Supported writers share the canonical advisory key. Repeatable
            // read additionally gives the legacy keyset scan a stable snapshot;
            // direct database writes that bypass this service are unsupported.
            isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        });

        return {
            domain: safeDomain(created),
            instructions: {
                txt: { type: 'TXT', name: challengeName(normalizedDomain), value: challenge },
                cname: { type: 'CNAME', name: normalizedDomain, value: appDomain },
            },
        };
    }

    async function requestVerification(
        companyId: string,
        domainId: string,
        context: AdminDomainContext,
    ): Promise<RequestedVerification | CompletedVerification> {
        const discovered = await db.tenantDomain.findFirst({ where: { id: domainId, companyId } });
        if (!discovered) throw new HttpError(404, 'CUSTOM_DOMAIN_NOT_FOUND', 'Custom domain not found');
        let discoveredDomain: string;
        try {
            discoveredDomain = canonicalStoredDomain(discovered.domain);
        } catch {
            throw new HttpError(409, 'CUSTOM_DOMAIN_NOT_VERIFIABLE', 'Custom domain cannot be verified');
        }

        return db.$transaction(async (tx: any) => {
            const actor = await lockAndRevalidateAdminMutationActor(tx, context, 'tenant.manage');
            await lockDomainKey(tx, discoveredDomain);
            await lockDomainRow(tx, companyId, domainId);
            const domain = await requireLockedDomain(tx, companyId, domainId);
            requireCanonicalEquivalence(domain.domain, discoveredDomain);
            await lockCompany(tx, companyId);
            await requireCompany(tx, companyId);
            if (domain.verified) return { state: 'verified', domain: safeDomain(domain, discoveredDomain) };
            if (domain.type !== 'custom' || !domain.dnsChallenge || !(domain.updatedAt instanceof Date)) {
                throw new HttpError(409, 'CUSTOM_DOMAIN_NOT_VERIFIABLE', 'Custom domain cannot be verified');
            }
            await writeAdminAudit(
                makeAuditInput(context, actor, companyId, domainId, 'DOMAIN_VERIFY', { status: 'requested' }),
                tx,
            );
            return {
                state: 'requested',
                domain: safeDomain(domain, discoveredDomain),
                challenge: domain.dnsChallenge,
                updatedAt: domain.updatedAt,
            };
        });
    }

    async function auditVerificationFailure(
        companyId: string,
        domainId: string,
        expectedDomain: string,
        context: AdminDomainContext,
        reason: DomainVerifyFailureReason,
    ): Promise<void> {
        await db.$transaction(async (tx: any) => {
            const actor = await lockAndRevalidateAdminMutationActor(tx, context, 'tenant.manage');
            await lockDomainKey(tx, expectedDomain);
            await lockDomainRow(tx, companyId, domainId);
            const domain = await requireLockedDomain(tx, companyId, domainId);
            requireCanonicalEquivalence(domain.domain, expectedDomain);
            await lockCompany(tx, companyId);
            await requireCompany(tx, companyId);
            await writeAdminAudit(
                makeAuditInput(context, actor, companyId, domainId, 'DOMAIN_VERIFY', {
                    status: 'failed',
                    failureReason: reason,
                }),
                tx,
            );
        });
    }

    async function completeVerification(
        companyId: string,
        domainId: string,
        requested: RequestedVerification,
        context: AdminDomainContext,
    ): Promise<SafeTenantDomain> {
        return db.$transaction(async (tx: any) => {
            const actor = await lockAndRevalidateAdminMutationActor(tx, context, 'tenant.manage');
            await lockDomainKey(tx, requested.domain.domain);
            await lockDomainRow(tx, companyId, domainId);
            const domain = await requireLockedDomain(tx, companyId, domainId);
            requireCanonicalEquivalence(domain.domain, requested.domain.domain);
            await lockCompany(tx, companyId);
            await requireCompany(tx, companyId);
            if (domain.verified) return safeDomain(domain, requested.domain.domain);
            if (
                domain.dnsChallenge !== requested.challenge
                || !(domain.updatedAt instanceof Date)
                || domain.updatedAt.getTime() !== requested.updatedAt.getTime()
            ) {
                throw new HttpError(409, 'CUSTOM_DOMAIN_STATE_CHANGED', 'Custom domain state changed');
            }
            const verifiedAt = new Date();
            const update = await tx.tenantDomain.updateMany({
                where: {
                    id: domainId,
                    companyId,
                    verified: false,
                    dnsChallenge: requested.challenge,
                    updatedAt: requested.updatedAt,
                },
                data: { verified: true, verifiedAt, dnsChallenge: null },
            });
            if (update.count !== 1) {
                throw new HttpError(409, 'CUSTOM_DOMAIN_STATE_CHANGED', 'Custom domain state changed');
            }
            await writeAdminAudit(
                makeAuditInput(context, actor, companyId, domainId, 'DOMAIN_VERIFY', { status: 'verified' }),
                tx,
            );
            return safeDomain(
                { ...domain, verified: true, verifiedAt, dnsChallenge: null },
                requested.domain.domain,
            );
        });
    }

    async function verifyDomain(
        companyId: string,
        domainId: string,
        context: AdminDomainContext,
    ): Promise<SafeTenantDomain> {
        const requested = await requestVerification(companyId, domainId, context);
        if (requested.state === 'verified') return requested.domain;

        const answer = await boundedResolveTxt(
            resolveTxt,
            challengeName(requested.domain.domain),
            requested.challenge,
            dnsTimeoutMs,
        );
        if (!answer.ok) {
            await auditVerificationFailure(
                companyId,
                domainId,
                requested.domain.domain,
                context,
                answer.reason,
            );
            throw new HttpError(
                answer.unavailable ? 503 : 400,
                answer.unavailable ? 'CUSTOM_DOMAIN_DNS_UNAVAILABLE' : 'CUSTOM_DOMAIN_VERIFICATION_FAILED',
                answer.unavailable
                    ? 'DNS verification is temporarily unavailable'
                    : 'DNS ownership verification failed',
            );
        }
        return completeVerification(companyId, domainId, requested, context);
    }

    async function deleteDomain(
        companyId: string,
        domainId: string,
        context: AdminDomainContext,
    ): Promise<void> {
        const discovered = await db.tenantDomain.findFirst({ where: { id: domainId, companyId } });
        if (!discovered) throw new HttpError(404, 'CUSTOM_DOMAIN_NOT_FOUND', 'Custom domain not found');
        let discoveredDomain: string | null = null;
        let advisoryKey: string;
        try {
            discoveredDomain = canonicalStoredDomain(discovered.domain);
            advisoryKey = discoveredDomain;
        } catch {
            advisoryKey = invalidLegacyDeleteAdvisoryKey(discovered.domain);
        }

        await db.$transaction(async (tx: any) => {
            const actor = await lockAndRevalidateAdminMutationActor(tx, context, 'tenant.manage');
            await lockDomainKey(tx, advisoryKey);
            await lockDomainRow(tx, companyId, domainId);
            const domain = await requireLockedDomain(tx, companyId, domainId);
            if (discoveredDomain) {
                requireCanonicalEquivalence(domain.domain, discoveredDomain);
            } else if (invalidLegacyDeleteAdvisoryKey(domain.domain) !== advisoryKey) {
                throw new HttpError(409, 'CUSTOM_DOMAIN_STATE_CHANGED', 'Custom domain state changed');
            }
            await lockCompany(tx, companyId);
            await requireCompany(tx, companyId);
            if (domain.type !== 'custom' || domain.isPrimary) {
                throw new HttpError(409, 'CUSTOM_DOMAIN_PROTECTED', 'Primary or platform-managed domains cannot be deleted');
            }
            const deleted = await tx.tenantDomain.deleteMany({
                where: { id: domainId, companyId, type: 'custom', isPrimary: false },
            });
            if (deleted.count !== 1) {
                throw new HttpError(409, 'CUSTOM_DOMAIN_STATE_CHANGED', 'Custom domain state changed');
            }
            await writeAdminAudit(
                makeAuditInput(context, actor, companyId, domainId, 'DOMAIN_DELETE', { status: 'committed' }),
                tx,
            );
        });
    }

    return { addDomain, verifyDomain, deleteDomain };
}

export const adminDomainService = createAdminDomainService();
