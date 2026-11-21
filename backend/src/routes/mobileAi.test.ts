import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockChat, mockResolveFacility } = vi.hoisted(() => ({
    mockChat: vi.fn(),
    mockResolveFacility: vi.fn(),
}));

vi.mock('../services/ai/chatService', () => ({ chat: mockChat }));
vi.mock('../config/tenantPrisma', async (importOriginal) => ({
    ...await importOriginal<typeof import('../config/tenantPrisma')>(),
    getTenantPrisma: () => ({}),
}));
vi.mock('../services/mobileFieldAccessService', async (importOriginal) => ({
    ...await importOriginal<typeof import('../services/mobileFieldAccessService')>(),
    resolveMobileFieldFacility: mockResolveFacility,
}));
// The shared limiter instances are covered by aiStatusStream.test.ts; here they would only add a 5/min ceiling.
vi.mock('../middleware/aiRateLimits', () => ({
    aiRateLimitBurst: (_req: unknown, _res: unknown, next: () => void) => next(),
    aiRateLimitDaily: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import router from './mobile';
import { mobileAuthService, MobileApiError, type MobileAuthContext } from '../services/mobileAuthService';
import { ForbiddenError } from '../utils/errors';

const FACILITY_ID = '44444444-4444-4444-8444-444444444444';
const servers: Array<ReturnType<ReturnType<typeof express>['listen']>> = [];

const auth = {
    accessToken: 'access-token',
    contractVersion: 2,
    accountAccess: { mode: 'FULL' },
    authzFingerprint: 'a'.repeat(64),
    user: { id: 'user-1', companyId: 'company-1', email: 'crew@example.test', name: 'Crew', role: 'TECHNICIAN', rank: null },
} as unknown as MobileAuthContext;

async function post(body: unknown, protocolVersion = 2): Promise<Response> {
    const app = express();
    app.use(express.json());
    app.use('/api/v1/mobile', router);
    const server = app.listen(0);
    servers.push(server);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('test server failed');
    return fetch(`http://127.0.0.1:${address.port}/api/v1/mobile/ai/chat`, {
        method: 'POST',
        headers: {
            authorization: 'Bearer mobile-access-token',
            'content-type': 'application/json',
            'x-neryth-mobile-protocol-version': String(protocolVersion),
            'x-neryth-mobile-contract-version': '2',
        },
        body: JSON.stringify(body),
    });
}

describe('POST /api/v1/mobile/ai/chat', () => {
    beforeEach(() => {
        vi.stubEnv('AI_ENABLED', 'true');
        vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue(auth);
        mockResolveFacility.mockResolvedValue({ id: FACILITY_ID });
    });

    afterEach(async () => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        mockChat.mockReset();
        mockResolveFacility.mockReset();
        await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    });

    it('returns only the answer, outcome code, conversation id and citation titles/pages', async () => {
        mockChat.mockResolvedValue({
            content: 'Check the filter.',
            code: undefined,
            confidence: 0.9,
            conversationId: '55555555-5555-4555-8555-555555555555',
            tokensUsed: { prompt: 1, completion: 2, total: 3 },
            sources: [
                { content: 'SECRET CHUNK TEXT', similarity: 0.8, sourceDocument: 'Pump manual', pageStart: 4, pageNumber: 9 },
                { content: 'SECRET CHUNK TEXT 2', similarity: 0.7 },
            ],
        });

        const res = await post({ message: 'How do I clean it?', chatbotType: 'MANUAL', facilityId: FACILITY_ID, language: 'tr' });

        expect(res.status).toBe(200);
        const text = await res.text();
        expect(text).not.toContain('SECRET CHUNK TEXT');
        expect(JSON.parse(text)).toEqual({
            answer: 'Check the filter.',
            code: null,
            conversationId: '55555555-5555-4555-8555-555555555555',
            sources: [{ title: 'Pump manual', page: 4 }, { title: null, page: null }],
        });
        expect(mockChat).toHaveBeenCalledWith('How do I clean it?', 'MANUAL', 'company-1', 'user-1', {
            facilityId: FACILITY_ID,
            conversationId: undefined,
            systemKbLanguage: 'tr',
        });
    });

    it('passes INSUFFICIENT_EVIDENCE through', async () => {
        mockChat.mockResolvedValue({
            content: 'No evidence.', code: 'INSUFFICIENT_EVIDENCE', confidence: 0, sources: [],
            conversationId: '55555555-5555-4555-8555-555555555555', tokensUsed: { prompt: 0, completion: 0, total: 0 },
        });
        const res = await post({ message: 'Hi', chatbotType: 'HELP', facilityId: FACILITY_ID });
        expect(res.status).toBe(200);
        await expect(res.json()).resolves.toMatchObject({ code: 'INSUFFICIENT_EVIDENCE', sources: [] });
    });

    it('answers 404 for a facility the user cannot access without calling chat', async () => {
        mockResolveFacility.mockRejectedValue(new MobileApiError(404, 'MOBILE_FACILITY_NOT_FOUND', 'Facility not found'));
        const res = await post({ message: 'Hi', chatbotType: 'MANUAL', facilityId: FACILITY_ID });
        expect(res.status).toBe(404);
        await expect(res.json()).resolves.toMatchObject({ error: { code: 'MOBILE_FACILITY_NOT_FOUND' } });
        expect(mockResolveFacility).toHaveBeenCalledWith({}, auth, FACILITY_ID);
        expect(mockChat).not.toHaveBeenCalled();
    });

    it('rejects while mobile field operations are disabled without calling chat', async () => {
        mockResolveFacility.mockRejectedValue(new MobileApiError(503, 'MOBILE_FIELD_OPERATIONS_DISABLED', 'Mobile field operations are temporarily disabled'));
        const res = await post({ message: 'Hi', chatbotType: 'MANUAL', facilityId: FACILITY_ID });
        expect(res.status).toBe(503);
        await expect(res.json()).resolves.toMatchObject({ error: { code: 'MOBILE_FIELD_OPERATIONS_DISABLED' } });
        expect(mockChat).not.toHaveBeenCalled();
    });

    it('passes the conversation id through to chat', async () => {
        const conversationId = '66666666-6666-4666-8666-666666666666';
        mockChat.mockResolvedValue({
            content: 'Ok.', confidence: 1, sources: [], conversationId, tokensUsed: { prompt: 0, completion: 0, total: 0 },
        });
        const res = await post({ message: 'Hi', chatbotType: 'HELP', facilityId: FACILITY_ID, conversationId });
        expect(res.status).toBe(200);
        expect(mockChat).toHaveBeenCalledWith('Hi', 'HELP', 'company-1', 'user-1', { facilityId: FACILITY_ID, conversationId });
    });

    it('rejects the REQUESTER role with 403 without calling chat', async () => {
        vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue({
            ...auth, user: { ...auth.user, role: 'REQUESTER' },
        } as unknown as MobileAuthContext);
        const res = await post({ message: 'Hi', chatbotType: 'MANUAL', facilityId: FACILITY_ID });
        expect(res.status).toBe(403);
        await expect(res.json()).resolves.toMatchObject({ error: { code: 'INSUFFICIENT_ROLE' } });
        expect(mockChat).not.toHaveBeenCalled();
    });

    it('rejects a read-only mobile account without calling chat', async () => {
        vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue({
            ...auth, accountAccess: { mode: 'READ_ONLY' },
        } as unknown as MobileAuthContext);
        const res = await post({ message: 'Hi', chatbotType: 'MANUAL', facilityId: FACILITY_ID });
        expect(res.status).toBe(403);
        await expect(res.json()).resolves.toMatchObject({ error: { code: 'MOBILE_ACCOUNT_READ_ONLY' } });
        expect(mockChat).not.toHaveBeenCalled();
    });

    it.each([
        ['an extra key', { message: 'Hi', chatbotType: 'MANUAL', facilityId: FACILITY_ID, extra: 1 }],
        ['chatbotType MAINTENANCE', { message: 'Hi', chatbotType: 'MAINTENANCE', facilityId: FACILITY_ID }],
        ['a message over 4000 characters', { message: 'x'.repeat(4_001), chatbotType: 'MANUAL', facilityId: FACILITY_ID }],
        ['a non-UUID facilityId', { message: 'Hi', chatbotType: 'MANUAL', facilityId: 'facility-1' }],
        ['an unsupported language', { message: 'Hi', chatbotType: 'MANUAL', facilityId: FACILITY_ID, language: 'xx' }],
    ])('rejects %s with 400', async (_name, body) => {
        const res = await post(body);
        expect(res.status).toBe(400);
        await expect(res.json()).resolves.toMatchObject({ error: { code: 'MOBILE_AI_REQUEST_INVALID' } });
        expect(mockChat).not.toHaveBeenCalled();
    });

    it('keeps the quota/subscription error code from chat', async () => {
        mockChat.mockRejectedValue(new ForbiddenError('AI limit reached', 'SUBSCRIPTION_AI_LIMIT_REACHED'));
        const res = await post({ message: 'Hi', chatbotType: 'MANUAL', facilityId: FACILITY_ID });
        expect(res.status).toBe(403);
        await expect(res.json()).resolves.toMatchObject({ error: { code: 'SUBSCRIPTION_AI_LIMIT_REACHED' } });
    });

    it('maps an unavailable quota check to 503 and hides other failures behind 500', async () => {
        mockChat.mockRejectedValueOnce(new Error('AI_QUOTA_UNAVAILABLE'));
        const quota = await post({ message: 'Hi', chatbotType: 'MANUAL', facilityId: FACILITY_ID });
        expect(quota.status).toBe(503);
        await expect(quota.json()).resolves.toMatchObject({ error: { code: 'AI_QUOTA_CHECK_FAILED' } });

        mockChat.mockRejectedValueOnce(new Error('provider exploded'));
        const other = await post({ message: 'Hi', chatbotType: 'MANUAL', facilityId: FACILITY_ID });
        expect(other.status).toBe(500);
        await expect(other.json()).resolves.toMatchObject({ error: { code: 'MOBILE_INTERNAL_ERROR' } });
    });

    it('answers 503 AI_RUNTIME_DISABLED when AI is off', async () => {
        vi.stubEnv('AI_ENABLED', 'false');
        const res = await post({ message: 'Hi', chatbotType: 'MANUAL', facilityId: FACILITY_ID });
        expect(res.status).toBe(503);
        await expect(res.json()).resolves.toMatchObject({ error: { code: 'AI_RUNTIME_DISABLED' } });
        expect(mockChat).not.toHaveBeenCalled();
    });

    it('requires protocol v2 (426 on the v1 drain protocol)', async () => {
        const res = await post({ message: 'Hi', chatbotType: 'MANUAL', facilityId: FACILITY_ID }, 1);
        expect(res.status).toBe(426);
        expect(mockChat).not.toHaveBeenCalled();
    });
});
