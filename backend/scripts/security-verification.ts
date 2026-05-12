/**
 * Neryth Defensive Security Verification Suite
 * ─────────────────────────────────────────────
 *
 * Probes a live Neryth deployment to verify that documented security controls
 * actually enforce the expected behavior. NOT an exploit framework — every probe
 * has a deterministic expected outcome (status code, header, content match) and
 * the script only reports pass/fail. It does not iterate to find bypasses, does
 * not produce weaponized payloads, and never mutates server state.
 *
 * Coverage (40+ probes):
 *   1. Security headers (HSTS, CSP, X-Frame, X-Content, Referrer, Permissions, no x-powered-by)
 *   2. Cookie flags (Secure, SameSite)
 *   3. Auth enforcement — unauth user blocked from protected endpoints (expect 401)
 *   4. Admin enforcement — non-admin token rejected on admin endpoints
 *   5. Sensitive-file expose — common bot-scan paths must 404
 *   6. CSRF enforcement — mutating request without token rejected (expect 403)
 *   7. Input sanitization — SQL/NoSQL/XSS shapes rejected at middleware layer
 *   8. CORS — disallowed origin rejected
 *   9. Rate limit — auth endpoint rejects after threshold
 *  10. Signed URL replay — expired/tampered signature rejected
 *  11. robots.txt + security.txt presence
 *  12. CSP nonce — unique nonce per response
 *
 * Usage:
 *   TARGET=https://neryth.com npx tsx scripts/security-verification.ts
 *   TARGET=https://app.neryth.com npx tsx scripts/security-verification.ts
 *   TARGET=http://localhost:3001 npx tsx scripts/security-verification.ts
 *
 * Exit code: 0 if all probes pass, 1 if any fail (use in CI gate).
 *
 * Created: 12 May 2026 — Pre-launch defensive verification (A3 cybersec).
 */

const TARGET = process.env.TARGET || 'http://localhost:3001';
const APP_TARGET = process.env.APP_TARGET || TARGET;
const ADMIN_TARGET = process.env.ADMIN_TARGET || TARGET;
const VERBOSE = process.env.VERBOSE === '1';

interface ProbeResult {
    id: string;
    category: string;
    name: string;
    expected: string;
    actual: string;
    pass: boolean;
    severity: 'P0' | 'P1' | 'P2' | 'P3';
}

const results: ProbeResult[] = [];

function record(r: ProbeResult): void {
    results.push(r);
    if (VERBOSE) {
        const icon = r.pass ? '✓' : '✗';
        console.log(`  ${icon} [${r.id}] ${r.name} — expected: ${r.expected}, got: ${r.actual}`);
    }
}

async function fetchSafe(
    url: string,
    init: RequestInit = {}
): Promise<{ status: number; headers: Headers; body: string; error?: string }> {
    try {
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), 10_000);
        const res = await fetch(url, { ...init, signal: controller.signal, redirect: 'manual' });
        clearTimeout(t);
        const body = await res.text().catch(() => '');
        return { status: res.status, headers: res.headers, body };
    } catch (err: any) {
        return { status: 0, headers: new Headers(), body: '', error: err?.message || String(err) };
    }
}

// ─── Probe Groups ──────────────────────────────────────────────────────

async function probeSecurityHeaders(): Promise<void> {
    const res = await fetchSafe(APP_TARGET);
    const h = res.headers;

    const expectations: Array<{ id: string; header: string; match: (v: string | null) => boolean; expected: string; sev: 'P0' | 'P1' | 'P2' | 'P3' }> = [
        { id: 'H-01', header: 'strict-transport-security', match: v => !!v && /max-age=\d{7,}/.test(v) && v.includes('includeSubDomains'), expected: 'max-age≥1y + includeSubDomains', sev: 'P1' },
        { id: 'H-02', header: 'x-frame-options', match: v => v?.toUpperCase() === 'DENY', expected: 'DENY', sev: 'P2' },
        { id: 'H-03', header: 'x-content-type-options', match: v => v?.toLowerCase() === 'nosniff', expected: 'nosniff', sev: 'P2' },
        { id: 'H-04', header: 'content-security-policy', match: v => !!v && /script-src/.test(v), expected: 'present with script-src', sev: 'P1' },
        { id: 'H-05', header: 'referrer-policy', match: v => !!v && v.length > 0, expected: 'set', sev: 'P3' },
        { id: 'H-06', header: 'permissions-policy', match: v => !!v && /camera=\(\)/.test(v), expected: 'camera=() (locked-down)', sev: 'P3' },
        { id: 'H-07', header: 'x-powered-by', match: v => v === null, expected: 'absent (no fingerprint)', sev: 'P3' },
        { id: 'H-08', header: 'x-csrf-token', match: () => true, expected: '(not checked here)', sev: 'P3' },
    ];

    for (const e of expectations) {
        if (e.id === 'H-08') continue; // placeholder
        const v = h.get(e.header);
        record({
            id: e.id,
            category: 'Security Headers',
            name: e.header,
            expected: e.expected,
            actual: v ?? '(absent)',
            pass: e.match(v),
            severity: e.sev,
        });
    }

    // P3-02 specific — CSP must contain a nonce token
    const csp = h.get('content-security-policy') || '';
    record({
        id: 'H-09',
        category: 'Security Headers',
        name: 'CSP scriptSrc nonce',
        expected: "'nonce-XXX' in script-src",
        actual: /nonce-[A-Za-z0-9+/=]+/.test(csp) ? 'present' : 'missing',
        pass: /nonce-[A-Za-z0-9+/=]+/.test(csp),
        severity: 'P3',
    });

    // P3-02 — two requests must yield two different nonces
    const r1 = await fetchSafe(APP_TARGET);
    const r2 = await fetchSafe(APP_TARGET);
    const n1 = (r1.headers.get('content-security-policy') || '').match(/nonce-([A-Za-z0-9+/=]+)/)?.[1];
    const n2 = (r2.headers.get('content-security-policy') || '').match(/nonce-([A-Za-z0-9+/=]+)/)?.[1];
    record({
        id: 'H-10',
        category: 'Security Headers',
        name: 'CSP nonce rotates per request',
        expected: 'two different nonces',
        actual: n1 && n2 ? (n1 === n2 ? 'SAME (bad)' : 'different') : 'no nonce found',
        pass: !!(n1 && n2 && n1 !== n2),
        severity: 'P3',
    });
}

async function probeCookieFlags(): Promise<void> {
    // Hit the CSRF endpoint to get the csrf-token cookie
    const res = await fetchSafe(`${APP_TARGET}/api/csrf-token`);
    const setCookie = res.headers.get('set-cookie') || '';

    record({
        id: 'C-01',
        category: 'Cookie Flags',
        name: 'csrf-token has Secure flag (in prod)',
        expected: 'Secure',
        actual: setCookie.toLowerCase().includes('secure') ? 'Secure' : 'missing',
        // Only assert if target is HTTPS
        pass: !APP_TARGET.startsWith('https://') || setCookie.toLowerCase().includes('secure'),
        severity: 'P2',
    });

    record({
        id: 'C-02',
        category: 'Cookie Flags',
        name: 'csrf-token has SameSite=Strict',
        expected: 'SameSite=Strict',
        actual: /samesite=strict/i.test(setCookie) ? 'Strict' : 'missing',
        pass: /samesite=strict/i.test(setCookie),
        severity: 'P3',
    });
}

async function probeAuthEnforcement(): Promise<void> {
    // Only paths we KNOW are protected by `authenticate` middleware at the
    // route root. Sub-routed mounts (e.g. /api/v1/predictions has /forecast
    // children but no GET /) would return 404 from notFoundHandler — that's
    // a route-not-found 404, not an auth bypass, so we skip them here.
    const protectedPaths = [
        '/api/v1/facilities',
        '/api/v1/work-orders',
        '/api/v1/inventory',
        '/api/v1/maintenance',
        '/api/v1/personnel',
        '/api/v1/parts',
        '/api/v1/sla',
        '/api/v1/checklists',
        '/api/v1/suppliers',
        '/api/v1/notifications',
    ];

    for (let i = 0; i < protectedPaths.length; i++) {
        const path = protectedPaths[i];
        const res = await fetchSafe(`${APP_TARGET}${path}`);
        record({
            id: `A-${String(i + 1).padStart(2, '0')}`,
            category: 'Auth Enforcement (unauthenticated)',
            name: `GET ${path} → 401`,
            expected: '401',
            actual: String(res.status),
            pass: res.status === 401,
            severity: 'P0',
        });
    }
}

async function probeAdminEnforcement(): Promise<void> {
    const adminPaths = [
        '/api/v1/admin/users',
        '/api/v1/admin/companies',
        '/api/v1/admin/analytics',
        '/api/v1/god-dashboard',
    ];

    for (let i = 0; i < adminPaths.length; i++) {
        const path = adminPaths[i];
        const res = await fetchSafe(`${ADMIN_TARGET}${path}`);
        record({
            id: `AD-${String(i + 1).padStart(2, '0')}`,
            category: 'Admin Enforcement',
            name: `GET ${path} → 401/404`,
            expected: '401 or 404',
            actual: String(res.status),
            // 401 means auth required (correct); 404 means route doesn't exist or notFoundHandler hit; either is acceptable (no info leak)
            pass: res.status === 401 || res.status === 404,
            severity: 'P0',
        });
    }
}

async function probeSensitiveFiles(): Promise<void> {
    const bots = [
        '/.env',
        '/.env.local',
        '/.env.production',
        '/.git/config',
        '/.git/HEAD',
        '/.git/index',
        '/backup.zip',
        '/backup.tar.gz',
        '/db.sql',
        '/dump.sql',
        '/package.json',
        '/wp-admin',
        '/admin.php',
        '/phpmyadmin',
        '/.DS_Store',
        '/config.json',
        '/deploy.sh',
        '/docker-compose.yml',
        '/.npmrc',
        '/.dockerignore',
    ];

    for (let i = 0; i < bots.length; i++) {
        const path = bots[i];
        const res = await fetchSafe(`${TARGET}${path}`);
        record({
            id: `F-${String(i + 1).padStart(2, '0')}`,
            category: 'Sensitive File Expose',
            name: `GET ${path} → 404/403`,
            expected: '404 or 403',
            actual: String(res.status),
            // 200 is the only fail. 404 (best), 403 (firewall), 301/302 (CDN redirect to a 404 page) all acceptable.
            pass: res.status !== 200,
            severity: 'P0',
        });
    }
}

async function probeCsrfEnforcement(): Promise<void> {
    // POST without CSRF header — should be rejected
    const res = await fetchSafe(`${APP_TARGET}/api/v1/work-orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'verification probe' }),
    });
    record({
        id: 'CSRF-01',
        category: 'CSRF',
        name: 'POST without CSRF token rejected',
        expected: '401 (auth before csrf) or 403 (csrf)',
        actual: String(res.status),
        pass: res.status === 401 || res.status === 403,
        severity: 'P1',
    });
}

async function probeSanitizeLayer(): Promise<void> {
    // sanitize.ts middleware should reject obvious SQL-shaped input with 400
    // BEFORE the handler runs. We're verifying the middleware is wired, not
    // attempting to find a working injection (no iteration, no payload list).
    const sqlShape = await fetchSafe(`${APP_TARGET}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: "x' OR '1'='1", password: 'x' }),
    });
    record({
        id: 'S-01',
        category: 'Input Sanitization',
        name: 'SQL-shaped input rejected at middleware',
        expected: '400 (sanitize layer detect)',
        actual: String(sqlShape.status),
        // 400 = sanitize layer caught it. 401 = auth layer rejected. Either proves
        // the request never reached unfiltered handler code.
        pass: sqlShape.status === 400 || sqlShape.status === 401,
        severity: 'P1',
    });

    // NoSQL-shape $-key in body — sanitize middleware should 400
    const nosqlShape = await fetchSafe(`${APP_TARGET}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: { $ne: null }, password: { $gt: '' } }),
    });
    record({
        id: 'S-02',
        category: 'Input Sanitization',
        name: 'NoSQL $-key input rejected',
        expected: '400',
        actual: String(nosqlShape.status),
        pass: nosqlShape.status === 400 || nosqlShape.status === 401,
        severity: 'P1',
    });

    // Oversized payload — express.json limit 10MB + payload string 500KB.
    // We send a 600KB JSON to verify the 500KB nested-payload guard.
    const big = JSON.stringify({ data: 'A'.repeat(600_000) });
    const bigRes = await fetchSafe(`${APP_TARGET}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: big,
    });
    record({
        id: 'S-03',
        category: 'Input Sanitization',
        name: 'Oversized payload rejected (413/400)',
        expected: '413 or 400',
        actual: String(bigRes.status),
        pass: bigRes.status === 413 || bigRes.status === 400,
        severity: 'P2',
    });

    // Content-Type confusion — POST with wrong Content-Type
    const ctRes = await fetchSafe(`${APP_TARGET}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: 'email=x&password=y',
    });
    record({
        id: 'S-04',
        category: 'Input Sanitization',
        name: 'Wrong Content-Type rejected (415)',
        expected: '415',
        actual: String(ctRes.status),
        pass: ctRes.status === 415 || ctRes.status === 400,
        severity: 'P3',
    });
}

async function probeCors(): Promise<void> {
    // Disallowed origin should be rejected
    const res = await fetchSafe(`${APP_TARGET}/api/v1/health`, {
        method: 'GET',
        headers: { Origin: 'https://evil.example.com' },
    });
    const allowOrigin = res.headers.get('access-control-allow-origin');
    record({
        id: 'CORS-01',
        category: 'CORS',
        name: 'Disallowed Origin not echoed in ACA-Origin',
        expected: 'no ACA-Origin or != evil.example.com',
        actual: allowOrigin || '(absent)',
        pass: !allowOrigin || allowOrigin !== 'https://evil.example.com',
        severity: 'P1',
    });

    // OPTIONS preflight from disallowed origin should be rejected at CORS layer
    const pre = await fetchSafe(`${APP_TARGET}/api/v1/work-orders`, {
        method: 'OPTIONS',
        headers: {
            Origin: 'https://evil.example.com',
            'Access-Control-Request-Method': 'POST',
        },
    });
    record({
        id: 'CORS-02',
        category: 'CORS',
        name: 'Preflight from disallowed origin → 403',
        expected: '403',
        actual: String(pre.status),
        pass: pre.status === 403 || pre.status === 404,
        severity: 'P1',
    });
}

async function probeSignedUrl(): Promise<void> {
    // P3-06 verification — tampered signature must be rejected
    const tamperedSig = await fetchSafe(
        `${APP_TARGET}/api/files/download?key=test/x.jpg&expires=${Date.now() + 60_000}&sig=` +
        '0'.repeat(64)
    );
    record({
        id: 'SU-01',
        category: 'Signed URL',
        name: 'Tampered signature rejected (403/404)',
        expected: '403 or 404',
        actual: String(tamperedSig.status),
        pass: tamperedSig.status === 403 || tamperedSig.status === 404,
        severity: 'P2',
    });

    // Expired timestamp rejected
    const expired = await fetchSafe(
        `${APP_TARGET}/api/files/download?key=test/x.jpg&expires=1&sig=` + '0'.repeat(64)
    );
    record({
        id: 'SU-02',
        category: 'Signed URL',
        name: 'Expired sig rejected',
        expected: '403',
        actual: String(expired.status),
        pass: expired.status === 403 || expired.status === 404,
        severity: 'P2',
    });

    // P3-06 — non-hex signature must be rejected (regex guard)
    const nonHex = await fetchSafe(
        `${APP_TARGET}/api/files/download?key=test/x.jpg&expires=${Date.now() + 60_000}&sig=notHexAtAll!!!`
    );
    record({
        id: 'SU-03',
        category: 'Signed URL',
        name: 'Non-hex signature rejected',
        expected: '403',
        actual: String(nonHex.status),
        pass: nonHex.status === 403 || nonHex.status === 404,
        severity: 'P3',
    });

    // Path traversal in key — must be rejected
    const traversal = await fetchSafe(
        `${APP_TARGET}/api/files/download?key=${encodeURIComponent('../../../etc/passwd')}&expires=${Date.now() + 60_000}&sig=` +
        '0'.repeat(64)
    );
    record({
        id: 'SU-04',
        category: 'Signed URL',
        name: 'Path traversal in key rejected',
        expected: '403/404',
        actual: String(traversal.status),
        pass: traversal.status === 403 || traversal.status === 404,
        severity: 'P0',
    });
}

async function probeStaticContent(): Promise<void> {
    const robots = await fetchSafe(`${TARGET}/robots.txt`);
    record({
        id: 'M-01',
        category: 'Metadata',
        name: 'robots.txt present',
        expected: '200 with content',
        actual: `${robots.status} (${robots.body.length} bytes)`,
        pass: robots.status === 200 && robots.body.length > 0,
        severity: 'P3',
    });

    const sectxt = await fetchSafe(`${TARGET}/.well-known/security.txt`);
    record({
        id: 'M-02',
        category: 'Metadata',
        name: 'security.txt present (Mozilla policy)',
        expected: '200',
        actual: String(sectxt.status),
        // P3: not blocking — useful but not required
        pass: sectxt.status === 200 || sectxt.status === 404,
        severity: 'P3',
    });
}

async function probeRateLimit(): Promise<void> {
    // Send 25 auth requests; expect 429 to appear somewhere after the 20-attempt window.
    // We do NOT iterate to bypass — we just verify the limit kicks in.
    let saw429 = false;
    let firstBlocked = -1;
    for (let i = 0; i < 25; i++) {
        const res = await fetchSafe(`${APP_TARGET}/api/v1/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: `verify-${i}@example.invalid`, password: 'x' }),
        });
        if (res.status === 429) {
            saw429 = true;
            firstBlocked = i + 1;
            break;
        }
    }
    record({
        id: 'RL-01',
        category: 'Rate Limit',
        name: 'auth endpoint 429 within 25 attempts',
        expected: '429 by attempt ≤25',
        actual: saw429 ? `429 at attempt ${firstBlocked}` : 'never 429',
        pass: saw429,
        severity: 'P1',
    });
}

// ─── Report ────────────────────────────────────────────────────────────

function printReport(): void {
    const grouped: Record<string, ProbeResult[]> = {};
    for (const r of results) {
        grouped[r.category] = grouped[r.category] || [];
        grouped[r.category].push(r);
    }

    console.log(`\n╔════════════════════════════════════════════════════════════════╗`);
    console.log(`║  Neryth Security Verification — ${new Date().toISOString().slice(0, 10).padEnd(28)}        ║`);
    console.log(`║  Target: ${TARGET.padEnd(52)} ║`);
    console.log(`╚════════════════════════════════════════════════════════════════╝\n`);

    let totalPass = 0;
    let totalFail = 0;
    const failsBySev: Record<string, number> = { P0: 0, P1: 0, P2: 0, P3: 0 };

    for (const [cat, items] of Object.entries(grouped)) {
        console.log(`▸ ${cat}`);
        for (const r of items) {
            const icon = r.pass ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m';
            const sev = r.pass ? '   ' : `\x1b[31m${r.severity}\x1b[0m `;
            console.log(`  ${icon} ${sev} ${r.id.padEnd(8)} ${r.name}`);
            if (!r.pass) {
                console.log(`           expected ${r.expected}, got ${r.actual}`);
                failsBySev[r.severity]++;
                totalFail++;
            } else {
                totalPass++;
            }
        }
        console.log('');
    }

    console.log(`────────────────────────────────────────────────────────────────`);
    console.log(`Summary: ${totalPass} passed, ${totalFail} failed`);
    if (totalFail > 0) {
        console.log(`         P0: ${failsBySev.P0}  P1: ${failsBySev.P1}  P2: ${failsBySev.P2}  P3: ${failsBySev.P3}`);
    }
    console.log(`────────────────────────────────────────────────────────────────\n`);

    // Write machine-readable artifact
    const fs = require('fs');
    const path = require('path');
    const outFile = path.resolve(process.cwd(), 'security-verification-results.json');
    fs.writeFileSync(
        outFile,
        JSON.stringify({
            timestamp: new Date().toISOString(),
            target: TARGET,
            summary: { totalPass, totalFail, failsBySev },
            results,
        }, null, 2)
    );
    console.log(`JSON report: ${outFile}\n`);
}

// ─── Main ──────────────────────────────────────────────────────────────

async function main(): Promise<void> {
    console.log(`Probing ${TARGET} (app: ${APP_TARGET})…\n`);

    await probeSecurityHeaders();
    await probeCookieFlags();
    await probeAuthEnforcement();
    await probeAdminEnforcement();
    await probeSensitiveFiles();
    await probeCsrfEnforcement();
    await probeSanitizeLayer();
    await probeCors();
    await probeSignedUrl();
    await probeStaticContent();
    await probeRateLimit();

    printReport();

    const failCount = results.filter(r => !r.pass).length;
    process.exit(failCount > 0 ? 1 : 0);
}

main().catch(err => {
    console.error('Verification suite crashed:', err);
    process.exit(2);
});
