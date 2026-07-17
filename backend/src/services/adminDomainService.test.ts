import { AdminAuthLevel, AdminRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { HttpError } from '../utils/errors';
import {
    createAdminDomainService,
    domainEquivalenceValues,
    normalizeDomainHostname,
    validatePlatformAppDomain,
} from './adminDomainService';

const IDS = {
    actor: '00000000-0000-4000-8000-000000000101',
    session: '00000000-0000-4000-8000-000000000102',
    request: '00000000-0000-4000-8000-000000000103',
    company: '00000000-0000-4000-8000-000000000104',
    foreignCompany: '00000000-0000-4000-8000-000000000105',
    domain: '00000000-0000-4000-8000-000000000106',
} as const;

const context = {
    actorId: IDS.actor,
    sessionId: IDS.session,
    securityVersion: 7,
    requestId: IDS.request,
    method: 'POST' as const,
    ipAddress: '203.0.113.10',
};

interface DomainRow {
    id: string;
    companyId: string;
    domain: string;
    type: string;
    isPrimary: boolean;
    verified: boolean;
    verifiedAt: Date | null;
    dnsChallenge: string | null;
    updatedAt: Date;
}

function makeDb(initialDomains: DomainRow[] = [], legacyDomains: string[] = []) {
    let legacyCompanyRows = legacyDomains.map((customDomain, index) => ({
        id: `legacy-company-${String(index).padStart(6, '0')}`,
        customDomain,
    }));
    const state = {
        domains: structuredClone(initialDomains),
        audits: [] as any[],
        companies: new Map([
            [IDS.company, { id: IDS.company, customDomain: null }],
            [IDS.foreignCompany, { id: IDS.foreignCompany, customDomain: null }],
        ]),
    };
    const events: string[] = [];
    const scanArgs: Array<{ model: 'company' | 'tenant'; args: any }> = [];
    let failAuditAction: string | undefined;
    let forceCasFailure = false;
    let deleteTenantBoundaryAfterFirstScan = false;
    let deleteCompanyBoundaryAfterFirstScan = false;
    let tenantScanCount = 0;
    let companyScanCount = 0;
    const paginate = (rows: any[], args: any) => {
        const predicates = args.where?.AND ?? (args.where ? [args.where] : []);
        const lastSeenId = predicates.find((predicate: any) => predicate.id?.gt)?.id.gt;
        return [...rows]
            .filter((row) => !lastSeenId || row.id > lastSeenId)
            .sort((left, right) => left.id.localeCompare(right.id))
            .slice(0, args.take);
    };

    const clientFor = (working: typeof state) => ({
        $queryRaw: vi.fn(async (query: any) => {
            const sql = Array.isArray(query?.strings) ? query.strings.join('?') : String(query);
            if (sql.includes('admin_users')) events.push('lock:actor');
            else if (sql.includes('admin_sessions')) events.push('lock:session');
            else if (sql.includes('pg_advisory_xact_lock')) events.push('lock:domain-key');
            else if (sql.includes('tenant_domains')) events.push('lock:domain-row');
            else if (sql.includes('companies')) events.push('lock:company');
            return [];
        }),
        adminUser: {
            findUnique: vi.fn(async () => ({
                id: IDS.actor,
                role: AdminRole.SUPER_ADMIN,
                isActive: true,
                securityVersion: 7,
            })),
        },
        adminSession: {
            findFirst: vi.fn(async () => ({
                authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
                stepUpAt: new Date(),
                idleExpiresAt: new Date(Date.now() + 60_000),
                absoluteExpiresAt: new Date(Date.now() + 120_000),
                revokedAt: null,
            })),
        },
        company: {
            findUnique: vi.fn(async ({ where }: any) => working.companies.get(where.id) ?? null),
            findFirst: vi.fn(async ({ where }: any) => {
                const expected = (where.OR ?? [])
                    .map((entry: any) => entry.customDomain?.equals?.toLowerCase())
                    .filter(Boolean);
                return legacyCompanyRows.some((row) => expected.includes(row.customDomain.toLowerCase())) ? { id: 'legacy' } : null;
            }),
            findMany: vi.fn(async (args: any) => {
                events.push('scan:company');
                scanArgs.push({ model: 'company', args });
                companyScanCount += 1;
                const rows = paginate(legacyCompanyRows, args);
                if (deleteCompanyBoundaryAfterFirstScan && companyScanCount === 1 && rows.length >= 250) {
                    const boundaryId = rows[249].id;
                    legacyCompanyRows = legacyCompanyRows.filter((row) => row.id !== boundaryId);
                }
                return rows;
            }),
        },
        tenantDomain: {
            findFirst: vi.fn(async ({ where }: any) => {
                if (where.id) {
                    return working.domains.find((row) => row.id === where.id && row.companyId === where.companyId) ?? null;
                }
                const expected = (where.OR ?? [])
                    .map((entry: any) => entry.domain?.equals?.toLowerCase())
                    .filter(Boolean);
                return working.domains.find((row) => expected.includes(row.domain.toLowerCase())) ?? null;
            }),
            findMany: vi.fn(async (args: any) => {
                events.push('scan:tenant');
                scanArgs.push({ model: 'tenant', args });
                tenantScanCount += 1;
                const rows = paginate(working.domains, args);
                if (deleteTenantBoundaryAfterFirstScan && tenantScanCount === 1 && rows.length >= 250) {
                    const boundaryId = rows[249].id;
                    working.domains = working.domains.filter((row) => row.id !== boundaryId);
                }
                return rows;
            }),
            create: vi.fn(async ({ data }: any) => {
                events.push('mutation:create');
                const row: DomainRow = {
                    id: IDS.domain,
                    companyId: data.companyId,
                    domain: data.domain,
                    type: data.type,
                    isPrimary: data.isPrimary,
                    verified: data.verified,
                    verifiedAt: null,
                    dnsChallenge: data.dnsChallenge,
                    updatedAt: new Date('2026-07-17T12:00:00.000Z'),
                };
                working.domains.push(row);
                return row;
            }),
            updateMany: vi.fn(async ({ where, data }: any) => {
                events.push('mutation:verify');
                if (forceCasFailure) return { count: 0 };
                const row = working.domains.find((candidate) => (
                    candidate.id === where.id
                    && candidate.companyId === where.companyId
                    && candidate.verified === where.verified
                    && candidate.dnsChallenge === where.dnsChallenge
                    && candidate.updatedAt.getTime() === where.updatedAt.getTime()
                ));
                if (!row) return { count: 0 };
                Object.assign(row, data, { updatedAt: new Date(row.updatedAt.getTime() + 1) });
                return { count: 1 };
            }),
            deleteMany: vi.fn(async ({ where }: any) => {
                events.push('mutation:delete');
                const index = working.domains.findIndex((row) => (
                    row.id === where.id
                    && row.companyId === where.companyId
                    && row.type === where.type
                    && row.isPrimary === where.isPrimary
                ));
                if (index < 0) return { count: 0 };
                working.domains.splice(index, 1);
                return { count: 1 };
            }),
        },
        adminAuditLog: {
            create: vi.fn(async ({ data }: any) => {
                events.push(`audit:${data.action}:${data.result?.status ?? 'none'}`);
                if (failAuditAction === data.action) throw new Error('audit unavailable secret=never-return');
                working.audits.push(data);
                return { id: 'audit', ...data };
            }),
        },
    });

    const db: any = clientFor(state);
    let transactionTail = Promise.resolve();
    db.$transaction = vi.fn((callback: Function) => {
        const run = transactionTail.then(async () => {
            const working = {
                domains: structuredClone(state.domains),
                audits: structuredClone(state.audits),
                companies: new Map(state.companies),
            };
            const tx = clientFor(working);
            const result = await callback(tx);
            state.domains = working.domains;
            state.audits = working.audits;
            return result;
        });
        transactionTail = run.then(() => undefined, () => undefined);
        return run;
    });
    return {
        db,
        state,
        events,
        scanArgs,
        failAudit(action?: string) { failAuditAction = action; },
        failCas() { forceCasFailure = true; },
        deleteFirstTenantPageBoundary() { deleteTenantBoundaryAfterFirstScan = true; },
        deleteFirstCompanyPageBoundary() { deleteCompanyBoundaryAfterFirstScan = true; },
    };
}

function domain(overrides: Partial<DomainRow> = {}): DomainRow {
    return {
        id: IDS.domain,
        companyId: IDS.company,
        domain: 'portal.acme.dev',
        type: 'custom',
        isPrimary: false,
        verified: false,
        verifiedAt: null,
        dnsChallenge: 'challenge-with-at-least-thirty-two-bytes-1234',
        updatedAt: new Date('2026-07-17T12:00:00.000Z'),
        ...overrides,
    };
}

describe('custom domain normalization', () => {
    it('normalizes a Unicode hostname to lowercase ASCII using the private PSL', () => {
        expect(normalizeDomainHostname('  BÜCHER.DE  ')).toBe('xn--bcher-kva.de');
        expect(normalizeDomainHostname('bu\u0308cher.de')).toBe('xn--bcher-kva.de');
        expect(normalizeDomainHostname('Customer.GitHub.IO')).toBe('customer.github.io');
    });

    it.each([
        'https://acme.dev', 'user@acme.dev', 'acme.dev:443', 'acme.dev/path', 'acme.dev?q=1',
        '*.acme.dev', '127.0.0.1', 'acme.dev.', 'acme%2edev', 'github.io', 'co.uk',
        'example.com', 'a.example.net', 'localhost', 'company.local', 'company.internal',
        'company.test', 'company.invalid', 'company.home.arpa', 'company.onion', 'a\u0000.acme.dev',
        'company.example', 'company.alt', 'company.notarealtld',
    ])('rejects reserved or non-host input %s', (value) => {
        expect(() => normalizeDomainHostname(value)).toThrow(HttpError);
    });

    it('builds a bounded deterministic legacy-equivalence set for canonical IDN ASCII', () => {
        const values = domainEquivalenceValues('xn--bcher-kva.de');
        expect(values[0]).toBe('xn--bcher-kva.de');
        expect(values).toContain('bücher.de');
        expect(values).toContain('bu\u0308cher.de');
        expect(values).toEqual(domainEquivalenceValues('xn--bcher-kva.de'));
        expect(new Set(values).size).toBe(values.length);
        expect(values.length).toBeLessThanOrEqual(5);
    });

    it('fails closed unless the platform app domain is present and canonical', () => {
        expect(validatePlatformAppDomain('app.neryth.com')).toBe('app.neryth.com');
        for (const value of ['', ' App.Neryth.com ', 'https://app.neryth.com', '127.0.0.1']) {
            expect(() => validatePlatformAppDomain(value)).toThrowError(expect.objectContaining({
                statusCode: 503,
                code: 'CUSTOM_DOMAIN_CONFIGURATION_INVALID',
            }));
        }
    });
});

describe('admin domain mutation service', () => {
    it('adds under the canonical lock order with a random challenge and secret-free final audit', async () => {
        const harness = makeDb();
        const service = createAdminDomainService({ db: harness.db });

        const result = await service.addDomain(IDS.company, 'portal.acme.dev', 'app.neryth.com', context);

        expect(result.domain).toEqual(expect.objectContaining({ id: IDS.domain, domain: 'portal.acme.dev', verified: false }));
        expect(result.domain).not.toHaveProperty('dnsChallenge');
        expect(result.instructions.txt).toEqual(expect.objectContaining({
            type: 'TXT',
            name: '_neryth-challenge.portal.acme.dev',
        }));
        expect(Buffer.byteLength(result.instructions.txt.value, 'utf8')).toBeGreaterThanOrEqual(32);
        expect(result.instructions.cname.value).toBe('app.neryth.com');
        expect(harness.events).toEqual([
            'lock:session', 'lock:actor', 'lock:domain-key', 'lock:company',
            'scan:tenant', 'scan:company',
            'mutation:create', 'audit:DOMAIN_ADD:committed',
        ]);
        expect(harness.db.$transaction).toHaveBeenCalledWith(expect.any(Function), {
            isolationLevel: 'RepeatableRead',
        });
        const audit = JSON.stringify(harness.state.audits);
        expect(audit).toContain(IDS.domain);
        expect(audit).not.toContain('portal.acme.dev');
        expect(audit).not.toContain(result.instructions.txt.value);
    });

    it.each([
        ['tenant table', [domain({ domain: 'Portal.Acme.Dev' })], []],
        ['legacy company table', [], ['PORTAL.ACME.DEV']],
    ])('rejects a case-insensitive %s duplicate under the advisory lock', async (_case, rows, legacy) => {
        const harness = makeDb(rows as DomainRow[], legacy as string[]);
        const service = createAdminDomainService({ db: harness.db, randomChallenge: () => 'x'.repeat(32) });
        await expect(service.addDomain(IDS.company, 'portal.acme.dev', 'app.neryth.com', context))
            .rejects.toMatchObject({ statusCode: 409, code: 'CUSTOM_DOMAIN_CONFLICT' });
        expect(harness.state.audits).toEqual([]);
    });

    it('serializes concurrent composed/decomposed candidates to one canonical registration', async () => {
        const harness = makeDb();
        const service = createAdminDomainService({ db: harness.db, randomChallenge: () => 'x'.repeat(32) });
        const candidates = ['BÜCHER.DE', 'BU\u0308CHER.DE'].map(normalizeDomainHostname);
        expect(new Set(candidates)).toEqual(new Set(['xn--bcher-kva.de']));

        const results = await Promise.allSettled(candidates.map((candidate) => (
            service.addDomain(IDS.company, candidate, 'app.neryth.com', context)
        )));

        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
        expect(rejected?.reason).toMatchObject({ statusCode: 409, code: 'CUSTOM_DOMAIN_CONFLICT' });
        expect(harness.state.domains).toHaveLength(1);
        expect(harness.state.domains[0].domain).toBe('xn--bcher-kva.de');
        expect(harness.db.$transaction.mock.calls.every((call: any[]) => (
            call[1]?.isolationLevel === 'RepeatableRead'
        ))).toBe(true);
    });

    it.each([
        ['tenant Unicode NFC', [domain({ domain: 'BÜCHER.DE' })], []],
        ['tenant Unicode NFD', [domain({ domain: 'BU\u0308CHER.DE' })], []],
        ['legacy company Unicode NFC', [], ['BÜCHER.DE']],
        ['legacy company Unicode NFD', [], ['BU\u0308CHER.DE']],
    ])('rejects a legacy IDN equivalent from %s', async (_case, rows, legacy) => {
        const harness = makeDb(rows as DomainRow[], legacy as string[]);
        const service = createAdminDomainService({ db: harness.db, randomChallenge: () => 'x'.repeat(32) });
        await expect(service.addDomain(IDS.company, 'xn--bcher-kva.de', 'app.neryth.com', context))
            .rejects.toMatchObject({ statusCode: 409, code: 'CUSTOM_DOMAIN_CONFLICT' });
        expect(harness.state.domains).toHaveLength((rows as DomainRow[]).length);
        expect(harness.state.audits).toEqual([]);
    });

    it.each([
        ['tenant zero-width', 'ff.com', [domain({ domain: '\u200Bff.com' })], []],
        ['tenant BOM', 'ff.com', [domain({ domain: '\uFEFFff.com' })], []],
        ['tenant ligature', 'ff.com', [domain({ domain: 'ﬀ.com' })], []],
        ['tenant circled digit', '1.com', [domain({ domain: '①.com' })], []],
        ['company zero-width', 'ff.com', [], ['\u200Bff.com']],
        ['company BOM', 'ff.com', [], ['\uFEFFff.com']],
        ['company ligature', 'ff.com', [], ['ﬀ.com']],
        ['company circled digit', '1.com', [], ['①.com']],
    ])('finds an old validator identity through the complete paginated scan: %s', async (
        _case,
        candidate,
        rows,
        legacy,
    ) => {
        const harness = makeDb(rows as DomainRow[], legacy as string[]);
        const service = createAdminDomainService({ db: harness.db, randomChallenge: () => 'x'.repeat(32) });

        await expect(service.addDomain(IDS.company, candidate, 'app.neryth.com', context))
            .rejects.toMatchObject({ statusCode: 409, code: 'CUSTOM_DOMAIN_CONFLICT' });

        expect(harness.state.domains).toHaveLength((rows as DomainRow[]).length);
        expect(harness.state.audits).toEqual([]);
        expect(harness.events).toContain('scan:tenant');
        if ((rows as DomainRow[]).length === 0) expect(harness.events).toContain('scan:company');
    });

    it('fails closed with typed 503 when the bounded legacy scan cannot prove completion', async () => {
        const harness = makeDb([
            domain({ id: '00000000-0000-4000-8000-000000000201', domain: 'first.acme.dev' }),
            domain({ id: '00000000-0000-4000-8000-000000000202', domain: 'second.acme.dev' }),
        ]);
        const service = createAdminDomainService({
            db: harness.db,
            randomChallenge: () => 'x'.repeat(32),
            legacyScanMaxRowsPerTable: 1,
        });

        await expect(service.addDomain(IDS.company, 'new.acme.dev', 'app.neryth.com', context))
            .rejects.toMatchObject({ statusCode: 503, code: 'CUSTOM_DOMAIN_LEGACY_SCAN_INCOMPLETE' });

        expect(harness.state.domains).toHaveLength(2);
        expect(harness.state.audits).toEqual([]);
        expect(harness.events.filter((event) => event === 'scan:tenant')).toHaveLength(1);
        expect(harness.events).not.toContain('scan:company');
    });

    it('uses deletion-safe keyset pagination and still finds a later legacy identity', async () => {
        const rows = Array.from({ length: 252 }, (_, index) => domain({
            id: `legacy-domain-${String(index).padStart(6, '0')}`,
            domain: index === 251 ? '\u200Bff.com' : `legacy-${index}.acme.dev`,
        }));
        const harness = makeDb(rows);
        harness.deleteFirstTenantPageBoundary();
        const service = createAdminDomainService({ db: harness.db, randomChallenge: () => 'x'.repeat(32) });

        await expect(service.addDomain(IDS.company, 'ff.com', 'app.neryth.com', context))
            .rejects.toMatchObject({ statusCode: 409, code: 'CUSTOM_DOMAIN_CONFLICT' });

        const tenantScans = harness.scanArgs.filter((entry) => entry.model === 'tenant');
        expect(tenantScans).toHaveLength(2);
        expect(tenantScans[0].args).not.toHaveProperty('cursor');
        expect(tenantScans[0].args).not.toHaveProperty('skip');
        expect(tenantScans[1].args.where).toEqual({ id: { gt: 'legacy-domain-000249' } });
        expect(harness.state.audits).toEqual([]);
    });

    it('uses the same deletion-safe keyset for legacy Company.customDomain pages', async () => {
        const legacyCompanies = Array.from({ length: 252 }, (_, index) => (
            index === 251 ? '\u200Bff.com' : `legacy-company-${index}.acme.dev`
        ));
        const harness = makeDb([], legacyCompanies);
        harness.deleteFirstCompanyPageBoundary();
        const service = createAdminDomainService({ db: harness.db, randomChallenge: () => 'x'.repeat(32) });

        await expect(service.addDomain(IDS.company, 'ff.com', 'app.neryth.com', context))
            .rejects.toMatchObject({ statusCode: 409, code: 'CUSTOM_DOMAIN_CONFLICT' });

        const companyScans = harness.scanArgs.filter((entry) => entry.model === 'company');
        expect(companyScans).toHaveLength(2);
        expect(companyScans[0].args).not.toHaveProperty('cursor');
        expect(companyScans[0].args).not.toHaveProperty('skip');
        expect(companyScans[1].args.where).toEqual({
            AND: [
                { customDomain: { not: null } },
                { id: { gt: 'legacy-company-000249' } },
            ],
        });
        expect(harness.state.audits).toEqual([]);
    });

    it('rolls back creation when the mandatory final audit fails', async () => {
        const harness = makeDb();
        harness.failAudit('DOMAIN_ADD');
        const service = createAdminDomainService({ db: harness.db, randomChallenge: () => 'x'.repeat(32) });
        await expect(service.addDomain(IDS.company, 'portal.acme.dev', 'app.neryth.com', context)).rejects.toThrow('audit unavailable');
        expect(harness.state.domains).toEqual([]);
    });

    it('revalidates stale actor securityVersion before mutation', async () => {
        const harness = makeDb();
        const service = createAdminDomainService({ db: harness.db, randomChallenge: () => 'x'.repeat(32) });
        await expect(service.addDomain(
            IDS.company,
            'portal.acme.dev',
            'app.neryth.com',
            { ...context, securityVersion: 6 },
        )).rejects.toMatchObject({ statusCode: 403, code: 'ADMIN_MUTATION_ACTOR_FORBIDDEN' });
        expect(harness.events).toEqual(['lock:session', 'lock:actor']);
        expect(harness.events).not.toContain('lock:domain-key');
        expect(harness.events).not.toContain('lock:company');
        expect(harness.events.some((event) => event.startsWith('mutation:'))).toBe(false);
    });

    it('writes requested before DNS and verifies with exact TXT ownership proof', async () => {
        const harness = makeDb([domain()]);
        const resolveTxt = vi.fn(async () => {
            harness.events.push('dns');
            return [['challenge-with-at-least-thirty-', 'two-bytes-1234']];
        });
        const service = createAdminDomainService({ db: harness.db, resolveTxt });

        const result = await service.verifyDomain(IDS.company, IDS.domain, context);

        expect(resolveTxt).toHaveBeenCalledWith('_neryth-challenge.portal.acme.dev');
        expect(result.verified).toBe(true);
        expect(harness.state.domains[0].dnsChallenge).toBeNull();
        expect(harness.events.indexOf('audit:DOMAIN_VERIFY:requested')).toBeLessThan(harness.events.indexOf('dns'));
        expect(harness.events.filter((event) => event === 'audit:DOMAIN_VERIFY:verified')).toHaveLength(1);
        expect(JSON.stringify(harness.state.audits)).not.toContain('challenge-with');
        expect(JSON.stringify(harness.state.audits)).not.toContain('portal.acme.dev');
    });

    it.each([
        ['mismatch', async () => [['wrong']], 400, 'CHALLENGE_MISMATCH'],
        ['multiple records', async () => [['a'], ['b']], 400, 'DNS_RECORD_COUNT_INVALID'],
        ['oversized segment', async () => [['x'.repeat(256)]], 400, 'DNS_RESPONSE_LIMIT_EXCEEDED'],
        ['resolver failure', async () => { throw new Error('resolver raw secret'); }, 503, 'DNS_LOOKUP_FAILED'],
    ] as const)('fails %s without raw DNS leakage and persists reviewed failure evidence', async (_case, resolver, status, reason) => {
        const harness = makeDb([domain()]);
        const service = createAdminDomainService({ db: harness.db, resolveTxt: resolver });
        let failure: any;
        try {
            await service.verifyDomain(IDS.company, IDS.domain, context);
        } catch (error) {
            failure = error;
        }
        expect(failure).toMatchObject({ statusCode: status });
        expect(JSON.stringify(failure)).not.toContain('resolver raw secret');
        expect(harness.state.domains[0].verified).toBe(false);
        expect(harness.state.audits.at(-1)?.result).toEqual({ status: 'failed', failureReason: reason });
    });

    it('bounds DNS time and ignores a late successful resolver result', async () => {
        vi.useFakeTimers();
        try {
            const harness = makeDb([domain()]);
            let release!: (records: string[][]) => void;
            const resolver = vi.fn(() => new Promise<string[][]>((resolve) => { release = resolve; }));
            const service = createAdminDomainService({ db: harness.db, resolveTxt: resolver, dnsTimeoutMs: 5_000 });
            const outcome = service.verifyDomain(IDS.company, IDS.domain, context);
            const rejection = expect(outcome).rejects.toMatchObject({
                statusCode: 503,
                code: 'CUSTOM_DOMAIN_DNS_UNAVAILABLE',
            });
            await vi.advanceTimersByTimeAsync(5_001);
            await rejection;
            release([['challenge-with-at-least-thirty-two-bytes-1234']]);
            await Promise.resolve();
            expect(harness.state.domains[0].verified).toBe(false);
            expect(harness.state.audits.at(-1)?.result).toEqual({ status: 'failed', failureReason: 'DNS_TIMEOUT' });
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not call DNS or leak existence for a foreign company/domain binding', async () => {
        const harness = makeDb([domain()]);
        const resolveTxt = vi.fn();
        const service = createAdminDomainService({ db: harness.db, resolveTxt });
        await expect(service.verifyDomain(IDS.foreignCompany, IDS.domain, context))
            .rejects.toMatchObject({ statusCode: 404, code: 'CUSTOM_DOMAIN_NOT_FOUND' });
        expect(resolveTxt).not.toHaveBeenCalled();
        expect(harness.state.audits).toEqual([]);
    });

    it('fails an invalid legacy verification canonically before DNS or mutation', async () => {
        const harness = makeDb([domain({ domain: 'company.example' })]);
        const resolveTxt = vi.fn();
        const service = createAdminDomainService({ db: harness.db, resolveTxt });

        await expect(service.verifyDomain(IDS.company, IDS.domain, context))
            .rejects.toMatchObject({ statusCode: 409, code: 'CUSTOM_DOMAIN_NOT_VERIFIABLE' });

        expect(resolveTxt).not.toHaveBeenCalled();
        expect(harness.events).not.toContain('mutation:verify');
        expect(harness.state.audits).toEqual([]);
    });

    it('fails a verification CAS race without a verified audit', async () => {
        const harness = makeDb([domain()]);
        harness.failCas();
        const service = createAdminDomainService({
            db: harness.db,
            resolveTxt: async () => [['challenge-with-at-least-thirty-two-bytes-1234']],
        });
        await expect(service.verifyDomain(IDS.company, IDS.domain, context))
            .rejects.toMatchObject({ statusCode: 409, code: 'CUSTOM_DOMAIN_STATE_CHANGED' });
        expect(harness.state.audits.filter((audit) => audit.result?.status === 'verified')).toEqual([]);
    });

    it('keeps an already verified record idempotent without DNS or mutation', async () => {
        const harness = makeDb([domain({ verified: true, verifiedAt: new Date(), dnsChallenge: null })]);
        const resolveTxt = vi.fn();
        const service = createAdminDomainService({ db: harness.db, resolveTxt });
        const result = await service.verifyDomain(IDS.company, IDS.domain, context);
        expect(result.verified).toBe(true);
        expect(resolveTxt).not.toHaveBeenCalled();
        expect(harness.events).not.toContain('mutation:verify');
        expect(harness.state.audits).toEqual([]);
    });

    it('verifies a legacy Unicode row by exact id/company while using the canonical DNS owner name', async () => {
        const legacy = domain({ domain: 'BÜCHER.DE' });
        const harness = makeDb([legacy]);
        const resolveTxt = vi.fn(async () => [['challenge-with-at-least-thirty-two-bytes-1234']]);
        const service = createAdminDomainService({ db: harness.db, resolveTxt });

        const result = await service.verifyDomain(IDS.company, IDS.domain, context);

        expect(resolveTxt).toHaveBeenCalledWith('_neryth-challenge.xn--bcher-kva.de');
        expect(result).toEqual(expect.objectContaining({ id: IDS.domain, domain: 'xn--bcher-kva.de', verified: true }));
        expect(harness.state.domains[0]).toEqual(expect.objectContaining({ id: IDS.domain, companyId: IDS.company, verified: true }));
    });

    it('deletes a legacy decomposed Unicode row only through the exact id/company binding', async () => {
        const harness = makeDb([domain({ domain: 'BU\u0308CHER.DE' })]);
        const service = createAdminDomainService({ db: harness.db });

        await service.deleteDomain(IDS.company, IDS.domain, { ...context, method: 'DELETE' });

        expect(harness.state.domains).toEqual([]);
        expect(harness.state.audits.at(-1)).toEqual(expect.objectContaining({
            action: 'DOMAIN_DELETE',
            targetCompanyId: IDS.company,
        }));
    });

    it('deletes an invalid legacy suffix through an opaque advisory key and exact binding', async () => {
        const harness = makeDb([domain({ domain: 'company.example' })]);
        const service = createAdminDomainService({ db: harness.db });

        await service.deleteDomain(IDS.company, IDS.domain, { ...context, method: 'DELETE' });

        expect(harness.state.domains).toEqual([]);
        expect(harness.state.audits.at(-1)).toEqual(expect.objectContaining({
            action: 'DOMAIN_DELETE',
            targetCompanyId: IDS.company,
        }));
        expect(JSON.stringify(harness.state.audits)).not.toContain('company.example');
    });

    it('keeps invalid legacy delete foreign bindings non-disclosing', async () => {
        const harness = makeDb([domain({ domain: 'company.example' })]);
        const service = createAdminDomainService({ db: harness.db });

        await expect(service.deleteDomain(
            IDS.foreignCompany,
            IDS.domain,
            { ...context, method: 'DELETE' },
        )).rejects.toMatchObject({ statusCode: 404, code: 'CUSTOM_DOMAIN_NOT_FOUND' });

        expect(harness.state.domains).toHaveLength(1);
        expect(harness.state.audits).toEqual([]);
    });

    it('protects primary/platform records and rolls back delete on audit failure', async () => {
        const primaryHarness = makeDb([domain({ isPrimary: true })]);
        const primaryService = createAdminDomainService({ db: primaryHarness.db });
        await expect(primaryService.deleteDomain(IDS.company, IDS.domain, { ...context, method: 'DELETE' }))
            .rejects.toMatchObject({ statusCode: 409, code: 'CUSTOM_DOMAIN_PROTECTED' });
        expect(primaryHarness.state.domains).toHaveLength(1);

        const auditHarness = makeDb([domain()]);
        auditHarness.failAudit('DOMAIN_DELETE');
        const deleteService = createAdminDomainService({ db: auditHarness.db });
        await expect(deleteService.deleteDomain(IDS.company, IDS.domain, { ...context, method: 'DELETE' }))
            .rejects.toThrow('audit unavailable');
        expect(auditHarness.state.domains).toHaveLength(1);
    });
});
