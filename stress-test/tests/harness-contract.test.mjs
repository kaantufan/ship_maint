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
  for (const name of scenarioNames.filter((name) => name !== '05-rag-chat.js')) {
    const contents = await source(name);
    assert.doesNotMatch(contents, /status\s*<\s*500|status<500/, name);
    assert.match(contents, /expected status/, name);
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
