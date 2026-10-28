// Deterministic differential corpus for the shared mobile wire schemas.
//
// The seeds are real inputs recorded from the shared, backend and mobile test
// suites (plus nested sub-values that the zod 3 contract accepted). Every seed
// is expanded with structural and boundary mutations. The expected verdicts in
// zod3-verdicts.json were produced by running these exact cases through the
// zod 3.25.76 build of the contract, so the zod 4 contract must reproduce them.
// This module is intentionally independent of zod.

const UNDEFINED = '$u';

/** Encodes values JSON cannot carry (undefined, non-finite numbers, -0, bigint, Date). */
export function encodeValue(value) {
  if (value === undefined) return { [UNDEFINED]: 1 };
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return { $n: 'NaN' };
    if (value === Infinity) return { $n: 'Infinity' };
    if (value === -Infinity) return { $n: '-Infinity' };
    if (Object.is(value, -0)) return { $n: '-0' };
    return value;
  }
  if (typeof value === 'bigint') return { $b: value.toString() };
  if (Array.isArray(value)) return value.map((item) => encodeValue(item));
  if (value instanceof Date) return { $d: Number.isNaN(value.getTime()) ? 'invalid' : value.toISOString() };
  if (typeof value === 'object') {
    const encoded = {};
    for (const key of Object.keys(value)) encoded[key === '__proto__' ? '$proto' : key] = encodeValue(value[key]);
    return encoded;
  }
  throw new TypeError(`Cannot encode ${typeof value}`);
}

export function decodeValue(value) {
  if (Array.isArray(value)) return value.map((item) => decodeValue(item));
  if (value === null || typeof value !== 'object') return value;
  if (UNDEFINED in value) return undefined;
  if ('$n' in value) return Number(value.$n);
  if ('$b' in value) return BigInt(value.$b);
  if ('$d' in value) return new Date(value.$d === 'invalid' ? Number.NaN : value.$d);
  const decoded = {};
  for (const key of Object.keys(value)) {
    const decodedKey = key === '$proto' ? '__proto__' : key;
    // Own "__proto__" keys are what JSON.parse produces for hostile payloads.
    Object.defineProperty(decoded, decodedKey, {
      value: decodeValue(value[key]), enumerable: true, writable: true, configurable: true,
    });
  }
  return decoded;
}

/** Stable digest of an encoded value: FNV-1a over its canonical JSON. */
export function digest(value) {
  const text = JSON.stringify(encodeValue(value));
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let next = state;
    next = Math.imul(next ^ (next >>> 15), next | 1);
    next ^= next + Math.imul(next ^ (next >>> 7), next | 61);
    return ((next ^ (next >>> 14)) >>> 0) / 4294967296;
  };
}

const UUID_PROBES = [
  '11111111-1111-1111-1111-111111111111',
  '00000000-0000-0000-0000-000000000000',
  'ffffffff-ffff-ffff-ffff-ffffffffffff',
  'FFFFFFFF-FFFF-4FFF-8FFF-FFFFFFFFFFFF',
  'abcdef01-2345-6789-abcd-ef0123456789',
  '11111111-1111-4111-8111-11111111111',
  '{11111111-1111-4111-8111-111111111111}',
  '11111111111141118111111111111111',
  'g1111111-1111-4111-8111-111111111111',
];
const TIMESTAMP_PROBES = [
  '2026-08-04T12:30:45Z',
  '2026-08-04T12:30:45.123456789Z',
  '2026-08-04T12:30:45.1234567890Z',
  '2026-08-04T12:30Z',
  '2026-08-04T12:30:45+03:00',
  '2026-08-04T12:30:45-23:59',
  '2026-08-04T12:30:45+0300',
  '2026-08-04T12:30:45+99:99',
  '2026-08-04T12:30:45',
  '2026-08-04 12:30:45Z',
  '2024-02-29T00:00:00Z',
  '2026-02-29T00:00:00Z',
  '2026-02-30T00:00:00Z',
  '2026-13-01T00:00:00Z',
  '2026-08-04T24:00:00Z',
  '2026-08-04T23:59:60Z',
  '2026-08-04',
  '+002026-08-04T00:00:00Z',
  '2026-08-04t12:30:45z',
];
const EMAIL_PROBES = [
  'tech@example.com',
  'Tech@Example.COM',
  'a.b@example.co',
  '.a@example.com',
  'a..b@example.com',
  'a.@example.com',
  "o'neil@example.com",
  "o'@example.com",
  'a+b@example.com',
  'a@b',
  'a@b.c',
  'a@-b.com',
  'a@b..com',
  'a@exa_mple.com',
  'üser@example.com',
  'a@example.c0m',
];
const URL_PROBES = [
  'https://example.com',
  'https://example.com/',
  'https://example.com/path?x=1#y',
  'http://example.com/',
  'HTTPS://EXAMPLE.COM/',
  ' https://example.com/',
  'https://example.com/\n',
  'https://exa\tmple.com/',
  'http:example.com',
  'https:/example.com',
  'https://user:pw@example.com/',
  'ftp://example.com/',
  'mailto:a@example.com',
  'example.com',
  'https://',
  'https://[::1]/',
  'https://例え.jp/',
  'javascript:alert(1)',
  'https://example.com:99999/',
];
const STRING_PROBES = [
  '', ' ', '\t', 'x', 'A', '0', '1', '01', '-1', '1.5', '1e3', '20', '50', '51', '200', '201',
  '9223372036854775807', '9223372036854775808', '12345678901234567890', 'true', 'null',
  'a'.repeat(129), 'a'.repeat(257), 'a'.repeat(513), 'a'.repeat(1_001), 'a'.repeat(5_001),
  'a'.repeat(16), 'Aa0._:-aaaaaaaaaaaa', '-aaaaaaaaaaaaaaaa', 'aaaa aaaaaaaaaaaa',
  'a'.repeat(64), 'A'.repeat(64), 'g'.repeat(64),
  'AAAAAAAAAAAAAAAAAAAAAA==', 'AAAAAAAAAAAAAAAAAAAAAB==', 'AAAAAAAAAAAAAAAAAAAAAAAA', 'AAAAAAAAAAAAAAAAAAAAAA',
  '/inbox', '/work/1?x=1', '/assets#x', 'image/jpeg', 'application/pdf', 'image/png', 'text/plain', 'image',
  'DELETE_MY_ACCOUNT', 'Bearer', 'ACTIVE', 'FULL', 'BLOCKED', 'READ_ONLY', 'TRIAL', 'QUEUED', 'INBOX', 'WORK_ORDER',
  ...UUID_PROBES, ...TIMESTAMP_PROBES, ...EMAIL_PROBES, ...URL_PROBES,
];
const NUMBER_PROBES = [
  0, 1, -1, 0.5, 1.5, 2, 20, 50, 51, 200, 201, 300, 301, 10_000, 10_001, 2_147_483_647, 2_147_483_648,
  Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, 2 ** 53 + 2, 1e21, -0, Number.NaN, Infinity, -Infinity,
];
const TYPE_SWAPS = [null, true, false, 0, '', [], {}, undefined];

function derivedStringProbes(value) {
  return [
    ` ${value}`, `${value} `, `\t${value}`, `${value}\n`, value.toUpperCase(), value.toLowerCase(),
    value.slice(0, -1), `${value}a`, `${value}${value}`, value.trim() === value ? `  ${value}  ` : value.trim(),
  ];
}

function derivedNumberProbes(value) {
  return [value + 1, value - 1, value + 0.5, -value, String(value), value * 1_000];
}

function leafProbes(value) {
  if (typeof value === 'string') return [...derivedStringProbes(value), ...STRING_PROBES, ...TYPE_SWAPS];
  if (typeof value === 'number') return [...derivedNumberProbes(value), ...NUMBER_PROBES, ...TYPE_SWAPS];
  if (typeof value === 'boolean') return [!value, String(value), 1, ...TYPE_SWAPS];
  return [...STRING_PROBES.slice(0, 8), ...NUMBER_PROBES.slice(0, 6), ...TYPE_SWAPS];
}

function walk(value, path, visit) {
  visit(value, path);
  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, [...path, index], visit));
  } else if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    for (const key of Object.keys(value)) walk(value[key], [...path, key], visit);
  }
}

function clone(value) {
  return decodeValue(encodeValue(value));
}

function setAt(root, path, update) {
  if (path.length === 0) return update(root);
  const copy = clone(root);
  let parent = copy;
  for (const segment of path.slice(0, -1)) parent = parent[segment];
  const last = path[path.length - 1];
  const next = update(parent[last]);
  if (next === DELETE) {
    if (Array.isArray(parent)) parent.splice(Number(last), 1);
    else delete parent[last];
  } else {
    Object.defineProperty(parent, last, { value: next, enumerable: true, writable: true, configurable: true });
  }
  return copy;
}

const DELETE = Symbol('delete');

function label(path, description) {
  return `${path.length ? path.join('.') : '<root>'}:${description}`;
}

/** Array indices collapse so an exhaustive seed probes each distinct field once. */
function fieldKey(mutationLabel) {
  return mutationLabel.replace(/(^|\.)\d+(?=\.|:)/g, '$1*');
}

function mutationsFor(input) {
  const structural = [];
  const sampled = [];
  walk(input, [], (value, path) => {
    const isObject = value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
    const target = path.length === 0 ? structural : sampled;
    if (isObject) {
      target.push({ label: label(path, 'add-unknown-key'), apply: () => setAt(input, path, (node) => ({ ...node, unexpectedField: true })) });
      target.push({ label: label(path, 'add-undefined-key'), apply: () => setAt(input, path, (node) => ({ ...node, unexpectedField: undefined })) });
      target.push({
        label: label(path, 'add-own-proto-key'),
        apply: () => setAt(input, path, (node) => {
          const copy = clone(node);
          Object.defineProperty(copy, '__proto__', { value: { polluted: true }, enumerable: true, writable: true, configurable: true });
          return copy;
        }),
      });
      for (const key of Object.keys(value)) {
        target.push({ label: label([...path, key], 'delete'), apply: () => setAt(input, [...path, key], () => DELETE) });
      }
    }
    if (Array.isArray(value)) {
      sampled.push({ label: label(path, 'empty'), apply: () => setAt(input, path, () => []) });
      if (value.length > 0) {
        sampled.push({ label: label(path, 'duplicate-first'), apply: () => setAt(input, path, (node) => [clone(node[0]), ...clone(node)]) });
        sampled.push({ label: label(path, 'reverse'), apply: () => setAt(input, path, (node) => clone(node).reverse()) });
        sampled.push({ label: label(path, 'drop-first'), apply: () => setAt(input, path, (node) => clone(node).slice(1)) });
      }
    }
    if (path.length > 0 && !isObject && !Array.isArray(value)) {
      leafProbes(value).forEach((probe, index) => {
        sampled.push({ label: label(path, `probe-${index}`), apply: () => setAt(input, path, () => probe) });
      });
    } else if (path.length > 0) {
      TYPE_SWAPS.forEach((probe, index) => {
        sampled.push({ label: label(path, `swap-${index}`), apply: () => setAt(input, path, () => probe) });
      });
    }
  });
  if (input === null || typeof input !== 'object') {
    leafProbes(input).forEach((probe, index) => {
      structural.push({ label: label([], `probe-${index}`), apply: () => probe });
    });
  }
  return { structural, sampled };
}

/**
 * Expands encoded seeds into concrete cases. Every seed gets its structural
 * mutations plus a seeded random sample of field probes; an `exhaustive` seed
 * gets every probe on every distinct field. The order and content are fully
 * determined by the seeds, so the expected verdicts can be indexed by position.
 */
export function buildCases(seeds, { sampledPerSeed = 40 } = {}) {
  const cases = [];
  seeds.forEach((seed, seedIndex) => {
    const input = decodeValue(seed.input);
    cases.push({ schema: seed.schema, label: `seed-${seedIndex}`, input });
    const { structural, sampled } = mutationsFor(input);
    const random = prng(seedIndex + 1);
    for (let index = sampled.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(random() * (index + 1));
      [sampled[index], sampled[swap]] = [sampled[swap], sampled[index]];
    }
    let selected = sampled.slice(0, sampledPerSeed);
    if (seed.exhaustive) {
      const fields = new Set();
      selected = sampled.filter((mutation) => {
        const key = fieldKey(mutation.label);
        if (fields.has(key)) return false;
        fields.add(key);
        return true;
      }).sort((left, right) => (left.label < right.label ? -1 : left.label > right.label ? 1 : 0));
    }
    for (const mutation of [...structural, ...selected]) {
      cases.push({ schema: seed.schema, label: `seed-${seedIndex}/${mutation.label}`, input: mutation.apply() });
    }
  });
  return cases;
}

/**
 * One verdict character per case: "0" rejected, "1" accepted with an output
 * identical to the input, "2" accepted with a different output (its digest is
 * kept in `outputs`), "T" the schema threw instead of returning a result.
 */
export function computeVerdicts(cases, resolveSchema) {
  let verdicts = '';
  const outputs = {};
  cases.forEach((testCase, index) => {
    let result;
    try {
      result = resolveSchema(testCase.schema).safeParse(testCase.input);
    } catch {
      verdicts += 'T';
      return;
    }
    if (!result.success) {
      verdicts += '0';
      return;
    }
    const output = digest(result.data);
    if (output === digest(testCase.input)) {
      verdicts += '1';
    } else {
      verdicts += '2';
      outputs[index] = output;
    }
  });
  return { cases: cases.length, verdicts, outputs };
}

/** Resolves `Name` or `Name.shape.key` against a module of exported schemas. */
export function schemaResolver(schemas) {
  return (name) => name.split('.shape.').reduce(
    (schema, key, index) => (index === 0 ? schemas[key] : schema.shape[key]),
    null,
  );
}
