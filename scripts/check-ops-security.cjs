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
const localPitrRotate = read('scripts/pitr-local-rotate.sh');
const landingCaddy = read('Caddyfile');
const landingMonitor = read('scripts/monitor.sh');
const productionCompose = read('docker-compose.prod.yml');
const hostBootstrap = read('scripts/bootstrap-host.sh');
const sshBootstrapConfirmation = read('scripts/lib/bootstrap-ssh-confirmation.sh');
const cutoverSwitch = read('scripts/set-cutover-write-mode.sh');
requireMatch(
  productionCompose.includes('--maxmemory-policy noeviction') &&
    !productionCompose.includes('--maxmemory-policy allkeys-lru'),
  'Production Redis must use noeviction so BullMQ job keys cannot be silently evicted',
);
for (const service of ['backend', 'worker']) {
  const block = productionCompose.slice(productionCompose.indexOf(`  ${service}:`)).split(/\n  \S/)[0];
  requireMatch(
    /deploy:\n\s+resources:\n\s+limits:\n\s+memory: 2G\b/.test(block),
    `Production ${service} must keep an explicit 2G memory limit so a leak cannot starve ClamAV, Postgres or the host`,
  );
}
requireMatch(
  (productionCompose.match(/CUTOVER_WRITE_MODE: \$\{CUTOVER_WRITE_MODE:-blocked\}/g) || []).length === 2,
  'Backend and worker must both receive the fail-closed cutover write mode',
);
requireMatch(
  deploy.includes('--bootstrap-empty-host') &&
    deploy.includes('require_empty_host_state') &&
    deploy.includes('provision_app_database_roles') &&
    deploy.includes('verify_new_runtime_images'),
  'Deploy must expose only the guarded fresh-host bootstrap path',
);
requireMatch(
  deploy.includes('docker compose -f "$COMPOSE_FILE" ps -aq "$service"'),
  'Fail-forward image attestation must include exact created/stopped Compose replacements',
);
const releaseManifestCommit = deploy.lastIndexOf('write_release_image_manifest \\\n    "$NEW_SHA"');
const releaseShaCommit = deploy.lastIndexOf('write_deployed_marker "$NEW_SHA"');
requireMatch(
  deploy.includes('RELEASE_IMAGE_DIGESTS_FILE="${STATE_DIR}/release-image-digests.json"') &&
    deploy.includes("'{version: 1, sha: $sha, images: {backend: $backend, worker: $worker, frontend: $frontend}}'") &&
    deploy.includes('restore_release_image_manifest') &&
    releaseManifestCommit >= 0 && releaseManifestCommit < releaseShaCommit,
  'Deploy must atomically commit and rollback the exact release SHA plus runtime image-digest manifest',
);
requireMatch(
  !deploy.includes('source .env') && deploy.includes('load_env_file_safely .env'),
  'Deploy must parse the owner-only environment without shell evaluation',
);
requireMatch(
  deploy.includes('NERYTH_SCHEDULE_OWNER') &&
    deploy.includes('systemd_timers') &&
    deploy.includes('Retired legacy Neryth cron entries') &&
    deploy.includes('Refusing mixed schedule ownership') &&
    deploy.includes('schedule ownership is unknown') &&
    deploy.includes('systemctl is-enabled --quiet') &&
    deploy.includes('systemctl is-active --quiet'),
  'Deploy must enforce one recurring schedule owner and retire conflicting legacy cron entries',
);
requireMatch(
  hostBootstrap.includes('--dry-run') && hostBootstrap.includes('--apply') &&
    hostBootstrap.includes('DOCKER-USER') && hostBootstrap.includes('neryth-host-baseline.timer'),
  'Host bootstrap must retain explicit modes, Docker ingress policy, and baseline timer',
);
const sshConfirmationGate = hostBootstrap.indexOf('if [ "$BOOTSTRAP_FINALIZED" = false ]');
const sshHardeningMutation = hostBootstrap.indexOf('cat > "$TEMP_DIR/00-neryth-hardening.conf"');
requireMatch(
  hostBootstrap.includes('trap cleanup EXIT') &&
    !hostBootstrap.includes('trap cleanup EXIT INT TERM HUP') &&
    hostBootstrap.includes("trap 'handle_signal 129' HUP") &&
    hostBootstrap.includes("trap 'handle_signal 130' INT") &&
    hostBootstrap.includes("trap 'handle_signal 143' TERM"),
  'Host bootstrap signals must terminate non-zero and run cleanup only through EXIT',
);
requireMatch(
  hostBootstrap.includes('--confirm-ssh-access') &&
    sshConfirmationGate >= 0 && sshConfirmationGate < sshHardeningMutation &&
    hostBootstrap.slice(sshConfirmationGate, sshHardeningMutation).includes('exit 10') &&
    hostBootstrap.includes('SSH_CONNECTION') && hostBootstrap.includes('SSH_TTY') &&
    hostBootstrap.includes('_COMM=sshd') && hostBootstrap.includes('Accepted publickey for') &&
    sshBootstrapConfirmation.includes('bootstrap_validate_ssh_confirmation') &&
    sshBootstrapConfirmation.includes('BOOTSTRAP_CONFIRM_REMOTE_IP') &&
    sshBootstrapConfirmation.includes('BOOTSTRAP_CONFIRM_REMOTE_PORT'),
  'SSH hardening must require a fresh exact-inventory confirmation plus independent successful public-key sshd evidence',
);
requireMatch(
  cutoverSwitch.includes('flock -n') && cutoverSwitch.includes('rollback_env') &&
    cutoverSwitch.includes('DEPLOYED_SHA_FILE') && !cutoverSwitch.includes('source .env') &&
    cutoverSwitch.includes('--dry-run') && cutoverSwitch.includes('--apply') &&
    cutoverSwitch.includes('APPROVAL_TTL_SECONDS=900') &&
    cutoverSwitch.includes('approval request does not match the exact dry-run state') &&
    cutoverSwitch.indexOf("rm -f -- \"$APPROVAL_REQUEST_FILE\"") < cutoverSwitch.indexOf('install -m 600 "$ENV_FILE"'),
  'Cutover write-mode switch must be dry-run approved, single-use, exact-release-bound, rollback-safe, and non-evaluating',
);
for (const range of [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22',
  '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
  '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
  '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22', '2400:cb00::/32',
  '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
  '2a06:98c0::/29', '2c0f:f248::/32',
]) {
  requireMatch(
    (landingCaddy.match(new RegExp(range.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length === 2,
    `Caddy trusted-proxy and origin-gate sources must both include Cloudflare range ${range}`,
  );
}
requireMatch(
  /servers\s*\{[\s\S]*?trusted_proxies static[\s\S]*?trusted_proxies_strict[\s\S]*?client_ip_headers CF-Connecting-IP X-Forwarded-For[\s\S]*?\}/.test(landingCaddy),
  'Caddy must derive client IPs only through strict trusted-proxy parsing',
);
requireMatch(
  /\border route first\b/.test(landingCaddy) &&
    (landingCaddy.match(/^\s*route\s*\{/gm) || []).length === 1,
  'The fixed-host origin-gate route must be the only authored route and execute before content handlers',
);
const backendProxyBlocks = [...landingCaddy.matchAll(/^[ \t]*reverse_proxy[ \t]+backend:3001[ \t]*\{([\s\S]*?)^[ \t]*\}/gm)];
const normalizedProxyImports = (source) => (source.match(/^[ \t]*import backend_proxy_headers[ \t]*$/gm) || []).length;
requireMatch(
  landingCaddy.includes('(backend_proxy_headers)') &&
    backendProxyBlocks.length === 12 &&
    normalizedProxyImports(landingCaddy) === 12 &&
    backendProxyBlocks.every((block) => normalizedProxyImports(block[1]) === 1),
  'Every API, upload, and socket proxy must import the normalized client-IP contract',
);
for (const [scope, startMarker, endMarker] of [
  ['app', 'app.{$APP_DOMAIN:localhost} {', '*.{$APP_DOMAIN:localhost} {'],
  ['wildcard', '*.{$APP_DOMAIN:localhost} {', ':443 {'],
  ['custom-domain', ':443 {', null],
]) {
  const start = landingCaddy.indexOf(startMarker);
  const end = endMarker === null ? landingCaddy.length : landingCaddy.indexOf(endMarker, start + startMarker.length);
  const handlers = start >= 0 && end > start
    ? [...landingCaddy.slice(start, end).matchAll(/^([ \t]*)handle[ \t]+(\/(?:api|mobile-private|uploads|ws)\/\*)[ \t]*\{([\s\S]*?)^\1\}/gm)]
    : [];
  const scopeSource = start >= 0 && end > start ? landingCaddy.slice(start, end) : '';
  const internalDenyImports = [...scopeSource.matchAll(/^[ \t]*import block_internal_api[ \t]*$/gm)];
  const apiHandlerIndex = scopeSource.search(/^[ \t]*handle[ \t]+\/api\/\*[ \t]*\{/m);
  requireMatch(
    internalDenyImports.length === 1 && apiHandlerIndex > internalDenyImports[0].index,
    `The ${scope} scope must import the /api/internal 404 block before its /api/* backend proxy`,
  );
  for (const route of ['/api/*', '/mobile-private/*', '/uploads/*', '/ws/*']) {
    const matches = handlers.filter((handler) => handler[2] === route);
    requireMatch(
      matches.length === 1 &&
        (matches[0][3].match(/^[ \t]*reverse_proxy[ \t]+backend:3001[ \t]*\{/gm) || []).length === 1,
      `The ${scope} scope must retain exactly one ${route} backend proxy`,
    );
  }
}
const internalDenySnippet = landingCaddy.match(/^\(block_internal_api\) \{([\s\S]*?)^\}/m)?.[1] || '';
requireMatch(
  /^[ \t]*@internal_api path \/api\/internal \/api\/internal\/\*[ \t]*$/m.test(internalDenySnippet) &&
    /^[ \t]*handle @internal_api \{\s*respond 404\s*\}/m.test(internalDenySnippet),
  'Public Caddy sites must answer /api/internal and /api/internal/* with 404 (on-demand TLS ask reaches the backend directly)',
);
// Socket.IO only answers on its configured engine path. The proxy above, the
// server and both clients must agree on /ws or real-time silently degrades.
requireMatch(
  /path:\s*'\/ws',/.test(read('backend/src/socket/socketServer.ts')) &&
    /const SOCKET_PATH = '\/ws';/.test(read('frontend/src/hooks/useSocket.ts')) &&
    /path:\s*'\/ws',/.test(read('mobile/src/delivery/realtime.ts')) &&
    !/handle[ \t]+\/socket\.io\//.test(landingCaddy),
  'Socket.IO server, web client, mobile client and Caddy proxy must share the /ws engine path',
);
const spaAssetSnippetStart = landingCaddy.indexOf('(spa_static_assets) {');
const spaAssetSnippetEnd = spaAssetSnippetStart >= 0 ? landingCaddy.indexOf('\n}\n', spaAssetSnippetStart) : -1;
const spaAssetSnippet = spaAssetSnippetStart >= 0 && spaAssetSnippetEnd > spaAssetSnippetStart
  ? landingCaddy.slice(spaAssetSnippetStart, spaAssetSnippetEnd)
  : '';
const spaHandleBody = (matcher) => {
  const match = spaAssetSnippet.match(new RegExp(`^([ \\t]*)handle @${matcher} \\{([\\s\\S]*?)^\\1\\}`, 'm'));
  return match ? match[2] : null;
};
const spaMatcherLines = (matcher) => {
  const match = spaAssetSnippet.match(new RegExp(`^[ \\t]*@${matcher} \\{([^}]*)\\}`, 'm'));
  return match ? match[1].split('\n').map((line) => line.trim()).filter(Boolean).sort() : [];
};
const sameLines = (actual, expected) => JSON.stringify(actual) === JSON.stringify([...expected].sort());
const spaAssetFile = spaHandleBody('spa_asset_file');
const spaAssetMissing = spaHandleBody('spa_asset_missing');
const spaSourceMaps = spaHandleBody('source_maps');
const uncacheable404 = (body) => body !== null &&
  body.includes('header Cache-Control "no-store"') &&
  body.includes('header CDN-Cache-Control "no-store"') &&
  /^[ \t]*respond 404[ \t]*$/m.test(body) &&
  !/file_server|try_files|index\.html/.test(body);
requireMatch(
  /@source_maps path \*\.map\b/.test(spaAssetSnippet) && uncacheable404(spaSourceMaps),
  'SPA source maps must always return an uncacheable 404, never the index.html fallback',
);
requireMatch(
  sameLines(spaMatcherLines('spa_asset_file'), ['path /assets/*', 'not path *.map', 'file']) &&
    spaAssetFile !== null &&
    spaAssetFile.includes('header Cache-Control "public, max-age=31536000, immutable"') &&
    spaAssetFile.includes('header CDN-Cache-Control "public, max-age=31536000, immutable"') &&
    /^[ \t]*file_server[ \t]*$/m.test(spaAssetFile) &&
    !/try_files|index\.html/.test(spaAssetFile),
  'Existing SPA /assets/* files must be served directly with a one-year immutable cache',
);
requireMatch(
  sameLines(spaMatcherLines('spa_asset_missing'), ['path /assets/*', 'not path *.map', 'not file']) &&
    uncacheable404(spaAssetMissing),
  'Missing SPA /assets/* files must return an uncacheable 404 instead of the SPA fallback',
);
const spaAssetImports = (source) => (source.match(/^[ \t]*import spa_static_assets[ \t]*$/gm) || []).length;
requireMatch(
  spaAssetImports(landingCaddy) === 3 && spaAssetImports(landingBlockForAssets()) === 0,
  'Only the app, wildcard, and custom-domain SPA blocks may import the SPA static-asset contract',
);
for (const [scope, startMarker, endMarker] of [
  ['app', 'app.{$APP_DOMAIN:localhost} {', '*.{$APP_DOMAIN:localhost} {'],
  ['wildcard', '*.{$APP_DOMAIN:localhost} {', ':443 {'],
  ['custom-domain', ':443 {', null],
]) {
  const start = landingCaddy.indexOf(startMarker);
  const end = endMarker === null ? landingCaddy.length : landingCaddy.indexOf(endMarker, start + startMarker.length);
  const block = start >= 0 && end > start ? landingCaddy.slice(start, end) : '';
  const imports = block.match(/^[ \t]*import spa_static_assets[ \t]*$/gm) || [];
  const importIndex = block.search(/^[ \t]*import spa_static_assets[ \t]*$/m);
  const fallbackIndex = block.indexOf('try_files {path} /index.html');
  requireMatch(
    imports.length === 1 && importIndex >= 0 && fallbackIndex > importIndex,
    `The ${scope} scope must import the SPA static-asset contract once, ahead of its index.html fallback`,
  );
}
{
  const landing = landingBlockForAssets();
  const landingMatcher = (name) => {
    const match = landing.match(new RegExp(`@${name} \\{([^}]*)\\}`));
    return match ? match[1].split('\n').map((line) => line.trim()).filter(Boolean).sort() : [];
  };
  const landingMissing = landing.match(/handle @landing_assets_missing \{([^}]*)\}/)?.[1] || '';
  requireMatch(
    sameLines(landingMatcher('landing_assets'), ['path /assets/*', 'file']) &&
      sameLines(landingMatcher('landing_assets_missing'), ['path /assets/*', 'not file']) &&
      uncacheable404(landingMissing),
    'Missing landing /assets/* files must return an uncacheable 404, never the immutable asset header',
  );
}
function landingBlockForAssets() {
  const start = landingCaddy.indexOf('{$APP_DOMAIN:localhost} {');
  const end = landingCaddy.indexOf('\n# ═══════════════════════════════════════════════════════════════════\n# 1b)', start);
  return start >= 0 && end > start ? landingCaddy.slice(start, end) : '';
}
for (const header of ['CF-Connecting-IP', 'X-Real-IP', 'X-Forwarded-For']) {
  requireMatch(
    landingCaddy.includes(`header_up ${header} {client_ip}`),
    `Backend proxy contract must overwrite ${header} with the trusted client IP`,
  );
}
requireMatch(
  landingCaddy.includes('header_up X-Forwarded-Host {host}'),
  'Backend proxy contract must overwrite X-Forwarded-Host with the routed Host',
);
requireMatch(
  !landingCaddy.includes('{http.request.header.CF-Connecting-IP}'),
  'Raw client-supplied CF-Connecting-IP must never reach a backend proxy',
);
const originGateStart = landingCaddy.indexOf('(cloudflare_origin_only)');
const originGateEnd = landingCaddy.indexOf('\n# ═══════════════════════════════════════════════════════════════════\n# 1)', originGateStart);
const originGate = landingCaddy.slice(originGateStart, originGateEnd);
const customDomainStart = landingCaddy.indexOf('# 4) ON-DEMAND TLS');
const customDomainBlock = landingCaddy.slice(customDomainStart);
requireMatch(
  originGateStart >= 0 &&
    /route\s*\{[\s\S]*?@direct_origin not remote_ip[\s\S]*?abort @direct_origin[\s\S]*?\}/.test(originGate) &&
    (landingCaddy.match(/import cloudflare_origin_only/g) || []).length === 5,
  'Apex, www, app, wildcard, and on-demand catch-all hosts must route direct-origin aborts before content handlers',
);
requireMatch(
  /^:443 \{\s*(?:#[^\n]*\n\s*)*import cloudflare_origin_only\b/m.test(customDomainBlock) &&
    /# shortcut: custom domains are off[^\n]*must be replaced by/.test(customDomainBlock),
  'The on-demand catch-all must refuse non-Cloudflare peers while custom domains are off, and say what replaces the gate when they are enabled',
);
requireMatch(
  /servers\s*\{[\s\S]*?timeouts\s*\{\s*read_header 10s\s*\}[\s\S]*?\}/.test(landingCaddy) &&
    !/\b(?:read_body|write|idle)\s+\d/.test(landingCaddy.slice(0, landingCaddy.indexOf('(bot_scan_deny)'))),
  'Caddy must bound only the header read (10s); read_body, write and idle timeouts would cut uploads, sockets, SSE and the APK download',
);
requireMatch(
  [...landingCaddy.matchAll(/^[ \t]*handle[ \t]+\/api\/\*[ \t]*\{[^{}]*?request_body \{\s*max_size 64MB\s*\}\s*reverse_proxy backend:3001/gm)].length === 3,
  'Every API proxy (app, wildcard, on-demand) must cap the request body at 64MB, above the 5 x 10 MiB maintenance photo upload',
);
const landingBlockStart = landingCaddy.indexOf('{$APP_DOMAIN:localhost} {');
const landingBlockEnd = landingCaddy.indexOf('\n# ═══════════════════════════════════════════════════════════════════\n# 1b)', landingBlockStart);
const landingBlock = landingCaddy.slice(landingBlockStart, landingBlockEnd);
requireMatch(
  landingCaddy.includes('(landing_security_headers)') &&
    (landingBlock.match(/import landing_security_headers/g) || []).length === 2,
  'Landing success and error routes must share one security-header snippet',
);
requireMatch(
  /handle_errors\s*\{[\s\S]*?import landing_security_headers[\s\S]*?respond "" \{err\.status_code\}[\s\S]*?\}/.test(landingBlock),
  'Landing file-server errors must return an empty original status through the security-header contract',
);
for (const header of [
  'content-security-policy',
  'strict-transport-security',
  'x-content-type-options',
  'x-frame-options',
  'referrer-policy',
  'permissions-policy',
]) {
  requireMatch(
    landingMonitor.includes(header),
    `Production monitor must require ${header} on landing error responses`,
  );
}
requireMatch(
  landingMonitor.includes('assert_landing_security_header "$unknown_headers" "$required_header"') &&
    landingMonitor.includes('assert_landing_security_header "$method_headers" "$required_header"'),
  'Production monitor must verify the complete header list on unknown-route and method-error responses',
);
requireMatch(!/--fresh|dist\/prisma\/seed/.test(deploy), 'Production deploy must never expose or execute the development seed');
requireMatch(
  deploy.includes('BACKUP_KIND=predeploy BACKUP_SOURCE_RELEASE_SHA="$RUNNING_RELEASE_SHA" "${SCRIPT_DIR}/backup.sh"'),
  'Deploy backups must use the independent predeploy retention class bound to the running release',
);
requireMatch(/flock is required for concurrency-safe production deployments/.test(deploy), 'Production deploy must fail closed without flock');
requireMatch(deploy.includes('docker builder prune --all --force'), 'Deploy must remove all unused BuildKit cache around no-cache builds');
requireMatch(!deploy.includes('until=168h'), 'Deploy cleanup must not retain seven days of no-cache build waste');
requireMatch(deploy.includes('DEPLOY_MIN_FREE_GB:-20'), 'Deploy must reserve at least 20 GB before a no-cache build by default');
requireMatch(deploy.includes('docker image prune --force') && !deploy.includes('docker image prune -a'), 'Deploy may prune dangling images but must never prune all inactive tagged images');
requireMatch(!/docker\s+volume\s+prune/.test(deploy), 'Deploy cleanup must never prune named volumes');
const buildCachePruneCalls = [...deploy.matchAll(/^\s*prune_unused_build_cache\s*$/gm)].map((match) => match.index);
const buildIndex = deploy.indexOf('docker compose -f "$COMPOSE_FILE" build --no-cache');
const healthIndex = deploy.indexOf('if ! wait_for_health "Application" 12 true true true');
const imageCleanupIndex = deploy.indexOf('prune_old_rollback_images', healthIndex);
const deployedMarkerIndex = deploy.indexOf('write_deployed_marker "$NEW_SHA"', healthIndex);
requireMatch(
  buildCachePruneCalls.length === 2 &&
    buildCachePruneCalls[0] < buildIndex &&
    healthIndex < buildCachePruneCalls[1] &&
    buildCachePruneCalls[1] < imageCleanupIndex &&
    imageCleanupIndex < deployedMarkerIndex,
  'Deploy must prune cache before build and prune cache plus dangling images after health but before committing the SHA marker',
);
requireMatch(/DIRECT_URL="\$MIGRATION_DATABASE_URL"[\s\S]{0,160}?-e DIRECT_URL/.test(deploy), 'Migration owner URL must be passed through environment, not argv');
requireMatch(!/-e\s+["']DIRECT_URL=/.test(deploy), 'Migration database credentials must not appear in process argv');
requireMatch(
  deploy.includes('EMAIL_MIGRATION_ONE="20260719120000_email_submission_quarantine"') &&
    deploy.includes('EMAIL_MIGRATION_TWO="20260719123000_email_submission_quarantine_hardening"'),
  'Deploy must pin both email quarantine migration names',
);
requireMatch(
  deploy.includes('sleep 120') && !/EMAIL_QUIESCENCE|QUIESCENCE_SECONDS|sleep\s+"?\$\{?[^\n]*QUIESC/i.test(deploy),
  'Email migration quiescence must use a fixed non-overridable 120-second wait',
);
requireMatch(
  deploy.includes('neryth:migration-history') &&
    deploy.includes('neryth:app-sessions') &&
    deploy.includes('neryth:active-email-leases') &&
    deploy.includes('neryth:expired-email-leases'),
  'Deploy must classify migration history and gate app sessions plus active and expired leases through owner psql',
);
requireMatch(
  deploy.includes("[ \"$checksum\" = \"$EMAIL_MIGRATION_ONE_CHECKSUM\" ] || one_invalid=true") &&
    deploy.includes('one_successes=$((one_successes + 1))') &&
    deploy.includes('[ "$one_max_rollback_at" -ge "$one_success_at" ]') &&
    deploy.includes('[ "$one_success_at" -ge "$two_min_started_at" ]') &&
    deploy.includes("history.migration_name || '|' || history.checksum") &&
    deploy.includes('ORDER BY expected.ordinal, history.started_at, history.id'),
  'Migration classifier must consume raw rows and require exact checksum, one success, no unresolved row, and older rollback history',
);
requireMatch(
  deploy.includes("WHERE usename = :'app_user'") && deploy.includes('pid <> pg_backend_pid()'),
  'Application-session gate must count only the app role and exclude its owner query',
);
requireMatch(
  deploy.includes('bull:email-notification:wait') &&
    deploy.includes('bull:email-notification:active') &&
    deploy.includes('bull:email-notification:delayed') &&
    deploy.includes('bull:email-notification:prioritized') &&
    deploy.includes('bull:email-notification:waiting-children') &&
    deploy.includes('bull:email-notification:paused'),
  'Deploy must aggregate every retired BullMQ runnable state without reading payloads',
);
requireMatch(
  deploy.includes('export REDISCLI_AUTH="$REDIS_PASSWORD"') &&
    deploy.includes('redis-cli --no-auth-warning --raw EVAL') &&
    !/redis-cli[^\n]*(?:-a|--pass)\s/.test(deploy),
  'Retired Redis queue gate must authenticate from container environment without secret argv',
);
requireMatch(
  deploy.includes('RECOVERY_MANIFEST="${STATE_DIR}/email-quarantine-forward-recovery.json"') &&
    deploy.includes('--resume-forward') &&
    deploy.includes('MIGRATION_STARTED=true'),
  'Deploy must persist an owner-only recovery manifest and expose explicit forward recovery',
);
const maintenanceStart = deploy.indexOf('if [ "$EMAIL_MIGRATION_ONE_STATE" = pending ] || [ "$EMAIL_MIGRATION_TWO_STATE" = pending ] ||');
const maintenanceBlock = deploy.slice(maintenanceStart, deploy.indexOf('\nelse\n    # Both exact migrations', maintenanceStart));
const replacementAttemptIndex = maintenanceBlock.indexOf('APP_REPLACEMENT_ATTEMPTED=true');
const exactStopIndex = maintenanceBlock.indexOf('docker stop "$OLD_BACKEND_CONTAINER_ID" "$OLD_WORKER_CONTAINER_ID"');
const manifestIndex = maintenanceBlock.indexOf('write_recovery_manifest');
const sessionGateIndexes = [...maintenanceBlock.matchAll(/^\s*require_zero_app_sessions \|\| false$/gm)].map((match) => match.index);
const boundaryIndex = maintenanceBlock.indexOf('MIGRATION_STARTED=true');
const prismaIndex = maintenanceBlock.indexOf('backend npx prisma migrate deploy');
requireMatch(
  maintenanceStart >= 0 && replacementAttemptIndex >= 0 && replacementAttemptIndex < exactStopIndex,
  'Maintenance deploy must mark replacement attempted before stopping exact old writers',
);
requireMatch(
  deploy.includes('MANUAL_APPROVAL_MIGRATION="20260824160000_manual_evaluation_approval"') &&
    deploy.includes('classify_manual_approval_migration') &&
    maintenanceBlock.includes('[ "$MANUAL_APPROVAL_MIGRATION_STATE" = pending ]'),
  'Manual-approval migration must use the same fail-closed writer-quiescence boundary',
);
requireMatch(
  sessionGateIndexes.length === 2 && manifestIndex < sessionGateIndexes[1] && sessionGateIndexes[1] < boundaryIndex && boundaryIndex < prismaIndex,
  'Maintenance deploy must persist recovery state and recheck app sessions immediately before the migration boundary',
);
requireMatch(
  deploy.includes("trap 'deployment_failed 130' INT") &&
    deploy.includes("trap 'deployment_failed 143' TERM") &&
    deploy.includes("trap 'deployment_failed 129' HUP"),
  'Deploy must route operational signals through the boundary-aware failure handler',
);
requireMatch(
  deploy.includes('stop_current_writers_fail_closed()') &&
    deploy.includes('docker compose -f "$COMPOSE_FILE" ps -a -q "$service"') &&
    deploy.includes("docker inspect --format '{{.State.Running}}'") &&
    deploy.includes('docker container ls -a -q --no-trunc --filter "id=${container_id}"') &&
    deploy.includes('CRITICAL: application writer stop state is unresolved'),
  'Post-boundary failure handler must exact-collect, stop, and verify every current writer fail-closed',
);
const noRunningWritersFunction = deploy.slice(
  deploy.indexOf('require_no_running_writers()'),
  deploy.indexOf('\nrestore_exact_old_writers()', deploy.indexOf('require_no_running_writers()')),
);
requireMatch(
  noRunningWritersFunction.includes('collect_service_container_ids backend') &&
    noRunningWritersFunction.includes('collect_service_container_ids worker') &&
    noRunningWritersFunction.includes('verify_collected_containers_stopped') &&
    !noRunningWritersFunction.includes('|| true'),
  'Recovery writer gate must enumerate all Compose containers and prove each stopped or absent without swallowing errors',
);
requireMatch(
  !/psql[^\n]*(?:postgresql:\/\/|POSTGRES_PASSWORD|DATABASE_URL)/.test(deploy),
  'Owner psql checks must not place a database URL or password in argv',
);
requireMatch(
  deploy.includes('RUNNING_RELEASE_SHA="$(read_deployed_marker true)"') &&
    deploy.indexOf('RUNNING_RELEASE_SHA="$(read_deployed_marker true)"') < deploy.indexOf('elif [ -n "${PREVIOUS_RELEASE_SHA:-}" ]'),
  'Forward recovery must require the existing strict marker before any bootstrap fallback',
);
requireMatch(
  /if \[ "\$BOOTSTRAP_EMPTY_HOST" = false \] && \[ "\$RUNNING_RELEASE_SHA" = "\$EXPECTED_SHA" \]/.test(deploy) &&
    deploy.includes('remove_recovery_manifest') &&
    deploy.includes('Deployment state is already committed and finalized'),
  'Deploy must idempotently finish marker/manifest state after an interrupted commit',
);
const quarantineRunbook = read('docs/runbooks/email-submission-quarantine-migration-recovery.md');
requireMatch(
  (quarantineRunbook.match(/"deliveryStatus" IS DISTINCT FROM 'SUBMISSION_UNKNOWN'/g) || []).length === 2 &&
    !/(^|\s)deliveryStatus IS DISTINCT FROM 'SUBMISSION_UNKNOWN'/.test(quarantineRunbook),
  'Runbook fingerprint SQL must quote both camelCase deliveryStatus references',
);
requireMatch(deploy.includes('purge_cloudflare_service_worker_cache'), 'Deploy must purge fixed service-worker URLs from Cloudflare');
requireMatch(deploy.includes('--header "@${CLOUDFLARE_AUTH_FILE}"'), 'Cloudflare bearer credentials must be passed from an owner-only file, not process argv');
requireMatch(!/--header\s+["']Authorization: Bearer/.test(deploy), 'Cloudflare bearer credentials must not appear in process argv');
const purgeFunction = deploy.slice(deploy.indexOf('purge_cloudflare_service_worker_cache()'), deploy.indexOf('\nreconcile_cron()'));
requireMatch(purgeFunction.includes('jq -r') && !purgeFunction.includes('node -e'), 'Cloudflare purge must use host-available jq rather than Node.js');
requireMatch(purgeFunction.includes('($app + "/sw.js")'), 'Cloudflare purge must evict the unversioned legacy service worker');
requireMatch(purgeFunction.includes('local required="${CLOUDFLARE_PURGE_REQUIRED:-true}"'), 'Landing edge purge must fail closed by default');
requireMatch(purgeFunction.includes('if [ "$provider" != "cloudflare" ]') && purgeFunction.includes('[ "$required" != "true" ] || return 1'), 'Required Cloudflare purge must fail closed for non-Cloudflare providers');
requireMatch(purgeFunction.includes('.result[0].name == $domain'), 'Cloudflare purge must verify the requested zone name exactly');
for (const landingPath of [
  '/', '/landing.html', '/tr/', '/en/', '/tr/urun/', '/en/product/', '/tr/cozumler/', '/en/solutions/',
  '/tr/fiyatlandirma/', '/en/pricing/', '/tr/kaynaklar/', '/en/resources/', '/tr/hakkimizda/', '/en/about/',
  '/tr/iletisim/', '/en/contact/', '/urun.html', '/cozumler.html', '/fiyatlandirma.html', '/kaynaklar.html',
  '/hakkimizda.html', '/iletisim.html', '/en/product.html', '/en/sectors.html', '/en/pricing.html',
  '/en/resources.html', '/en/about.html', '/en/contact.html', '/tr/gizlilik/', '/tr/kullanim-kosullari/',
  '/tr/cerez-politikasi/', '/tr/guvenlik/', '/tr/dpa/', '/en/privacy/', '/en/terms/', '/en/cookies/',
  '/en/security/', '/en/dpa/', '/favicon.ico', '/favicon-192.png', '/favicon-512.png', '/site.webmanifest',
  '/robots.txt', '/sitemap.xml', '/.well-known/security.txt',
]) {
  requireMatch(purgeFunction.includes(`$landing + "${landingPath}"`), `Cloudflare purge must evict apex landing URL ${landingPath}`);
}

const backup = read('scripts/backup.sh');
const ownerMacRecoveryContract = read('scripts/lib/owner-mac-recovery-contract.cjs');
const lockIndex = backup.indexOf('run-with-backup-lock backup');
const inheritedLockIndex = backup.indexOf('verify-inherited-backup-lock');
const trapIndex = backup.indexOf('trap cleanup_partial_backups EXIT');
requireMatch(
  lockIndex >= 0 && inheritedLockIndex > lockIndex && trapIndex > inheritedLockIndex &&
    !/exec\s+[0-9]+[<>]+[^\n]*backup\.lock/.test(backup) &&
    ownerMacRecoveryContract.includes(
      "BACKUP_LOCK_PATH = '/etc/neryth/owner-mac-recovery-backup.lock'",
    ) && ownerMacRecoveryContract.includes('O_RDONLY | fs.constants.O_NOFOLLOW'),
  'Backup cleanup trap must follow the fixed inode-bound shared backup lock authority',
);
requireMatch(backup.includes('source "${SCRIPT_DIR}/lib/backup-retention.sh"'), 'Backup workflow must source the bounded retention library');
requireMatch(backup.includes('source "${SCRIPT_DIR}/lib/b2-lifecycle.sh"'), 'Backup workflow must source immutable B2 policy verification');
requireMatch(backup.includes('source "${SCRIPT_DIR}/lib/backup-manifest.sh"'), 'Backup workflow must source signed provenance support');
requireMatch(backup.includes('BACKUP_KIND="${BACKUP_KIND:-scheduled}"') && /scheduled\|predeploy\)/.test(backup), 'Backup kind must default to scheduled and reject unknown classes');
for (const setting of [
  'BACKUP_SCHEDULED_MAX_SETS:-28',
  'BACKUP_PREDEPLOY_MAX_SETS:-3',
  'BACKUP_LEGACY_MAX_SETS:-3',
]) {
  requireMatch(backup.includes(setting), `Backup workflow must define bounded setting ${setting}`);
}
requireMatch(backup.includes('chmod 700 "${BACKUP_DIR}"'), 'Backup directory must be owner-only even when it already exists');
requireMatch(backup.includes('find "${BACKUP_DIR}" -maxdepth 1 -type f -exec chmod 600 {} +'), 'Historical backup files must be repaired to owner-only permissions');
requireMatch(/_\$\$\.(?:dump|tar\.gz)/.test(backup), 'Backup temporary names must be process-unique');
requireMatch(backup.includes('rm -f -- "$DB_TEMP" "$UPLOADS_TEMP" "$GPG_DB_TEMP" "$GPG_UPLOADS_TEMP"'), 'Backup temp cleanup must terminate rm options before process-derived paths');
const localSetIncompleteIndex = backup.indexOf('LOCAL_SET_COMPLETE=false');
const encryptedDatabaseMoveIndex = backup.indexOf('mv "$GPG_DB_TEMP" "$DB_GPG_BACKUP"');
const encryptedUploadsMoveIndex = backup.indexOf('mv "$GPG_UPLOADS_TEMP" "$UPLOADS_GPG_BACKUP"');
const manifestMoveIndex = backup.indexOf('mv "$MANIFEST_TEMP" "$MANIFEST_BACKUP"');
const signatureMoveIndex = backup.indexOf('mv "$MANIFEST_SIGNATURE_TEMP" "$MANIFEST_SIGNATURE_BACKUP"');
const localSetCompleteIndex = backup.indexOf('LOCAL_SET_COMPLETE=true');
const partialSetCleanup = backup.slice(backup.indexOf('cleanup_partial_backups()'), backup.indexOf('\necho "📦 Starting'));
requireMatch(
  localSetIncompleteIndex >= 0 &&
    localSetIncompleteIndex < encryptedDatabaseMoveIndex &&
    encryptedDatabaseMoveIndex < encryptedUploadsMoveIndex &&
    encryptedUploadsMoveIndex < manifestMoveIndex &&
    manifestMoveIndex < signatureMoveIndex &&
    signatureMoveIndex < localSetCompleteIndex &&
    partialSetCleanup.includes('if [ "$LOCAL_SET_COMPLETE" != true ]') &&
    partialSetCleanup.includes('"$MANIFEST_BACKUP" "$MANIFEST_SIGNATURE_BACKUP"'),
  'Backup creation must remove partial ciphertext and provenance until the complete set is committed',
);
requireMatch(
  backup.includes('create_backup_manifest') &&
    backup.includes('sign_backup_manifest') &&
    backup.includes('rm -f -- "$DB_TEMP" "$UPLOADS_TEMP"'),
  'Production backup must sign ciphertext provenance and remove plaintext staging before local commit',
);
requireMatch(
  backup.includes('BACKUP_LOCAL_ENCRYPTION_REQUIRED:-true') &&
    backup.includes('BACKUP_SIGNED_MANIFEST_REQUIRED:-true') &&
    backup.includes('plaintext backups are forbidden') &&
    backup.includes('unsigned backups are forbidden') &&
    !backup.includes('mv "$DB_TEMP" "$DB_BACKUP"') &&
    !backup.includes('mv "$UPLOADS_TEMP" "$UPLOADS_BACKUP"'),
  'Local and off-site backups must always commit only encrypted signed recovery sets',
);
requireMatch(
  /BACKUP_GPG_RECIPIENT must be a pinned full GPG fingerprint/.test(backup) &&
    /BACKUP_SIGNING_FINGERPRINT must be a pinned full GPG fingerprint/.test(backup) &&
    /\{40\}.*\{64\}/.test(backup) &&
    backup.includes('resolve_backup_encryption_recipient') &&
    backup.includes('"${BACKUP_ENCRYPTION_RECIPIENT_FINGERPRINT}!"'),
  'Encryption and signing identities must use pinned full OpenPGP fingerprints',
);
requireMatch(
  backup.includes('B2_HIDDEN_VERSION_GRACE_DAYS must be at least 7'),
  'Provider hidden-version cleanup must enforce a conservative minimum grace period',
);
const localRetentionIndex = backup.indexOf('prune_local_backup_sets \\');
const rcloneContractIndex = backup.indexOf('pin_b2_rclone_contract "$B2_REMOTE_NAME" "$RCLONE_CONTRACT_CONFIG"');
const immutablePolicyIndex = backup.indexOf('if ! verify_b2_immutable_backup_policy');
const firstOffsiteCopyIndex = backup.indexOf('command rclone --config "$RCLONE_CONTRACT_CONFIG" copyto "$DB_GPG_BACKUP"');
const secondOffsiteCopyIndex = backup.indexOf('command rclone --config "$RCLONE_CONTRACT_CONFIG" copyto "$UPLOADS_GPG_BACKUP"');
const manifestOffsiteCopyIndex = backup.indexOf('command rclone --config "$RCLONE_CONTRACT_CONFIG" copyto "$MANIFEST_BACKUP"');
const signatureOffsiteCopyIndex = backup.indexOf('command rclone --config "$RCLONE_CONTRACT_CONFIG" copyto "$MANIFEST_SIGNATURE_BACKUP"');
requireMatch(
  lockIndex >= 0 &&
    lockIndex < localSetCompleteIndex &&
    localSetCompleteIndex < localRetentionIndex &&
    localRetentionIndex < rcloneContractIndex &&
    rcloneContractIndex < immutablePolicyIndex &&
    immutablePolicyIndex < firstOffsiteCopyIndex &&
    firstOffsiteCopyIndex < secondOffsiteCopyIndex &&
    secondOffsiteCopyIndex < manifestOffsiteCopyIndex &&
    manifestOffsiteCopyIndex < signatureOffsiteCopyIndex,
  'Local bounds must run before provider verification, and detached signature must be the final off-site commit marker',
);
requireMatch(
  !/\brclone\b[^\n]*(?:delete|purge|cleanup|sync|move)\b/.test(backup) &&
    !/\brclone\b[^\n]*backend\s+cleanup/.test(backup),
  'Production backup host must be append-only and contain no remote mutation beyond copyto',
);

const backupRetention = read('scripts/lib/backup-retention.sh');
requireMatch(backupRetention.includes('remove_backup_set()'), 'Retention library must delete complete backup sets through one guarded function');
requireMatch(
  backupRetention.includes('_backup_set_is_complete()') &&
    backupRetention.includes('db_${set_id}.dump.gpg') &&
    backupRetention.includes('uploads_${set_id}.tar.gz.gpg') &&
    backupRetention.includes('backup_${set_id}.manifest.json.asc') &&
    backupRetention.includes('[ -f "${backup_dir}/db_${set_id}.dump" ]'),
  'Retention quotas must recognize complete signed ciphertext sets and bounded legacy plaintext pairs',
);
const b2Lifecycle = read('scripts/lib/b2-lifecycle.sh');
requireMatch(
  b2Lifecycle.includes('require_safe_b2_rclone_environment') &&
    b2Lifecycle.includes('pin_b2_rclone_contract() (') &&
    b2Lifecycle.includes('umask 077') &&
    b2Lifecycle.includes('temporary_path=$(mktemp "${output_path}.tmp.XXXXXX")') &&
    b2Lifecycle.includes('chmod 600 "$temporary_path"') &&
    b2Lifecycle.includes('b2_authorize_account') &&
    b2Lifecycle.includes('b2_list_buckets') &&
    b2Lifecycle.includes('remote_type" != b2') &&
    b2Lifecycle.includes('hard_delete" != false') &&
    b2Lifecycle.includes('($allowed.capabilities | sort)') &&
    b2Lifecycle.includes('($allowed.capabilities | unique | length)') &&
    b2Lifecycle.includes('["listBuckets", "listFiles", "readFiles", "writeFiles", "readBucketRetentions", "readBucketEncryption"] | sort') &&
    b2Lifecycle.includes('isFileLockEnabled == true') &&
    b2Lifecycle.includes('defaultServerSideEncryption.value.mode == "SSE-B2"') &&
    b2Lifecycle.includes('def overlaps($namespace; $rule_prefix)') &&
    b2Lifecycle.includes('["db/", "uploads/", "manifests/"]'),
  'B2 verifier must require native non-destructive config, an exact capability set, encryption, Object Lock, and all lifecycle namespaces',
);
requireMatch(
  b2Lifecycle.includes('--netrc-file "$netrc_file"') &&
    b2Lifecycle.includes('--header "@${authorization_header}"') &&
    !/curl[^\n]*(?:-u|--user)\b/.test(b2Lifecycle),
  'B2 lifecycle verification must keep application credentials and authorization tokens out of process argv',
);
requireMatch(
  (b2Lifecycle.match(/command curl -q -sS/g) || []).length === 2,
  'Every B2 lifecycle verifier request must ignore user curlrc before processing any other option',
);

const existingCiphertextRetention = read('scripts/lock-existing-b2-ciphertext.sh');
const retentionEvidenceIndex = existingCiphertextRetention.indexOf('EVIDENCE_STAGING_PATH="$(mktemp');
const retentionCredentialIndex = existingCiphertextRetention.indexOf('load_credentials\n');
requireMatch(
  existingCiphertextRetention.includes('B2_RETENTION_CUTOVER_APPROVED:-false') &&
    existingCiphertextRetention.includes('Apply mode requires a durable owner-only --evidence destination.') &&
    retentionEvidenceIndex >= 0 &&
    retentionCredentialIndex >= 0 &&
    retentionEvidenceIndex < retentionCredentialIndex &&
    existingCiphertextRetention.includes('chmod 600 "$EVIDENCE_STAGING_PATH"') &&
    existingCiphertextRetention.includes('ln -- "$EVIDENCE_STAGING_PATH" "$EVIDENCE_PATH"'),
  'Existing ciphertext retention apply must require separate approval and reserve durable owner-only evidence before credentials',
);
requireMatch(
  existingCiphertextRetention.includes('b2_list_file_versions') &&
    existingCiphertextRetention.includes('api_post b2_update_file_retention') &&
    existingCiphertextRetention.includes('readFileRetentions') &&
    existingCiphertextRetention.includes('writeFileRetentions') &&
    !existingCiphertextRetention.includes('b2_delete_file_version') &&
    !existingCiphertextRetention.includes('b2_hide_file') &&
    !existingCiphertextRetention.includes('b2_copy_file') &&
    !existingCiphertextRetention.includes('b2_upload_file') &&
    !existingCiphertextRetention.includes('bypassGovernance'),
  'Existing ciphertext retention must expose only exact version inventory and non-bypass retention updates',
);
requireMatch(
  (existingCiphertextRetention.match(/curl -q /g) || []).length === 2 &&
    existingCiphertextRetention.includes('handle_signal SIGTERM 143') &&
    existingCiphertextRetention.includes('mutationMayHaveOccurred'),
  'Existing ciphertext retention must ignore curlrc and preserve partial-mutation evidence on handled signals',
);

const backupManifest = read('scripts/lib/backup-manifest.sh');
requireMatch(
  backupManifest.includes('\\"version\\":1') &&
    backupManifest.includes('sha256') &&
    backupManifest.includes('bytes') &&
    backupManifest.includes('--detach-sign') &&
    backupManifest.includes('VALIDSIG') &&
    backupManifest.includes('total == 1 && exact == 1') &&
    backupManifest.includes('cmp -s -- "$manifest_path" "$expected_manifest"'),
  'Signed backup provenance must bind canonical set metadata, hashes, bytes, and one exact signer',
);

const productionEnv = read('.env.production.example');
for (const setting of [
  'BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT=',
  'BACKUP_SCHEDULED_MAX_SETS=28',
  'BACKUP_PREDEPLOY_MAX_SETS=3',
  'BACKUP_LEGACY_MAX_SETS=3',
  'BACKUP_LOCAL_ENCRYPTION_REQUIRED=true',
  'BACKUP_SIGNED_MANIFEST_REQUIRED=true',
  'B2_REMOTE_RETAIN_DAYS=90',
  'B2_HIDDEN_VERSION_GRACE_DAYS=30',
]) {
  requireMatch(productionEnv.split(/\r?\n/).includes(setting), `.env.production.example must document ${setting}`);
}

const restoreOffsite = read('scripts/restore-offsite.sh');
requireMatch(restoreOffsite.includes('Usage: $0 SET_ID'), 'Off-site restore help must request the full backup set ID');
requireMatch(
  restoreOffsite.includes('scheduled_20260716_030000') &&
    restoreOffsite.includes('predeploy_20260716_120000') &&
    restoreOffsite.includes('Legacy timestamp-only IDs remain accepted'),
  'Off-site restore help must document scheduled, predeploy, and legacy set ID forms',
);
requireMatch(restoreOffsite.includes('umask 077'), 'Off-site restore must create encrypted and plaintext artifacts owner-only');
requireMatch(
  restoreOffsite.includes('[ -L "${BACKUP_DIR}" ]') && restoreOffsite.includes('chmod 700 "${BACKUP_DIR}"'),
  'Off-site restore must reject a symlinked backup directory and enforce owner-only directory mode',
);
requireMatch(
  /flock is required for concurrency-safe off-site restores/.test(restoreOffsite) && restoreOffsite.includes('flock -n 8'),
  'Off-site restore must serialize artifact creation with an owner-only lock',
);
requireMatch(
  restoreOffsite.includes('ALLOW_PLAINTEXT_OFFSITE_RESTORE:-false') &&
    restoreOffsite.includes('plaintext off-site restore requires ALLOW_PLAINTEXT_OFFSITE_RESTORE=true'),
  'Legacy plaintext off-site restore must require an explicit operator override',
);
requireMatch(
  restoreOffsite.includes('source "$BACKUP_MANIFEST_LIBRARY"') &&
    restoreOffsite.includes('ALLOW_UNSIGNED_ENCRYPTED_RESTORE:-false') &&
    restoreOffsite.includes('Cannot enumerate signed backup manifests; refusing a downgrade to unsigned restore.'),
  'Encrypted restores must require signed provenance unless an explicit legacy-only override is set',
);
const manifestVerifyIndex = restoreOffsite.indexOf('verify_backup_manifest \\');
const databaseDecryptIndex = restoreOffsite.indexOf('gpg --batch --yes --output "$DB_TEMP" --decrypt');
const uploadsDecryptIndex = restoreOffsite.indexOf('gpg --batch --yes --output "$UPLOADS_TEMP" --decrypt');
requireMatch(
  manifestVerifyIndex >= 0 &&
    manifestVerifyIndex < databaseDecryptIndex &&
    manifestVerifyIndex < uploadsDecryptIndex,
  'Encrypted restore must verify the exact signed ciphertext set before decrypting either artifact',
);
requireMatch(
  restoreOffsite.includes('RESTORE_COMPLETE=false') &&
    restoreOffsite.includes('trap cleanup_restore_partials EXIT') &&
    restoreOffsite.includes('if [ "$DB_OUTPUT_CREATED" = true ]; then rm -f -- "$DB_OUTPUT"; fi') &&
    restoreOffsite.includes('if [ "$UPLOADS_GPG_OUTPUT_CREATED" = true ]; then rm -f -- "$UPLOADS_GPG_OUTPUT"; fi'),
  'Off-site restore must remove partial final and temporary artifacts on failure',
);
requireMatch(
  restoreOffsite.includes('pg_restore --list "$DB_TEMP"') &&
    restoreOffsite.includes('tar -tzf "$archive_path"') &&
    restoreOffsite.includes('tar -tvzf "$archive_path"') &&
    restoreOffsite.includes('entry_type != "-" && entry_type != "d"') &&
    restoreOffsite.includes('index(entry, "app/uploads/") != 1') &&
    restoreOffsite.includes('mv -n -- "$source_path" "$destination_path"') &&
    restoreOffsite.indexOf('chmod 600 "$DB_TEMP" "$UPLOADS_TEMP"') < restoreOffsite.indexOf('commit_restore_artifact()') &&
    !restoreOffsite.includes('chmod 600 "$destination_path"'),
  'Off-site restore must validate database and safe uploads archive policy before the no-clobber final move',
);

const compose = read('docker-compose.prod.yml');
requireMatch((compose.match(/dockerfile:\s*Dockerfile\.backend/g) || []).length === 1, 'Production must build Dockerfile.backend exactly once');
requireMatch((compose.match(/^\s+image:\s+neryth-app\s*$/gm) || []).length === 2, 'Backend and worker must reuse the same neryth-app image');
requireMatch(
  (compose.match(/image:\s*pgvector\/pgvector:0\.8\.1-pg16@sha256:33198da2828a14c30348d2ccb4750833d5ed9a44c88d840a0e523d7417120337/g) || []).length === 2 &&
    compose.includes('archive_mode=on') &&
    compose.includes('archive_command=test ! -f /var/lib/postgresql/wal-archive/%f && cp %p /var/lib/postgresql/wal-archive/%f') &&
    compose.includes('archive_timeout=3600s') &&
    compose.includes('install -d -m 0700 -o postgres -g postgres /var/lib/postgresql/wal-archive') &&
    (compose.match(/postgres_wal_archive:\/var\/lib\/postgresql\/wal-archive/g) || []).length === 2 &&
    deploy.includes('validate_postgres_wal_archive_compose_contract') &&
    deploy.includes('validate_postgres_wal_archive_runtime'),
  'Production must pin PG16 plus pgvector by immutable digest and fail closed on an owner-only shared WAL archive spool contract',
);
requireMatch(
  localPitrRotate.includes('--wal-method=fetch') &&
    localPitrRotate.includes('--manifest-checksums=SHA256') &&
    localPitrRotate.includes('pg_verifybackup') &&
    localPitrRotate.includes("pg_walfile_name(('${end_lsn}'::pg_lsn - 1))") &&
    localPitrRotate.includes('PITR_LOCAL_MAX_SETS:-2') &&
    localPitrRotate.includes('PITR_LOCAL_WAL_LIMIT_BYTES:-10737418240') &&
    localPitrRotate.indexOf('publish_no_replace "$manifest_temp" "$manifest_final"') <
      localPitrRotate.indexOf('prune_paths=()'),
  'Local PITR rotation must verify and commit a standalone base before bounded exact-name WAL pruning',
);
const directUrls = [...compose.matchAll(/^\s+DIRECT_URL:\s*(.+)$/gm)].map((match) => match[1]);
requireMatch(directUrls.length === 2, 'Backend and worker must each declare a runtime DIRECT_URL');
requireMatch(directUrls.every((line) => line.includes('APP_DB_USER') && !line.includes('POSTGRES_USER')), 'Long-running services must not receive the PostgreSQL owner credential');

const backendDockerfile = read('Dockerfile.backend');
requireMatch(!/chown -R node:node[^\n]*node_modules/.test(backendDockerfile), 'Backend image must not duplicate node_modules in a recursive chown layer');

const rollbackHelper = read('scripts/lib/deploy-rollback.sh');
const rollbackPreparation = deploy.slice(deploy.indexOf('prepare_rollback_compose_override()'), deploy.indexOf('\nwait_for_health()'));
const rollbackFunction = deploy.slice(deploy.indexOf('deployment_failed()'), deploy.indexOf("\ntrap 'deployment_failed"));
const rollbackSnapshotStart = deploy.indexOf(
  'if [ "$BOOTSTRAP_EMPTY_HOST" = false ]; then',
  deploy.indexOf('# Preserve exact old container IDs'),
);
const rollbackSnapshot = deploy.slice(rollbackSnapshotStart, deploy.indexOf('\n# Avoid a no-cache build'));
requireMatch(
  !deploy.includes('select_shared_app_rollback_image') &&
    !deploy.includes('APP_ROLLBACK_IMAGE_ID') &&
    !deploy.includes('neryth-rollback-app') &&
    !rollbackFunction.includes('restore_image_ref'),
  'Deploy must not collapse distinct service snapshots into one shared rollback image',
);
requireMatch(
  rollbackSnapshot.includes('BACKEND_ROLLBACK_IMAGE_REF="neryth-rollback-backend:${ROLLBACK_TAG_SHA}"') &&
    rollbackSnapshot.includes('WORKER_ROLLBACK_IMAGE_REF="neryth-rollback-worker:${ROLLBACK_TAG_SHA}"') &&
    rollbackSnapshot.includes('FRONTEND_ROLLBACK_IMAGE_REF="neryth-rollback-frontend:${ROLLBACK_TAG_SHA}"') &&
    rollbackSnapshot.includes('docker image tag "$BACKEND_IMAGE_ID" "$BACKEND_ROLLBACK_IMAGE_REF"') &&
    rollbackSnapshot.includes('docker image tag "$WORKER_IMAGE_ID" "$WORKER_ROLLBACK_IMAGE_REF"') &&
    rollbackSnapshot.includes('docker image tag "$FRONTEND_IMAGE_ID" "$FRONTEND_ROLLBACK_IMAGE_REF"'),
  'Deploy must preserve each service snapshot under its own immutable rollback tag',
);
requireMatch(
  rollbackSnapshot.includes('verify_image_ref_id "$BACKEND_ROLLBACK_IMAGE_REF" "$BACKEND_IMAGE_ID"') &&
    rollbackSnapshot.includes('verify_image_ref_id "$WORKER_ROLLBACK_IMAGE_REF" "$WORKER_IMAGE_ID"') &&
    rollbackSnapshot.includes('verify_image_ref_id "$FRONTEND_ROLLBACK_IMAGE_REF" "$FRONTEND_IMAGE_ID"'),
  'Deploy must verify every immutable rollback tag against its original service snapshot ID',
);
requireMatch(
  rollbackPreparation.includes('"$BACKEND_ROLLBACK_IMAGE_REF"') &&
    rollbackPreparation.includes('"$WORKER_ROLLBACK_IMAGE_REF"') &&
    rollbackPreparation.includes('"$FRONTEND_ROLLBACK_IMAGE_REF"') &&
    !rollbackPreparation.includes('BACKEND_IMAGE_REF') &&
    !rollbackPreparation.includes('WORKER_IMAGE_REF') &&
    !rollbackPreparation.includes('FRONTEND_IMAGE_REF'),
  'Rollback override must use immutable service tags rather than mutable Config.Image references',
);
requireMatch(
  rollbackFunction.includes('-f "$COMPOSE_FILE" -f "$ROLLBACK_COMPOSE_OVERRIDE"') &&
    rollbackFunction.includes('up -d --no-build --force-recreate backend worker frontend'),
  'Rollback must recreate services from the base Compose file plus the exact-image override without building',
);
requireMatch(
  rollbackFunction.includes('[ "$backend_rollback_id" != "$BACKEND_IMAGE_ID" ]') &&
    rollbackFunction.includes('[ "$worker_rollback_id" != "$WORKER_IMAGE_ID" ]') &&
    rollbackFunction.includes('[ "$frontend_rollback_id" != "$FRONTEND_IMAGE_ID" ]'),
  'Rollback must verify each recreated service against its own original snapshot ID',
);
requireMatch(
  rollbackHelper.includes('write_rollback_compose_override()') &&
    rollbackHelper.includes('Rollback override target must be a caller-created regular file.') &&
    rollbackHelper.includes('chmod 600 "$staging_file"') &&
    rollbackHelper.includes('mv -f -- "$staging_file" "$override_file"') &&
    rollbackHelper.includes('backend: { image: $backend }') &&
    rollbackHelper.includes('worker: { image: $worker }') &&
    rollbackHelper.includes('frontend: { image: $frontend }'),
  'Rollback override must atomically replace a caller-owned path with an exact per-service image mapping',
);
requireMatch(
  deploy.includes('trap cleanup_deploy_temp_files EXIT') &&
    rollbackPreparation.indexOf('ROLLBACK_COMPOSE_OVERRIDE="') < rollbackPreparation.indexOf(': > "$ROLLBACK_COMPOSE_OVERRIDE"') &&
    !rollbackPreparation.includes('mktemp') &&
    deploy.includes('rm -f -- "$ROLLBACK_COMPOSE_OVERRIDE_STAGING"') &&
    deploy.includes('rm -f -- "$ROLLBACK_COMPOSE_OVERRIDE"') &&
    rollbackFunction.includes('cleanup_rollback_compose_override'),
  'Rollback temp paths must enter trap coverage before creation and receive best-effort cleanup',
);

const seed = read('backend/prisma/seed.ts');
const ownerSeed = seed.slice(seed.indexOf('// GOD USER'), seed.indexOf('Demo Users:'));
requireMatch(ownerSeed.includes('SEED_PLATFORM_OWNER_PASSWORD'), 'Platform-owner seed password must come from an explicit environment variable');
requireMatch(!/bcrypt\.hash\(\s*['"]/.test(ownerSeed), 'Platform-owner seed must not contain a hardcoded password');
// The seed creates accounts with well-known literal passwords: it must refuse
// to run in production before it touches the database.
const seedPreamble = seed.slice(0, seed.indexOf('async function main'));
requireMatch(
  /process\.env\.NODE_ENV\s*===\s*['"]production['"]/.test(seedPreamble) &&
    /process\.exit\(\s*1\s*\)/.test(seedPreamble) &&
    !/new PrismaClient\(\)/.test(seedPreamble.split(/process\.exit\(\s*1\s*\)/)[0]),
  'Development seed must refuse to run when NODE_ENV=production, before any database client is created',
);

const monitor = read('scripts/monitor.sh');
requireMatch(/"status".*"ok"/.test(monitor), 'Health monitor must validate the API JSON body, not only HTTP 200');
requireMatch(monitor.includes('SERVICE_WORKER_PATH="${SERVICE_WORKER_PATH:-/sw-network-only-v4.js}"'), 'Health monitor must probe the configured current service worker');
requireMatch(
  monitor.includes('check_service_worker || monitor_record_availability_failure'),
  'Service-worker cache policy must be an availability health gate',
);
requireMatch(monitor.includes('HIT|STALE|UPDATING'), 'Health monitor must reject Cloudflare states that prove a service worker was served from cache');
requireMatch(deploy.includes('wait_for_health "Rollback" 12 false'), 'Rollback health must not require an artifact that the previous release does not contain');
requireMatch(monitor.includes('LANDING_URL="${LANDING_URL:-https://${APP_DOMAIN}}"'), 'Health monitor must probe the apex landing host');
requireMatch(monitor.includes('check_landing()'), 'Health monitor must validate the public landing');
requireMatch(monitor.includes('expected_lang'), 'Health monitor must validate the visible TR/EN locale');
requireMatch(
  monitor.includes('/cdn-cgi/(scripts|challenge-platform)/|__CF[$]cv[$]params') &&
    monitor.includes('html_cache_lc" != *no-transform*'),
  'Health monitor must reject Cloudflare HTML runtime injection and require no-transform',
);
requireMatch(monitor.includes('/__neryth_monitor_unknown__/'), 'Health monitor must validate a real unknown-path 404');
requireMatch(
  monitor.includes('/tr/iade-politikasi/') && monitor.includes('/en/refunds/') &&
    monitor.includes('legal_status" != "200"') && !monitor.includes('Landing HOLD/unknown path'),
  'Health monitor must require every published legal route instead of the retired legal HOLD state',
);
requireMatch(monitor.includes('max-age=31536000') && monitor.includes('immutable'), 'Health monitor must validate immutable landing asset caching');
requireMatch(monitor.includes('image/') && monitor.includes('font/'), 'Health monitor must accept immutable landing image and font assets');
requireMatch(deploy.includes('wait_for_health "Rollback" 12 false false'), 'Rollback health must disable both landing and service-worker checks');

const caddy = read('Caddyfile');
const landingHtmlHandler = caddy.slice(caddy.indexOf('handle @landing_html {'), caddy.indexOf('@landing_meta path'));
requireMatch(
  landingHtmlHandler.includes('header Cache-Control "no-store, no-cache, must-revalidate, no-transform, max-age=0"'),
  'Landing HTML must prevent Cloudflare email and JavaScript-detection rewriting with no-transform',
);
const landingMetaMatcher = caddy.slice(caddy.indexOf('@landing_meta path'), caddy.indexOf('handle @landing_meta {'));
requireMatch(landingMetaMatcher.includes('/.well-known/security.txt'), 'Landing metadata handler must serve the standard security contact file');
const workerHandlerBlocks = [...caddy.matchAll(/@sw path \/sw\.js \/sw-network-only-v\*\.js \/workbox-\*\.js \/registerSW\.js[\s\S]*?handle @sw \{([\s\S]*?)\n\s*\}/g)].map((match) => match[1]);
requireMatch(workerHandlerBlocks.length === 3, 'Every app, wildcard, and custom-domain block must match versioned service workers');
requireMatch(workerHandlerBlocks.every((block) => block.includes('header Cache-Control "no-store, no-cache, must-revalidate, max-age=0"') && block.includes('header CDN-Cache-Control "no-store"')), 'Every service-worker handler must disable browser and CDN storage');

// Pilot Android download (owner-approved 2026-11-14): a single APK-only route fed by a read-only
// bind mount, served as an attachment, with no listing and no cacheable error.
{
  const landing = landingBlockForAssets();
  const blockBody = (source, header) => source.match(new RegExp(`^([ \\t]*)${header} \\{([\\s\\S]*?)^\\1\\}`, 'm'))?.[2] ?? null;
  const apkMatcher = (landing.match(/^[ \t]*@android_apk \{([^}]*)\}/m)?.[1] ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  const apkHandle = blockBody(landing, 'handle @android_apk');
  const presentHandle = apkHandle === null ? null : blockBody(apkHandle, 'handle @android_apk_present');
  const missingHandle = apkHandle === null ? null : blockBody(apkHandle, 'handle');
  const otherHandle = blockBody(landing, 'handle @downloads_other');
  requireMatch(
    sameLines(apkMatcher, ['method GET HEAD', 'path /downloads/android/*.apk']) &&
      (landing.match(/^[ \t]*@android_apk \{/gm) || []).length === 1,
    'The download route must match only GET/HEAD of /downloads/android/*.apk',
  );
  requireMatch(
    apkHandle !== null && /^[ \t]*uri strip_prefix \/downloads[ \t]*$/m.test(apkHandle) &&
      /^[ \t]*root \* \/srv\/downloads[ \t]*$/m.test(apkHandle) &&
      /^[ \t]*@android_apk_present file[ \t]*$/m.test(apkHandle) &&
      !/Content-Security-Policy/i.test(apkHandle),
    'The download route must serve from the dedicated /srv/downloads root, only for files that exist, without touching the CSP',
  );
  requireMatch(
    presentHandle !== null &&
      presentHandle.includes('header Content-Type "application/vnd.android.package-archive"') &&
      presentHandle.includes('header Content-Disposition "attachment"') &&
      presentHandle.includes('header X-Content-Type-Options "nosniff"') &&
      presentHandle.includes('header Cache-Control "public, max-age=86400"') &&
      /^[ \t]*file_server[ \t]*$/m.test(presentHandle) &&
      !/browse|try_files|index\.html/.test(presentHandle),
    'The APK must be an attachment with its Android MIME type, nosniff and a one-day cache, and never a directory listing',
  );
  requireMatch(
    uncacheable404(missingHandle) && uncacheable404(otherHandle) &&
      /^[ \t]*@downloads_other path \/downloads \/downloads\/\*[ \t]*$/m.test(landing),
    'A missing APK and every other /downloads path must be an uncacheable 404',
  );
  requireMatch(
    !/\bbrowse\b/.test(landing) &&
      landing.indexOf('handle @android_apk {') > landing.indexOf('handle @landing_assets_missing {') &&
      landing.indexOf('handle @downloads_other {') > landing.indexOf('handle @android_apk {') &&
      landing.indexOf('handle @downloads_other {') < landing.indexOf('handle @landing_html {'),
    'The download handlers must follow the landing asset handlers, precede the HTML handler, and never enable browse',
  );
  const frontendBlock = productionCompose.slice(productionCompose.indexOf('  frontend:')).split(/\n\S/)[0];
  requireMatch(
    (frontendBlock.match(/^\s+- \.\/downloads:\/srv\/downloads:ro\s*$/gm) || []).length === 1 &&
      (productionCompose.match(/\/srv\/downloads/g) || []).length === 1,
    'The frontend service must mount ./downloads read-only at /srv/downloads, and nothing else may mount it',
  );
  const gitignoreLines = read('.gitignore').split(/\r?\n/);
  requireMatch(
    gitignoreLines.includes('/downloads/*') && gitignoreLines.includes('!/downloads/.gitkeep') &&
      typeof read('downloads/.gitkeep') === 'string' &&
      read('.dockerignore').split(/\r?\n/).includes('downloads') &&
      !/downloads/.test(read('Dockerfile.frontend')),
    'downloads/ must exist in the checkout, ignore everything but .gitkeep, and stay out of the Docker context and image',
  );
}

if (failures.length) {
  console.error('Operational security contract failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log('Operational security contract passed.');
