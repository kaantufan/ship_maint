#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const failures = [];
const requireMatch = (condition, message) => {
  if (!condition) failures.push(message);
};

const dockerignore = read('.dockerignore');
for (const entry of [
  'backups',
  'backend/coverage',
  'frontend/coverage',
  'backend/prisma/seed.ts',
  'backend/prisma/data-migration.ts',
  'test-results',
]) {
  requireMatch(dockerignore.split(/\r?\n/).includes(entry), `.dockerignore must exclude ${entry}`);
}

const deploy = read('scripts/deploy.sh');
requireMatch(!/--fresh|dist\/prisma\/seed/.test(deploy), 'Production deploy must never expose or execute the development seed');
requireMatch(/flock is required for concurrency-safe production deployments/.test(deploy), 'Production deploy must fail closed without flock');
requireMatch(/DIRECT_URL="\$MIGRATION_DATABASE_URL"[\s\S]{0,160}?-e DIRECT_URL/.test(deploy), 'Migration owner URL must be passed through environment, not argv');
requireMatch(!/-e\s+["']DIRECT_URL=/.test(deploy), 'Migration database credentials must not appear in process argv');
requireMatch(deploy.indexOf('if [ -f "$DEPLOYED_SHA_FILE" ]') < deploy.indexOf('elif [ -n "${PREVIOUS_RELEASE_SHA:-}" ]'), 'Durable deployed marker must take precedence over bootstrap environment state');
requireMatch(deploy.includes('purge_cloudflare_service_worker_cache'), 'Deploy must purge fixed service-worker URLs from Cloudflare');
requireMatch(deploy.includes('--header "@${CLOUDFLARE_AUTH_FILE}"'), 'Cloudflare bearer credentials must be passed from an owner-only file, not process argv');
requireMatch(!/--header\s+["']Authorization: Bearer/.test(deploy), 'Cloudflare bearer credentials must not appear in process argv');
const purgeFunction = deploy.slice(deploy.indexOf('purge_cloudflare_service_worker_cache()'), deploy.indexOf('\nreconcile_cron()'));
requireMatch(purgeFunction.includes('jq -r') && !purgeFunction.includes('node -e'), 'Cloudflare purge must use host-available jq rather than Node.js');
requireMatch(purgeFunction.includes('($base + "/sw.js")'), 'Cloudflare purge must evict the unversioned legacy service worker');

const backup = read('scripts/backup.sh');
const lockIndex = backup.indexOf('flock -n 8');
const trapIndex = backup.indexOf('trap cleanup_partial_backups EXIT');
requireMatch(lockIndex >= 0 && trapIndex > lockIndex, 'Backup cleanup trap must be installed only after acquiring the lock');
requireMatch(backup.includes('chmod 700 "${BACKUP_DIR}"'), 'Backup directory must be owner-only even when it already exists');
requireMatch(backup.includes('find "${BACKUP_DIR}" -maxdepth 1 -type f -exec chmod 600 {} +'), 'Historical backup files must be repaired to owner-only permissions');
requireMatch(/_\$\$\.(?:dump|tar\.gz)/.test(backup), 'Backup temporary names must be process-unique');
requireMatch(!/rclone delete "b2-backup:\$\{B2_BUCKET\}\/"/.test(backup), 'Remote retention must never delete from the bucket root');
requireMatch(/B2_BUCKET\}\/db\//.test(backup) && /B2_BUCKET\}\/uploads\//.test(backup), 'Remote retention must be scoped to DB and upload prefixes');

const compose = read('docker-compose.prod.yml');
const directUrls = [...compose.matchAll(/^\s+DIRECT_URL:\s*(.+)$/gm)].map((match) => match[1]);
requireMatch(directUrls.length === 2, 'Backend and worker must each declare a runtime DIRECT_URL');
requireMatch(directUrls.every((line) => line.includes('APP_DB_USER') && !line.includes('POSTGRES_USER')), 'Long-running services must not receive the PostgreSQL owner credential');

const seed = read('backend/prisma/seed.ts');
const ownerSeed = seed.slice(seed.indexOf('// GOD USER'), seed.indexOf('Demo Users:'));
requireMatch(ownerSeed.includes('SEED_PLATFORM_OWNER_PASSWORD'), 'Platform-owner seed password must come from an explicit environment variable');
requireMatch(!/bcrypt\.hash\(\s*['"]/.test(ownerSeed), 'Platform-owner seed must not contain a hardcoded password');

const monitor = read('scripts/monitor.sh');
requireMatch(/"status".*"ok"/.test(monitor), 'Health monitor must validate the API JSON body, not only HTTP 200');
requireMatch(monitor.includes('SERVICE_WORKER_PATH="${SERVICE_WORKER_PATH:-/sw-network-only-v3.js}"'), 'Health monitor must probe the configured current service worker');
requireMatch(monitor.includes('check_service_worker || errors='), 'Service-worker cache policy must be a health gate');
requireMatch(monitor.includes('HIT|STALE|UPDATING'), 'Health monitor must reject Cloudflare states that prove a service worker was served from cache');
requireMatch(deploy.includes('wait_for_health "Rollback" 12 false'), 'Rollback health must not require an artifact that the previous release does not contain');

const caddy = read('Caddyfile');
const workerMatchers = caddy.match(/@sw path \/sw\.js \/sw-network-only-v\*\.js \/workbox-\*\.js \/registerSW\.js/g) || [];
const workerNoStoreHeaders = caddy.match(/header Cache-Control "no-store, no-cache, must-revalidate, max-age=0"/g) || [];
const workerCdnNoStoreHeaders = caddy.match(/header CDN-Cache-Control "no-store"/g) || [];
requireMatch(workerMatchers.length === 3, 'Every app, wildcard, and custom-domain block must match versioned service workers');
requireMatch(workerNoStoreHeaders.length === 3 && workerCdnNoStoreHeaders.length === 3, 'Every service-worker handler must disable browser and CDN storage');

if (failures.length) {
  console.error('Operational security contract failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log('Operational security contract passed.');
