#!/usr/bin/env node

import { readFile } from 'node:fs/promises';

const summaryPath = process.argv[2];
if (!summaryPath) {
  console.error('Usage: analyze-summary.mjs SUMMARY.json');
  process.exit(2);
}
const summary = JSON.parse(await readFile(summaryPath, 'utf8'));
const metrics = summary.metrics ?? {};
const errors = [];
const counter = (name) => Number(metrics[name]?.values?.count ?? 0);

for (const metric of ['mobile_scope_violations', 'mobile_duplicate_events', 'mobile_malformed_backpressure', 'mobile_unexpected_responses']) {
  if (counter(metric) !== 0) errors.push(`${metric} must be zero, received ${counter(metric)}`);
}

const attempts = new Map();
const accepted = new Map();
for (const [name, metric] of Object.entries(metrics)) {
  let match = name.match(/^mobile_ws_attempts\{tenant:([^}]+)\}$/);
  if (match) attempts.set(match[1], Number(metric.values?.count ?? 0));
  match = name.match(/^mobile_ws_accepted\{tenant:([^}]+)\}$/);
  if (match) accepted.set(match[1], Number(metric.values?.count ?? 0));
}
if (attempts.size === 0) errors.push('per-tenant attempt submetrics are missing');
const ratios = [];
for (const [tenant, attemptCount] of attempts) {
  if (attemptCount <= 0) errors.push(`${tenant} received no attempts`);
  ratios.push(attemptCount > 0 ? (accepted.get(tenant) ?? 0) / attemptCount : 0);
}
const attemptValues = [...attempts.values()];
const attemptSpread = attemptValues.length > 0 ? Math.max(...attemptValues) / Math.max(1, Math.min(...attemptValues)) - 1 : Infinity;
const acceptanceSpread = ratios.length > 0 ? Math.max(...ratios) - Math.min(...ratios) : Infinity;
const maxAttemptSpread = Number(process.env.NERYTH_MAX_TENANT_ATTEMPT_SPREAD ?? 0.05);
const maxAcceptanceSpread = Number(process.env.NERYTH_MAX_TENANT_ACCEPTANCE_SPREAD ?? 0.10);
if (attemptSpread > maxAttemptSpread) errors.push(`tenant attempt spread ${attemptSpread.toFixed(4)} exceeds ${maxAttemptSpread}`);
if (acceptanceSpread > maxAcceptanceSpread) errors.push(`tenant acceptance-ratio spread ${acceptanceSpread.toFixed(4)} exceeds ${maxAcceptanceSpread}`);

if (errors.length) {
  console.error(`FAIL: sanitized load summary has ${errors.length} issue(s):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}
console.log(`PASS: zero scope/duplicate/malformed/unexpected counters; ${attempts.size} tenant(s), attempt spread ${attemptSpread.toFixed(4)}, acceptance spread ${acceptanceSpread.toFixed(4)}`);
