const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile.backend'), 'utf8');
const backendPackage = JSON.parse(fs.readFileSync(path.join(root, 'backend/package.json'), 'utf8'));

test('backend image installs and carries the shared package in both stages', () => {
  const sharedInstall = dockerfile.indexOf('WORKDIR /app/shared\nRUN npm ci');
  const backendInstall = dockerfile.indexOf('WORKDIR /app/backend\nRUN npm ci --ignore-scripts');
  const backendBuild = dockerfile.indexOf('RUN npm run build');

  assert.ok(sharedInstall > -1, 'builder must install shared dependencies before compiling shared sources');
  assert.ok(backendInstall > sharedInstall, 'backend dependencies must be installed after shared dependencies');
  assert.ok(backendBuild > backendInstall, 'backend build must run after both dependency installs');

  const productionStage = dockerfile.slice(dockerfile.indexOf(' AS production'));
  const backendManifest = productionStage.indexOf('COPY backend/package*.json ./backend/');
  const sharedManifest = productionStage.indexOf('COPY shared/package*.json ./shared/');
  const sharedDist = productionStage.indexOf('COPY --from=builder /app/shared/dist ./shared/dist/');
  const productionInstall = productionStage.indexOf('WORKDIR /app/backend\nRUN npm ci --omit=dev --ignore-scripts');

  assert.ok(backendManifest > -1, 'production image must preserve the backend package directory');
  assert.ok(sharedManifest > backendManifest, 'production image must provide the local shared package manifest');
  assert.ok(sharedDist > sharedManifest, 'production image must carry the compiled shared package');
  assert.ok(productionInstall > sharedDist, 'production dependencies must install after the local package is complete');
  assert.match(
    dockerfile,
    /WORKDIR \/app\/backend\nRUN npm ci --ignore-scripts[\s\S]*COPY backend\/ \.\/backend\/[\s\S]*RUN npm run build/,
    'builder install must defer the shared-compiling lifecycle script until shared sources exist',
  );
  assert.match(
    productionStage,
    /WORKDIR \/app\/backend\nRUN npm ci --omit=dev --ignore-scripts/,
    'runtime install must not invoke the source-only shared compilation lifecycle',
  );
  assert.doesNotMatch(
    productionStage,
    /COPY backend\/package\*\.json \.\/\n/,
    'backend manifests at /app would resolve file:../shared outside the image worktree',
  );
  assert.match(
    backendPackage.dependencies?.prisma ?? '',
    /^\^?5\./,
    'production image must install the Prisma CLI used by deploy migrations',
  );
  assert.equal(
    backendPackage.devDependencies?.prisma,
    undefined,
    'Prisma CLI cannot remain dev-only when the production image invokes it',
  );
  assert.match(
    productionStage,
    /ENV LOG_DIR=\/app\/logs/,
    'production logger must use the writable directory created by the image',
  );
  assert.match(
    productionStage,
    /COPY --from=builder \/app\/shared\/dist \.\/shared\/dist\/[\s\S]*WORKDIR \/app\/shared\nRUN npm ci --omit=dev --ignore-scripts[\s\S]*WORKDIR \/app\/backend\nRUN npm ci --omit=dev --ignore-scripts/,
    'runtime image must install the locked production dependencies for both compiled packages',
  );
  assert.match(
    productionStage,
    /COPY --from=builder \/app\/backend\/dist \.\/dist\/[\s\S]*RUN chmod -R u=rwX,go=rX \/app\/backend \/app\/shared[\s\S]*USER node/,
    'runtime inputs must remain root-owned but readable by the non-root user even when the source checkout uses umask 077',
  );
  assert.doesNotMatch(
    productionStage,
    /chown -R node:node \/app\/(?:backend|shared)/,
    'runtime code and dependency trees must not become writable by the application user',
  );
  assert.match(
    productionStage,
    /ARG NERYTH_RELEASE_SHA=""\nLABEL org\.opencontainers\.image\.revision=\$NERYTH_RELEASE_SHA/,
    'runtime image must expose the exact immutable source revision for live provenance readback',
  );
});
