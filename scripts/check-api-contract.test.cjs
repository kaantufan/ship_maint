const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const checkerSource = path.join(__dirname, 'check-api-contract.cjs');
const pwaCheckerSource = path.join(__dirname, 'pwa-contract.cjs');
const typescriptPackage = path.dirname(require.resolve('typescript/package.json', {
  paths: [path.join(__dirname, '../frontend')],
}));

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
    write(root, 'scripts/pwa-contract.cjs', fs.readFileSync(pwaCheckerSource));
    const fixtureNodeModules = path.join(root, 'frontend/node_modules');
    fs.mkdirSync(fixtureNodeModules, { recursive: true });
    fs.symlinkSync(typescriptPackage, path.join(fixtureNodeModules, 'typescript'), 'dir');
    write(root, 'backend/src/routes/index.ts', indexSource);
    for (const [name, source] of Object.entries(routeFiles)) {
      write(root, `backend/src/routes/${name}.ts`, source);
    }
    write(root, 'frontend/src/services/api/client.ts', frontendSource);
    for (const directory of ['pages', 'hooks', 'components']) {
      write(root, `frontend/src/${directory}/.keep.ts`, 'export {};\n');
    }
    write(root, 'frontend/vite.config.ts', `
      import { serwist } from '@serwist/vite';
      serwist({
        swSrc: 'src/pwa/workerEntry.ts',
        swDest: 'sw-network-only-v4.js',
        swUrl: '/sw-network-only-v4.js',
        globPatterns: ['**/*.{js,css,png}'],
        injectionPoint: 'self.__SW_MANIFEST',
      });
    `.replace('**/*.{js,css,png}', '**/*.{js,css,svg,png,woff,woff2}'));
    write(root, 'frontend/src/pwa/workerEntry.ts', `
      import { createNerythServiceWorker } from './serviceWorker';
      createNerythServiceWorker(self.__SW_MANIFEST).addEventListeners();
    `);
    write(root, 'frontend/src/pwa/serviceWorker.ts', `
      import {
        CacheFirst,
        CacheableResponsePlugin,
        ExpirationPlugin,
        NetworkFirst,
        NetworkOnly,
        type PrecacheEntry,
        type RuntimeCaching,
        Serwist,
        StaleWhileRevalidate,
      } from 'serwist';
      import { isProtectedMediaRequest } from '../utils/protectedMediaCache';
      const boundedCachePlugins = () => [];
      export const nerythRuntimeCaching = [
          { matcher: isProtectedMediaRequest, handler: new NetworkOnly() },
          { matcher: /\\/api\\/.*/i, handler: new NetworkOnly() },
          {
            matcher: ({ request }) => request.mode === 'navigate',
            handler: new NetworkFirst({ cacheName: 'navigation-shell-v2' }),
          },
          {
            matcher: /^https:\\/\\/fonts\\.googleapis\\.com\\/.*/i,
            handler: new StaleWhileRevalidate({ cacheName: 'google-fonts-stylesheets' }),
          },
          {
            matcher: /^https:\\/\\/fonts\\.gstatic\\.com\\/.*/i,
            handler: new CacheFirst({ cacheName: 'google-fonts-webfonts' }),
          },
          {
            matcher: /^https:\\/\\/cdn\\.jsdelivr\\.net\\/.*/i,
            handler: new StaleWhileRevalidate({ cacheName: 'cdn-cache' }),
          },
          {
            matcher: /\\.(?:png|jpg|jpeg|gif|webp|avif|ico|bmp)$/i,
            handler: new CacheFirst({ cacheName: 'public-image-cache-v2' }),
          },
      ];
      export const createNerythServiceWorker = (precacheEntries) => new Serwist({
        precacheEntries,
        runtimeCaching: nerythRuntimeCaching,
        precacheOptions: {
          cleanupOutdatedCaches: true,
        },
      });
    `);
    write(root, 'frontend/src/lib/pwaRegistration.ts', `
      const SERVICE_WORKER_URL = '/sw-network-only-v4.js';
      export const registerProductionServiceWorker = (serviceWorker) =>
        serviceWorker.register(SERVICE_WORKER_URL, {
          scope: '/',
          updateViaCache: 'none',
        });
    `);
    write(root, 'frontend/src/utils/cacheSecurity.ts', `
      const CURRENT_SW_PATH = '/sw-network-only-v4.js';
      export async function purgeLegacyApiCache(
        cacheStore = browserCacheStore(),
        workerContainer = browserWorkerContainer(),
      ) {
        const registrations = await workerContainer.getRegistrations();
        if (registrations.every(isCurrentRegistration)) return false;
        return unregisterWorkers(registrations);
      }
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

const createValidPwaFixture = (t) => createFixture(t, {
  indexSource: "import itemRoutes from './items';\nv1.use('/items', itemRoutes);\n",
  routeFiles: { items: "router.get('/stats', handler);\n" },
  frontendSource: "api.get('/items/stats');\n",
});

test('fails when a misleading comment masks navigation before the API rule', (t) => {
  const root = createValidPwaFixture(t);
  write(root, 'frontend/src/pwa/serviceWorker.ts', `
    import {
      CacheFirst,
      CacheableResponsePlugin,
      ExpirationPlugin,
      NetworkFirst,
      NetworkOnly,
      type PrecacheEntry,
      type RuntimeCaching,
      Serwist,
      StaleWhileRevalidate,
    } from 'serwist';
    import { isProtectedMediaRequest } from '../utils/protectedMediaCache';
    const boundedCachePlugins = () => [];
    // Misleading text must not satisfy the checker:
    // { matcher: /\\/api\\/.*/i, handler: new NetworkOnly() }
    export const nerythRuntimeCaching = [
      {
        matcher: ({ request }) => request.mode === 'navigate',
        handler: new NetworkFirst({ cacheName: 'navigation-shell-v2' }),
      },
      { matcher: /\\/api\\/.*/i, handler: new NetworkOnly() },
      {
        matcher: /\\.(?:png|jpg|jpeg|gif|webp|avif|ico|bmp)$/i,
        handler: new CacheFirst({ cacheName: 'public-image-cache-v2' }),
      },
    ];
    export const createNerythServiceWorker = (precacheEntries) => new Serwist({
      precacheEntries,
      runtimeCaching: nerythRuntimeCaching,
      precacheOptions: {
        cleanupOutdatedCaches: true,
      },
    });
  `);

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /exactly the seven approved ordered object-literal rules/);
});

test('fails when the image cache precedes the API rule', (t) => {
  const root = createValidPwaFixture(t);
  write(root, 'frontend/src/pwa/serviceWorker.ts', `
    import {
      CacheFirst,
      CacheableResponsePlugin,
      ExpirationPlugin,
      NetworkFirst,
      NetworkOnly,
      type PrecacheEntry,
      type RuntimeCaching,
      Serwist,
      StaleWhileRevalidate,
    } from 'serwist';
    import { isProtectedMediaRequest } from '../utils/protectedMediaCache';
    const boundedCachePlugins = () => [];
    export const nerythRuntimeCaching = [
      {
        matcher: /\\.(?:png|jpg|jpeg|gif|webp|avif|ico|bmp)$/i,
        handler: new CacheFirst({ cacheName: 'public-image-cache-v2' }),
      },
      { matcher: /\\/api\\/.*/i, handler: new NetworkOnly() },
      {
        matcher: ({ request }) => request.mode === 'navigate',
        handler: new NetworkFirst({ cacheName: 'navigation-shell-v2' }),
      },
    ];
    export const createNerythServiceWorker = (precacheEntries) => new Serwist({
      precacheEntries,
      runtimeCaching: nerythRuntimeCaching,
      precacheOptions: {
        cleanupOutdatedCaches: true,
      },
    });
  `);

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /exactly the seven approved ordered object-literal rules/);
});

test('fails when swSrc does not link the built entry to the service-worker factory', (t) => {
  const root = createValidPwaFixture(t);
  write(root, 'frontend/src/pwa/unlinkedEntry.ts', 'export {};\n');
  const viteConfig = fs.readFileSync(path.join(root, 'frontend/vite.config.ts'), 'utf8')
    .replace("swSrc: 'src/pwa/workerEntry.ts'", "swSrc: 'src/pwa/unlinkedEntry.ts'");
  write(root, 'frontend/vite.config.ts', viteConfig);

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /must import createNerythServiceWorker exactly once/);
});

test('fails when swDest and swUrl do not name the same worker', (t) => {
  const root = createValidPwaFixture(t);
  const viteConfig = fs.readFileSync(path.join(root, 'frontend/vite.config.ts'), 'utf8')
    .replace("swUrl: '/sw-network-only-v4.js'", "swUrl: '/different-worker.js'");
  write(root, 'frontend/vite.config.ts', viteConfig);

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /must describe the same root-scoped JavaScript worker/);
});

test('fails when native registration targets a different worker URL', (t) => {
  const root = createValidPwaFixture(t);
  const registration = fs.readFileSync(
    path.join(root, 'frontend/src/lib/pwaRegistration.ts'),
    'utf8',
  ).replace(
    "SERVICE_WORKER_URL = '/sw-network-only-v4.js'",
    "SERVICE_WORKER_URL = '/stale-worker.js'",
  );
  write(root, 'frontend/src/lib/pwaRegistration.ts', registration);

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /must exactly match the Serwist swUrl/);
});

test('fails when the native register call bypasses SERVICE_WORKER_URL', (t) => {
  const root = createValidPwaFixture(t);
  const registration = fs.readFileSync(
    path.join(root, 'frontend/src/lib/pwaRegistration.ts'),
    'utf8',
  ).replace(
    'serviceWorker.register(SERVICE_WORKER_URL',
    "serviceWorker.register('/stale-worker.js'",
  );
  write(root, 'frontend/src/lib/pwaRegistration.ts', registration);

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /Registration must pass SERVICE_WORKER_URL/);
});

test('fails when a navigate fallback is configured', (t) => {
  const root = createValidPwaFixture(t);
  const serviceWorker = fs.readFileSync(
    path.join(root, 'frontend/src/pwa/serviceWorker.ts'),
    'utf8',
  ).replace(
    'cleanupOutdatedCaches: true,',
    "cleanupOutdatedCaches: true,\n          navigateFallback: '/index.html',",
  );
  write(root, 'frontend/src/pwa/serviceWorker.ts', serviceWorker);

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /navigateFallback must remain disabled/);
});

test('fails when Vite config supplies a navigate fallback', (t) => {
  const root = createValidPwaFixture(t);
  const viteConfig = fs.readFileSync(path.join(root, 'frontend/vite.config.ts'), 'utf8')
    .replace(
      "injectionPoint: 'self.__SW_MANIFEST',",
      "injectionPoint: 'self.__SW_MANIFEST',\n        navigateFallback: '/index.html',",
    );
  write(root, 'frontend/vite.config.ts', viteConfig);

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /Vite Serwist navigateFallback must remain disabled/);
});

test('fails when HTML is added to the precache glob', (t) => {
  const root = createValidPwaFixture(t);
  const viteConfig = fs.readFileSync(path.join(root, 'frontend/vite.config.ts'), 'utf8')
    .replace(
      '**/*.{js,css,svg,png,woff,woff2}',
      '**/*.{html,js,css,svg,png,woff,woff2}',
    );
  write(root, 'frontend/vite.config.ts', viteConfig);

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /exact HTML-free asset allow-list/);
});

test('fails when outdated precache cleanup is disabled', (t) => {
  const root = createValidPwaFixture(t);
  const serviceWorker = fs.readFileSync(
    path.join(root, 'frontend/src/pwa/serviceWorker.ts'),
    'utf8',
  ).replace('cleanupOutdatedCaches: true', 'cleanupOutdatedCaches: false');
  write(root, 'frontend/src/pwa/serviceWorker.ts', serviceWorker);

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /must enable cleanupOutdatedCaches/);
});

test('fails when cache-security attestation drifts from the registered URL', (t) => {
  const root = createValidPwaFixture(t);
  const cacheSecurity = fs.readFileSync(
    path.join(root, 'frontend/src/utils/cacheSecurity.ts'),
    'utf8',
  ).replace(
    "CURRENT_SW_PATH = '/sw-network-only-v4.js'",
    "CURRENT_SW_PATH = '/stale-worker.js'",
  );
  write(root, 'frontend/src/utils/cacheSecurity.ts', cacheSecurity);

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /CURRENT_SW_PATH must exactly match/);
});

test('fails closed when a catch-all cache rule is inserted before the API rule', (t) => {
  const root = createValidPwaFixture(t);
  const file = path.join(root, 'frontend/src/pwa/serviceWorker.ts');
  const serviceWorker = fs.readFileSync(file, 'utf8').replace(
    '{ matcher: /\\/api\\/.*/i, handler: new NetworkOnly() },',
    [
      "{ matcher: /.*/, handler: new CacheFirst({ cacheName: 'unsafe-catch-all' }) },",
      '{ matcher: /\\/api\\/.*/i, handler: new NetworkOnly() },',
    ].join('\n          '),
  );
  write(root, 'frontend/src/pwa/serviceWorker.ts', serviceWorker);

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /exactly the seven approved ordered object-literal rules/);
});

test('fails closed when a second unsafe service-worker registration is present', (t) => {
  const root = createValidPwaFixture(t);
  const file = path.join(root, 'frontend/src/lib/pwaRegistration.ts');
  const registration = `${fs.readFileSync(file, 'utf8')}
    navigator.serviceWorker.register('/unsafe-worker.js', { scope: '/' });
  `;
  write(root, 'frontend/src/lib/pwaRegistration.ts', registration);

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /exactly one direct register call/);
});

test('fails closed when cache attestation is only a dead expression', (t) => {
  const root = createValidPwaFixture(t);
  const file = path.join(root, 'frontend/src/utils/cacheSecurity.ts');
  const cacheSecurity = fs.readFileSync(file, 'utf8').replace(
    'if (registrations.every(isCurrentRegistration)) return false;',
    'registrations.every(isCurrentRegistration);',
  );
  write(root, 'frontend/src/utils/cacheSecurity.ts', cacheSecurity);

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /must directly return false from its sole/);
});

test('fails closed when registrations are sourced from an empty spoofed collection', (t) => {
  const root = createValidPwaFixture(t);
  const file = path.join(root, 'frontend/src/utils/cacheSecurity.ts');
  const cacheSecurity = fs.readFileSync(file, 'utf8').replace(
    'const registrations = await workerContainer.getRegistrations();',
    'const registrations = [];',
  );
  write(root, 'frontend/src/utils/cacheSecurity.ts', cacheSecurity);

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /must source registrations exactly once/);
});

test('fails closed when the service worker adds an alternate fetch listener', (t) => {
  const root = createValidPwaFixture(t);
  const file = path.join(root, 'frontend/src/pwa/serviceWorker.ts');
  const serviceWorker = `${fs.readFileSync(file, 'utf8')}
    self.addEventListener('fetch', () => undefined);
  `;
  write(root, 'frontend/src/pwa/serviceWorker.ts', serviceWorker);

  const result = runChecker(root);

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /alternate runtime or fetch-listener/);
});
