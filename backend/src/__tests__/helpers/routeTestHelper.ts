/**
 * Route Test Helper — Lightweight smoke test utilities for Express routers.
 *
 * Provides helpers to:
 *   1. Extract a route handler from a mounted Router by method+path
 *   2. Inspect the middleware chain attached to a route (auth + RBAC enforcement)
 *   3. List all routes a router exposes
 *
 * Used by uncovered-route smoke tests to assert minimum contracts:
 *   - Router exports a Router instance
 *   - Routes are mounted with expected HTTP methods
 *   - Authentication middleware is applied to non-public routes
 */
import type { Router, RequestHandler } from 'express';

export interface RouteInfo {
    method: string;
    path: string;
    handlers: RequestHandler[];
}

export function listRoutes(router: Router): RouteInfo[] {
    const stack = (router as any).stack ?? [];
    const out: RouteInfo[] = [];
    for (const layer of stack) {
        if (!layer.route) continue;
        const methods = Object.keys(layer.route.methods || {});
        for (const method of methods) {
            out.push({
                method: method.toUpperCase(),
                path: layer.route.path,
                handlers: layer.route.stack.map((s: any) => s.handle),
            });
        }
    }
    return out;
}

export function getRouteHandlers(
    router: Router,
    method: string,
    path: string
): RequestHandler[] | null {
    const route = listRoutes(router).find(
        (r) => r.method === method.toUpperCase() && r.path === path
    );
    return route ? route.handlers : null;
}

export function getFinalHandler(
    router: Router,
    method: string,
    path: string
): RequestHandler | null {
    const handlers = getRouteHandlers(router, method, path);
    return handlers ? handlers[handlers.length - 1] : null;
}

/**
 * Returns true if any handler in the chain is named 'authenticate' or contains
 * 'authenticate' in its source. Best-effort heuristic for smoke tests.
 */
export function hasAuthMiddleware(handlers: RequestHandler[]): boolean {
    return handlers.some(
        (h) =>
            (h as any).name === 'authenticate' ||
            (h as any).__isAuthMock === true ||
            /authenticate/.test(h.toString().slice(0, 200))
    );
}

export function makeReq(overrides: Record<string, any> = {}): any {
    return {
        params: {},
        query: {},
        headers: { 'user-agent': 'vitest', 'content-type': 'application/json' },
        body: {},
        cookies: {},
        ...overrides,
    };
}

export function makeRes(): any {
    const res: any = {
        statusCode: 200,
        headers: {} as Record<string, any>,
        body: undefined as any,
    };
    res.status = (code: number) => {
        res.statusCode = code;
        return res;
    };
    res.json = (data: any) => {
        res.body = data;
        return res;
    };
    res.send = (data: any) => {
        res.body = data;
        return res;
    };
    res.cookie = () => res;
    res.clearCookie = () => res;
    res.setHeader = (k: string, v: any) => {
        res.headers[k] = v;
        return res;
    };
    res.set = res.setHeader;
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
