const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const checkerSource = path.join(__dirname, 'check-api-contract.cjs');

const write = (root, relativePath, contents) => {
  const file = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
};

const createFixture = (t, { indexSource, routeFiles, frontendSource }) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-api-contract-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  try {
    write(root, 'scripts/check-api-contract.cjs', fs.readFileSync(checkerSource));
    write(root, 'backend/src/routes/index.ts', indexSource);
    for (const [name, source] of Object.entries(routeFiles)) {
      write(root, `backend/src/routes/${name}.ts`, source);
    }
    write(root, 'frontend/src/services/api/client.ts', frontendSource);
    for (const directory of ['pages', 'hooks', 'components']) {
      write(root, `frontend/src/${directory}/.keep.ts`, 'export {};\n');
    }
    write(root, 'frontend/vite.config.ts', `
      export default {
        swDest: 'sw-network-only-v4.js',
        globPatterns: ['**/*.{js,css,png}'],
      };
    `);
    write(root, 'frontend/src/pwa/serviceWorker.ts', `
      import { NetworkFirst, NetworkOnly, Serwist } from 'serwist';
      const serwist = new Serwist({
        precacheEntries: self.__SW_MANIFEST,
        runtimeCaching: [
          { matcher: /\\/api\\/.*/i, handler: new NetworkOnly() },
          {
            matcher: ({ request }) => request.mode === 'navigate',
            handler: new NetworkFirst({ cacheName: 'navigation-shell-v2' }),
          },
        ],
      });
    `);
    write(root, 'frontend/src/utils/cacheSecurity.ts', `
      const CURRENT_SW_PATH = '/sw-network-only-v4.js';
      registrations.every(isCurrentRegistration);
    `);
    return root;
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
};

const runChecker = (root) => {
  try {
    return {
      status: 0,
      output: execFileSync(process.execPath, ['scripts/check-api-contract.cjs'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    };
  } catch (error) {
    return {
      status: error.status,
      output: `${error.stdout ?? ''}${error.stderr ?? ''}`,
    };
  }
};

test('collects multiline mounts with middleware arrays without consuming the next mount', (t) => {
  const root = createFixture(t, {
    indexSource: `
      import fleetRoutes from './fleet';
      import qrCodeRoutes from './qrCodes';
      v1.use(
        '/fleet',
        [authenticate, nestedFactory(checkFacilityFeature('FLEET)')), /* ) ignored */ requireFacility],
        fleetRoutes,
      );
      v1.use('/qr', qrCodeRoutes);
    `,
    routeFiles: {
      fleet: "router.get('/overview', authenticate, handler);\n",
      qrCodes: "router.post('/batch', authenticate, handler);\n",
    },
    frontendSource: `
      api.get('/fleet/overview');
      api.post('/qr/batch');
    `,
  });

  const result = runChecker(root);

  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /2 client calls matched 2 backend routes/);
});

test('does not pair a middleware-only mount with the next mounted router', (t) => {
  const root = createFixture(t, {
    indexSource: `
      import qrCodeRoutes from './qrCodes';
      v1.use('/middleware-only', authenticate);
      v1.use('/qr', qrCodeRoutes);
    `,
    routeFiles: { qrCodes: "router.post('/batch', authenticate, handler);\n" },
    frontendSource: "api.post('/qr/batch');\n",
  });

  const result = runChecker(root);

  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /1 client calls matched 1 backend routes/);
});

test('does not match a frontend literal segment to an arbitrary backend parameter', (t) => {
  const root = createFixture(t, {
    indexSource: "import itemRoutes from './items';\nv1.use('/items', itemRoutes);\n",
    routeFiles: { items: "router.get('/:id', handler);\n" },
    frontendSource: "api.get('/items/stats');\n",
  });

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /GET \/items\/stats/);
});

test('reports an exact route shadowed by an earlier Express parameter route', (t) => {
  const root = createFixture(t, {
    indexSource: "import itemRoutes from './items';\nv1.use('/items', itemRoutes);\n",
    routeFiles: {
      items: `
        router.get('/:id', handler);
        router.get('/stats', handler);
      `,
    },
    frontendSource: "api.get('/items/stats');\n",
  });

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /shadowed by an earlier Express route/);
  assert.match(result.output, /consumed by \/items\/:id before \/items\/stats/);
});
