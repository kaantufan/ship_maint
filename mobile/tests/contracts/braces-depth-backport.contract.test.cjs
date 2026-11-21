const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const mobileRoot = path.resolve(__dirname, '../..');
const patched = require(path.join(mobileRoot, 'node_modules/braces'));
const record = JSON.parse(fs.readFileSync(path.join(mobileRoot, 'patches/dependency-security-provenance.json'))).packages.find(item => item.name === 'braces');
function stageOriginal(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-braces-original-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.chmodSync(root, 0o700);
  const moduleRoot = path.join(root, 'node_modules/braces');
  fs.cpSync(path.join(mobileRoot, 'node_modules/braces'), moduleRoot, { recursive: true });
  for (const file of record.files) fs.copyFileSync(path.join(mobileRoot, file.fixture), path.join(moduleRoot, file.path));
  fs.symlinkSync(path.join(mobileRoot, 'node_modules/fill-range'), path.join(root, 'node_modules/fill-range'));
  return moduleRoot;
}
function invoke(moduleRoot, method, depth, ast = false) {
  const child = spawnSync(process.execPath, ['--max-old-space-size=128', '-e', `
    const braces = require(${JSON.stringify(moduleRoot)});
    let input = '{'.repeat(${depth}) + 'a,b' + '}'.repeat(${depth});
    if (${ast}) {
      input = { type: 'text', value: 'a' };
      for (let i = 0; i < ${depth}; i++) input = { type: 'brace', nodes: [input] };
      input = { type: 'root', nodes: [input] };
    }
    try { braces[${JSON.stringify(method)}](input); process.stdout.write('accepted'); }
    catch (error) { process.stdout.write(error.name + ': ' + error.message); }
  `], { encoding: 'utf8', timeout: 2000, maxBuffer: 8192 });
  assert.ifError(child.error);
  assert.equal(child.signal, null);
  assert.equal(child.status, 0, child.stderr);
  return child.stdout;
}

test('original deep compile/expand and direct AST overflow reproduce before the depth backport', t => {
  const originalRoot = stageOriginal(t);
  for (const method of ['compile', 'expand']) {
    assert.match(invoke(originalRoot, method, 4500), /Maximum call stack size exceeded/u);
  }
  assert.match(invoke(originalRoot, 'compile', 10000, true), /Maximum call stack size exceeded/u);
});

test('all string and direct AST entry points reject excessive depth through explicit guards', () => {
  const moduleRoot = path.join(mobileRoot, 'node_modules/braces');
  for (const method of ['parse', 'compile', 'expand', 'stringify']) {
    assert.match(invoke(moduleRoot, method, 4500), /Input depth \(101\), exceeds max depth \(100\)/u);
  }
  for (const method of ['compile', 'expand', 'stringify']) {
    assert.match(invoke(moduleRoot, method, 10000, true), /AST depth \(101\), exceeds max depth \(100\)/u);
  }
});

test('brace/parenthesis boundaries, fractional limits, escaped input and parent cycles stay bounded', () => {
  for (const [open, close] of [['{', '}'], ['(', ')']]) {
    const allowed = open.repeat(100) + 'a,b' + close.repeat(100);
    const excessive = open.repeat(101) + 'a,b' + close.repeat(101);
    for (const method of ['parse', 'compile', 'expand', 'stringify']) {
      assert.doesNotThrow(() => patched[method](allowed));
      assert.throws(() => patched[method](excessive), /exceeds max depth/u);
      assert.throws(() => patched[method](excessive, { maxDepth: Infinity }), /exceeds max depth/u);
      assert.throws(() => patched[method](excessive, { maxDepth: 10000 }), /exceeds max depth/u);
    }
  }
  assert.throws(() => patched.parse('{{a,b},c}', { maxDepth: 1.5 }), /exceeds max depth/u);
  assert.throws(() => patched.parse('((a))', { maxDepth: 1.5 }), /exceeds max depth/u);
  assert.doesNotThrow(() => patched('\\{'.repeat(1000) + 'a' + '\\}'.repeat(1000)));
  const ast = { type: 'paren', nodes: [{ type: 'text', value: 'a' }] };
  ast.parent = ast;
  assert.throws(() => patched.expand(ast), /parent chain contains a cycle/u);
  const children = { type: 'brace', nodes: [] };
  children.nodes.push(children);
  assert.throws(() => patched.compile(children), /exceeds max depth/u);
});

test('normal glob compilation, expansion and invalid-brace escaping match the published source', t => {
  const original = require(stageOriginal(t));
  for (const pattern of ['{1..3}', 'foo/{a,b}/bar', '{{a}}', '{a,{b,{c}}', 'foo/({a,b})', 'a\\{b,c}', '{a,{b,c}}', '{1..5..2}', '{01..03}', 'abc', '{a,b}{c,d}']) {
    for (const options of [{}, { expand: true }, { escapeInvalid: true }, { expand: true, nodupes: true, noempty: true }]) {
      assert.deepEqual(patched(pattern, options), original(pattern, options), `${pattern}: ${JSON.stringify(options)}`);
      assert.equal(patched.stringify(patched.parse(pattern), options), original.stringify(original.parse(pattern), options));
    }
  }
  const micromatch = require(path.join(mobileRoot, 'node_modules/micromatch'));
  assert.deepEqual(micromatch(['src/a.ts', 'src/b.tsx', 'src/c.js'], 'src/*.{ts,tsx}'), ['src/a.ts', 'src/b.tsx']);
  assert.deepEqual(micromatch.braceExpand('src/{a,b}.{ts,tsx}'), ['src/a.ts', 'src/a.tsx', 'src/b.ts', 'src/b.tsx']);
  assert.throws(() => micromatch.braces('{'.repeat(4500) + 'a,b' + '}'.repeat(4500)), /exceeds max depth/u);
});
