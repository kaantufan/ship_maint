'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { dirname, join, resolve } = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

const mobileRoot = resolve(__dirname, '../..');
const fromMobile = createRequire(join(mobileRoot, 'package.json'));
const queryString = fromMobile('query-string');

function parse(value, options) {
  return { ...queryString.parse(value, options) };
}

test('router keeps query-string 7 and resolves the reviewed decoder through its own dependency', () => {
  const fromQuery = createRequire(fromMobile.resolve('query-string'));
  const decoderEntry = fromQuery.resolve('decode-uri-component');
  const decoderPackage = JSON.parse(readFileSync(join(dirname(decoderEntry), 'package.json'), 'utf8'));
  assert.equal(decoderPackage.version, '0.5.1');
  assert.equal(fromMobile('query-string/package.json').version, '7.1.3');
  assert.match(fromMobile('expo-router/package.json').version, /^57\./u);
  assert.equal(typeof fromQuery('decode-uri-component').default, 'function');
});

test('CommonJS query parsing preserves Unicode, spaces, escaped delimiters and duplicate keys', () => {
  assert.deepEqual(parse('name=%C4%B0stanbul&emoji=%F0%9F%9A%A2&x=a+b%2Bc&x=pump%2F01'), {
    name: 'İstanbul', emoji: '🚢', x: ['a b+c', 'pump/01'],
  });
  assert.deepEqual(parse('flag&empty=&n=1.25&enabled=true', { parseNumbers: true, parseBooleans: true }), {
    flag: null, empty: '', n: 1.25, enabled: true,
  });
  assert.deepEqual(parse('x=%41+%FF', { decode: false }), { x: '%41+%FF' });
});

test('partial UTF-8 stays literal or uses established replacement behavior without throwing', () => {
  for (const [encoded, expected] of [
    ['%', '%'], ['%G0', '%G0'], ['%FF', '%FF'], ['%C2', '\uFFFD'],
    ['%FE%FF', '\uFFFD\uFFFD'], ['%FF%FE', '\uFFFD\uFFFD'],
    ['%E2%82%AC%FF%41', '€%FFA'], ['%C0%AF', '%C0%AF'],
    ['%ED%A0%80', '%ED%A0%80'], ['%F4%90%80%80', '%F4%90%80%80'],
    ['%00', '\0'], ['%252F', '%2F'],
  ]) assert.deepEqual(parse(`q=${encoded}`), { q: expected });
});

test('array options, URL fragments and stringify keep the router query contract', () => {
  assert.deepEqual(parse('x[]=1&x[]=2', { arrayFormat: 'bracket' }), { x: ['1', '2'] });
  assert.deepEqual(parse('x=1|2', { arrayFormat: 'separator', arrayFormatSeparator: '|' }), { x: ['1', '2'] });
  const parsed = queryString.parseUrl('neryth://work/item?name=%C4%B0stanbul#review', { parseFragmentIdentifier: true });
  assert.equal(parsed.url, 'neryth://work/item');
  assert.deepEqual({ ...parsed.query }, { name: 'İstanbul' });
  assert.equal(parsed.fragmentIdentifier, 'review');
  assert.equal(queryString.stringify({ name: 'İstanbul', space: 'a b+c' }), 'name=%C4%B0stanbul&space=a%20b%2Bc');
});

test('malformed percent-encoded input terminates in a bounded child process', () => {
  const child = spawnSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const query = require(${JSON.stringify(fromMobile.resolve('query-string'))});
    for (const repetitions of [100, 1000, 10000]) {
      assert.equal(query.parse('q=' + '%41%FF'.repeat(repetitions)).q, 'A%FF'.repeat(repetitions));
      assert.equal(query.parse('q=' + '%FF'.repeat(repetitions)).q, '%FF'.repeat(repetitions));
    }
    process.stdout.write('PASS');
  `], { encoding: 'utf8', timeout: 2000, killSignal: 'SIGKILL', maxBuffer: 4096 });
  assert.equal(child.error, undefined, child.error?.code);
  assert.equal(child.signal, null, 'decoder must terminate before the bounded deadline');
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, 'PASS');
});
