#!/usr/bin/env bash

write_pitr_app_env() {
    local output_file="$1"
    local postgres_user="$2"
    local postgres_db="$3"

    [ -n "$output_file" ] && [ -n "$postgres_user" ] && [ -n "$postgres_db" ] || return 2
    umask 077
    printf '%s\n' \
        'NODE_ENV=production' \
        'PORT=3001' \
        "DATABASE_URL=postgresql://${postgres_user}@db:5432/${postgres_db}?schema=public" \
        "DIRECT_URL=postgresql://${postgres_user}@db:5432/${postgres_db}?schema=public" \
        'JWT_SECRET=pitr-drill-only-jwt-secret-000000000000000000000000' \
        'ADMIN_JWT_SECRET=pitr-drill-only-admin-jwt-secret-000000000000000000' \
        'ADMIN_SESSION_HMAC_SECRET=pitr-drill-only-admin-hmac-0000000000000000000' \
        'SECRET_ENCRYPTION_KEY=pitr-drill-only-encryption-key-0000000000000000000' \
        'SIGNED_URL_SECRET=pitr-drill-only-signed-url-secret-00000000000000000' \
        'CUTOVER_WRITE_MODE=blocked' \
        'APP_DOMAIN=pitr.invalid' \
        'APP_URL=http://pitr-app:3001' \
        'ALLOWED_ORIGINS=http://pitr.invalid' \
        'SMTP_HOST=127.0.0.1' \
        'SMTP_PORT=587' \
        'SMTP_USER=pitr-drill' \
        'SMTP_PASS=pitr-drill-only-smtp-secret-0000000000000000000000' \
        'EMAIL_FROM=pitr@example.invalid' \
        'TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE=default' \
        'TURNSTILE_SECRET_KEY=pitr-drill-only-turnstile-secret' \
        'TURNSTILE_EXPECTED_HOSTNAME=pitr.invalid' \
        'TURNSTILE_EXPECTED_ACTION=admin-login' \
        'STORAGE_PROVIDER=s3' \
        'S3_BUCKET=pitr-app-private' \
        'S3_REGION=pitr-drill-1' \
        'S3_ENDPOINT=https://pitr-storage.invalid' \
        'S3_ACCESS_KEY_ID=pitr-app-key-id' \
        'S3_SECRET_ACCESS_KEY=pitr-drill-only-storage-secret' \
        'B2_BUCKET=pitr-backup-private' \
        'OPENAI_API_KEY=pitr-drill-disabled' \
        'RUN_BULLMQ_WORKERS=false' > "$output_file"
    chmod 600 "$output_file"
}
