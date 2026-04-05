/**
 * Mock Express req/res/next helpers for unit testing middleware and routes.
 */
import { Request, Response, NextFunction } from 'express';
import { vi } from 'vitest';

export interface MockRequest extends Partial<Request> {
    user?: Request['user'];
    adminUser?: Request['adminUser'];
    tenantId?: string;
    tenantSubdomain?: string;
    isAdminDomain?: boolean;
    cookies?: Record<string, string>;
}

export interface MockResponse {
    statusCode: number;
    body: any;
    headers: Record<string, string>;
    status(code: number): MockResponse;
    json(data: any): MockResponse;
    setHeader(name: string, value: string): MockResponse;
    redirect(url: string): void;
    redirectUrl?: string;
}

export function createMockReq(overrides: Partial<MockRequest> = {}): Request {
    const req: any = {
        method: 'GET',
        path: '/api/test',
        originalUrl: '/api/test',
        hostname: 'localhost',
        ip: '127.0.0.1',
        params: {},
        query: {},
        body: {},
        headers: { 'content-type': 'application/json' },
        cookies: {},
        header(name: string) {
            return this.headers[name.toLowerCase()];
        },
        get(name: string) {
            return this.headers[name.toLowerCase()];
        },
        ...overrides,
    };
    return req as Request;
}

export function createMockRes(): MockResponse {
    const res: MockResponse = {
        statusCode: 200,
        body: null,
        headers: {},
        status(code: number) {
            this.statusCode = code;
            return this;
        },
        json(data: any) {
            this.body = data;
            return this;
        },
        setHeader(name: string, value: string) {
            this.headers[name] = value;
            return this;
        },
        redirect(url: string) {
            this.statusCode = 302;
            this.redirectUrl = url;
        },
    };
    return res;
}

export function createMockNext(): { next: NextFunction & ReturnType<typeof vi.fn>; called: boolean; error?: any } {
    const state = { called: false, error: undefined as any };
    const next = vi.fn((err?: any) => {
        state.called = true;
        state.error = err;
    }) as NextFunction & ReturnType<typeof vi.fn>;
    return { next, get called() { return state.called; }, get error() { return state.error; } };
}

/**
 * Creates a mock authenticated user to attach to req.user
 */
export function createMockUser(overrides: Partial<NonNullable<Request['user']>> = {}): NonNullable<Request['user']> {
    return {
        id: 'user-1',
        email: 'test@example.com',
        name: 'Test User',
        role: 'SYSTEM_ADMIN' as any,
        rankId: null,
        rank: null,
        companyId: 'company-1',
        ...overrides,
    };
}

/**
 * Creates a mock personnel (non-admin) user
 */
export function createMockPersonnel(overrides: Partial<NonNullable<Request['user']>> = {}): NonNullable<Request['user']> {
    return {
        id: 'user-2',
        email: 'personnel@example.com',
        name: 'Test Personnel',
        role: 'PERSONNEL' as any,
        rankId: 'rank-1',
        rank: {
            id: 'rank-1',
            name: 'Tekniker',
            level: 2,
            canApprove: false,
            department: 'Maintenance',
            permissions: ['MAINTENANCE_VIEW', 'WORK_ORDER_VIEW'],
            canManagePersonnel: false,
            maxManageableLevel: null,
            canAssignPermissions: false,
            canCreateRanks: false,
        },
        companyId: 'company-1',
        ...overrides,
    };
}
