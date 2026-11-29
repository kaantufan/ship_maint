import { beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';

const { mockPrisma, mockBcrypt } = vi.hoisted(() => ({
    mockPrisma: {
        user: { findMany: vi.fn() },
        workspaceLoginChallenge: {
            create: vi.fn(),
            findUnique: vi.fn(),
            updateMany: vi.fn(),
        },
    },
    mockBcrypt: { compare: vi.fn() },
}));

vi.mock('../config/database', () => ({ prisma: mockPrisma }));
vi.mock('bcryptjs', () => ({ default: mockBcrypt }));

import { WorkspaceLoginService } from './workspaceLoginService';

const activeCompany = {
    id: 'company-1', name: 'North Sea Fleet', logoUrl: null,
    isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null,
};

function candidate(overrides: Record<string, unknown> = {}) {
    return {
        id: 'user-1', companyId: 'company-1', email: 'chief@example.com',
        passwordHash: '$2a$12$first', isActive: true, deletedAt: null,
        mobileDeletionRequestedAt: null,
        status: 'APPROVED', emailVerified: true, company: activeCompany,
        ...overrides,
    };
}

describe('WorkspaceLoginService', () => {
    let service: WorkspaceLoginService;

    beforeEach(() => {
        vi.clearAllMocks();
        service = new WorkspaceLoginService();
        mockPrisma.user.findMany.mockResolvedValue([]);
        mockPrisma.workspaceLoginChallenge.create.mockResolvedValue({ id: 'challenge-1' });
        mockPrisma.workspaceLoginChallenge.findUnique.mockResolvedValue(null);
        mockPrisma.workspaceLoginChallenge.updateMany.mockResolvedValue({ count: 1 });
        mockBcrypt.compare.mockResolvedValue(false);
    });

    it('returns a direct candidate for one eligible password match without creating a challenge', async () => {
        mockPrisma.user.findMany.mockResolvedValue([candidate()]);
        mockBcrypt.compare.mockResolvedValueOnce(true);

        await expect(service.prepare('chief@example.com', 'password123', 'browser-nonce')).resolves.toEqual({
            kind: 'direct',
            candidate: expect.objectContaining({ userId: 'user-1', companyId: 'company-1', passwordHashDigest: crypto.createHash('sha256').update('$2a$12$first').digest('hex'), email: 'chief@example.com' }),
        });
        expect(mockPrisma.workspaceLoginChallenge.create).not.toHaveBeenCalled();
        expect(mockPrisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
            select: expect.objectContaining({ mobileDeletionRequestedAt: true }),
        }));
        expect(mockBcrypt.compare).toHaveBeenCalledTimes(1);
    });

    it('creates opaque, one-use workspace selection only after two password matches', async () => {
        mockPrisma.user.findMany.mockResolvedValue([
            candidate(),
            candidate({ id: 'user-2', companyId: 'company-2', passwordHash: '$2a$12$second', company: { ...activeCompany, id: 'company-2', name: 'Baltic Fleet' } }),
        ]);
        mockBcrypt.compare.mockResolvedValueOnce(true).mockResolvedValueOnce(true);

        const result = await service.prepare('chief@example.com', 'password123', 'browser-nonce');

        expect(result).toEqual({
            kind: 'selection_required',
            workspaceSelectionToken: expect.any(String),
            workspaces: [
                expect.objectContaining({ displayName: 'North Sea Fleet', opaqueId: expect.any(String) }),
                expect.objectContaining({ displayName: 'Baltic Fleet', opaqueId: expect.any(String) }),
            ],
            expiresInSeconds: 300,
        });
        expect(mockPrisma.workspaceLoginChallenge.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                tokenHash: expect.not.stringMatching(/password123/),
                candidates: expect.arrayContaining([expect.objectContaining({ userId: 'user-1', companyId: 'company-1' })]),
            }),
        }));
        expect(JSON.stringify(mockPrisma.workspaceLoginChallenge.create.mock.calls[0][0]))
            .not.toContain('$2a$12$');
    });

    it('compares once per candidate and does not leak workspaces on wrong passwords', async () => {
        mockPrisma.user.findMany.mockResolvedValue([candidate(), candidate({ id: 'user-2', companyId: 'company-2' })]);

        await expect(service.prepare('chief@example.com', 'wrong-password', 'browser-nonce')).resolves.toEqual({
            kind: 'invalid',
        });
        expect(mockBcrypt.compare).toHaveBeenCalledTimes(2);
        expect(mockPrisma.workspaceLoginChallenge.create).not.toHaveBeenCalled();
    });

    // AUTHN-02: an unknown email must not amplify CPU (was 8 compares for any email)
    // yet still costs one compare, the same as a one-candidate email.
    it('runs exactly one dummy-hash compare when the email has no candidate', async () => {
        mockPrisma.user.findMany.mockResolvedValue([]);

        await expect(service.prepare('nobody@example.com', 'password123', 'browser-nonce')).resolves.toEqual({
            kind: 'invalid',
        });
        expect(mockBcrypt.compare).toHaveBeenCalledTimes(1);
        expect(mockBcrypt.compare).toHaveBeenCalledWith('password123', expect.stringMatching(/^\$2a\$12\$/));
    });

    it('runs max(1, candidates) compares for every candidate count up to the bound', async () => {
        for (const count of [0, 1, 2, 3, 8]) {
            mockBcrypt.compare.mockClear();
            mockPrisma.user.findMany.mockResolvedValue(Array.from({ length: count }, (_, index) => candidate({
                id: `user-${index + 1}`,
                companyId: `company-${index + 1}`,
            })));

            await service.prepare('chief@example.com', 'wrong-password', 'browser-nonce');

            expect(mockBcrypt.compare).toHaveBeenCalledTimes(Math.max(1, count));
        }
    });

    it('runs the compares one after another in candidate order, starting each only when the previous one finished', async () => {
        // Nine rows: the overflow case still compares exactly the first eight, in order.
        mockPrisma.user.findMany.mockResolvedValue(Array.from({ length: 9 }, (_, index) => candidate({
            id: `user-${index + 1}`, companyId: `company-${index + 1}`, passwordHash: `$2a$12$hash-${index + 1}`,
        })));
        const finish: Array<(match: boolean) => void> = [];
        mockBcrypt.compare.mockImplementation(() => new Promise<boolean>((resolve) => { finish.push(resolve); }));

        const pending = service.prepare('chief@example.com', 'password123', 'browser-nonce');
        for (let step = 1; step <= 8; step += 1) {
            await vi.waitFor(() => expect(mockBcrypt.compare).toHaveBeenCalledTimes(step));
            // Nothing else starts while this compare is still running.
            await new Promise((resolve) => setImmediate(resolve));
            expect(mockBcrypt.compare).toHaveBeenCalledTimes(step);
            finish[step - 1](true);
        }

        await expect(pending).resolves.toEqual({ kind: 'invalid' });
        expect(mockBcrypt.compare.mock.calls.map(([, hash]) => hash)).toEqual(Array.from({ length: 8 }, (_, index) => `$2a$12$hash-${index + 1}`));
    });

    it('does not expose a workspace selection for an account pending mobile deletion', async () => {
        mockPrisma.user.findMany.mockResolvedValue([candidate({ mobileDeletionRequestedAt: new Date() })]);
        mockBcrypt.compare.mockResolvedValueOnce(true);

        await expect(service.prepare('chief@example.com', 'password123', 'browser-nonce')).resolves.toEqual({
            kind: 'invalid',
        });
        expect(mockBcrypt.compare).toHaveBeenCalledTimes(1);
        expect(mockPrisma.workspaceLoginChallenge.create).not.toHaveBeenCalled();
    });

    describe('a company that is not active', () => {
        const past = new Date('2020-01-01T00:00:00.000Z');
        const inactiveCompanies: Array<[string, Record<string, unknown>]> = [
            ['trial ended', { status: 'trial', trialEndsAt: past }],
            ['subscription ended', { subscriptionEndDate: past }],
            ['suspended', { status: 'suspended' }],
            ['inactive', { isActive: false }],
        ];

        it.each(inactiveCompanies)('tells a matched, live user that the company is not active (%s)', async (_label, state) => {
            mockPrisma.user.findMany.mockResolvedValue([candidate({ company: { ...activeCompany, ...state } })]);
            mockBcrypt.compare.mockResolvedValueOnce(true);

            await expect(service.prepare('chief@example.com', 'password123', 'browser-nonce'))
                .resolves.toEqual({ kind: 'company_inactive' });
            expect(mockBcrypt.compare).toHaveBeenCalledTimes(1);
            expect(mockPrisma.workspaceLoginChallenge.create).not.toHaveBeenCalled();
        });

        it.each(inactiveCompanies)('keeps a wrong password invalid (%s)', async (_label, state) => {
            mockPrisma.user.findMany.mockResolvedValue([candidate({ company: { ...activeCompany, ...state } })]);

            await expect(service.prepare('chief@example.com', 'wrong-password', 'browser-nonce'))
                .resolves.toEqual({ kind: 'invalid' });
        });

        it.each([
            ['deactivated', { isActive: false }],
            ['soft-deleted', { deletedAt: new Date() }],
            ['pending mobile deletion', { mobileDeletionRequestedAt: new Date() }],
            ['not approved', { status: 'REJECTED' }],
        ])('keeps a matched but %s user invalid', async (_label, user) => {
            mockPrisma.user.findMany.mockResolvedValue([candidate({ ...user, company: { ...activeCompany, status: 'suspended' } })]);
            mockBcrypt.compare.mockResolvedValueOnce(true);

            await expect(service.prepare('chief@example.com', 'password123', 'browser-nonce'))
                .resolves.toEqual({ kind: 'invalid' });
        });

        it('logs in to the active workspace when the other one is not active, as before', async () => {
            mockPrisma.user.findMany.mockResolvedValue([
                candidate({ company: { ...activeCompany, status: 'suspended' } }),
                candidate({ id: 'user-2', companyId: 'company-2', passwordHash: '$2a$12$second', company: { ...activeCompany, id: 'company-2' } }),
            ]);
            mockBcrypt.compare.mockResolvedValue(true);

            await expect(service.prepare('chief@example.com', 'password123', 'browser-nonce')).resolves.toEqual({
                kind: 'direct',
                candidate: expect.objectContaining({ userId: 'user-2', companyId: 'company-2' }),
            });
        });

        it('tells the user when every matched workspace is not active', async () => {
            mockPrisma.user.findMany.mockResolvedValue([
                candidate({ company: { ...activeCompany, status: 'suspended' } }),
                candidate({ id: 'user-2', companyId: 'company-2', passwordHash: '$2a$12$second', company: { ...activeCompany, id: 'company-2', status: 'trial', trialEndsAt: past } }),
            ]);
            mockBcrypt.compare.mockResolvedValue(true);

            await expect(service.prepare('chief@example.com', 'password123', 'browser-nonce'))
                .resolves.toEqual({ kind: 'company_inactive' });
            expect(mockBcrypt.compare).toHaveBeenCalledTimes(2);
        });

        // The compare result is chosen by (password, hash), not by call order, so a shift between
        // passwordMatches[index] and candidates[index] would change these results.
        const passwords = (byHash: Record<string, string>) => mockBcrypt.compare.mockImplementation(
            async (password: string, hash: string) => byHash[hash] === password,
        );

        it.each(['inactive-first', 'deactivated-first'])(
            'keeps an inactive company with a wrong password plus a deactivated user with the right one invalid (%s)',
            async (order) => {
                const inactiveWrong = candidate({ passwordHash: '$2a$12$inactive', company: { ...activeCompany, status: 'suspended' } });
                const deactivatedRight = candidate({ id: 'user-2', companyId: 'company-2', passwordHash: '$2a$12$deactivated', isActive: false, company: { ...activeCompany, id: 'company-2' } });
                mockPrisma.user.findMany.mockResolvedValue(order === 'inactive-first' ? [inactiveWrong, deactivatedRight] : [deactivatedRight, inactiveWrong]);
                passwords({ '$2a$12$inactive': 'other-password', '$2a$12$deactivated': 'password123' });

                await expect(service.prepare('chief@example.com', 'password123', 'browser-nonce'))
                    .resolves.toEqual({ kind: 'invalid' });
                expect(mockBcrypt.compare).toHaveBeenCalledTimes(2);
            },
        );

        it.each(['inactive-first', 'active-first'])(
            'answers each membership by its own password when they differ (%s)',
            async (order) => {
                const inactiveX = candidate({ passwordHash: '$2a$12$inactive-x', company: { ...activeCompany, status: 'trial', trialEndsAt: past } });
                const activeY = candidate({ id: 'user-2', companyId: 'company-2', passwordHash: '$2a$12$active-y', company: { ...activeCompany, id: 'company-2', name: 'Baltic Fleet' } });
                mockPrisma.user.findMany.mockResolvedValue(order === 'inactive-first' ? [inactiveX, activeY] : [activeY, inactiveX]);
                passwords({ '$2a$12$inactive-x': 'password-x', '$2a$12$active-y': 'password-y' });

                const withX = await service.prepare('chief@example.com', 'password-x', 'browser-nonce');
                expect(withX).toEqual({ kind: 'company_inactive' });
                expect(JSON.stringify(withX)).not.toMatch(/company-2|Baltic|user-2/);

                await expect(service.prepare('chief@example.com', 'password-y', 'browser-nonce')).resolves.toEqual({
                    kind: 'direct',
                    candidate: expect.objectContaining({ userId: 'user-2', companyId: 'company-2' }),
                });
                expect(mockPrisma.workspaceLoginChallenge.create).not.toHaveBeenCalled();
            },
        );

        it('stays invalid on overflow even when the companies are not active', async () => {
            mockPrisma.user.findMany.mockResolvedValue(Array.from({ length: 9 }, (_, index) => candidate({
                id: `user-${index + 1}`, companyId: `company-${index + 1}`, company: { ...activeCompany, status: 'suspended' },
            })));
            mockBcrypt.compare.mockResolvedValue(true);

            await expect(service.prepare('chief@example.com', 'password123', 'browser-nonce'))
                .resolves.toEqual({ kind: 'invalid' });
        });
    });

    it('fails closed without exposing tenant targets when candidate discovery overflows', async () => {
        mockPrisma.user.findMany.mockResolvedValue(Array.from({ length: 9 }, (_, index) => candidate({
            id: `user-${index + 1}`,
            companyId: `company-${index + 1}`,
            passwordHash: `$2a$12$candidate-${index + 1}`,
            company: {
                ...activeCompany,
                id: `company-${index + 1}`,
                name: `Fleet ${index + 1}`,
            },
        })));
        mockBcrypt.compare.mockResolvedValue(true);

        await expect(service.prepare('chief@example.com', 'password123', 'browser-nonce')).resolves.toEqual({
            kind: 'invalid',
        });
        expect(mockBcrypt.compare).toHaveBeenCalledTimes(8);
        expect(mockPrisma.workspaceLoginChallenge.create).not.toHaveBeenCalled();
    });

    it('atomically consumes only an unexpired, exact opaque workspace selection', async () => {
        mockPrisma.workspaceLoginChallenge.findUnique.mockResolvedValue({
            id: 'challenge-1', nonceHash: crypto.createHash('sha256').update('browser-nonce').digest('hex'), expiresAt: new Date(Date.now() + 60_000), usedAt: null,
            candidates: [{ opaqueId: 'opaque-1', userId: 'user-1', companyId: 'company-1', passwordHashDigest: crypto.createHash('sha256').update('$2a$12$first').digest('hex'), email: 'member@example.com', displayName: 'Fleet One', logoUrl: null }],
        });
        await expect(service.consume('selection-token', 'opaque-1', 'browser-nonce')).resolves.toEqual({
            userId: 'user-1', companyId: 'company-1', passwordHashDigest: crypto.createHash('sha256').update('$2a$12$first').digest('hex'), email: 'member@example.com',
        });
        expect(mockPrisma.workspaceLoginChallenge.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: 'challenge-1', usedAt: null }),
        }));
    });

    it.each([
        ['expired', { expiresAt: new Date(Date.now() - 1), usedAt: null }],
        ['replayed', { expiresAt: new Date(Date.now() + 60_000), usedAt: new Date() }],
        ['tampered workspace', { expiresAt: new Date(Date.now() + 60_000), usedAt: null }, 'other-opaque'],
    ])('rejects %s selection tokens', async (_name, state, opaqueId = 'opaque-1') => {
        mockPrisma.workspaceLoginChallenge.findUnique.mockResolvedValue({
            id: 'challenge-1', nonceHash: crypto.createHash('sha256').update('browser-nonce').digest('hex'), candidates: [{ opaqueId: 'opaque-1', userId: 'user-1', companyId: 'company-1', passwordHashDigest: crypto.createHash('sha256').update('$2a$12$first').digest('hex'), email: 'member@example.com', displayName: 'Fleet One', logoUrl: null }], ...state,
        });

        await expect(service.consume('selection-token', opaqueId, 'browser-nonce')).resolves.toBeNull();
    });

    it('rejects a selection token from a different browser nonce', async () => {
        mockPrisma.workspaceLoginChallenge.findUnique.mockResolvedValue({
            id: 'challenge-1', nonceHash: crypto.createHash('sha256').update('browser-nonce').digest('hex'),
            expiresAt: new Date(Date.now() + 60_000), usedAt: null,
            candidates: [{ opaqueId: 'opaque-1', userId: 'user-1', companyId: 'company-1', passwordHashDigest: crypto.createHash('sha256').update('$2a$12$first').digest('hex'), email: 'member@example.com', displayName: 'Fleet One', logoUrl: null }],
        });

        await expect(service.consume('selection-token', 'opaque-1', 'other-browser-nonce')).resolves.toBeNull();
        expect(mockPrisma.workspaceLoginChallenge.updateMany).not.toHaveBeenCalled();
    });
});
