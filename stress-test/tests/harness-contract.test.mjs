import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../scripts/', import.meta.url);
const scenarioNames = [
  '01-smoke.js',
  '02-load.js',
  '03-stress.js',
  '04-spike.js',
  '05-rag-chat.js',
  '06-multi-tenant.js',
  '07-edge-abuse.js',
  '08-auth-abuse.js',
  '09-resource-exhaustion.js',
  '10-protection-overhead.js',
];

async function source(name) {
  return readFile(new URL(name, root), 'utf8');
}

test('work-order reads use the mounted kebab-case route', async () => {
  const sources = await Promise.all([
    source('lib/auth.js'),
    source('06-multi-tenant.js'),
  ]);

  for (const contents of sources) {
    assert.doesNotMatch(contents, /\/api\/workOrders/);
    assert.match(contents, /\/api\/work-orders/);
  }
});

test('scenarios request all percentiles used by summaries', async () => {
  for (const name of scenarioNames) {
    assert.match(await source(name), /summaryTrendStats:\s*SUMMARY_TREND_STATS/, name);
  }
});

test('read scenarios reject loose less-than-500 checks', async () => {
  for (const name of scenarioNames.filter((name) => ![
    '05-rag-chat.js',
    '07-edge-abuse.js',
    '08-auth-abuse.js',
    '09-resource-exhaustion.js',
  ].includes(name))) {
    const contents = await source(name);
    assert.doesNotMatch(contents, /status\s*<\s*500|status<500/, name);
    if (name === '10-protection-overhead.js') {
      assert.match(contents, /recordGoldenOutcome\(response, \[200\]\)/, name);
    } else {
      assert.match(contents, /expected status/, name);
    }
  }
});

test('attack scenarios never attach the authenticated golden-traffic token', async () => {
  for (const name of ['07-edge-abuse.js', '08-auth-abuse.js', '09-resource-exhaustion.js']) {
    const contents = await source(name);
    assert.match(contents, /publicProbeHeaders/);
    assert.doesNotMatch(contents, /commonHeaders\(/);
  }
});

test('security scenarios are bounded and carry explicit fail-closed metrics', async () => {
  for (const name of ['07-edge-abuse.js', '08-auth-abuse.js', '09-resource-exhaustion.js']) {
    const contents = await source(name);
    assert.match(contents, /NERYTH_SECURITY_RUN_ID/);
    assert.match(contents, /security_uncontrolled_5xx/);
    assert.match(contents, /bounded(?:Duration|Integer)/);
  }
});

test('authenticated scenarios unwrap the API data envelope and fail closed', async () => {
  const auth = await source('lib/auth.js');
  const multiTenant = await source('06-multi-tenant.js');

  assert.match(auth, /b\.data \|\| b\.user/);
  assert.match(multiTenant, /body\.data \|\| body\.user/);
  assert.match(multiTenant, /must contain at least two tokens/);
  assert.doesNotMatch(multiTenant, /return \{ skip: true/);
});
