/**
 * Native mobile ingress boundary.
 *
 * Everything under /api/v1/mobile is consumed by the native client, which
 * rejects any response that lacks the negotiated contract header and parses
 * every non-2xx body with the strict shared CanonicalApiErrorSchema. Global
 * middleware that runs before the mobile router (body parsing, payload
 * structure, CSRF, rate limiters, tenant resolution, the error handler) was
 * written for the browser API and emits legacy shapes such as
 * `{ success: false, error: 'message' }`. This module keeps those rejections
 * readable by the native client without touching their decision logic.
 *
 * It must stay dependency-light: it is imported by sanitize.ts and the CSRF
 * middleware, so it must not pull the mobile service graph into them.
 */
import express, { NextFunction, Request, RequestHandler, Response } from 'express';
import * as sharedMobileContract from '@neryth/shared/mobile';
import { MOBILE_CURRENT_CONTRACT_VERSION, MOBILE_MINIMUM_CONTRACT_VERSION } from '@neryth/shared/mobile';

// The backend's types-only bridge (src/types/neryth-shared-mobile.d.ts) does
// not declare these runtime exports yet. Read them from the real shared
// module and fail closed at boot if the contract package ever drops them, so
// the limits and error schema can never drift from what the client enforces.
type SafeParseSchema = { safeParse(value: unknown): { success: boolean } };
const sharedContractExports = sharedMobileContract as unknown as Record<string, unknown>;

function sharedContractInteger(name: string): number {
    const value = sharedContractExports[name];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
        throw new Error(`@neryth/shared/mobile must export a positive integer ${name}`);
    }
    return value;
}

function sharedContractSchema(name: string): SafeParseSchema {
    const value = sharedContractExports[name] as Partial<SafeParseSchema> | undefined;
    if (!value || typeof value.safeParse !== 'function') {
        throw new Error(`@neryth/shared/mobile must export the ${name} schema`);
    }
    return value as SafeParseSchema;
}

export const MOBILE_MAX_PAYLOAD_BYTES = sharedContractInteger('MOBILE_MAX_PAYLOAD_BYTES');
export const MOBILE_MAX_BATCH_OPERATIONS = sharedContractInteger('MOBILE_MAX_BATCH_OPERATIONS');
/** The exact error schema the native client parses every non-2xx body with. */
export const CanonicalApiErrorSchema = sharedContractSchema('CanonicalApiErrorSchema');

const MOBILE_CONTRACT_HEADER = 'x-neryth-mobile-contract-version';
const MOBILE_API_PATH = /^\/api\/v1\/mobile(?:\/|$)/i;
const MOBILE_ERROR_CODE = /^[A-Z][A-Z0-9_]*$/;
const MOBILE_ERROR_MESSAGE_MAX_LENGTH = 1_000;

/**
 * Upper bound for the non-payload JSON of one sync operation envelope: eight
 * UUIDs, three versions, operationType/entityType (128 chars), baseVersion
 * (256 chars), idempotencyKey (256 chars), up to 50 dependency UUIDs, a 512
 * char signature, the payload hash, timestamps and key names. Strings are
 * budgeted at the 6-byte JSON escape worst case.
 */
const MOBILE_OPERATION_ENVELOPE_BYTES = 8 * 1_024;
/** Batch-level envelope: the 8 KiB offline lease token plus identifiers. */
const MOBILE_BATCH_ENVELOPE_BYTES = 16 * 1_024;

/**
 * Exact raw JSON byte ceiling for any /api/v1/mobile request. The largest
 * contract-valid body is a sync batch carrying MOBILE_MAX_PAYLOAD_BYTES of
 * aggregate operation payload in MOBILE_MAX_BATCH_OPERATIONS envelopes. The
 * shared schema enforces the precise 1 MiB payload budget at the route.
 */
export const MOBILE_MAX_REQUEST_BODY_BYTES = MOBILE_MAX_PAYLOAD_BYTES
    + MOBILE_MAX_BATCH_OPERATIONS * MOBILE_OPERATION_ENVELOPE_BYTES
    + MOBILE_BATCH_ENVELOPE_BYTES;

/**
 * Maximum JSON nesting depth for mobile bodies. A sync batch spends three
 * levels before an operation payload (batch → operations → envelope →
 * payload); the rest is available to structured payload documents.
 */
export const MOBILE_MAX_JSON_DEPTH = 32;

const PROTOTYPE_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function mobileBoundaryErrorBody(code: string, message: string) {
    return { error: { code, message } };
}

function requestPathname(req: Request): string {
    const url = req.originalUrl || req.url || '';
    const queryIndex = url.indexOf('?');
    return queryIndex === -1 ? url : url.slice(0, queryIndex);
}

/**
 * True for every request the Express router can dispatch to the mobile
 * router. Express routing is case-insensitive by default, so this is too.
 */
export function isMobileApiRequest(req: Request): boolean {
    return MOBILE_API_PATH.test(requestPathname(req));
}

/**
 * Mirrors the mobile router's negotiation: echo a single, exact, supported
 * requested version; otherwise advertise the current version (the router
 * answers unsupported requests with 426 under the current version as well).
 */
export function negotiatedMobileContractVersionHeader(req: Request): string {
    const supported = [String(MOBILE_MINIMUM_CONTRACT_VERSION), String(MOBILE_CURRENT_CONTRACT_VERSION)];
    const rawValues: string[] = [];
    const rawHeaders = req.rawHeaders ?? [];
    for (let index = 0; index < rawHeaders.length; index += 2) {
        if (rawHeaders[index]?.toLowerCase() === MOBILE_CONTRACT_HEADER) {
            rawValues.push(rawHeaders[index + 1] ?? '');
        }
    }
    const header = req.headers[MOBILE_CONTRACT_HEADER];
    if (typeof header === 'string'
        && rawValues.length === 1
        && rawValues[0] === header
        && supported.includes(header)) {
        return header;
    }
    return String(MOBILE_CURRENT_CONTRACT_VERSION);
}

function fallbackMobileErrorCode(status: number): string {
    switch (status) {
        case 400: return 'MOBILE_REQUEST_INVALID';
        case 401: return 'MOBILE_UNAUTHORIZED';
        case 403: return 'MOBILE_FORBIDDEN';
        case 404: return 'MOBILE_NOT_FOUND';
        case 413: return 'MOBILE_PAYLOAD_TOO_LARGE';
        case 415: return 'MOBILE_UNSUPPORTED_MEDIA_TYPE';
        case 429: return 'MOBILE_RATE_LIMITED';
        case 503: return 'MOBILE_SERVICE_UNAVAILABLE';
        default: return status >= 500 ? 'MOBILE_INTERNAL_ERROR' : 'MOBILE_REQUEST_REJECTED';
    }
}

function boundedMessage(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    return trimmed.length > MOBILE_ERROR_MESSAGE_MAX_LENGTH
        ? trimmed.slice(0, MOBILE_ERROR_MESSAGE_MAX_LENGTH)
        : trimmed;
}

/**
 * Convert any error body produced before (or after) the mobile router into
 * the exact `{ error: { code, message } }` shape the native client accepts.
 * Canonical bodies pass through unchanged.
 */
export function toCanonicalMobileErrorBody(status: number, body: unknown): unknown {
    if (CanonicalApiErrorSchema.safeParse(body).success) return body;

    const record = body && typeof body === 'object' && !Array.isArray(body)
        ? body as Record<string, unknown>
        : {};
    const nested = record.error && typeof record.error === 'object' && !Array.isArray(record.error)
        ? record.error as Record<string, unknown>
        : null;
    const candidateCode = nested?.code ?? record.code;
    const code = typeof candidateCode === 'string' && MOBILE_ERROR_CODE.test(candidateCode)
        ? candidateCode
        : fallbackMobileErrorCode(status);
    const message = boundedMessage(nested?.message)
        ?? boundedMessage(record.error)
        ?? boundedMessage(record.message)
        ?? 'Mobile request could not be completed';
    return mobileBoundaryErrorBody(code, message);
}

/**
 * Must be mounted before any middleware that can reject a mobile request.
 * Sets the contract headers the native client requires on every response
 * and canonicalizes every JSON error body written afterwards. The mobile
 * router re-sets the same headers itself, so router behavior is unchanged.
 */
export function mobileResponseBoundary(req: Request, res: Response, next: NextFunction): void {
    if (!isMobileApiRequest(req)) {
        next();
        return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.vary(MOBILE_CONTRACT_HEADER);
    res.setHeader(MOBILE_CONTRACT_HEADER, negotiatedMobileContractVersionHeader(req));

    const originalJson = res.json.bind(res);
    res.json = function mobileBoundaryJson(body?: unknown) {
        return originalJson(res.statusCode >= 400 ? toCanonicalMobileErrorBody(res.statusCode, body) : body);
    } as Response['json'];
    next();
}

const mobileJsonBodyParser = express.json({ limit: MOBILE_MAX_REQUEST_BODY_BYTES });

/**
 * Contract-sized JSON parser for mobile routes. It runs before the generic
 * parser, which then skips the already-parsed body, so non-mobile limits are
 * unchanged. Parser failures become mobile errors instead of reaching the
 * generic error handler (which reports oversized bodies as 500).
 */
export const mobileJsonBody: RequestHandler = (req, res, next) => {
    if (!isMobileApiRequest(req)) {
        next();
        return;
    }
    mobileJsonBodyParser(req, res, (error?: unknown) => {
        if (!error) {
            next();
            return;
        }
        const type = (error as { type?: unknown }).type;
        if (type === 'entity.too.large') {
            res.status(413).json(mobileBoundaryErrorBody(
                'MOBILE_PAYLOAD_TOO_LARGE',
                `Mobile request body must not exceed ${MOBILE_MAX_REQUEST_BODY_BYTES} bytes`,
            ));
            return;
        }
        if (type === 'entity.parse.failed') {
            res.status(400).json(mobileBoundaryErrorBody('MOBILE_REQUEST_INVALID', 'Mobile request body is not valid JSON'));
            return;
        }
        if (type === 'encoding.unsupported' || type === 'charset.unsupported') {
            res.status(415).json(mobileBoundaryErrorBody('MOBILE_UNSUPPORTED_MEDIA_TYPE', 'Mobile request encoding is unsupported'));
            return;
        }
        res.status(400).json(mobileBoundaryErrorBody('MOBILE_REQUEST_INVALID', 'Mobile request body could not be read'));
    });
};

/**
 * Bounded structural scan: reports whether the value nests deeper than
 * `maxDepth` (root = 0) or carries a prototype-pollution key. Iterative, so
 * hostile nesting cannot exhaust the stack. Never mutates the value.
 */
export function inspectMobileJsonStructure(
    value: unknown,
    maxDepth = MOBILE_MAX_JSON_DEPTH,
): 'OK' | 'TOO_DEEP' | 'FORBIDDEN_KEY' {
    const stack: Array<{ node: unknown; depth: number }> = [{ node: value, depth: 0 }];
    while (stack.length > 0) {
        const { node, depth } = stack.pop()!;
        if (!node || typeof node !== 'object') continue;
        if (depth > maxDepth) return 'TOO_DEEP';
        if (Array.isArray(node)) {
            for (const item of node) {
                if (item && typeof item === 'object') stack.push({ node: item, depth: depth + 1 });
            }
            continue;
        }
        for (const key of Object.keys(node)) {
            if (PROTOTYPE_POLLUTION_KEYS.has(key)) return 'FORBIDDEN_KEY';
            const child = (node as Record<string, unknown>)[key];
            if (child && typeof child === 'object') stack.push({ node: child, depth: depth + 1 });
        }
    }
    return 'OK';
}
