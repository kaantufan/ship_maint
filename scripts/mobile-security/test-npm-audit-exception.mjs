#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { validateAuditException } from './validate-npm-audit-exception.mjs';

const root = resolve(new URL('../..', import.meta.url).pathname);
const policy = JSON.parse(readFileSync(resolve(root, 'docs/mobile-v1/security/dependency-exceptions.json'), 'utf8'));
const lockRaw = readFileSync(resolve(root, 'mobile/package-lock.json'));
const lock = JSON.parse(lockRaw.toString('utf8'));
const auditResult = spawnSync('npm', ['--prefix', 'mobile', 'audit', '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
assert.ok([0, 1].includes(auditResult.status), auditResult.stderr);
const audit = JSON.parse(auditResult.stdout);

test('exact current image-size audit fan-out is accepted before expiry', () => {
  const result = validateAuditException({ policy, lockRaw, lock, audit, now: new Date('2026-08-10T00:00:00.000Z') });
  assert.equal(result.exceptionId, 'NERYTH-MOB-DEP-001');
  assert.ok(result.highPaths > 0);
});

test('new advisory, lock drift, and expiry each fail closed', () => {
  const injectedAudit = structuredClone(audit);
  injectedAudit.vulnerabilities['unreviewed-high'] = {
    name: 'unreviewed-high',
    severity: 'high',
    via: [{ name: 'unreviewed-high', dependency: 'unreviewed-high', severity: 'high', url: 'https://github.com/advisories/GHSA-0000-0000-0000' }],
  };
  injectedAudit.metadata.vulnerabilities.high += 1;
  assert.throws(
    () => validateAuditException({ policy, lockRaw, lock, audit: injectedAudit, now: new Date('2026-08-10T00:00:00.000Z') }),
    /unapproved high\/critical advisory/u,
  );
  assert.throws(
    () => validateAuditException({ policy, lockRaw: Buffer.concat([lockRaw, Buffer.from('\n')]), lock, audit, now: new Date('2026-08-10T00:00:00.000Z') }),
    /lock digest drifted/u,
  );
  assert.throws(
    () => validateAuditException({ policy, lockRaw, lock, audit, now: new Date('2026-09-08T00:00:00.000Z') }),
    /exception is expired/u,
  );
});
