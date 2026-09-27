#!/usr/bin/env node

import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifySessionFenceProvenance } from './neryth-session-fence-provenance.mjs';

const repositoryRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const normalizedFixture = process.argv[2];
const provenance = JSON.parse(await readFile(join(repositoryRoot, 'scripts/mobile-security/neryth-session-fence-provenance.json'), 'utf8'));

const verified = await verifySessionFenceProvenance(repositoryRoot);
assert.equal(verified.lockPath, 'modules/neryth-session-fence',
  'graph validation must receive the reviewed local lock target');
assert.equal(verified.treeSha256,
  provenance.treeSha256,
  'the exact reviewed local source tree should be admitted');

const temporary = await mkdtemp(join(tmpdir(), 'neryth-session-fence-provenance-'));
try {
  const mobileRoot = join(temporary, 'mobile');
  const moduleRoot = join(mobileRoot, 'modules/neryth-session-fence');
  await mkdir(join(mobileRoot, 'modules'), { recursive: true });
  await cp(join(repositoryRoot, 'mobile/modules/neryth-session-fence'), moduleRoot, { recursive: true });
  await mkdir(join(mobileRoot, 'node_modules'), { recursive: true });
  await symlink('../modules/neryth-session-fence', join(mobileRoot, 'node_modules/neryth-session-fence'));
  await writeFile(join(mobileRoot, 'package.json'), JSON.stringify({ dependencies: { 'neryth-session-fence': 'file:modules/neryth-session-fence' } }));
  const lock = {
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { 'neryth-session-fence': 'file:modules/neryth-session-fence' } },
      'node_modules/neryth-session-fence': { resolved: 'modules/neryth-session-fence', link: true },
      'modules/neryth-session-fence': { name: 'neryth-session-fence', version: '1.0.0' },
    },
  };
  await writeFile(join(mobileRoot, 'package-lock.json'), JSON.stringify(lock));
  const opts = { provenance };
  assert.equal((await verifySessionFenceProvenance(temporary, opts)).treeSha256, provenance.treeSha256);

  const shadowedLock = JSON.parse(JSON.stringify(lock));
  shadowedLock.packages['node_modules/neryth-session-fence'] = { version: '1.0.0' };
  await writeFile(join(mobileRoot, 'package-lock.json'), JSON.stringify(shadowedLock));
  await assert.rejects(verifySessionFenceProvenance(temporary, opts), /lock link/u,
    'a registry same-name/version shadow must fail closed');
  await writeFile(join(mobileRoot, 'package-lock.json'), JSON.stringify(lock));
  const foreignRoot = join(temporary, 'foreign-session-fence');
  await cp(moduleRoot, foreignRoot, { recursive: true });
  await rm(join(mobileRoot, 'node_modules/neryth-session-fence'));
  await symlink('../../foreign-session-fence', join(mobileRoot, 'node_modules/neryth-session-fence'));
  await assert.rejects(verifySessionFenceProvenance(temporary, opts), /installed link does not resolve/u,
    'a same-name/version foreign installed source link must fail closed');
  await rm(join(mobileRoot, 'node_modules/neryth-session-fence'));
  await symlink('../modules/neryth-session-fence', join(mobileRoot, 'node_modules/neryth-session-fence'));

  await writeFile(join(moduleRoot, 'extra.js'), 'unreviewed\n');
  await assert.rejects(verifySessionFenceProvenance(temporary, opts),
    /source file inventory/u, 'unreviewed extra source files must fail closed');
  await rm(join(moduleRoot, 'extra.js'));
  await symlink('index.js', join(moduleRoot, 'linked-source.js'));
  await assert.rejects(verifySessionFenceProvenance(temporary, opts), /contains symlink source/u,
    'symlinked module source must fail closed');
  await rm(join(moduleRoot, 'linked-source.js'));
  await writeFile(join(mobileRoot, 'package-lock.json'), JSON.stringify({
    ...lock,
    packages: { ...lock.packages, 'modules/neryth-session-fence': { name: provenance.name, version: '2.0.0' } },
  }));
  await assert.rejects(verifySessionFenceProvenance(temporary, opts), /lock target identity\/version/u,
    'a same-name wrong-version lock target must fail closed');
} finally {
  await rm(temporary, { recursive: true, force: true });
}

if (normalizedFixture) {
  const fixture = JSON.parse(await readFile(resolve(normalizedFixture), 'utf8'));
  const local = fixture.components.find((component) => component['bom-ref'] === `${provenance.name}@${provenance.version}`);
  assert.ok(local, 'SBOM fixture contains the reviewed local module');
  const hash = local.properties.find((property) => property.name === 'neryth:source-tree-sha256');
  assert.equal(hash?.value, provenance.treeSha256, 'normalizer binds source tree hash');
  local.properties = local.properties.map((property) => property.name === 'neryth:source-tree-sha256'
    ? { ...property, value: '0'.repeat(64) }
    : property);
  const forgedDirectory = await mkdtemp(join(tmpdir(), 'neryth-forged-session-fence-sbom-'));
  const forgedPath = join(forgedDirectory, 'forged.cdx.json');
  try {
    await writeFile(forgedPath, `${JSON.stringify(fixture)}\n`, { mode: 0o600, flag: 'wx' });
    const result = spawnSync(process.execPath, [join(repositoryRoot, 'scripts/mobile-security/validate-sbom.mjs'), forgedPath], {
      cwd: repositoryRoot,
      encoding: 'utf8',
    });
    assert.notEqual(result.status, 0, 'validator rejects forged local source hash');
    assert.match(result.stderr, /does not bind the reviewed source tree hash/u);
  } finally {
    await rm(forgedDirectory, { recursive: true, force: true });
  }
}

console.log('PASS: reviewed local session-fence provenance accepts the exact source and rejects foreign/extra sources');
