#!/usr/bin/env node

import { readFile } from 'node:fs/promises';

const base = new URL('./', import.meta.url);
const [script, runner, schema] = await Promise.all([
  readFile(new URL('mobile-capacity.js', base), 'utf8'),
  readFile(new URL('run.sh', base), 'utf8'),
  readFile(new URL('credentials.schema.json', base), 'utf8'),
]);
JSON.parse(schema);
const required = [
  ['25k session target', /SESSION_TARGET\s*=\s*25000/],
  ['5k reconnect target', /RECONNECTS_PER_MINUTE\s*=\s*5000/],
  ['distributed acknowledgement', /I_ACKNOWLEDGE_25K_SYNTHETIC_SESSIONS/],
  ['synthetic-only credential guard', /syntheticOnly\s*!==\s*true/],
  ['known production target deny', /FORBIDDEN_TARGETS/],
  ['remote-load acknowledgement', /I_ACKNOWLEDGE_SYNTHETIC_NON_PRODUCTION_ONLY/],
  ['cross-scope counter', /mobile_scope_violations/],
  ['duplicate counter', /mobile_duplicate_events/],
  ['bounded Retry-After', /retryAfter\s*>\s*300/],
  ['company assertion', /change\.companyId\s*===\s*account\.companyId/],
  ['facility assertion', /change\.facilityId\s*===\s*facilityId/],
  ['Socket.IO auth payload', /JSON\.stringify\(\{ accessToken: account\.accessToken \}\)/],
  ['Socket.IO websocket transport', /transport=websocket/],
  ['per-tenant tag', /tenant:\s*account\.tenantAlias/],
];
const errors = required.filter(([, pattern]) => !pattern.test(script)).map(([name]) => `missing ${name}`);
if (/\?(?:accessToken|token)=/i.test(script)) errors.push('token appears in a URL query');
if (!/distributed credentials must live outside the repository/.test(runner)) errors.push('runner does not keep distributed credentials outside repository');
if (errors.length) {
  console.error(`FAIL: harness contract has ${errors.length} issue(s):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}
console.log('PASS: guarded 25k sessions/5k reconnects-per-minute harness contract, scope/duplicate/backpressure assertions, external credentials, and per-tenant metrics');
