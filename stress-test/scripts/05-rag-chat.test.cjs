const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const sourcePath = path.join(__dirname, '05-rag-chat.js');

test('RAG stress requires authentication and a concrete facility without a skip path', () => {
  const source = fs.readFileSync(sourcePath, 'utf8');
  assert.match(source, /NERYTH_RAG_FACILITY_ID/);
  assert.match(source, /NERYTH_TEST_TOKEN is required/);
  assert.match(source, /NERYTH_RAG_FACILITY_ID is required/);
  assert.match(source, /facilityId:\s*data\.facilityId/);
  assert.doesNotMatch(source, /return\s*\{\s*skip:\s*true/);
});

test('RAG stress alternates deterministic answerable and insufficient-evidence cases', () => {
  const source = fs.readFileSync(sourcePath, 'utf8');
  assert.match(source, /Cummins Onan MDKBH/);
  assert.match(source, /retail replacement price/);
  assert.match(source, /iterationInTest\s*%\s*CASES\.length/);
  assert.match(source, /chatbotType:\s*['"]MANUAL['"]/);
  assert.match(source, /code\s*!==\s*['"]INSUFFICIENT_EVIDENCE['"]/);
  assert.match(source, /code\s*===\s*['"]INSUFFICIENT_EVIDENCE['"]/);
  assert.match(source, /sources\.length\s*===\s*0/);
  assert.match(source, /sources\.length\s*>\s*0/);
  assert.doesNotMatch(source, /Math\.random/);
});

test('RAG stress treats every specified error status as failure and locks the 3s target', () => {
  const source = fs.readFileSync(sourcePath, 'utf8');
  assert.match(source, /\[400,\s*401,\s*403,\s*404,\s*429\]/);
  assert.match(source, /res\.status\s*>=\s*500/);
  assert.match(source, /forbiddenStatuses\.add\(1\)/);
  assert.match(source, /http_req_failed:\s*\[['"]rate==0['"]\]/);
  assert.match(source, /chat_errors:\s*\[['"]count==0['"]\]/);
  assert.match(source, /p\(95\)<3000/);
  assert.match(source, /max<3000/);
  assert.match(source, /Successful chat p50\/p95\/max/);
  assert.doesNotMatch(source, /p\(95\)<15000|status\s*<\s*500/);
});

test('only valid 200 semantic successes enter the success latency trend', () => {
  const source = fs.readFileSync(sourcePath, 'utf8');
  assert.match(source, /new Trend\(['"]chat_success_duration_ms['"]\)/);
  assert.match(source, /new Trend\(['"]chat_failure_duration_ms['"]\)/);
  assert.match(source, /classifyChatResponse/);
  assert.match(source, /if\s*\(successfulResponse\)\s*\{\s*chatSuccessDuration\.add\(duration\)/s);
  assert.match(source, /else\s*\{\s*chatFailureDuration\.add\(duration\)/s);
  assert.doesNotMatch(source, /\bchatDuration\.add\(duration\)/);
  assert.doesNotMatch(source, /http_req_duration\{endpoint:rag-chat\}.*p\(95\)/);
});

test('fast 400 and 429 responses cannot enter the success latency population', () => {
  const source = fs.readFileSync(sourcePath, 'utf8');
  const functionStart = source.indexOf('export function classifyChatResponse');
  const functionEnd = source.indexOf('\n\nexport default function', functionStart);
  assert.notEqual(functionStart, -1);
  assert.notEqual(functionEnd, -1);

  const functionSource = source
    .slice(functionStart, functionEnd)
    .replace('export function', 'function');
  const classifyChatResponse = Function(
    `${functionSource}; return classifyChatResponse;`,
  )();
  const validAnswer = JSON.stringify({
    success: true,
    data: {
      content: 'The manual says the controller retains five faults.',
      sources: [{ documentId: 'manual-1' }],
    },
  });
  const isSuccess = (result) =>
    result.statusOk && result.contractOk && result.semanticsOk;

  assert.equal(isSuccess(classifyChatResponse(200, validAnswer, 'answerable')), true);
  assert.equal(isSuccess(classifyChatResponse(400, validAnswer, 'answerable')), false);
  assert.equal(isSuccess(classifyChatResponse(429, validAnswer, 'answerable')), false);
});

test('default single-user cadence stays within the 5 requests/minute anti-burst limit', () => {
  const source = fs.readFileSync(sourcePath, 'utf8');
  assert.match(source, /RAG_VUS\s*\|\|\s*['"]1['"]/);
  assert.match(source, /RAG_ITERATION_SLEEP_SECONDS\s*\|\|\s*['"]13['"]/);
  assert.match(source, /sleep\(ITERATION_SLEEP_SECONDS\)/);
  assert.match(source, /RAG_VUS\s*!==\s*1/);
  assert.match(source, /ITERATION_SLEEP_SECONDS\s*<\s*13/);
  assert.doesNotMatch(source, /RAG_VUS\s*\|\|\s*['"]10['"]/);
});

test('installed k6 accepts the authenticated facility-scoped scenario', () => {
  const result = spawnSync('k6', ['inspect', '--include-system-env-vars', sourcePath], {
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NERYTH_BASE_URL: 'http://127.0.0.1:43123',
      NERYTH_TEST_TOKEN: 'fixture.token.value',
      NERYTH_RAG_FACILITY_ID: 'fixture-facility-id',
    },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.doesNotMatch(result.stdout, /fixture\.token\.value/);
});
