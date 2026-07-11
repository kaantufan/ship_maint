import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../scripts/lib/summary.js', import.meta.url), 'utf8');
const summaryModule = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const { durationSeconds, metricFixed, metricValue, standardTextSummary } = summaryModule;

test('missing metrics and percentiles safely fall back to zero', () => {
  const data = { metrics: {}, state: {} };

  assert.equal(metricValue(data, 'http_req_duration', 'p(99)'), 0);
  assert.equal(metricFixed(data, 'http_req_duration', 'p(99)', 0), '0');
  assert.equal(durationSeconds(data), 0);
  assert.doesNotThrow(() => standardTextSummary(data, 'EMPTY', true));
  assert.match(standardTextSummary(data, 'EMPTY', true), /p50\/p95\/p99: 0ms \/ 0ms \/ 0ms/);
});

test('summary formats emitted k6 percentiles', () => {
  const data = {
    state: { testRunDurationMs: 1500 },
    metrics: {
      iterations: { values: { count: 3 } },
      http_reqs: { values: { count: 12, rate: 8 } },
      http_req_failed: { values: { rate: 0.25 } },
      http_req_duration: { values: { 'p(50)': 10.4, 'p(95)': 20.6, 'p(99)': 30.2 } },
      vus_max: { values: { max: 2 } },
      checks: { values: { rate: 0.75 } },
    },
  };

  const summary = standardTextSummary(data, 'LOAD', true);
  assert.match(summary, /Duration: 1\.5s/);
  assert.match(summary, /Failed: 25\.00%/);
  assert.match(summary, /p50\/p95\/p99: 10ms \/ 21ms \/ 30ms/);
  assert.match(summary, /Checks pass: 75\.0%/);
});
