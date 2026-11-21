import { Request, Response, NextFunction } from 'express';
import logger from '../config/logger';
import { buildErrorResponse } from '../utils/errors';
import {
    MOBILE_MAX_JSON_DEPTH,
    inspectMobileJsonStructure,
    isMobileApiRequest,
    mobileBoundaryErrorBody,
} from './mobileBoundary';

// ─── XSS & Injection Prevention Middleware ─────────────────────────────

/**
 * Dangerous HTML tags and patterns commonly used in XSS attacks.
 * We strip these rather than encoding to keep data clean for API consumers.
 *
 * This is defence in depth, not the XSS control: output encoding in the clients
 * (React escaping, encoded email templates) is what prevents script execution. The
 * handler patterns only match whole attribute names (a word start, via (?<!\w)), so
 * text such as "Conditions=3" is stored as typed instead of being mangled.
 */
const XSS_PATTERNS: RegExp[] = [
    /javascript\s*:/gi,
    /vbscript\s*:/gi,
    /data\s*:\s*text\/html/gi,
    // (?<!\w) keeps these linear: without it every "on" inside one long word
    // is a fresh start that rescans the rest of the word (quadratic, pre-auth).
    /(?<!\w)on\w+\s*=\s*["'][^"']*["']/gi, // onclick="...", onerror="..." etc.
    /(?<!\w)on\w+\s*=\s*[^\s>]+/gi,        // onclick=alert(1)
];

/**
 * Tag blocks removed by scanning forward once. A regex that rescans to the end
 * of the string for every opener without a terminator is quadratic on input
 * like "<script<script<script...". shortcut: matches the first terminator after
 * each opener (same result as the old lazy patterns), no nesting awareness.
 */
const XSS_BLOCK_PATTERNS: Array<{ open: RegExp; close: RegExp }> = [
    { open: /<script\b/gi, close: /<\/script>/gi },
    { open: /<iframe\b/gi, close: /<\/iframe>/gi },
    { open: /<object\b/gi, close: /<\/object>/gi },
    { open: /<embed\b/gi, close: />/g },
    { open: /<link\b/gi, close: />/g },
];

/**
 * Common SQL injection patterns. We only flag obvious attack vectors;
 * parameterized queries (Prisma) are the primary defense.
 */
const SQL_INJECTION_PATTERNS: RegExp[] = [
    /(\b(UNION\s+(ALL\s+)?SELECT|INSERT\s+INTO|DELETE\s+FROM|DROP\s+(TABLE|DATABASE)|ALTER\s+TABLE|EXEC(\s+|\()sp_|xp_)\b)/gi,
    /(--|#|\/\*)\s*$/gm,                    // SQL single-line / multi-line comment terminators at end
    // Only tested for a match, so the trailing optional operand is dropped and the
    // optional operand is split so \s+ and \s* cannot overlap (was quadratic).
    /'\s*(OR|AND)\s+(?:(?:'\d*'?|\d+'?)\s*)?=/gi, // ' OR '1'='1
    /;\s*(DROP|DELETE|INSERT|UPDATE|ALTER|CREATE|EXEC)\b/gi,
];

/**
 * NoSQL injection markers — prevent object injection via $-prefixed keys.
 */
const NOSQL_INJECTION_KEYS = ['$gt', '$gte', '$lt', '$lte', '$ne', '$in', '$nin', '$regex', '$where', '$exists'];

// ─── Helper Functions ──────────────────────────────────────────────────

/**
 * Strip XSS-dangerous patterns from a string value.
 * Returns cleaned string.
 */
function stripTagBlocks(value: string, open: RegExp, close: RegExp): string {
    let out = '';
    let pos = 0;
    open.lastIndex = 0;
    let opener: RegExpExecArray | null;
    while ((opener = open.exec(value)) !== null) {
        close.lastIndex = opener.index + opener[0].length;
        const closer = close.exec(value);
        // No terminator after this opener means none after any later opener.
        if (!closer) break;
        out += value.slice(pos, opener.index);
        pos = closer.index + closer[0].length;
        open.lastIndex = pos;
    }
    return out + value.slice(pos);
}

function stripXSS(value: string): string {
    let clean = value;
    for (const { open, close } of XSS_BLOCK_PATTERNS) {
        clean = stripTagBlocks(clean, open, close);
    }
    for (const pattern of XSS_PATTERNS) {
        clean = clean.replace(pattern, '');
    }
    // Encode any remaining angle brackets that slipped through
    clean = clean.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return clean;
}

/**
 * Check if a string contains SQL injection attempts.
 * Returns true if suspicious.
 */
function hasSQLInjection(value: string): boolean {
    return SQL_INJECTION_PATTERNS.some(pattern => {
        pattern.lastIndex = 0; // Reset regex state
        return pattern.test(value);
    });
}

/**
 * Sanitize path traversal sequences from a string.
 */
function removePathTraversal(value: string): string {
    if (!value.includes('..')) return value;
    // Removing "../" can expose a new one ("....//" -> "../"), so a single regex pass
    // is not enough. Repeating it until stable is quadratic on nested input, so drop
    // each "..<sep>" from an output stack instead: one linear pass, same strip set.
    const out: string[] = [];
    for (const ch of value) {
        if ((ch === '/' || ch === '\\') && out[out.length - 1] === '.' && out[out.length - 2] === '.') {
            out.length -= 2;
        } else {
            out.push(ch);
        }
    }
    return out.join('');
}

/**
 * Check if an object has NoSQL injection keys ($gt, $where, etc.).
 */
function hasNoSQLInjection(obj: Record<string, unknown>): boolean {
    for (const key of Object.keys(obj)) {
        if (NOSQL_INJECTION_KEYS.includes(key.toLowerCase())) {
            return true;
        }
        const val = obj[key];
        if (val && typeof val === 'object' && !Array.isArray(val)) {
            if (hasNoSQLInjection(val as Record<string, unknown>)) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Recursively sanitize all string values in a nested object/array.
 * Returns a new sanitized copy.
 */
function sanitizeDeep(input: unknown, depth = 0): unknown {
    // Prevent deeply nested payloads (DoS protection)
    if (depth > 10) {
        return input;
    }

    if (typeof input === 'string') {
        let clean = input.trim();
        clean = stripXSS(clean);
        clean = removePathTraversal(clean);
        return clean;
    }

    if (Array.isArray(input)) {
        return input.map(item => sanitizeDeep(item, depth + 1));
    }

    if (input && typeof input === 'object') {
        const result: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(input)) {
            // Sanitize keys too — prevent prototype pollution
            const cleanKey = key.replace(/[^\w.@\-/]/g, '');
            if (cleanKey === '__proto__' || cleanKey === 'constructor' || cleanKey === 'prototype') {
                continue; // Skip prototype pollution vectors
            }
            result[cleanKey] = sanitizeDeep(value, depth + 1);
        }
        return result;
    }

    return input;
}

// ─── Middleware ─────────────────────────────────────────────────────────

/**
 * Byte limit of the global (pre-authentication) JSON parser. validatePayloadStructure
 * rejects anything above 500,000 characters anyway, so a larger parse window only
 * gives unauthenticated callers free CPU/memory. Uploads are multipart and unaffected;
 * mobile has its own contract-sized parser that runs first.
 */
export const JSON_BODY_LIMIT = '600kb';

/** Error middleware for the global JSON parser: body-parser overflow -> standard 413. */
export function rejectOversizedJsonBody(err: unknown, _req: Request, res: Response, next: NextFunction): void {
    if ((err as { type?: string } | null)?.type === 'entity.too.large') {
        res.status(413).json(buildErrorResponse('PAYLOAD_TOO_LARGE', 'Payload too large'));
        return;
    }
    next(err);
}

/**
 * Sanitize request body, query, and params.
 * - Strips XSS patterns from all string values
 * - Removes path traversal sequences
 * - Blocks NoSQL injection objects
 * - Prevents prototype pollution
 * - Logs suspicious requests for monitoring
 *
 * Must be applied AFTER body parsers (express.json / express.urlencoded).
 */
export function sanitizeInput(req: Request, res: Response, next: NextFunction): void {
    const requestId = (req as any).requestId || '';

    // Native mobile operations are Ed25519-signed over their exact canonical
    // JSON, and every mobile route validates input with strict shared zod
    // schemas. Rewriting strings or keys here would invalidate signatures, and
    // the SQL/XSS heuristics reject legitimate field text ("pressure > 5 bar",
    // "Pump #"). Mobile bodies are therefore never mutated; only the
    // non-mutating prototype-pollution guard applies (validatePayloadStructure).
    if (isMobileApiRequest(req)) {
        next();
        return;
    }

    try {
        // --- SQL Injection Detection (log + block) ---
        const rawBody = JSON.stringify(req.body);
        const rawQuery = JSON.stringify(req.query);
        const rawParams = JSON.stringify(req.params);

        const combined = `${rawBody} ${rawQuery} ${rawParams}`;
        if (hasSQLInjection(combined)) {
            logger.warn('SQL injection attempt detected', {
                requestId,
                method: req.method,
                path: req.path,
                ip: req.ip,
                userAgent: req.headers['user-agent']
            });
            res.status(400).json({ success: false, error: 'Invalid input detected' });
            return;
        }

        // --- NoSQL Injection Detection ---
        if (req.body && typeof req.body === 'object' && hasNoSQLInjection(req.body)) {
            logger.warn('NoSQL injection attempt detected', {
                requestId,
                method: req.method,
                path: req.path,
                ip: req.ip
            });
            res.status(400).json({ success: false, error: 'Invalid input detected' });
            return;
        }

        // --- Sanitize body, query, params ---
        if (req.body && typeof req.body === 'object') {
            req.body = sanitizeDeep(req.body);
        }

        if (req.query && typeof req.query === 'object') {
            // req.query is read-only in newer Express, so we mutate in place
            const sanitizedQuery = sanitizeDeep(req.query) as Record<string, unknown>;
            for (const key of Object.keys(req.query)) {
                delete (req.query as any)[key];
            }
            Object.assign(req.query, sanitizedQuery);
        }

        next();
    } catch (error) {
        logger.error('Sanitization middleware error', { error, requestId });
        next(); // Don't block requests on sanitization failures
    }
}

/**
 * Validate JSON Content-Type on mutating requests.
 * Prevents content-type confusion attacks.
 */
export function enforceJsonContentType(req: Request, res: Response, next: NextFunction): void {
    const mutatingMethods = ['POST', 'PUT', 'PATCH'];
    if (mutatingMethods.includes(req.method) && req.body && Object.keys(req.body).length > 0) {
        const contentType = req.headers['content-type'] || '';
        // Allow multipart/form-data for file uploads
        if (!contentType.includes('application/json') && !contentType.includes('multipart/form-data')) {
            res.status(415).json({
                success: false,
                error: 'Content-Type must be application/json or multipart/form-data'
            });
            return;
        }
    }
    next();
}

/**
 * Limit request body size and nesting depth.
 * Adds another layer of protection against payload-based DoS.
 */
export function validatePayloadStructure(req: Request, res: Response, next: NextFunction): void {
    if (isMobileApiRequest(req)) {
        validateMobilePayloadStructure(req, res, next);
        return;
    }
    if (req.body && typeof req.body === 'object') {
        const bodyStr = JSON.stringify(req.body);
        // Block extremely large payloads (the express.json byte limit runs first;
        // this is the exact character cap and also catches re-serialised growth)
        if (bodyStr.length > 500_000) {
            res.status(413).json(buildErrorResponse('PAYLOAD_TOO_LARGE', 'Payload too large'));
            return;
        }

        // Check nesting depth
        if (getObjectDepth(req.body) > 10) {
            res.status(400).json({ success: false, error: 'Payload structure too deeply nested' });
            return;
        }
    }
    next();
}

function getObjectDepth(obj: unknown, current = 0): number {
    if (current > 15) return current; // Bail out early
    if (!obj || typeof obj !== 'object') return current;

    let maxDepth = current;
    const entries = Array.isArray(obj) ? obj : Object.values(obj);
    for (const value of entries) {
        if (value && typeof value === 'object') {
            maxDepth = Math.max(maxDepth, getObjectDepth(value, current + 1));
        }
    }
    return maxDepth;
}

/**
 * Mobile bodies are byte-bounded by the contract-sized mobile JSON parser
 * (MOBILE_MAX_REQUEST_BODY_BYTES), so only structure is checked here: a
 * contract-aligned depth limit and prototype-pollution keys. The body is
 * rejected, never rewritten, so signed bytes stay intact.
 */
function validateMobilePayloadStructure(req: Request, res: Response, next: NextFunction): void {
    if (!req.body || typeof req.body !== 'object') {
        next();
        return;
    }
    const verdict = inspectMobileJsonStructure(req.body, MOBILE_MAX_JSON_DEPTH);
    if (verdict === 'TOO_DEEP') {
        res.status(400).json(mobileBoundaryErrorBody(
            'MOBILE_PAYLOAD_TOO_DEEP',
            `Mobile request body must not nest deeper than ${MOBILE_MAX_JSON_DEPTH} levels`,
        ));
        return;
    }
    if (verdict === 'FORBIDDEN_KEY') {
        logger.warn('Mobile prototype-pollution key rejected', {
            requestId: req.requestId || '',
            method: req.method,
            path: req.path,
            ip: req.ip,
        });
        res.status(400).json(mobileBoundaryErrorBody('MOBILE_REQUEST_INVALID', 'Mobile request contains a forbidden key'));
        return;
    }
    next();
}
