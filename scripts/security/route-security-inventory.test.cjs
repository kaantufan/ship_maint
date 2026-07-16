'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  buildInventory,
  normalizeApiPath,
} = require('./route-security-inventory.cjs');

function writeFixture(files) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-route-inventory-'));
  for (const [relativePath, contents] of Object.entries(files)) {
    const target = path.join(rootDir, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  }
  return rootDir;
}

function securityFields(route) {
  return {
    auth: route.auth,
    minimumRole: route.minimumRole,
    facilityGuard: route.facilityGuard,
    validated: route.validated,
    rateLimited: route.rateLimited,
    audited: route.audited,
    securityStatus: route.securityStatus,
  };
}

function routeBy(inventory, method, routePath) {
  return inventory.routes.find((route) => route.method === method && route.path === routePath);
}

const FIXTURE_FILES = {
  'backend/src/index.ts': `
    import routes from './routes';
    app.use(validatePayloadStructure);
    app.use(auditMiddleware);
    app.use('/api', generalLimiter);
    app.use('/api/auth/login', authLimiter);
    app.use('/api/v1/auth/login', authLimiter);
    app.get('/api/csrf-token', csrfTokenHandler);
    app.get('/api/files/download', protectedSignedFileHeaders, signedDownloadHandler);
    app.use('/api', routes);
  `,
  'backend/src/routes/index.ts': `
    import personnelRoutes, { personnelHelper } from './personnel';
    import facilityRoutes from './facilities';
    import authRoutes from './auth';
    const router = Router();
    const v1 = Router();
    router.get('/health', healthHandler);
    router.post('/v1/role-mismatch', authenticate, requireRole('ADMIN'), validateRoleMutation, auditLog('ROLE_MUTATION'), mutateRole);
    router.post('/role-mismatch', authenticate, requireRole('MANAGER'), validateRoleMutation, auditLog('ROLE_MUTATION'), mutateRole);
    v1.use('/personnel', personnelRoutes);
    v1.use('/facilities', authenticate, facilityResolver, facilityRoutes);
    v1.use('/auth', authRoutes);
    router.use('/v1', v1);
    router.use('/', v1);
    export default router;
  `,
  'backend/src/routes/personnel.ts': `
    const router = Router();
    router.get('/', authenticate, listPersonnel);
    router.post('/', authenticate, requireRole('ADMIN'), validatePersonnelCreate, personnelLimiter, auditLog('PERSONNEL_CREATE'), createPersonnel);
    router.patch('/:id/nickname', authenticate, updateNickname);
    router.delete('/:id', authenticate, requireRole(UserRole.ADMIN), validateUUID('id'), auditLog('PERSONNEL_DELETE'), deletePersonnel);
    router.put('/:id/custom', authenticate, canManagePersonnelMiddleware, validateCustomUpdate, auditLog('PERSONNEL_CUSTOM'), updatePersonnel);
    router.get('/guard/purchase', authenticate, requirePurchaseOrderAccess, guardedHandler);
    router.get('/guard/work-order', authenticate, requireWorkOrderFacilityAccess, guardedHandler);
    router.get('/guard/photo', authenticate, authorizeMaintenancePhotoWriteMiddleware, guardedHandler);
    router.get('/guard/non-recovery', authenticateAdmin, requireNonRecoveryAdminSession, guardedHandler);
    router.get('/guard/generic-access', authenticate, requireTenantObjectAccess, guardedHandler);
    router.get('/guard/generic-authorize', authenticate, authorizeWidgetMiddleware, guardedHandler);
    router.get('/guard/generic-session', authenticate, requireStrongSession, guardedHandler);
    router.get('/guard/generic-capability', authenticate, requireWidgetCapability, guardedHandler);
    router.get('/known/non-security-helper', authenticate, requirementNormalizer, guardedHandler);
    router.get(dynamicPath, authenticate, dynamicHandler);
    export default router;
  `,
  'backend/src/routes/facilities.ts': `
    const router = Router();
    router.get('/:id', checkFacilityAccess, validateUUID('id'), getFacility);
    export default router;
  `,
  'backend/src/routes/auth.ts': `
    const router = Router();
    router.post('/login', validateLogin, loginHandler);
    export default router;
  `,
};

test('normalizes legacy and v1 aliases to one canonical API path', () => {
  assert.equal(normalizeApiPath('/api/v1/personnel'), '/api/personnel');
  assert.equal(normalizeApiPath('/api/personnel'), '/api/personnel');
});

test('combines route, router mount, direct app endpoint, limiter and audit evidence', (t) => {
  const rootDir = writeFixture(FIXTURE_FILES);
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const inventory = buildInventory({
    rootDir,
    publicRoutes: [
      'GET /api/health',
      'GET /api/csrf-token',
      'GET /api/files/download',
      'POST /api/auth/login',
    ],
  });

  assert.deepEqual(
    securityFields(routeBy(inventory, 'POST', '/api/personnel')),
    {
      auth: true,
      minimumRole: 'ADMIN',
      facilityGuard: false,
      validated: true,
      rateLimited: true,
      audited: true,
      securityStatus: 'PASS',
    },
  );

  assert.deepEqual(
    securityFields(routeBy(inventory, 'GET', '/api/facilities/:id')),
    {
      auth: true,
      minimumRole: null,
      facilityGuard: true,
      validated: true,
      rateLimited: true,
      audited: false,
      securityStatus: 'PASS',
    },
  );

  const personnel = routeBy(inventory, 'GET', '/api/personnel');
  assert.equal(personnel.auth, true);
  assert.deepEqual(personnel.evidence.aliases, ['/api/personnel', '/api/v1/personnel']);
  assert.equal(inventory.routes.filter((route) => route.method === 'GET' && route.path.endsWith('/personnel')).length, 1);

  assert.equal(routeBy(inventory, 'GET', '/api/health').securityStatus, 'PASS');
  assert.equal(routeBy(inventory, 'GET', '/api/csrf-token').rateLimited, true);
  assert.equal(routeBy(inventory, 'GET', '/api/files/download').securityStatus, 'PASS');
  assert.equal(routeBy(inventory, 'POST', '/api/auth/login').rateLimited, true);
  assert.equal(routeBy(inventory, 'POST', '/api/auth/login').audited, false);
  assert.equal(routeBy(inventory, 'POST', '/api/auth/login').securityStatus, 'FAIL');

  const roleMismatch = routeBy(inventory, 'POST', '/api/role-mismatch');
  assert.equal(roleMismatch.securityStatus, 'FAIL');
  assert.match(roleMismatch.evidence.reasons.join(' '), /alias security mismatch for minimumRole/);

  const enumRole = routeBy(inventory, 'DELETE', '/api/personnel/:id');
  assert.equal(enumRole.minimumRole, 'ADMIN');
  assert.equal(enumRole.securityStatus, 'PASS');

  const customRole = routeBy(inventory, 'PUT', '/api/personnel/:id/custom');
  assert.equal(customRole.securityStatus, 'UNKNOWN');
  assert.match(customRole.evidence.reasons.join(' '), /unresolved custom security guard semantics/);

  const unresolvedGuards = [
    ['/api/personnel/guard/purchase', 'requirePurchaseOrderAccess'],
    ['/api/personnel/guard/work-order', 'requireWorkOrderFacilityAccess'],
    ['/api/personnel/guard/photo', 'authorizeMaintenancePhotoWriteMiddleware'],
    ['/api/personnel/guard/non-recovery', 'requireNonRecoveryAdminSession'],
    ['/api/personnel/guard/generic-access', 'requireTenantObjectAccess'],
    ['/api/personnel/guard/generic-authorize', 'authorizeWidgetMiddleware'],
    ['/api/personnel/guard/generic-session', 'requireStrongSession'],
    ['/api/personnel/guard/generic-capability', 'requireWidgetCapability'],
  ];
  for (const [routePath, guard] of unresolvedGuards) {
    const route = routeBy(inventory, 'GET', routePath);
    assert.equal(route.securityStatus, 'UNKNOWN', `${guard} must fail closed`);
    assert.match(route.evidence.reasons.join(' '), new RegExp(guard));
  }

  assert.equal(routeBy(inventory, 'GET', '/api/personnel/known/non-security-helper').securityStatus, 'PASS');
});

test('fails closed for unallowlisted public routes and mutation guard gaps', (t) => {
  const rootDir = writeFixture(FIXTURE_FILES);
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const inventory = buildInventory({ rootDir, publicRoutes: [] });

  assert.equal(routeBy(inventory, 'GET', '/api/health').securityStatus, 'FAIL');
  assert.match(routeBy(inventory, 'GET', '/api/health').evidence.reasons.join(' '), /PUBLIC_ROUTE/);

  const mutation = routeBy(inventory, 'PATCH', '/api/personnel/:id/nickname');
  assert.equal(mutation.securityStatus, 'FAIL');
  assert.match(mutation.evidence.reasons.join(' '), /validation/);
});

test('marks unresolved dynamic route paths UNKNOWN', (t) => {
  const rootDir = writeFixture(FIXTURE_FILES);
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const inventory = buildInventory({ rootDir, publicRoutes: [] });
  const dynamic = inventory.routes.find((route) => route.securityStatus === 'UNKNOWN');

  assert.ok(dynamic);
  assert.match(dynamic.evidence.reasons.join(' '), /dynamic route path/);
});

test('is deterministic across repeated scans', (t) => {
  const rootDir = writeFixture(FIXTURE_FILES);
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const options = { rootDir, publicRoutes: ['GET /api/health'] };

  assert.equal(JSON.stringify(buildInventory(options)), JSON.stringify(buildInventory(options)));
});
