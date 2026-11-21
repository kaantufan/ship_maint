import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    sendMail: vi.fn(),
    renderFeedbackNotificationEmail: vi.fn(),
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mocks.getTenantPrisma }));
vi.mock('../config/email', () => ({ sendMail: mocks.sendMail }));
vi.mock('../templates/feedbackNotificationEmail', () => ({ renderFeedbackNotificationEmail: mocks.renderFeedbackNotificationEmail }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('../middleware', () => ({
    authenticate: (req: any, _res: any, next: any) => {
        req.user = { id: 'submitter-1', companyId: 'company-1', name: 'Submitter', role: 'TECHNICIAN' };
        next();
    },
    requireRole: () => (_req: any, _res: any, next: any) => next(),
}));

import feedbackRouter from './feedback';

async function postFeedback(): Promise<{ status: number; body: any }> {
    const app = express();
    app.use(express.json());
    app.use('/feedback', feedbackRouter);
    const server = app.listen(0);
    await new Promise<void>((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
    });
    try {
        const { port } = server.address() as AddressInfo;
        const response = await fetch(`http://127.0.0.1:${port}/feedback`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ type: 'BUG', title: 'Pump alarm', description: 'Pump alarm repeats after acknowledgement.' }),
        });
        return { status: response.status, body: await response.json() };
    } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
}

async function flushBackgroundWork(): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('POST /feedback notification delivery', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getTenantPrisma.mockReturnValue({
            feedback: { create: vi.fn().mockResolvedValue({ id: 'feedback-1', type: 'BUG', title: 'Pump alarm', description: 'Pump alarm repeats after acknowledgement.' }) },
            user: { findMany: vi.fn().mockResolvedValue([{ email: 'admin@example.test', name: 'Admin' }]) },
        });
        mocks.renderFeedbackNotificationEmail.mockReturnValue({ subject: 'Neryth — New Feedback: Pump alarm', html: '<p>feedback</p>', text: 'feedback' });
        mocks.sendMail.mockResolvedValue({ state: 'accepted', acceptedRecipientCount: 1 });
    });

    afterEach(() => vi.restoreAllMocks());

    it('persists under the submitter tenant and sends the rendered notification to that tenant admin', async () => {
        const result = await postFeedback();
        await flushBackgroundWork();

        expect(result).toEqual({ status: 201, body: expect.objectContaining({ success: true, data: expect.objectContaining({ id: 'feedback-1' }) }) });
        const db = mocks.getTenantPrisma.mock.results[0].value;
        expect(mocks.getTenantPrisma).toHaveBeenCalledWith('company-1');
        expect(db.feedback.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ companyId: 'company-1', userId: 'submitter-1', userNameSnapshot: 'Submitter' }) }));
        expect(mocks.renderFeedbackNotificationEmail).toHaveBeenCalledWith(expect.objectContaining({ adminName: 'Admin', submitterName: 'Submitter', feedbackType: 'Bug Report', appName: 'Neryth' }));
        expect(mocks.sendMail).toHaveBeenCalledWith({ to: 'admin@example.test', subject: 'Neryth — New Feedback: Pump alarm', html: '<p>feedback</p>', text: 'feedback' });
    });

    it('records only safe provider metadata when the tenant-admin submission fails', async () => {
        const secret = 'smtp transcript password=do-not-log';
        mocks.sendMail.mockRejectedValue(Object.assign(new Error(secret), { name: 'EmailSubmissionError', code: 'EMAIL_SUBMISSION_REJECTED' }));

        const result = await postFeedback();
        await flushBackgroundWork();

        expect(result.status).toBe(201);
        expect(mocks.logger.error).toHaveBeenCalledWith('Failed to submit admin feedback notification', {
            companyId: 'company-1',
            feedbackId: 'feedback-1',
            errorCode: 'EMAIL_SUBMISSION_REJECTED',
            errorType: 'EmailSubmissionError',
        });
        expect(JSON.stringify(mocks.logger.error.mock.calls)).not.toContain(secret);
    });
});

describe('feedback admin visibility', () => {
    function handler(method: string, path: string) {
        const { stack } = feedbackRouter as unknown as {
            stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (...args: unknown[]) => Promise<void> }> } }>;
        };
        const layer = stack.find((l) => l.route?.path === path && l.route.methods[method])!;
        return layer.route!.stack[layer.route!.stack.length - 1].handle;
    }

    beforeEach(() => vi.clearAllMocks());

    it('lets SUPER_ADMIN list the whole tenant feedback inbox and delete others\' feedback', async () => {
        const db = {
            feedback: {
                findMany: vi.fn().mockResolvedValue([]),
                count: vi.fn().mockResolvedValue(0),
                findFirst: vi.fn().mockResolvedValue({ id: 'feedback-1', userId: 'someone-else' }),
                delete: vi.fn().mockResolvedValue({}),
            },
        };
        mocks.getTenantPrisma.mockReturnValue(db);
        const user = { id: 'owner-1', companyId: 'company-1', role: 'SUPER_ADMIN' };
        const json = vi.fn();
        const res: { status: ReturnType<typeof vi.fn>; json: typeof json } = { status: vi.fn(() => res), json };

        await handler('get', '/')({ user, query: {} }, res);
        expect(db.feedback.findMany.mock.calls[0][0].where).not.toHaveProperty('userId');

        await handler('delete', '/:id')({ user, params: { id: 'feedback-1' } }, res);
        expect(db.feedback.delete).toHaveBeenCalledWith({ where: { id: 'feedback-1' } });
    });
});
