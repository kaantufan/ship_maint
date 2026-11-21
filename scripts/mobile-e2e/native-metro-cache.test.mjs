import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createNativeMetroCache, verifyNativeMetroCache } from './native-metro-cache.mjs';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
function fixture(t) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const root = `/private/tmp/neryth-mobile-e2e.${nonce}`;
  fs.mkdirSync(root, { mode: 0o700 });
  fs.mkdirSync(path.join(root, 'native'), { mode: 0o700 });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, nonce };
}

test('pinned Expo FileStore uses each private phase TMPDIR, without sharing the same cache key', (t) => {
  const value = fixture(t);
  const phases = ['android-debug', 'android-release', 'ios-debug'];
  for (const phase of phases) {
    const root = createNativeMetroCache(value.root, value.nonce, phase);
    assert.equal(verifyNativeMetroCache(value.root, value.nonce, phase), root);
    assert.equal(fs.statSync(root).mode & 0o777, 0o700);
    const result = spawnSync(process.execPath, ['-e', `
      const assert=require('node:assert/strict'); const fs=require('node:fs');
      const path=require('node:path'); const os=require('node:os');
      const config=require('./mobile/metro.config.cjs');
      (async()=>{
        assert.equal(os.tmpdir(),process.env.TMPDIR);
        const key=Buffer.from('ab1234567890abcdef','hex');
        const store=config.cacheStores[0];
        assert.equal(await store.get(key),null);
        await store.set(key,{phase:process.env.TEST_PHASE});
        assert.deepEqual(await store.get(key),{phase:process.env.TEST_PHASE});
        assert.ok(fs.statSync(path.join(os.tmpdir(),'metro-cache','ab','1234567890abcdef.mp')).isFile());
      })().catch(()=>process.exitCode=1);
    `], { cwd: repository, env: { ...process.env, TMPDIR: root, TEST_PHASE: phase },
      encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 0, result.stderr);
  }
  assert.throws(() => createNativeMetroCache(value.root, value.nonce, phases[0]), { code: 'EEXIST' });
});

test('unsafe phases, unrelated runs, public directories and existing symlinks are rejected', (t) => {
  const value = fixture(t);
  for (const phase of ['../metro-cache', 'android-debug\n', '', 'android']) {
    assert.throws(() => createNativeMetroCache(value.root, value.nonce, phase), /METRO_CACHE_RUN_INVALID/);
  }
  assert.throws(() => createNativeMetroCache(value.root, '0'.repeat(32), 'ios-debug'));
  fs.chmodSync(path.join(value.root, 'native'), 0o755);
  assert.throws(() => createNativeMetroCache(value.root, value.nonce, 'ios-debug'));
  fs.chmodSync(path.join(value.root, 'native'), 0o700);
  const outside = path.join(value.root, 'preserved');
  fs.mkdirSync(outside, { mode: 0o700 });
  fs.writeFileSync(path.join(outside, 'marker'), 'preserve');
  fs.symlinkSync(outside, path.join(value.root, 'native/metro-ios-debug'));
  assert.throws(() => createNativeMetroCache(value.root, value.nonce, 'ios-debug'), { code: 'EEXIST' });
  assert.throws(() => verifyNativeMetroCache(value.root, value.nonce, 'ios-debug'));
  assert.equal(fs.readFileSync(path.join(outside, 'marker'), 'utf8'), 'preserve');
});
