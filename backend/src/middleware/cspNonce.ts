/**
 * CSP Nonce Middleware — P3-02 hardening (12 May 2026)
 *
 * Generates a fresh cryptographically-random nonce per request and exposes it
 * on res.locals.cspNonce. The helmet contentSecurityPolicy directive reads this
 * value via its function-form scriptSrc entry (see index.ts), so every response
 * gets a unique `script-src 'nonce-XXX'` header.
 *
 * The SPA fallback handler (also in index.ts) substitutes the same nonce into
 * `<script>` tags inside the served index.html so the bundled main.tsx loads
 * correctly under the strict CSP.
 *
 * Why nonce on top of `'self'`?
 *   scriptSrc 'self' is already strict, but a nonce gives us:
 *     - protection against future inline-script regressions (3rd-party widgets,
 *       analytics snippets) that would otherwise force 'unsafe-inline'
 *     - alignment with OWASP CSP Level 2/3 guidance
 *     - explicit allow per-page so DOM-XSS payloads cannot bootstrap arbitrary
 *       same-origin scripts injected through a hypothetical bypass
 */
import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';

declare global {
    namespace Express {
        interface Request {
            cspNonce?: string;
        }
    }
}

const NONCE_BYTES = 16; // 128 bits — comfortably more than OWASP's 64-bit minimum

export function cspNonce(req: Request, res: Response, next: NextFunction): void {
    const nonce = crypto.randomBytes(NONCE_BYTES).toString('base64');
    req.cspNonce = nonce;
    res.locals.cspNonce = nonce;
    next();
}

/**
 * Inject the per-request nonce into every `<script>` tag in an HTML document.
 *
 * Vite-built index.html emits unattributed `<script>` tags (e.g.
 *   `<script type="module" crossorigin src="/assets/index-abc.js"></script>`).
 * We only add `nonce="..."` if the tag doesn't already have one, so this is
 * idempotent and safe to call on cached HTML.
 *
 * Returns the rewritten HTML. Performance: a simple regex pass — for a typical
 * Vite SPA index.html (~5KB) this is sub-millisecond.
 */
export function injectNonceIntoHtml(html: string, nonce: string): string {
    // Add nonce to <script> tags that don't already have one
    return html.replace(/<script\b(?![^>]*\bnonce=)([^>]*)>/gi, (_match, attrs) => {
        return `<script nonce="${nonce}"${attrs}>`;
    });
}
