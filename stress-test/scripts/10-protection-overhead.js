import http from 'k6/http';
import { check } from 'k6';

import {
  BASE_URL, HAS_TOKEN, SUMMARY_TREND_STATS, boundedDuration, boundedInteger, commonHeaders,
} from './lib/config.js';
import { recordGoldenOutcome } from './lib/security-metrics.js';
import { metricFixed, standardTextSummary } from './lib/summary.js';

const RUN_LABEL = (__ENV.NERYTH_BENCHMARK_RUN || '').replace(/[^a-z0-9_-]/gi, '');
const COHORT = __ENV.NERYTH_BENCHMARK_COHORT || '';
const BUILD_SHA = __ENV.NERYTH_BUILD_SHA || '';
const DATASET_ID = __ENV.NERYTH_SECURITY_DATASET_ID || '';
const PROTECTION_REVISION = __ENV.NERYTH_PROTECTION_REVISION || '';
const PROTECTION_RPS = boundedInteger(__ENV.PROTECTION_RPS, 20, 1, 100, 'PROTECTION_RPS');
const PROTECTION_DURATION = boundedDuration(__ENV.PROTECTION_DURATION, '2m', 600, 'PROTECTION_DURATION');
const goldenReads = [
  { category: 'core-read', path: '/api/facilities' },
  { category: 'core-read', path: '/api/work-orders?limit=20' },
  { category: 'core-read', path: '/api/maintenance?limit=20' },
  { category: 'personnel', path: '/api/personnel?limit=20' },
  { category: 'inventory', path: '/api/inventory?limit=20' },
  { category: 'procurement', path: '/api/purchase-orders?limit=20' },
  { category: 'documents', path: '/api/manuals?limit=20' },
  { category: 'reports', path: '/api/reports' },
];

export const options = {
  scenarios: {
    golden_traffic: {
      executor: 'constant-arrival-rate',
      rate: PROTECTION_RPS,
      timeUnit: '1s',
      duration: PROTECTION_DURATION,
      preAllocatedVUs: 12,
      maxVUs: 40,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.005'],
    golden_false_positives: ['count==0'],
    security_uncontrolled_5xx: ['count==0'],
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
  tags: { test: 'protection-overhead', cohort: COHORT || 'unset' },
};

export function setup() {
  if (!HAS_TOKEN) throw new Error('[protection-overhead] NERYTH_TEST_TOKEN is required.');
  if (!/^(control|candidate)-(?:[1-9]|[1-9][0-9])$/.test(RUN_LABEL)) {
    throw new Error('[protection-overhead] NERYTH_BENCHMARK_RUN must be control-N or candidate-N.');
  }
  if (RUN_LABEL.split('-', 1)[0] !== COHORT || ['control', 'candidate'].indexOf(COHORT) === -1) {
    throw new Error('[protection-overhead] benchmark cohort must match the run label.');
  }
  if (!/^[a-f0-9]{40}$/.test(BUILD_SHA)) {
    throw new Error('[protection-overhead] NERYTH_BUILD_SHA must be an immutable full commit SHA.');
  }
  if (!/^security-dataset-[a-f0-9]{16,64}$/.test(DATASET_ID)) {
    throw new Error('[protection-overhead] a synthetic security dataset id is required.');
  }
  if (!/^protection-[a-z0-9][a-z0-9._-]{2,80}$/.test(PROTECTION_REVISION)) {
    throw new Error('[protection-overhead] a protection ruleset revision is required.');
  }
  return { runLabel: RUN_LABEL };
}

export default function () {
  const endpoint = goldenReads[(__ITER + __VU) % goldenReads.length];
  const response = http.get(BASE_URL + endpoint.path, {
    headers: commonHeaders(),
    redirects: 0,
    tags: { endpoint: endpoint.category, stage: 'golden' },
  });
  const accepted = recordGoldenOutcome(response, [200]);
  check(response, { 'golden request accepted': function () { return accepted; } });
}

export function handleSummary(data) {
  data.neryth = {
    buildSha: BUILD_SHA,
    cohort: COHORT,
    datasetId: DATASET_ID,
    goldenFlowCoverage: 'readonly-baseline',
    protectionRevision: PROTECTION_REVISION,
    requestedRps: PROTECTION_RPS,
    runLabel: RUN_LABEL,
    serverMetrics: {
      backendCpuPercent: Number(__ENV.NERYTH_BACKEND_CPU_PERCENT || 'NaN'),
      backendRssMb: Number(__ENV.NERYTH_BACKEND_RSS_MB || 'NaN'),
      originRequests: Number(__ENV.NERYTH_ORIGIN_REQUESTS || 'NaN'),
    },
  };
  return {
    ['reports/security/raw/' + RUN_LABEL + '.json']: JSON.stringify(data, null, 2),
    stdout: standardTextSummary(data, 'PROTECTION OVERHEAD ' + RUN_LABEL, true) +
      'Golden false positives: ' + metricFixed(data, 'golden_false_positives', 'count', 0) + '\n',
  };
}
