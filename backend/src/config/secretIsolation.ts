const productionSecretRoles = [
    'JWT_SECRET',
    'ADMIN_JWT_SECRET',
    'ADMIN_SESSION_HMAC_SECRET',
    'SECRET_ENCRYPTION_KEY',
    'SIGNED_URL_SECRET',
    'EMAIL_DELIVERY_WEBHOOK_SECRET',
    'EMAIL_DELIVERY_CORRELATION_SECRET',
    'EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS',
    'SMTP_PASS',
    'SENDGRID_INVITATION_SMTP_API_KEY',
    'SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT',
    'SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_PREVIOUS',
    'SELF_REGISTRATION_HMAC_SECRET',
] as const;

export function validateProductionSecretIsolation(env: NodeJS.ProcessEnv = process.env): void {
    if (env.NODE_ENV !== 'production') return;

    const requiredSecrets = [
        'JWT_SECRET',
        'ADMIN_JWT_SECRET',
        'ADMIN_SESSION_HMAC_SECRET',
        'SECRET_ENCRYPTION_KEY',
        'SIGNED_URL_SECRET',
        'SMTP_PASS',
    ] as const;
    for (const role of requiredSecrets) {
        if (!env[role]) throw new Error(`${role} is required in production.`);
    }
    if (Buffer.byteLength(env.SIGNED_URL_SECRET || '', 'utf8') < 32) {
        throw new Error('SIGNED_URL_SECRET must be a dedicated 32+ byte secret in production.');
    }
    if (Buffer.byteLength(env.SECRET_ENCRYPTION_KEY || '', 'utf8') < 32) {
        throw new Error('SECRET_ENCRYPTION_KEY must be a dedicated 32+ byte secret in production.');
    }

    const configured = productionSecretRoles
        .map((role) => [role, env[role] || ''] as const)
        .filter(([, value]) => value.length > 0);
    const firstRoleByValue = new Map<string, string>();
    for (const [role, value] of configured) {
        const firstRole = firstRoleByValue.get(value);
        if (firstRole) {
            throw new Error(`Production credential roles must be distinct: ${firstRole} and ${role}.`);
        }
        firstRoleByValue.set(value, role);
    }
}
