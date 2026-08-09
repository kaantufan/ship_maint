#!/usr/bin/env node

import { readFile } from 'node:fs/promises';

const summaryPath = process.argv[2];
const profile = process.argv[3] ?? 'dry-run';
if (!summaryPath || !['dry-run', 'distributed'].includes(profile)) {
  console.error('Usage: analyze-summary.mjs SUMMARY.json dry-run|distributed');
  process.exit(2);
}

const summary = JSON.parse(await readFile(summaryPath, 'utf8'));
const metrics = summary.metrics ?? {};
const errors = [];
const counter = (name) => Number(metrics[name]?.values?.count ?? 0);
const rate = (name) => Number(metrics[name]?.values?.rate ?? Number.NaN);
const percentile95 = (name) => Number(metrics[name]?.values?.['p(95)'] ?? Number.NaN);
const minimum = (name) => Number(metrics[name]?.values?.min ?? Number.NaN);
const requiredPositiveInteger = (name, fallback) => {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1) errors.push(`${name} must be a positive integer`);
  return value;
};
const distributed = profile === 'distributed';
const minWsAccepted = requiredPositiveInteger('NERYTH_MIN_WS_ACCEPTED', distributed ? 100000 : 3);
const minSubscribeAcks = requiredPositiveInteger('NERYTH_MIN_SUBSCRIBE_ACKS', minWsAccepted);
const minRealtimeDeliveries = requiredPositiveInteger('NERYTH_MIN_REALTIME_DELIVERIES', minWsAccepted);
const minReconnectAttempts = requiredPositiveInteger('NERYTH_MIN_RECONNECT_ATTEMPTS', distributed ? 75000 : 2);
const minRunDurationMinutes = requiredPositiveInteger('NERYTH_MIN_RUN_DURATION_MINUTES', distributed ? 15 : 1);

for (const metric of [
  'mobile_scope_violations',
  'mobile_duplicate_events',
  'mobile_malformed_backpressure',
  'mobile_unexpected_responses',
  'mobile_unexpected_realtime_events',
]) {
  if (counter(metric) !== 0) errors.push(`${metric} must be zero, received ${counter(metric)}`);
}

const minimumCounts = [
  ['mobile_ws_accepted', minWsAccepted],
  ['mobile_ws_subscribe_acks', minSubscribeAcks],
  ['mobile_realtime_expected_events', minRealtimeDeliveries],
  ['mobile_reconnect_attempts', minReconnectAttempts],
  ['mobile_reconnect_ws_accepted', minReconnectAttempts],
  ['mobile_reconnect_subscribe_acks', minReconnectAttempts],
  ['mobile_reconnect_expected_events', minReconnectAttempts],
];
for (const [metric, minimum] of minimumCounts) {
  if (counter(metric) < minimum) errors.push(`${metric} must be at least ${minimum}, received ${counter(metric)}`);
}

for (const metric of ['mobile_http_accepted', 'mobile_ws_subscribe_success']) {
  const value = rate(metric);
  if (!Number.isFinite(value) || value < 0.99) errors.push(`${metric} rate must be at least 0.99, received ${Number.isFinite(value) ? value : 'missing'}`);
}
if (counter('dropped_iterations') !== 0) errors.push(`dropped_iterations must be zero, received ${counter('dropped_iterations')}`);
if (distributed) {
  const durationMs = Number(summary?.state?.testRunDurationMs ?? Number.NaN);
  if (!Number.isFinite(durationMs) || durationMs < minRunDurationMinutes * 60_000) errors.push(`testRunDurationMs must cover at least ${minRunDurationMinutes} minute(s), received ${Number.isFinite(durationMs) ? durationMs : 'missing'}`);
  const heldSessionMinimum = minimum('mobile_session_ws_duration');
  if (!Number.isFinite(heldSessionMinimum) || heldSessionMinimum <= 899000) errors.push(`mobile_session_ws_duration min must exceed 899000 ms, received ${Number.isFinite(heldSessionMinimum) ? heldSessionMinimum : 'missing'}`);
  const reconnectP95 = percentile95('mobile_reconnect_ws_duration');
  if (!Number.isFinite(reconnectP95) || reconnectP95 >= 5000) errors.push(`mobile_reconnect_ws_duration p(95) must be below 5000 ms, received ${Number.isFinite(reconnectP95) ? reconnectP95 : 'missing'}`);
}

for (const [metric, budget] of [
  ['http_req_duration{endpoint:mobile_me}', 400],
  ['http_req_duration{endpoint:mobile_changes}', 400],
  ['mobile_ws_connect_latency', 2000],
]) {
  const value = percentile95(metric);
  if (!Number.isFinite(value) || value >= budget) errors.push(`${metric} p(95) must be below ${budget} ms, received ${Number.isFinite(value) ? value : 'missing'}`);
}

const attempts = new Map();
const accepted = new Map();
const subscribed = new Map();
const deliveries = new Map();
const reconnectAttemptByTenant = new Map();
const reconnectAcceptedByTenant = new Map();
const reconnectSubscribedByTenant = new Map();
const reconnectDeliveriesByTenant = new Map();
for (const [name, metric] of Object.entries(metrics)) {
  let match = name.match(/^mobile_ws_attempts\{tenant:([^}]+)\}$/);
  if (match) attempts.set(match[1], Number(metric.values?.count ?? 0));
  match = name.match(/^mobile_ws_accepted\{tenant:([^}]+)\}$/);
  if (match) accepted.set(match[1], Number(metric.values?.count ?? 0));
  match = name.match(/^mobile_ws_subscribe_acks\{tenant:([^}]+)\}$/);
  if (match) subscribed.set(match[1], Number(metric.values?.count ?? 0));
  match = name.match(/^mobile_realtime_expected_events\{tenant:([^}]+)\}$/);
  if (match) deliveries.set(match[1], Number(metric.values?.count ?? 0));
  match = name.match(/^mobile_reconnect_attempts\{tenant:([^}]+)\}$/);
  if (match) reconnectAttemptByTenant.set(match[1], Number(metric.values?.count ?? 0));
  match = name.match(/^mobile_reconnect_ws_accepted\{tenant:([^}]+)\}$/);
  if (match) reconnectAcceptedByTenant.set(match[1], Number(metric.values?.count ?? 0));
  match = name.match(/^mobile_reconnect_subscribe_acks\{tenant:([^}]+)\}$/);
  if (match) reconnectSubscribedByTenant.set(match[1], Number(metric.values?.count ?? 0));
  match = name.match(/^mobile_reconnect_expected_events\{tenant:([^}]+)\}$/);
  if (match) reconnectDeliveriesByTenant.set(match[1], Number(metric.values?.count ?? 0));
}
if (reconnectAttemptByTenant.size === 0) errors.push('per-tenant reconnect attempt submetrics are missing');
for (const [tenant, attemptCount] of reconnectAttemptByTenant) {
  if (attemptCount <= 0) errors.push(`${tenant} received no reconnect attempts`);
  if ((reconnectAcceptedByTenant.get(tenant) ?? 0) <= 0) errors.push(`${tenant} received no accepted reconnect websocket`);
  if ((reconnectSubscribedByTenant.get(tenant) ?? 0) <= 0) errors.push(`${tenant} received no reconnect subscription acknowledgement`);
  if ((reconnectDeliveriesByTenant.get(tenant) ?? 0) <= 0) errors.push(`${tenant} received no expected reconnect delivery`);
}
if (attempts.size === 0) errors.push('per-tenant attempt submetrics are missing');
const ratios = [];
for (const [tenant, attemptCount] of attempts) {
  const acceptedCount = accepted.get(tenant) ?? 0;
  if (attemptCount <= 0) errors.push(`${tenant} received no attempts`);
  if (acceptedCount <= 0) errors.push(`${tenant} received no accepted websocket`);
  if ((subscribed.get(tenant) ?? 0) <= 0) errors.push(`${tenant} received no subscription acknowledgement`);
  if ((deliveries.get(tenant) ?? 0) <= 0) errors.push(`${tenant} received no expected realtime delivery`);
  ratios.push(attemptCount > 0 ? acceptedCount / attemptCount : 0);
}
const attemptValues = [...attempts.values()];
const attemptSpread = attemptValues.length > 0 ? Math.max(...attemptValues) / Math.max(1, Math.min(...attemptValues)) - 1 : Infinity;
const acceptanceSpread = ratios.length > 0 ? Math.max(...ratios) - Math.min(...ratios) : Infinity;
const maxAttemptSpread = distributed ? 0.05 : Number(process.env.NERYTH_MAX_TENANT_ATTEMPT_SPREAD ?? 0.05);
const maxAcceptanceSpread = distributed ? 0.10 : Number(process.env.NERYTH_MAX_TENANT_ACCEPTANCE_SPREAD ?? 0.10);
if (!Number.isFinite(maxAttemptSpread) || maxAttemptSpread < 0 || maxAttemptSpread > 1) errors.push('NERYTH_MAX_TENANT_ATTEMPT_SPREAD must be between 0 and 1');
if (!Number.isFinite(maxAcceptanceSpread) || maxAcceptanceSpread < 0 || maxAcceptanceSpread > 1) errors.push('NERYTH_MAX_TENANT_ACCEPTANCE_SPREAD must be between 0 and 1');
if (attemptSpread > maxAttemptSpread) errors.push(`tenant attempt spread ${attemptSpread.toFixed(4)} exceeds ${maxAttemptSpread}`);
if (acceptanceSpread > maxAcceptanceSpread) errors.push(`tenant acceptance-ratio spread ${acceptanceSpread.toFixed(4)} exceeds ${maxAcceptanceSpread}`);

if (errors.length) {
  console.error(`FAIL: sanitized load summary has ${errors.length} issue(s):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}
console.log(`PASS: accepted HTTP/websocket/subscribe/event evidence meets minima; zero scope/duplicate/drop violations; ${attempts.size} tenant(s), attempt spread ${attemptSpread.toFixed(4)}, acceptance spread ${acceptanceSpread.toFixed(4)}`);
