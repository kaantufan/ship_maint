import assert from 'node:assert/strict';
import test from 'node:test';

import { compareSecurityPerformance, renderReport } from './performance-compare.mjs';

function run(label, overrides = {}) {
  return {
    file: `${label}.json`,
    json: {
      neryth: {
        buildSha: 'a'.repeat(40),
        cohort: label.split('-', 1)[0],
        datasetId: 'security-dataset-1234567890abcdef',
        goldenFlowCoverage: 'readonly-baseline',
        protectionRevision: label.startsWith('control-') ? 'protection-control-v1' : 'protection-candidate-v1',
        requestedRps: 20,
        runLabel: label,
        serverMetrics: { backendCpuPercent: 40, backendRssMb: 500 },
      },
      metrics: {
        http_req_duration: { values: { 'p(50)': 50, 'p(95)': 100, 'p(99)': 200 } },
        http_reqs: { values: { count: 1_000, rate: 20 } },
        golden_false_positives: { values: { count: 0 } },
        security_uncontrolled_5xx: { values: { count: 0 } },
        ...overrides,
      },
    },
  };
}

test('requires five summaries for each A/B cohort', () => {
  assert.throws(() => compareSecurityPerformance([run('control-1'), run('candidate-1')]), /five control/);
});

test('holds missing attack and full golden-flow evidence while passing bounded performance deltas', () => {
  const runs = [];
  for (let index = 1; index <= 5; index += 1) {
    runs.push(run(`control-${index}`));
    runs.push(run(`candidate-${index}`, {
      http_req_duration: { values: { 'p(50)': 52, 'p(95)': 104, 'p(99)': 210 } },
      http_reqs: { values: { count: 1_000, rate: 19.5 } },
    }));
  }
  const result = compareSecurityPerformance(runs);
  assert.deepEqual(result.gates.map(({ status }) => status), ['HOLD', 'HOLD', 'PASS']);
  assert.match(renderReport(result), /G8 Availability \| \*\*HOLD\*\*/);
});

test('fails the performance gate when candidate latency and throughput exceed budgets', () => {
  const runs = [];
  for (let index = 1; index <= 5; index += 1) {
    runs.push(run(`control-${index}`));
    runs.push(run(`candidate-${index}`, {
      http_req_duration: { values: { 'p(50)': 100, 'p(95)': 160, 'p(99)': 350 } },
      http_reqs: { values: { count: 1_000, rate: 15 } },
    }));
  }
  assert.equal(compareSecurityPerformance(runs).gates[2].status, 'FAIL');
});
