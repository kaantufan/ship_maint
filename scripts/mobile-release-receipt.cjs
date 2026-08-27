#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { auditBoundary } = require('./check-mobile-protocol-boundary.cjs');

const ROOT = path.resolve(__dirname, '..');
const COMMIT = /^[0-9a-f]{40}$/;
const COMMANDS = Object.freeze([
  { command: 'npm run typecheck --prefix mobile', total: 1 }, { command: 'npm run lint --prefix mobile', total: 1 },
  { command: 'npm run test:unit --prefix mobile', total: 2, suites: 0 }, { command: 'npm run test:kernel --prefix mobile', total: 698, suites: 30 },
  { command: 'npm run test:component --prefix mobile', total: 167, suites: 14 }, { command: 'npm run test:contract --prefix mobile', total: 117, suites: 0 },
  { command: 'node scripts/check-mobile-protocol-boundary.cjs', total: 1 },
]);
function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function git(root, args, encoding = 'utf8') { const value = execFileSync('git', ['-C', root, ...args], { encoding, stdio: ['ignore', 'pipe', 'pipe'] }); return Buffer.isBuffer(value) ? value : value.trim(); }
function assertNodeVersion(version = process.versions.node) { if (!/^22\.13\.\d+$/.test(version)) throw new Error('Mobile receipt requires Node 22.13.x'); }
function assertCleanStatus(status) { if (status !== '') throw new Error('Mobile receipt requires a clean committed worktree'); }
function assertCleanRepository(root = ROOT) {
  if (fs.realpathSync(git(root, ['rev-parse', '--show-toplevel'])) !== fs.realpathSync(root)) throw new Error('Mobile receipt root must be the git worktree top-level');
  const status = git(root, ['status', '--porcelain=v1', '--untracked-files=all']);
  assertCleanStatus(status);
  const flags = git(root, ['ls-files', '-v', '-z'], 'buffer').toString('utf8').split('\0').filter(Boolean);
  if (flags.some((entry) => !entry.startsWith('H '))) throw new Error('Mobile receipt rejects altered git index flags');
}
function assertLockfile(input) {
  if (!input || input.exists === false || !input.isFile || input.isSymbolicLink || !/^[0-9a-f]{64}$/.test(input.sha256 || '')) throw new Error('Mobile receipt lockfile evidence is unsafe or absent');
}
function readLockfile(file, root = ROOT, expectedSha) { const before = fs.lstatSync(file); if (!before.isFile() || before.isSymbolicLink()) throw new Error('Mobile receipt lockfile evidence is unsafe or absent'); const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); let bytes; try { const opened = fs.fstatSync(descriptor); if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) throw new Error('Mobile receipt lockfile changed while opening'); bytes = fs.readFileSync(descriptor); } finally { fs.closeSync(descriptor); } const after = fs.lstatSync(file); if (after.dev !== before.dev || after.ino !== before.ino || after.isSymbolicLink()) throw new Error('Mobile receipt lockfile changed while reading'); const value = { exists: true, isFile: true, isSymbolicLink: false, sha256: sha256(bytes) }; assertLockfile(value); const relative = path.relative(root, file); if (expectedSha) { const committed = git(root, ['show', `${expectedSha}:${relative}`], 'buffer'); if (!bytes.equals(committed)) throw new Error(`Mobile receipt lockfile differs from ${expectedSha}`); } const parsed = JSON.parse(bytes); if (parsed.lockfileVersion !== 3) throw new Error('Mobile receipt requires lockfileVersion 3'); return { evidence: { path: relative, sha256: value.sha256 }, parsed }; }
function lockfileEvidence(file, root = ROOT, expectedSha) { return readLockfile(file, root, expectedSha).evidence; }
function assertSafeReceiptOutput(input) { if (!input || !input.isFile || input.isSymbolicLink) throw new Error('Mobile receipt output must be a regular non-symlink file'); }
function assertSafeOutputAncestors(output) {
  const parentPath = path.dirname(output);
  const parsed = path.parse(parentPath);
  let current = parsed.root;
  const components = parentPath.slice(parsed.root.length).split(path.sep).filter(Boolean);

  const rootStat = fs.lstatSync(current);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Mobile receipt output ancestor is unsafe');
  for (const component of components) {
    current = path.join(current, component);
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Mobile receipt output ancestor is unsafe');
  }
  return { parentPath, parent: fs.lstatSync(parentPath) };
}
function writeReceiptOutput(output, value) {
  if (!path.isAbsolute(output)) throw new Error('Mobile receipt output must be absolute');
  const { parentPath, parent } = assertSafeOutputAncestors(output);
  const descriptor = fs.openSync(output, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  let opened; try { opened = fs.fstatSync(descriptor); assertSafeReceiptOutput({ isFile: opened.isFile(), isSymbolicLink: false }); if ((opened.mode & 0o777) !== 0o600) throw new Error('Mobile receipt output mode is unsafe'); fs.writeFileSync(descriptor, `${JSON.stringify(value)}\n`); fs.fsyncSync(descriptor); const parentAfter = fs.lstatSync(parentPath); if (parentAfter.dev !== parent.dev || parentAfter.ino !== parent.ino) throw new Error('Mobile receipt output parent changed while writing'); } finally { fs.closeSync(descriptor); }
  const final = fs.lstatSync(output); if (!final.isFile() || final.isSymbolicLink() || final.dev !== opened.dev || final.ino !== opened.ino) throw new Error('Mobile receipt output changed while writing');
}
function assertTestEvidence(results) {
  if (!Array.isArray(results) || results.length !== COMMANDS.length) throw new Error('Mobile receipt test evidence is incomplete');
  for (let index = 0; index < COMMANDS.length; index += 1) {
    const expected = COMMANDS[index]; const result = results[index];
    if (!result || result.command !== expected.command || result.status !== 0 || result.skipped !== 0 || result.cancelled !== undefined && result.cancelled !== 0 || result.todo !== undefined && result.todo !== 0 || result.failed !== 0 || result.suite_failed !== undefined && result.suite_failed !== 0 || result.passed !== expected.total || result.total !== expected.total || (expected.suites && result.suites !== expected.suites)) throw new Error(`Mobile receipt test evidence is failed, skipped, zero or incomplete: ${expected.command}`);
  }
}
function assertReceiptIntegrity(receipt, boundary) {
  if (!receipt || receipt.schema_version !== 1 || receipt.kind !== 'mobile-release-receipt' || receipt.releaseAllowed !== false || receipt.status !== 'BLOCKED_DEVICE' || receipt.expected_sha !== boundary.expected_sha || receipt.static_convergence !== 'LOCAL_STATIC_CONVERGENCE_PASS') throw new Error('Mobile receipt must never allow release');
  for (const scope of ['product', 'client', 'server', 'shared']) {
    if (JSON.stringify(receipt[scope]) !== JSON.stringify(boundary[scope])) throw new Error(`Mobile receipt ${scope} evidence does not match static convergence`);
  }
  if (!/^22\.13\.\d+$/.test(receipt.node?.version || '') || receipt.node?.family !== '22.13.x') throw new Error('Mobile receipt Node evidence is invalid');
  assertTestEvidence(receipt.test_commands); const mobileLock = boundary.client.entries.find((entry) => entry.path === 'mobile/package-lock.json'); const sharedLock = boundary.shared.entries.find((entry) => entry.path === 'shared/package-lock.json'); if (JSON.stringify(receipt.lockfile?.mobile) !== JSON.stringify({ path: mobileLock?.path, sha256: mobileLock?.sha256 }) || JSON.stringify(receipt.lockfile?.shared) !== JSON.stringify({ path: sharedLock?.path, sha256: sharedLock?.sha256 }) || JSON.stringify(receipt.migrations) !== JSON.stringify(boundary.migrations)) throw new Error('Mobile receipt lock or migration evidence is absent');
  for (const gate of ['device', 'artifact', 'signing', 'store']) if (receipt.external_gates?.[gate]?.status !== 'BLOCKED_EXTERNAL_INPUT') throw new Error(`Mobile receipt external gate is not blocked: ${gate}`);
}
function runOwnedCommand(root, command) {
  if (command === 'node scripts/check-mobile-protocol-boundary.cjs') return spawnSync(process.execPath, ['scripts/check-mobile-protocol-boundary.cjs'], { cwd: root, encoding: 'utf8' });
  const match = /^npm run ([a-z:]+) --prefix mobile$/.exec(command);
  if (!match) throw new Error(`Unsupported owned mobile test command: ${command}`);
  return spawnSync('npm', ['run', match[1], '--prefix', 'mobile'], { cwd: root, encoding: 'utf8' });
}
function parseCommandEvidence(expected, result) {
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  if (expected.command === 'node scripts/check-mobile-protocol-boundary.cjs') { const data = JSON.parse(result.stdout); return { passed: data.status === 'LOCAL_STATIC_CONVERGENCE_PASS' ? 1 : 0, total: 1, failed: data.status === 'LOCAL_STATIC_CONVERGENCE_PASS' ? 0 : 1, skipped: 0 }; }
  if (expected.total === 1) return { passed: result.status === 0 ? 1 : 0, total: 1, failed: result.status === 0 ? 0 : 1, skipped: 0 };
  const tap = /^# tests\s+(\d+)\r?\n(?:[\s\S]*?)^# pass\s+(\d+)\r?\n(?:[\s\S]*?)^# fail\s+(\d+)\r?\n(?:[\s\S]*?)^# cancelled\s+(\d+)\r?\n(?:[\s\S]*?)^# skipped\s+(\d+)\r?\n(?:[\s\S]*?)^# todo\s+(\d+)$/mi.exec(output);
  const jest = /^Tests:\s+(?:(\d+) failed,\s+)?(\d+) passed,\s+(\d+) total$/mi.exec(output);
  const suites = /^Test Suites:\s+(?:(\d+) failed,\s+)?(\d+) passed,\s+(\d+) total$/mi.exec(output);
  if (tap) return { total:Number(tap[1]), passed:Number(tap[2]), failed:Number(tap[3]), cancelled:Number(tap[4]), skipped:Number(tap[5]), todo:Number(tap[6]) };
  if (jest && suites) return { total:Number(jest[3]), passed:Number(jest[2]), failed:Number(jest[1] || 0), skipped:0, suites:Number(suites[3]), suite_failed:Number(suites[1] || 0) };
  return { passed: 0, total: 0, failed: 1, skipped: 1 };
}
function runCommands(root = ROOT, runner = (command) => runOwnedCommand(root, command)) {
  const results = COMMANDS.map((expected) => {
    const result = runner(expected.command);
    return { command: expected.command, status: result.status, ...parseCommandEvidence(expected, result) };
  });
  assertTestEvidence(results); return results;
}
function buildReceipt({ expectedSha, runner, root = ROOT } = {}) {
  if (!COMMIT.test(expectedSha || '')) throw new Error('Expected SHA must be a full 40-hex commit');
  const head = git(root, ['rev-parse', 'HEAD']); if (head !== expectedSha) throw new Error('Expected SHA does not match current HEAD');
  assertNodeVersion(); assertCleanRepository(root);
  const mobileLock = readLockfile(path.join(root, 'mobile/package-lock.json'), root, head);
  readLockfile(path.join(root, 'shared/package-lock.json'), root, head);
  if (mobileLock.parsed.packages?.['node_modules/@neryth/shared']?.link !== true) throw new Error('Mobile receipt requires linked shared package lock evidence');
  const boundary = auditBoundary(root, head); if (boundary.status !== 'LOCAL_STATIC_CONVERGENCE_PASS') throw new Error('Static protocol convergence is not complete');
  const test_commands = runCommands(root, runner);
  assertCleanRepository(root); const postBoundary = auditBoundary(root, head); if (JSON.stringify(postBoundary) !== JSON.stringify(boundary)) throw new Error('Mobile receipt source evidence changed during test execution');
  const receipt = {
    schema_version: 1, kind: 'mobile-release-receipt', status: 'BLOCKED_DEVICE', releaseAllowed: false,
    expected_sha: head, product: boundary.product, client: boundary.client, server: boundary.server, shared: boundary.shared, migrations: boundary.migrations,
    lockfile: { mobile: lockfileEvidence(path.join(root, 'mobile/package-lock.json'), root, head), shared: lockfileEvidence(path.join(root, 'shared/package-lock.json'), root, head) },
    node: { version: process.versions.node, family: '22.13.x' }, test_commands,
    static_convergence: boundary.status,
    external_gates: Object.fromEntries(['device', 'artifact', 'signing', 'store'].map((gate) => [gate, { status: 'BLOCKED_EXTERNAL_INPUT' }])),
  };
  assertReceiptIntegrity(receipt, boundary);
  return receipt;
}
function main(argv = process.argv.slice(2)) {
  try {
    const hasOutput = argv.length === 5 && argv[3] === '--output';
    if ((argv.length !== 3 && !hasOutput) || argv[0] !== '--expected-sha' || !COMMIT.test(argv[1]) || argv[2] !== '--dry-run' || (hasOutput && !argv[4])) throw new Error('Usage: node scripts/mobile-release-receipt.cjs --expected-sha FULL_SHA --dry-run [--output ABSOLUTE_PATH]');
    const receipt = buildReceipt({ expectedSha: argv[1] }); if (hasOutput) writeReceiptOutput(argv[4], receipt); process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`); return 1;
  } catch (error) { process.stdout.write(`${JSON.stringify({ schema_version: 1, kind: 'mobile-release-receipt', status: 'FAILED_GUARD', releaseAllowed: false, reason: error.message, external_gates: Object.fromEntries(['device','artifact','signing','store'].map((gate) => [gate, { status: 'BLOCKED_EXTERNAL_INPUT' }])) })}\n`); return 2; }
}
if (require.main === module) process.exitCode = main();
module.exports = { COMMANDS, assertNodeVersion, assertCleanStatus, assertLockfile, lockfileEvidence, assertSafeReceiptOutput, writeReceiptOutput, assertTestEvidence, assertReceiptIntegrity, parseCommandEvidence, runOwnedCommand, buildReceipt, main };
