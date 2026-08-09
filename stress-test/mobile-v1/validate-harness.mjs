#!/usr/bin/env node

import { readFile } from 'node:fs/promises';

const base = new URL('./', import.meta.url);
const [script, runner, schema, reconciliationSchema, dnsReceiptSchema, reconciliationValidator, analyzer, credentialContract, targetGuard] = await Promise.all([
  readFile(new URL('mobile-capacity.js', base), 'utf8'),
  readFile(new URL('run.sh', base), 'utf8'),
  readFile(new URL('credentials.schema.json', base), 'utf8'),
  readFile(new URL('reconciliation.schema.json', base), 'utf8'),
  readFile(new URL('dns-resolution-receipt.schema.json', base), 'utf8'),
  readFile(new URL('validate-reconciliation.mjs', base), 'utf8'),
  readFile(new URL('analyze-summary.mjs', base), 'utf8'),
  readFile(new URL('credential-contract.mjs', base), 'utf8'),
  readFile(new URL('target-guard.mjs', base), 'utf8'),
]);
JSON.parse(schema);
JSON.parse(reconciliationSchema);
JSON.parse(dnsReceiptSchema);
const required = [
  ['25k session target', /SESSION_TARGET\s*=\s*25000/],
  ['5k reconnect target', /RECONNECTS_PER_MINUTE\s*=\s*5000/],
  ['distributed acknowledgement', /I_ACKNOWLEDGE_25K_SYNTHETIC_SESSIONS/],
  ['synthetic-only credential guard', /syntheticOnly\s*!==\s*true/],
  ['known production target deny', /FORBIDDEN_TARGETS/],
  ['known production IP deny', /86\.105\.4\.3/],
  ['owner-approved exact origin', /NERYTH_APPROVED_NON_PRODUCTION_ORIGIN/],
  ['remote-load acknowledgement', /I_ACKNOWLEDGE_SYNTHETIC_NON_PRODUCTION_ONLY/],
  ['cross-scope counter', /mobile_scope_violations/],
  ['duplicate counter', /mobile_duplicate_events/],
  ['bounded Retry-After', /retryAfter\s*>\s*300/],
  ['company assertion', /change\.companyId\s*===\s*account\.companyId/],
  ['facility assertion', /change\.facilityId\s*===\s*facilityId/],
  ['Socket.IO auth payload', /JSON\.stringify\(\{ accessToken: account\.accessToken \}\)/],
  ['Socket.IO websocket transport', /transport=websocket/],
  ['per-tenant tag', /tenant:\s*account\.tenantAlias/],
  ['run, code, config, tool, target, and segment marker', /mobile_run_marker.*run_identity/s],
  ['disjoint session credentials', /sessionAccounts/],
  ['disjoint reconnect credentials', /reconnectAccounts/],
  ['Socket.IO subscription acknowledgement', /mobile_ws_subscribe_acks/],
  ['closed subscription acknowledgement', /acknowledgementKeys\.join\(','\)\s*===\s*'ok,recordId,topic'/],
  ['expected realtime deliveries', /mobile_realtime_expected_events/],
  ['globally unique expected event IDs', /expected realtime event IDs must be globally unique/],
  ['connection-bound reconnect schedule', /missing connection-bound realtime event ID/],
  ['reconnect-specific accepted metric', /mobile_reconnect_ws_accepted/],
  ['reconnect-specific subscribe metric', /mobile_reconnect_subscribe_acks/],
  ['reconnect-specific event metric', /mobile_reconnect_expected_events/],
  ['separate pool tenant balancing', /\[\['session', sessionAccounts\], \['reconnect', reconnectAccounts\]\]/],
  ['cross-reconnect duplicate key', /seenRealtimeDeliveries/],
  ['zero dropped iterations', /dropped_iterations:\s*\['count==0'\]/],
  ['HTTP read latency budget', /http_req_duration\{endpoint:mobile_me\}/],
  ['websocket connect latency budget', /mobile_ws_connect_latency/],
  ['immutable 15-minute session hold', /SESSION_HOLD_SECONDS\s*=\s*IS_DISTRIBUTED\s*\?\s*900/],
  ['session-only held duration evidence', /mobile_session_ws_duration:\s*\['min>899000'\]/],
  ['reconnect-only duration evidence', /mobile_reconnect_ws_duration:\s*\['p\(95\)<5000'\]/],
  ['minimum HTTP acceptance', /MIN_HTTP_ACCEPTANCE\s*=\s*0\.99/],
  ['exact realtime protocol version', /payload\.protocolVersion\s*!==\s*PROTOCOL_VERSION/],
  ['realtime event type allowlist', /AUTHORIZATION_CHANGED.*DEVICE_REVOKED.*KILL_SWITCH_CHANGED/],
  ['deep-link record UUID validation', /UUID\.test\(hint\?\.recordId/],
  ['capacity event forbids deep-link locator', /payload\.deepLinkHint\s*!==\s*undefined\) scopeViolations/],
];
const harnessSource = `${script}\n${credentialContract}\n${targetGuard}`;
const errors = required.filter(([, pattern]) => !pattern.test(harnessSource)).map(([name]) => `missing ${name}`);
if (/\?(?:accessToken|token)=/i.test(script)) errors.push('token appears in a URL query');
if (!/distributed credentials must live outside the repository/.test(runner)) errors.push('runner does not keep distributed credentials outside repository');
if (!/CREDS_REAL="\$\(realpath/.test(runner) || !/RESULT_DIR_REAL="\$\(realpath/.test(runner)) errors.push('runner containment does not canonicalize credential/result paths');
if (!/credential file must not be group\/world accessible/.test(runner) || !/summary output must be a new non-symlink path/.test(runner)) errors.push('runner does not protect credential/result file types and permissions');
if (!/segmented execution requires an explicit positive/.test(runner)) errors.push('runner allows implicit per-segment evidence minima');
if (!/NERYTH_EXECUTION_IDENTITY_SHA256/.test(runner)) errors.push('runner does not bind execution segment and sequence into a digest marker');
if (!/NERYTH_COMMITTED_HARNESS_CONTRACT_SHA256/.test(runner) || !/git', \['-C', root, 'show'/.test(runner)) errors.push('runner does not bind executed harness bytes to git-show committed bytes');
if (!/NERYTH_DNS_RECEIPT_SHA256/.test(script) || !/external DNS resolution receipt digest mismatch/.test(script) || !/DNS resolution receipt must retain every ordered external-manual requirement/.test(targetGuard)) errors.push('remote DNS execution is not bound to external-manual resolution evidence');
if (!targetGuard.includes("replace(/\\.$/u, '')")) errors.push('target guard does not normalize terminal DNS root dots');
if (!/observedUniqueDeliveries must exactly match expectedDeliveries/.test(reconciliationValidator)) errors.push('reconciliation does not require exact unique event delivery');
if (!/summary digest mismatch/.test(reconciliationValidator)) errors.push('reconciliation does not bind raw summary digests');
if (!/git show <sourceCommit>:<contract file> committed bytes/.test(reconciliationValidator)) errors.push('reconciliation does not bind the harness digest to sourceCommit bytes');
if (!/EXTERNAL_MANUAL_VERIFIED/.test(reconciliationValidator) || !/collector verification receipt/.test(reconciliationValidator)) errors.push('collector provenance does not fail closed on the external-manual gate');
if (!/activeSessionSockets/.test(reconciliationValidator) || !/reconnect sockets cannot mask session loss/.test(reconciliationValidator)) errors.push('collector reconciliation does not partition held sessions from reconnect sockets');
if (!/mobile_http_accepted.*0\.99/s.test(analyzer)) errors.push('summary analyzer does not reject an all-backpressure HTTP run');
if (!/received no subscription acknowledgement/.test(analyzer)) errors.push('summary analyzer does not require per-tenant subscribe evidence');
if (errors.length) {
  console.error(`FAIL: harness contract has ${errors.length} issue(s):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}
console.log('PASS: guarded disjoint 25k sessions/5k reconnects-per-minute harness, git-show contract binding, externally reviewed collector provenance, subscribe/event/SLO/drop assertions, external credentials, and per-tenant metrics');
