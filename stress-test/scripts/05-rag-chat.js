// Official-manual RAG chat stress contract.
// Requires an authenticated disposable fixture with one indexed facility.

import http from 'k6/http';
import { check, sleep } from 'k6';
import exec from 'k6/execution';
import { Trend, Counter } from 'k6/metrics';
import {
  BASE_URL, HAS_TOKEN, RATE_LIMIT_ABORT_THRESHOLD, SUMMARY_TREND_STATS,
  commonHeaders, isRateLimited,
} from './lib/config.js';
import { metricFixed, metricValue } from './lib/summary.js';

const chatSuccessDuration = new Trend('chat_success_duration_ms');
const chatFailureDuration = new Trend('chat_failure_duration_ms');
const chatErrors = new Counter('chat_errors');
const chatRateLimited = new Counter('chat_rate_limited');
const forbiddenStatuses = new Counter('chat_forbidden_statuses');

const FACILITY_ID = __ENV.NERYTH_RAG_FACILITY_ID || '';
const RAG_VUS = parseInt(__ENV.RAG_VUS || '1');
const ITERATION_SLEEP_SECONDS = parseFloat(__ENV.RAG_ITERATION_SLEEP_SECONDS || '13');
const CASES = [
  {
    kind: 'answerable',
    message: 'For the Cummins Onan MDKBH, how many faults are retained in fault history?',
  },
  {
    kind: 'insufficient',
    message: 'What is the current retail replacement price in USD for an Alfa Laval MAB 206?',
  },
];

export const options = {
  scenarios: {
    rag_concurrent: {
      executor: 'constant-vus',
      vus: RAG_VUS,
      duration: __ENV.RAG_DURATION || '3m',
      tags: { scenario: 'rag' },
    },
  },
  thresholds: {
    http_req_failed: ['rate==0'],
    chat_errors: ['count==0'],
    chat_forbidden_statuses: ['count==0'],
    chat_success_duration_ms: ['p(95)<3000', 'max<3000'],
    chat_rate_limited: RATE_LIMIT_ABORT_THRESHOLD,
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
};

export function setup() {
  if (!HAS_TOKEN) {
    throw new Error('[rag] NERYTH_TEST_TOKEN is required.');
  }
  if (!FACILITY_ID) {
    throw new Error('[rag] NERYTH_RAG_FACILITY_ID is required.');
  }
  if (RAG_VUS !== 1) {
    throw new Error('[rag] A single token supports only RAG_VUS=1.');
  }
  if (!Number.isFinite(ITERATION_SLEEP_SECONDS) || ITERATION_SLEEP_SECONDS < 13) {
    throw new Error('[rag] RAG_ITERATION_SLEEP_SECONDS must be at least 13.');
  }
  return { facilityId: FACILITY_ID };
}

export function classifyChatResponse(status, rawBody, kind) {
  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return { statusOk: status === 200, contractOk: false, semanticsOk: false };
  }
  const statusOk = status === 200;
  const contractOk = body.success === true &&
    body.data &&
    typeof body.data.content === 'string' &&
    body.data.content.trim().length > 0 &&
    Array.isArray(body.data.sources);
  const semanticsOk = contractOk && (
    kind === 'answerable'
      ? body.data.code !== 'INSUFFICIENT_EVIDENCE' && body.data.sources.length > 0
      : body.data.code === 'INSUFFICIENT_EVIDENCE' && body.data.sources.length === 0
  );
  return { statusOk, contractOk: Boolean(contractOk), semanticsOk: Boolean(semanticsOk) };
}

export default function (data) {
  const testCase = CASES[exec.scenario.iterationInTest % CASES.length];

  const payload = JSON.stringify({
    message: testCase.message,
    chatbotType: 'MANUAL',
    facilityId: data.facilityId,
  });

  const start = Date.now();
  const res = http.post(`${BASE_URL}/api/ai/chat`, payload, {
    headers: commonHeaders(),
    timeout: '30s',
    redirects: 0,
    tags: { endpoint: 'rag-chat', chatbot: 'MANUAL', case: testCase.kind, stage: 'rag' },
  });
  const duration = Date.now() - start;

  if (isRateLimited(res)) {
    chatRateLimited.add(1);
  }
  const forbidden = [400, 401, 403, 404, 429].indexOf(res.status) !== -1 || res.status >= 500;
  if (forbidden) forbiddenStatuses.add(1);
  const outcome = classifyChatResponse(res.status, res.body, testCase.kind);
  const successfulResponse = outcome.statusOk && outcome.contractOk && outcome.semanticsOk;

  const ok = check(res, {
    'chat status 200': () => outcome.statusOk,
    'chat response contract': () => outcome.contractOk,
    'case semantics pass': () => outcome.semanticsOk,
    'chat <3s': (r) => r.timings.duration < 3000,
  });

  if (successfulResponse) {
    chatSuccessDuration.add(duration);
  } else {
    chatFailureDuration.add(duration);
  }
  if (!ok || forbidden) chatErrors.add(1);

  sleep(ITERATION_SLEEP_SECONDS);
}

export function handleSummary(data) {
  return {
    'stress-test/reports/05-rag-chat.json': JSON.stringify(data, null, 2),
    stdout: `
=== RAG CHAT STRESS SUMMARY ===
Total chats: ${metricFixed(data, 'iterations', 'count', 0)}
Failed: ${(metricValue(data, 'http_req_failed', 'rate') * 100).toFixed(2)}%
Successful chat p50/p95/max: ${metricFixed(data, 'chat_success_duration_ms', 'p(50)', 0)}ms / ${metricFixed(data, 'chat_success_duration_ms', 'p(95)', 0)}ms / ${metricFixed(data, 'chat_success_duration_ms', 'max', 0)}ms
Failed response p50/p95/max: ${metricFixed(data, 'chat_failure_duration_ms', 'p(50)', 0)}ms / ${metricFixed(data, 'chat_failure_duration_ms', 'p(95)', 0)}ms / ${metricFixed(data, 'chat_failure_duration_ms', 'max', 0)}ms
Chat errors: ${metricFixed(data, 'chat_errors', 'count', 0)}
Rate-limited: ${metricFixed(data, 'chat_rate_limited', 'count', 0)}
Forbidden statuses: ${metricFixed(data, 'chat_forbidden_statuses', 'count', 0)}
================================
`,
  };
}
