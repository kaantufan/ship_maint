import { expect, type Page } from '@playwright/test';

export type AuthenticatedPrincipal = {
    id: string;
    email: string;
    companyId: string;
    role: string;
    companyName: string;
};

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

export interface GuardedAuditEnvironment {
    runNonce: string;
    databaseFingerprint: string;
    companyId: string;
    expectedAdminEmail: string;
    attestationUrl: string;
    backendApiUrl: string;
}

export function requireGuardedAuditEnvironment(): GuardedAuditEnvironment {
    const rawBaseUrl = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
    let baseUrl: URL;
    try {
        baseUrl = new URL(rawBaseUrl);
    } catch {
        throw new Error('Guarded audit acceptance requires a valid disposable loopback E2E_BASE_URL.');
    }

    const companyId = process.env.AUDIT_COMPANY_ID ?? '';
    const emailSuffix = process.env.AUDIT_EMAIL_SUFFIX ?? '';
    const runNonce = process.env.AUDIT_RUN_NONCE ?? '';
    const databaseFingerprint = process.env.AUDIT_DB_FINGERPRINT ?? '';
    const rawAttestationUrl = process.env.AUDIT_ATTESTATION_URL ?? '';
    const rawBackendApiUrl = process.env.AUDIT_BACKEND_API_URL ?? '';
    const expectedAdminEmail = `audit.admin.${emailSuffix}@neryth.test`;
    let attestationUrl: URL;
    let backendApiUrl: URL;
    try {
        attestationUrl = new URL(rawAttestationUrl);
        backendApiUrl = new URL(rawBackendApiUrl);
    } catch {
        throw new Error('Guarded audit acceptance requires a valid loopback sidecar URL.');
    }
    if (
        !LOOPBACK_HOSTS.has(baseUrl.hostname.toLowerCase())
        || Boolean(baseUrl.username || baseUrl.password)
        || !['http:', 'https:'].includes(baseUrl.protocol)
        || process.env.NODE_ENV !== 'development'
        || process.env.ALLOW_AUDIT_FIXTURE !== 'NERYTH_DISPOSABLE_AUDIT'
        || !/^codex-audit-[a-z0-9-]{8,}$/.test(companyId)
        || !/^[a-z0-9-]+$/.test(emailSuffix)
        || !/^[a-f0-9]{48,128}$/.test(runNonce)
        || !/^[a-f0-9]{64}$/.test(databaseFingerprint)
        || process.env.E2E_ADMIN_EMAIL !== expectedAdminEmail
        || process.env.E2E_ORGANIZATION !== companyId
        || process.env.SENDGRID_INVITATION_SMTP_ENABLED !== 'false'
        || process.env.SENDGRID_EVENT_WEBHOOK_ENABLED !== 'false'
        || process.env.EMAIL_DELIVERY_WEBHOOK_ENABLED !== 'false'
        || attestationUrl.protocol !== 'http:'
        || !LOOPBACK_HOSTS.has(attestationUrl.hostname.toLowerCase())
        || Boolean(attestationUrl.username || attestationUrl.password)
        || attestationUrl.pathname !== '/attest'
        || Boolean(attestationUrl.search || attestationUrl.hash)
        || backendApiUrl.protocol !== 'http:'
        || !LOOPBACK_HOSTS.has(backendApiUrl.hostname.toLowerCase())
        || Boolean(backendApiUrl.username || backendApiUrl.password)
        || backendApiUrl.pathname !== '/api'
        || Boolean(backendApiUrl.search || backendApiUrl.hash)
    ) {
        throw new Error('Guarded audit acceptance refused an unowned or provider-enabled runtime.');
    }

    return {
        runNonce,
        databaseFingerprint,
        companyId,
        expectedAdminEmail,
        attestationUrl: attestationUrl.href,
        backendApiUrl: backendApiUrl.href.replace(/\/$/, ''),
    };
}

export async function attestGuardedAuditRuntime(page: Page): Promise<void> {
    const environment = requireGuardedAuditEnvironment();
    const response = await page.request.get(environment.attestationUrl, {
        headers: {
            'x-neryth-audit-run-nonce': environment.runNonce,
            'x-neryth-audit-db-fingerprint': environment.databaseFingerprint,
        },
    });

    expect(response.status(), 'Guarded runtime attestation was not accepted by the owned sidecar.').toBe(200);
    expect(await response.json()).toEqual({
        success: true,
        data: {
            kind: 'guarded-audit-runtime',
            databaseFingerprintVerified: true,
            tenantOwnershipVerified: true,
            providerDeliveryDisabled: true,
            backendListenerLineageVerified: true,
        },
    });
}

export async function attestAuthenticatedAuditSession(
    page: Page,
    principal: AuthenticatedPrincipal,
    accessToken: string,
): Promise<void> {
    const environment = requireGuardedAuditEnvironment();
    if (
        accessToken.length < 32
        || accessToken.length > 4096
        || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(accessToken)
    ) {
        throw new Error('Guarded audit acceptance requires a bounded login-response access token.');
    }
    expect(principal).toEqual(expect.objectContaining({
        companyId: environment.companyId,
        email: environment.expectedAdminEmail,
        role: 'ADMIN',
        companyName: 'Codex User Testing',
    }));

    // The principal above came from the real login response. This additional
    // authenticated read proves the same session remains accepted and is
    // scoped to the nonce-owned fixture data before any test mutation.
    const response = await page.request.get(`${environment.backendApiUrl}/facilities`, {
        headers: {
            Authorization: `Bearer ${accessToken}`,
            'cache-control': 'no-cache',
        },
    });
    expect(response.status(), 'The contacted backend did not accept the guarded audit session.').toBe(200);
    const body = await response.json() as { data?: Array<{ name?: string }> };
    const facilityNames = (body.data ?? []).map((facility) => facility.name);
    expect(facilityNames).toContain('Audit DEFAULT');
    expect(facilityNames).toContain('Audit MARITIME');
    expect(facilityNames).toContain('Audit MANUFACTURING');
}
