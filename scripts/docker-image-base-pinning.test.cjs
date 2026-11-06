const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const expected = Object.freeze({
  'Dockerfile.backend': [
    'node:22.13.0-alpine@sha256:f2dc6eea95f787e25f173ba9904c9d0647ab2506178c7b5b7c5a3d02bc4af145',
    'node:22.13.0-alpine@sha256:f2dc6eea95f787e25f173ba9904c9d0647ab2506178c7b5b7c5a3d02bc4af145',
  ],
  'Dockerfile.frontend': [
    'node:22.13.0-alpine@sha256:f2dc6eea95f787e25f173ba9904c9d0647ab2506178c7b5b7c5a3d02bc4af145',
    'caddy:2.11.4-builder@sha256:c7ae80243a530d532d20062d56d6198b3ab161eb6971d28716ef7ec55599fea4',
    'caddy:2.11.4-alpine@sha256:5f5c8640aae01df9654968d946d8f1a56c497f1dd5c5cda4cf95ab7c14d58648',
  ],
});

test('production Dockerfiles pin every base by exact version and multi-platform digest', () => {
  for (const [file, images] of Object.entries(expected)) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    const from = [...source.matchAll(/^FROM\s+(\S+)(?:\s+AS\s+\S+)?$/gm)].map((match) => match[1]);
    assert.deepEqual(from, images, `${file} base image chain drifted`);
    assert.ok(from.every((image) => /:[^@\s]+@sha256:[0-9a-f]{64}$/.test(image)),
      `${file} contains a moving or unversioned base image`);
  }
});

test('production Docker context excludes the separately governed mobile tree', () => {
  const entries = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8')
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter(Boolean);
  assert.ok(entries.includes('mobile'), 'mobile must not enter backend/frontend production build contexts');
});

test('production Docker context never overwrites the image-installed dependency trees', () => {
  const entries = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8')
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter(Boolean);
  // Both Dockerfiles run `npm ci` and then `COPY shared/ ./shared/`; a host
  // install (npm run install:all) must not replace the locked image install.
  for (const entry of ['backend/node_modules', 'frontend/node_modules', 'shared/node_modules', 'shared/dist']) {
    assert.ok(entries.includes(entry), `${entry} must not enter production build contexts`);
  }
});
