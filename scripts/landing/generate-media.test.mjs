import assert from 'node:assert/strict';
import test from 'node:test';

import { verifyGeneratedMedia } from './generate-media.mjs';

test('media verify mode regenerates into temp and byte-compares every committed output', { timeout: 60_000 }, async () => {
  const result = await verifyGeneratedMedia();
  assert.equal(result.assets, 13);
  assert.equal(result.derivatives, 156);
  assert.ok(result.bytes > 0);
});
