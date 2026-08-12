#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const MATRIX_RELATIVE = 'docs/specs/OFFLINE_SUPPORT_MATRIX_12AUG.md';

const MATRIX_CAPABILITIES = [
  'App shell/start',
  'Last authorized read snapshot',
  'Local form draft',
  'Work-order/checklist mutation offline',
  'Photo/evidence offline',
  'Conflict resolution',
  'Background sync',
];

// These exact claims were previously shipped in the eleven supported locales.
// They promise broad offline operation while the web product only supports
// bounded read snapshots and non-sensitive drafts. Keep the multilingual set
// explicit so a translation cannot silently restore the overclaim.
const BROAD_OFFLINE_UPDATE_CLAIMS = new Set([
  'يمكن للتطبيق العمل أيضًا دون اتصال بالإنترنت.',
  'die app funktioniert auch ohne internet.',
  'the app can also work without internet.',
  'la aplicación también puede funcionar sin conexión a internet.',
  "l'application peut également fonctionner sans internet.",
  'アプリはインターネットなしでも動作します。',
  '이 앱은 인터넷 없이도 작동할 수 있습니다.',
  'o aplicativo também pode funcionar sem internet.',
  'приложение может работать и без интернета.',
  'uygulama internet olmadan da çalışabilir.',
  '此应用在没有互联网时也可使用。',
]);

function isBroadOfflineUpdateClaim(value) {
  if (typeof value !== 'string') return false;
  const normalized = value.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');
  return BROAD_OFFLINE_UPDATE_CLAIMS.has(normalized)
    || /\b(?:app|application)\b[^.]{0,80}\b(?:works?|functions?|available)\b[^.]{0,80}\b(?:offline|without (?:an? )?(?:internet|connection))\b/i.test(normalized);
}

class SourceReadError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SourceReadError';
  }
}

function parseArguments(argv) {
  let rootDir = DEFAULT_ROOT;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--root') {
      if (!argv[index + 1]) throw new Error('--root requires a path.');
      rootDir = path.resolve(argv[++index]);
    } else if (argument === '--help' || argument === '-h') {
      process.stdout.write('Usage: node scripts/check-offline-claims.cjs [--root REPOSITORY_ROOT]\n');
      return { help: true, rootDir };
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  return { help: false, rootDir };
}

function relative(rootDir, file) {
  return path.relative(rootDir, file).split(path.sep).join('/');
}

function readText(rootDir, relativePath) {
  const absolute = path.join(rootDir, relativePath);
  try {
    const stat = fs.lstatSync(absolute);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('not a regular file');
    return fs.readFileSync(absolute, 'utf8');
  } catch (error) {
    throw new SourceReadError(`${relativePath}: ${error instanceof Error ? error.message : 'read failed'}`);
  }
}

function readJson(rootDir, relativePath) {
  const source = readText(rootDir, relativePath);
  try {
    return JSON.parse(source);
  } catch {
    throw new SourceReadError(`${relativePath}: invalid JSON`);
  }
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function lineOf(source, needle) {
  const index = source.indexOf(needle);
  return index < 0 ? 0 : source.slice(0, index).split('\n').length;
}

function finding(code, file, line, message) {
  return { code, file, line, message };
}

function warning(code, file, line, message) {
  return { code, file, line, message };
}

function parseMatrix(rootDir) {
  const source = readText(rootDir, MATRIX_RELATIVE);
  const rows = {};
  for (const capability of MATRIX_CAPABILITIES) {
    const expression = new RegExp(`^\\| ${escapeRegExp(capability)} \\| ([^|]+) \\| ([^|]+) \\|$`, 'm');
    const match = expression.exec(source);
    if (!match) throw new SourceReadError(`${MATRIX_RELATIVE}: missing matrix row ${capability}`);
    rows[capability] = { web: match[1].trim(), native_mobile: match[2].trim() };
  }
  const mutation = rows['Work-order/checklist mutation offline'];
  if (!mutation.web.includes('No') || !mutation.web.includes('ONLINE_REQUIRED') || !/^Yes\b/.test(mutation.native_mobile)) {
    throw new SourceReadError(`${MATRIX_RELATIVE}: web/native mutation boundary is not frozen`);
  }
  return {
    rows,
    web: {
      mutation: 'NO',
      app_shell: rows['App shell/start'].web,
      snapshot: rows['Last authorized read snapshot'].web,
      draft: rows['Local form draft'].web,
      photo_evidence: rows['Photo/evidence offline'].web,
      conflict: rows['Conflict resolution'].web,
      background_sync: rows['Background sync'].web,
    },
    native_mobile: {
      mutation: 'YES',
      app_shell: rows['App shell/start'].native_mobile,
      snapshot: rows['Last authorized read snapshot'].native_mobile,
      draft: rows['Local form draft'].native_mobile,
      photo_evidence: rows['Photo/evidence offline'].native_mobile,
      conflict: rows['Conflict resolution'].native_mobile,
      background_sync: rows['Background sync'].native_mobile,
    },
  };
}

function checkWebGuards(rootDir, findings) {
  const policyPath = 'frontend/src/db/offlinePolicy.ts';
  const policy = readText(rootDir, policyPath);
  const syncPath = 'frontend/src/db/syncEngine.ts';
  const sync = readText(rootDir, syncPath);
  const clientPath = 'frontend/src/services/client.ts';
  const client = readText(rootDir, clientPath);
  const vitePath = 'frontend/vite.config.ts';
  const vite = readText(rootDir, vitePath);
  const databasePath = 'frontend/src/db/offlineDatabase.ts';
  const database = readText(rootDir, databasePath);
  const principalPath = 'frontend/src/lib/principalStorage.ts';
  const principal = readText(rootDir, principalPath);
  const adapterPath = 'frontend/src/services/offlineAPI.ts';
  const adapter = readText(rootDir, adapterPath);
  const bannerPath = 'frontend/src/components/OfflineBanner.tsx';
  const banner = readText(rootDir, bannerPath);
  const localePath = 'frontend/src/i18n/locales/en.json';
  const localeSource = readText(rootDir, localePath);
  const locale = readJson(rootDir, localePath);

  const guards = {
    online_required_policy: /ONLINE_REQUIRED/.test(policy) && /throw new OfflineMutationError/.test(policy),
    request_time_online_guard: /assertOnlineForMutation\(typeof navigator/.test(client),
    no_browser_replay: /quarantineLegacyActions/.test(sync) && /queued:\s*false/.test(sync) && /assertOnlineForMutation/.test(sync),
    api_network_only: /urlPattern:\s*\/\\\/api\\\/.\*\/i/.test(vite) && /handler:\s*'NetworkOnly'/.test(vite),
    navigation_shell_ttl: /request\.mode === 'navigate'/.test(vite) && /maxAgeSeconds:\s*60 \* 60 \* 24/.test(vite),
    principal_bound_snapshot: /principalStorageKey/.test(database) && /principalStorageKey/.test(principal),
    ttl_bound_snapshot: /ttl\s*:\s*ttlSeconds/.test(database) && /cached\.ttl \* 1000/.test(database),
    legacy_actions_rejected: /queueOfflineAction/.test(database) && /throw new OfflineMutationError/.test(database),
    electron_adapter_disabled: /assertElectronOfflineUnavailable/.test(adapter) && /const isElectron = \(\) => false/.test(adapter),
    offline_read_only_ui: /readsOnly/.test(banner) && !/button|syncNow|queueAction/.test(banner),
    online_required_copy: typeof locale?.offline?.onlineRequired === 'string'
      && /internet|online|connection/i.test(locale.offline.onlineRequired),
    no_replay_copy: typeof locale?.offline?.syncPending === 'string'
      && /nothing|no|not|aucun|nichts|자동|再実行|yeniden/i.test(locale.offline.syncPending),
  };

  const guardFiles = {
    online_required_policy: [policyPath, policy],
    request_time_online_guard: [clientPath, client],
    no_browser_replay: [syncPath, sync],
    api_network_only: [vitePath, vite],
    navigation_shell_ttl: [vitePath, vite],
    principal_bound_snapshot: [databasePath, database],
    ttl_bound_snapshot: [databasePath, database],
    legacy_actions_rejected: [databasePath, database],
    electron_adapter_disabled: [adapterPath, adapter],
    offline_read_only_ui: [bannerPath, banner],
    online_required_copy: [localePath, localeSource],
    no_replay_copy: [localePath, localeSource],
  };
  for (const [name, passed] of Object.entries(guards)) {
    if (!passed) {
      const [file, source] = guardFiles[name];
      findings.push(finding('WEB_GUARD_MISSING', file, lineOf(source, name), `${name} is not proven by the checked source.`));
    }
  }

  const localeFiles = fs.readdirSync(path.join(rootDir, 'frontend/src/i18n/locales'))
    .filter((name) => name.endsWith('.json'))
    .sort();
  for (const fileName of localeFiles) {
    const relativePath = `frontend/src/i18n/locales/${fileName}`;
    const source = readText(rootDir, relativePath);
    const parsed = readJson(rootDir, relativePath);
    const offlineBody = parsed?.updatePrompt?.offlineBody;
    if (isBroadOfflineUpdateClaim(offlineBody)) {
      findings.push(finding(
        'UNVERIFIED_WEB_PUBLIC_CLAIM',
        relativePath,
        lineOf(source, '"offlineBody"'),
        'updatePrompt.offlineBody claims broad offline operation; narrow it to shell/read-only behavior before advertising the matrix.',
      ));
    }
  }
  return guards;
}

function checkNativeEvidence(rootDir, warnings) {
  const schemaPath = 'mobile/src/database/schema.ts';
  const schema = readText(rootDir, schemaPath);
  const createPath = 'mobile/src/screens/CreateWorkOrderScreen.tsx';
  const create = readText(rootDir, createPath);
  const photoPath = 'mobile/src/components/PhotoCapture.tsx';
  const photo = readText(rootDir, photoPath);
  const syncPath = 'mobile/src/services/sync.ts';
  const sync = readText(rootDir, syncPath);
  const netInfoPath = 'mobile/src/services/sync.ts';
  const authPath = 'mobile/src/services/auth.ts';
  const auth = readText(rootDir, authPath);

  const evidence = {
    local_work_order_mutation: /tableSchema\(\{\s*name: 'work_orders'/.test(schema) && /database\.write/.test(create),
    network_work_order_sync: /syncWorkOrders/.test(sync) && /api\.(post|patch)\(['"]\/work-orders/.test(sync),
    local_photo_capture: /tableSchema\(\{\s*name: 'photos'/.test(schema) && /database\.get<Photo>\('photos'\)/.test(photo),
    network_photo_sync: /syncPhotos/.test(sync) && /api\.post\(['"]\/uploads\/photos/.test(sync),
    reconnect_retry: /NetInfo\.addEventListener/.test(sync) && /triggerSync\(\)/.test(sync),
    secure_auth_tokens: /expo-secure-store/.test(auth) && /SecureStore\.(set|get)ItemAsync/.test(auth),
  };

  if (!/encryptionKey|encrypted|sqlcipher|cipher/i.test(schema)) {
    warnings.push(warning('NATIVE_ENCRYPTION_UNVERIFIED', schemaPath, 0, 'WatermelonDB evidence does not prove encrypted local records.'));
  }
  if (!/clientMutationId|baseVersion|authorizationVersion|conflict.*protocol/i.test(sync)) {
    warnings.push(warning('NATIVE_CONFLICT_PROTOCOL_UNVERIFIED', syncPath, 0, 'Native sync shows legacy last-write-wins behavior, not the full versioned conflict protocol.'));
  }
  warnings.push(warning('NATIVE_RUNTIME_NOT_RUN', netInfoPath, 0, 'No device/emulator, encrypted-storage, or network transition run was authorized.'));
  return evidence;
}

function auditOfflineClaims(rootDir = DEFAULT_ROOT) {
  const findings = [];
  const warnings = [];
  const matrix = parseMatrix(rootDir);
  const webGuards = checkWebGuards(rootDir, findings);
  const nativeEvidence = checkNativeEvidence(rootDir, warnings);
  const webGuardPass = Object.values(webGuards).every(Boolean);
  const nativeMutationPass = nativeEvidence.local_work_order_mutation
    && nativeEvidence.network_work_order_sync
    && nativeEvidence.local_photo_capture
    && nativeEvidence.network_photo_sync;
  if (!webGuardPass) findings.push(finding('WEB_GUARD_INCOMPLETE', 'frontend', 0, 'One or more browser boundaries are not proven.'));
  if (!nativeMutationPass) findings.push(finding('NATIVE_MUTATION_EVIDENCE_MISSING', 'mobile', 0, 'Native mutation evidence is incomplete.'));
  return {
    schema_version: 1,
    kind: 'offline-support-claims',
    status: findings.length > 0 ? 'BLOCKED_UNVERIFIED_CLAIMS' : 'PASS_STATIC_GUARDS',
    generated_at: new Date().toISOString(),
    external_runtime: 'NOT_RUN',
    matrix,
    web_guards: webGuards,
    native_evidence: nativeEvidence,
    findings,
    warnings,
    safety: {
      secrets_logged: false,
      raw_addresses_logged: false,
      auth_tokens_logged: false,
      external_mutations: false,
    },
  };
}

function failedEvidence(reason) {
  return {
    schema_version: 1,
    kind: 'offline-support-claims',
    status: 'FAILED_GUARD',
    reason,
    generated_at: new Date().toISOString(),
    external_runtime: 'NOT_RUN',
    findings: [],
    warnings: [],
    safety: {
      secrets_logged: false,
      raw_addresses_logged: false,
      auth_tokens_logged: false,
      external_mutations: false,
    },
  };
}

function main(argv = process.argv.slice(2)) {
  try {
    const { help, rootDir } = parseArguments(argv);
    if (help) return 0;
    const evidence = auditOfflineClaims(rootDir);
    process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
    return evidence.status === 'PASS_STATIC_GUARDS' ? 0 : 1;
  } catch (error) {
    const evidence = failedEvidence(error instanceof SourceReadError ? 'SOURCE_READ_FAILED' : 'ARGUMENT_INVALID');
    process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
    return 1;
  }
}

if (require.main === module) process.exitCode = main();

module.exports = {
  auditOfflineClaims,
  isBroadOfflineUpdateClaim,
  main,
  parseMatrix,
};
