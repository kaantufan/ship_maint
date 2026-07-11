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

if (failures.length) {
  console.error('Operational security contract failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log('Operational security contract passed.');
