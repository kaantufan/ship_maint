'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  buildInventory,
  MIDDLEWARE_CAPABILITY_REGISTRY,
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

const FIXTURE_REVIEWED_VALIDATORS = Object.freeze([
  'validateAliasCallInResponse',
  'validateAsiUnreachableStatus',
  'validateAssignmentInResponse',
  'validateAuditWrite',
  'validateAwaitInResponse',
  'validateBigIntInResponse',
  'validateCallInResponse',
  'validateCompoundCondition',
  'validateConditionalHelper',
  'validateCustomUpdate',
  'validateDirectInline',
  'validateDirectReturnResponse',
  'validateDoubleNegation',
  'validateDoubleReturnUnreachable',
  'validateEqualityInline',
  'validateFiveHundred',
  'validateGetterInResponse',
  'validateIdentifierInResponse',
  'validateIgnored',
  'validateIgnoredHelperResult',
  'validateImportedHelper',
  'validateInlineSideEffect',
  'validateIsEmptyOnly',
  'validateLocalArrow',
  'validateLocalHelper',
  'validateLocalShadowHelper',
  'validateLogin',
  'validateMemberMutatedAlias',
  'validateMutableAlias',
  'validateNamespacedHelper',
  'validateNestedCallbackReturn',
  'validateNestedCondition',
  'validateNewInResponse',
  'validateNonTerminalResponse',
  'validateObjectAssignAlias',
  'validateParameterShadowHelper',
  'validateParameterShadowedAlias',
  'validatePayloadEnd',
  'validatePersonnelCreate',
  'validateReassignedAlias',
  'validateReassignedHandlerParameters',
  'validateReassignedHelper',
  'validateRoleMutation',
  'validateSafeEmptyEnd',
  'validateSafeLiteralPayload',
  'validateShadowedAlias',
  'validateShortCircuitStatus',
  'validateSideEffectHelper',
  'validateSimilarHelper',
  'validateSpreadInResponse',
  'validateUUID',
  'validateUnreachableStatus',
  'validateUnrelatedHandlerParameters',
  'validateUnrelatedHelperParameters',
]);

function buildFixtureInventory(options) {
  return buildInventory({
    ...options,
    reviewedValidationMiddleware: FIXTURE_REVIEWED_VALIDATORS,
  });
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
    import { validateRoleMutation } from '../middleware/validators';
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
    import { body, validationResult } from 'express-validator';
    import { prisma } from '../config/database';
    import { ${FIXTURE_REVIEWED_VALIDATORS.join(', ')} } from '../middleware/validators';
    import { writeActivityEvent } from '../services/activityEventService';
    import { writeAdminAudit } from '../services/adminAuditService';
    import { authService } from '../services/authService';
    import { rotateRefreshToken } from '../services/adminSessionService';
    const router = Router();
    function rejectInvalidRequest(req, res) {
      const errors = validationResult(req);
      if (errors.isEmpty()) return false;
      res.status(400).json({ error: 'invalid' });
      return true;
    }
    function similarRejectInvalidRequest(req, res) {
      const errors = validationResult(req);
      if (errors.isEmpty()) return false;
      res.status(500).json({ error: 'wrong status family' });
      return true;
    }
    function conditionalRejectInvalidRequest(req, res) {
      const errors = validationResult(req);
      if (errors.isEmpty()) return false;
      if (featureFlag) { res.status(400).json({ error: 'conditional rejection' }); return true; }
      return false;
    }
    function sideEffectRejectInvalidRequest(req, res) {
      const errors = validationResult(req);
      if (errors.isEmpty()) return false;
      res.status(400).json({ error: 'invalid' });
      sideEffect();
      return true;
    }
    function reassignedRejectInvalidRequest(req, res) {
      const errors = validationResult(req);
      if (errors.isEmpty()) return false;
      res.status(400).json({ error: 'invalid' });
      return true;
    }
    reassignedRejectInvalidRequest = () => false;
    function unrelatedParameterRejectInvalidRequest(request, response) {
      const errors = validationResult(req);
      if (errors.isEmpty()) return false;
      res.status(400).json({ error: 'invalid' });
      return true;
    }
    const rejectInvalidArrow = (req, res) => {
      const errors = validationResult(req);
      if (errors.isEmpty()) return false;
      res.status(422).json({ error: 'invalid' });
      return true;
    };
    router.get('/', authenticate, listPersonnel);
    router.post('/', authenticate, requireRole('ADMIN'), validatePersonnelCreate, personnelLimiter, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.patch('/:id/nickname', authenticate, updateNickname);
    router.delete('/:id', authenticate, requireRole(UserRole.ADMIN), validateUUID('id'), async (req, res) => { if (rejectInvalidRequest(req, res)) return; await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/ignored', authenticate, validateIgnored, async (req, res) => { validationResult(req); await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/is-empty-only', authenticate, validateIsEmptyOnly, async (req, res) => { const errors = validationResult(req); errors.isEmpty(); await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/five-hundred', authenticate, validateFiveHundred, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(500).json({ error: 'wrong status family' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/direct-inline', authenticate, validateDirectInline, async (req, res) => { if (!validationResult(req).isEmpty()) { res.status(409).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/direct-return-response', authenticate, validateDirectReturnResponse, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) return res.status(422).send('invalid'); await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/safe-literal-payload', authenticate, validateSafeLiteralPayload, async (req: Request, res: Response) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: { code: 'INVALID', retry: false }, items: [1, null, 'x'] }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/safe-empty-end', authenticate, validateSafeEmptyEnd, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).end(); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/equality-inline', authenticate, validateEqualityInline, async (req, res) => { const errors = validationResult(req); if (errors.isEmpty() === false) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/compound-condition', authenticate, validateCompoundCondition, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty() && featureFlag) { res.status(400).json({ error: 'conditional rejection' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/double-negation', authenticate, validateDoubleNegation, async (req, res) => { const errors = validationResult(req); if (!!errors.isEmpty()) { res.status(400).json({ error: 'rejects valid input' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/nested-condition', authenticate, validateNestedCondition, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { if (featureFlag) { res.status(400).json({ error: 'conditional rejection' }); return; } } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/nested-callback-return', authenticate, validateNestedCallbackReturn, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); callbacks.forEach(() => { return; }); } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/short-circuit-status', authenticate, validateShortCircuitStatus, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { featureFlag && res.status(400).json({ error: 'conditional rejection' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/unreachable-status', authenticate, validateUnreachableStatus, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { return; res.status(400).json({ error: 'unreachable' }); } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/asi-unreachable-status', authenticate, validateAsiUnreachableStatus, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { return
      res.status(400).json({ error: 'unreachable after ASI' }); } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/reassigned-alias', authenticate, validateReassignedAlias, async (req, res) => { let errors = validationResult(req); errors = fakeErrors; if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/mutable-alias', authenticate, validateMutableAlias, async (req, res) => { let errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/shadowed-alias', authenticate, validateShadowedAlias, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } { const errors = fakeErrors; consume(errors); } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/parameter-shadowed-alias', authenticate, validateParameterShadowedAlias, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } const inspect = (errors) => consume(errors); inspect(fakeErrors); await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/inline-side-effect', authenticate, validateInlineSideEffect, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); await sideEffect(); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/double-return-unreachable', authenticate, validateDoubleReturnUnreachable, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { return; res.status(400).json({ error: 'unreachable' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/non-terminal-response', authenticate, validateNonTerminalResponse, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).render('invalid'); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/call-in-response', authenticate, validateCallInResponse, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json(makePayload()); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/alias-call-in-response', authenticate, validateAliasCallInResponse, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ details: errors.array() }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/await-in-response', authenticate, validateAwaitInResponse, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json(await makePayload()); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/new-in-response', authenticate, validateNewInResponse, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json(new ErrorPayload()); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/assignment-in-response', authenticate, validateAssignmentInResponse, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ code: errorCode = 'INVALID' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/getter-in-response', authenticate, validateGetterInResponse, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ get danger() { return payload; } }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/spread-in-response', authenticate, validateSpreadInResponse, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ ...payload }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/identifier-in-response', authenticate, validateIdentifierInResponse, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json(payload); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/bigint-in-response', authenticate, validateBigIntInResponse, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json(1n); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/payload-end', authenticate, validatePayloadEnd, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).end(payload); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/member-mutated-alias', authenticate, validateMemberMutatedAlias, async (req, res) => { const errors = validationResult(req); errors.isEmpty = () => false; if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/object-assign-alias', authenticate, validateObjectAssignAlias, async (req, res) => { const errors = validationResult(req); Object.assign(errors, { isEmpty: () => false }); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/exact-express-chain', authenticate, body('name').isString().isLength({ min: 1 }), async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/leading-try', authenticate, body('name').isString(), async (req, res) => { try { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); } catch { res.status(500).json({ error: 'failed' }); } });
    router.post('/validation/conditional-try', authenticate, body('name').isString(), async (req, res) => { if (featureFlag) { try { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } } catch {} } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/try-nested-callback', authenticate, body('name').isString(), async (req, res) => { try { callbacks.forEach(() => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } }); await writeActivityEvent({}); res.json({ success: true }); } catch {} });
    router.post('/validation/try-ignored-result', authenticate, body('name').isString(), async (req, res) => { try { validationResult(req); await writeActivityEvent({}); res.json({ success: true }); } catch {} });
    router.post('/validation/try-shadowed-alias', authenticate, body('name').isString(), async (req, res) => { try { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } { const errors = fakeErrors; consume(errors); } await writeActivityEvent({}); res.json({ success: true }); } catch {} });
    router.post('/validation/try-reassigned-alias', authenticate, body('name').isString(), async (req, res) => { try { const errors = validationResult(req); errors.isEmpty = fakeIsEmpty; if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); } catch {} });
    router.post('/validation/try-lookalike', authenticate, body('name').isString(), async (req, res) => { try { const errors = fake.validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); } catch {} });
    router.post('/validation/unreviewed-lookalike', authenticate, validateLooksReviewed, async (req, res) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/request-member-logical-assignment', authenticate, validateUUID('id'), async (req, res) => { const errors = validationResult(req); req.user ||= fakeUser; if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/response-member-logical-assignment', authenticate, validateUUID('id'), async (req, res) => { const errors = validationResult(req); res.locals ??= {}; if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/object-assign-request', authenticate, validateUUID('id'), async (req, res) => { const errors = validationResult(req); Object.assign(req, fakeRequest); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/destructured-request-reassignment', authenticate, validateUUID('id'), async (req, res) => { const errors = validationResult(req); ({ req } = fakeBindings); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/local-helper', authenticate, validateLocalHelper, async (req, res) => { if (rejectInvalidRequest(req, res)) return; await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/local-arrow', authenticate, validateLocalArrow, async (req, res) => { if (rejectInvalidArrow(req, res)) return; await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/imported-helper', authenticate, validateImportedHelper, async (req, res) => { if (importedRejectInvalidRequest(req, res)) return; await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/namespaced-helper', authenticate, validateNamespacedHelper, async (req, res) => { if (validators.rejectInvalidRequest(req, res)) return; await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/similar-helper', authenticate, validateSimilarHelper, async (req, res) => { if (similarRejectInvalidRequest(req, res)) return; await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/conditional-helper', authenticate, validateConditionalHelper, async (req, res) => { if (conditionalRejectInvalidRequest(req, res)) return; await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/side-effect-helper', authenticate, validateSideEffectHelper, async (req, res) => { if (sideEffectRejectInvalidRequest(req, res)) return; await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/reassigned-helper', authenticate, validateReassignedHelper, async (req, res) => { if (reassignedRejectInvalidRequest(req, res)) return; await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/local-shadow-helper', authenticate, validateLocalShadowHelper, async (req, res) => { const rejectInvalidRequest = () => false; if (rejectInvalidRequest(req, res)) return; await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/parameter-shadow-helper', authenticate, validateParameterShadowHelper, async (req, res, rejectInvalidRequest) => { if (rejectInvalidRequest(req, res)) return; await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/unrelated-handler-parameters', authenticate, validateUnrelatedHandlerParameters, async (request, response) => { const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); response.json({ success: true }); });
    router.post('/validation/reassigned-handler-parameters', authenticate, validateReassignedHandlerParameters, async (req, res) => { req = globalRequest; res = globalResponse; const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/unrelated-helper-parameters', authenticate, validateUnrelatedHelperParameters, async (req, res) => { if (unrelatedParameterRejectInvalidRequest(req, res)) return; await writeActivityEvent({}); res.json({ success: true }); });
    router.post('/validation/helper-result-ignored', authenticate, validateIgnoredHelperResult, async (req, res) => { rejectInvalidRequest(req, res); await writeActivityEvent({}); res.json({ success: true }); });
    router.put('/:id/custom', authenticate, canManagePersonnelMiddleware, validateCustomUpdate, auditLog('PERSONNEL_CUSTOM'), updatePersonnel);
    router.get('/guard/purchase', authenticate, requirePurchaseOrderAccess, guardedHandler);
    router.get('/guard/work-order', authenticate, requireWorkOrderFacilityAccess, guardedHandler);
    router.get('/guard/photo', authenticate, authorizeMaintenancePhotoWriteMiddleware, guardedHandler);
    router.get('/guard/non-recovery', authenticateAdmin, requireNonRecoveryAdminSession, guardedHandler);
    router.get('/guard/admin-permission', authenticateAdmin, requireAdminPermission('tenant.read'), guardedHandler);
    router.get('/guard/admin-step-up', authenticateAdmin, requireAdminStepUp(), guardedHandler);
    router.get('/guard/fresh-admin-step-up', authenticateAdmin, requireFreshAdminStepUp(), guardedHandler);
    router.get('/guard/privileged-analytics', authenticateAdmin, requirePrivilegedAnalyticsAccess, guardedHandler);
    router.get('/guard/admin-permission-only', requireAdminPermission('tenant.read'), guardedHandler);
    router.get('/guard/role-only', requireRole('ADMIN'), guardedHandler);
    router.get('/guard/platform-admin-only', requirePlatformAdmin, guardedHandler);
    router.get('/guard/exact-tenant-admin-only', requireExactTenantAdmin, guardedHandler);
    router.get('/guard/non-recovery-only', requireNonRecoveryAdminSession, guardedHandler);
    router.get('/guard/privileged-analytics-only', requirePrivilegedAnalyticsAccess, guardedHandler);
    router.get('/guard/has-permission', authenticate, hasPermission('widget.read'), guardedHandler);
    router.get('/guard/api-permission', authenticateApiKey, requireApiPermission('widget.read'), guardedHandler);
    router.get('/guard/auth-lookalike', authenticateAdminPreview, guardedHandler);
    router.get('/guard/namespaced-role', authenticate, fake.requireRole('ADMIN'), guardedHandler);
    router.get('/guard/namespaced-exact-admin', authenticate, fake.requireExactTenantAdmin, guardedHandler);
    router.get('/guard/phantom-facility', authenticate, requireFacilityAccess, guardedHandler);
    router.get('/guard/similar-admin-step-up', authenticateAdmin, requireAdminBackupStepUp(), guardedHandler);
    router.get('/guard/similar-analytics', authenticateAdmin, requireAnotherPrivilegedAnalyticsAccess, guardedHandler);
    router.get('/guard/generic-access', authenticate, requireTenantObjectAccess, guardedHandler);
    router.get('/guard/generic-authorize', authenticate, authorizeWidgetMiddleware, guardedHandler);
    router.get('/guard/generic-session', authenticate, requireStrongSession, guardedHandler);
    router.get('/guard/generic-capability', authenticate, requireWidgetCapability, guardedHandler);
    router.get('/known/non-security-helper', authenticate, requirementNormalizer, guardedHandler);
    router.get(dynamicPath, authenticate, dynamicHandler);
    router.post('/audit/admin-log', authenticateAdmin, validateAuditWrite, async (_req, res) => { await prisma.adminAuditLog.create({ data: {} }); res.send('ok'); });
    router.post('/audit/god-log', authenticateAdmin, validateAuditWrite, async (_req, res) => { await prisma.godAuditLog.create({ data: {} }); res.send('ok'); });
    router.post('/audit/writer', authenticateAdmin, validateAuditWrite, async (_req, res) => { await writeAdminAudit({}); res.send('ok'); });
    router.post('/audit/login-attempt', authenticateAdmin, validateAuditWrite, async (_req, res) => { await authService.recordLoginAttempt('user', 'ip', true); res.send('ok'); });
    router.post('/audit/session-refresh', authenticateAdmin, validateAuditWrite, async (req, res) => { await authService.refreshTokens('token', req); res.send('ok'); });
    router.post('/audit/session-revoke', authenticateAdmin, validateAuditWrite, async (_req, res) => { await authService.revokeToken('token'); res.send('ok'); });
    router.post('/audit/device-confirm-remove', authenticateAdmin, validateAuditWrite, async (req, res) => { await authService.confirmDeviceSessionRemoval('token', { requestId: req.requestId }); res.send('ok'); });
    router.post('/audit/device-force-remove', authenticateAdmin, validateAuditWrite, async (req, res) => { await authService.removeDeviceSession('company', 'user', 'session', { requestId: req.requestId }); res.send('ok'); });
    router.post('/audit/admin-session-refresh', authenticateAdmin, validateAuditWrite, async (_req, res) => { await rotateRefreshToken('session', 'token'); res.send('ok'); });
    router.post('/audit/namespaced-auth-service', authenticateAdmin, validateAuditWrite, async (_req, res) => { await fake.authService.refreshTokens('token'); res.send('ok'); });
    router.post('/audit/namespaced-device-remove', authenticateAdmin, validateAuditWrite, async (_req, res) => { await fake.authService.removeDeviceSession('company', 'user', 'session'); res.send('ok'); });
    router.post('/audit/similar-device-remove', authenticateAdmin, validateAuditWrite, async (_req, res) => { await authService.removeDeviceSessionNow('company', 'user', 'session'); res.send('ok'); });
    router.post('/audit/logger-info', authenticateAdmin, validateAuditWrite, async (_req, res) => { logger.info('changed'); res.send('ok'); });
    router.post('/audit/random-name', authenticateAdmin, validateAuditWrite, async (_req, res) => { await persistSecurityAudit({}); res.send('ok'); });
    router.post('/audit/namespaced-writer', authenticateAdmin, validateAuditWrite, async (_req, res) => { await fake.writeAdminAudit({}); res.send('ok'); });
    router.post('/audit/shadow-prisma', authenticateAdmin, validateAuditWrite, async (_req, res) => { await fake.prisma.adminAuditLog.create({ data: {} }); res.send('ok'); });
    router.post('/audit/phantom-middleware', authenticateAdmin, validateAuditWrite, auditLog('CHANGE'), handler);
    router.post('/audit/phantom-admin-middleware', authenticateAdmin, validateAuditWrite, logAdminActivity('CHANGE'), handler);
    export default router;
  `,
  'backend/src/routes/facilities.ts': `
    import { validateUUID } from '../middleware/validators';
    const router = Router();
    router.get('/:id', checkFacilityAccess, validateUUID('id'), getFacility);
    export default router;
  `,
  'backend/src/routes/auth.ts': `
    import { validateLogin } from '../middleware/validators';
    const router = Router();
    router.post('/login', validateLogin, loginHandler);
    export default router;
  `,
};

function bindingFixture(routeSource) {
  return {
    'backend/src/index.ts': `
      import routes from './routes';
      app.use('/api', routes);
    `,
    'backend/src/routes/index.ts': `
      import bindingRoutes from './binding';
      const router = Router();
      router.use('/binding', bindingRoutes);
      export default router;
    `,
    'backend/src/routes/binding.ts': routeSource,
  };
}

test('normalizes legacy and v1 aliases to one canonical API path', () => {
  assert.equal(normalizeApiPath('/api/v1/personnel'), '/api/personnel');
  assert.equal(normalizeApiPath('/api/personnel'), '/api/personnel');
});

test('publishes exact middleware capabilities without treating authorization guards as authenticators', () => {
  const expectedFields = ['audit', 'auth', 'facility', 'role', 'stepUp', 'validation'];
  for (const name of [
    'requireAdminPermission',
    'requireAdminStepUp',
    'requireFreshAdminStepUp',
    'requireNonRecoveryAdminSession',
    'requirePrivilegedAnalyticsAccess',
  ]) {
    assert.deepEqual(Object.keys(MIDDLEWARE_CAPABILITY_REGISTRY[name]).sort(), expectedFields);
  }

  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requireAdminPermission.auth, false);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requireAdminPermission.role, true);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requireRole.auth, false);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requireRole.role, true);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requirePlatformAdmin.auth, false);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requirePlatformAdmin.role, true);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requireExactTenantAdmin.auth, false);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requireExactTenantAdmin.role, true);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requireAdminStepUp.auth, false);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requireAdminStepUp.stepUp, true);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requireFreshAdminStepUp.auth, false);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requireFreshAdminStepUp.stepUp, true);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requireNonRecoveryAdminSession.auth, false);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requireNonRecoveryAdminSession.stepUp, false);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requirePrivilegedAnalyticsAccess.auth, false);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requirePrivilegedAnalyticsAccess.role, true);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.hasPermission, undefined);
  assert.equal(MIDDLEWARE_CAPABILITY_REGISTRY.requireApiPermission, undefined);
});

test('combines route, router mount, direct app endpoint, limiter and audit evidence', (t) => {
  const rootDir = writeFixture(FIXTURE_FILES);
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const inventory = buildFixtureInventory({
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
      validated: false,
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

  for (const routePath of [
    '/api/personnel/guard/non-recovery',
    '/api/personnel/guard/admin-permission',
    '/api/personnel/guard/admin-step-up',
    '/api/personnel/guard/fresh-admin-step-up',
    '/api/personnel/guard/privileged-analytics',
  ]) {
    const route = routeBy(inventory, 'GET', routePath);
    assert.equal(route.auth, true, `${routePath} inherits authenticateAdmin`);
    assert.equal(route.securityStatus, 'PASS', `${routePath} has exact reviewed semantics`);
  }

  for (const routePath of [
    '/api/personnel/guard/admin-permission-only',
    '/api/personnel/guard/role-only',
    '/api/personnel/guard/platform-admin-only',
    '/api/personnel/guard/exact-tenant-admin-only',
    '/api/personnel/guard/non-recovery-only',
    '/api/personnel/guard/privileged-analytics-only',
    '/api/personnel/guard/auth-lookalike',
  ]) {
    const route = routeBy(inventory, 'GET', routePath);
    assert.equal(route.auth, false, `${routePath} must not manufacture authentication`);
    assert.equal(route.securityStatus, 'FAIL', `${routePath} fails for missing authentication, not unknown semantics`);
    assert.match(route.evidence.reasons.join(' '), /missing auth/);
    assert.doesNotMatch(route.evidence.reasons.join(' '), /unresolved custom security guard semantics/);
  }

  for (const [routePath, guard] of [
    ['/api/personnel/guard/similar-admin-step-up', 'requireAdminBackupStepUp'],
    ['/api/personnel/guard/similar-analytics', 'requireAnotherPrivilegedAnalyticsAccess'],
    ['/api/personnel/guard/has-permission', 'hasPermission'],
    ['/api/personnel/guard/api-permission', 'requireApiPermission'],
    ['/api/personnel/guard/namespaced-role', 'fake'],
    ['/api/personnel/guard/namespaced-exact-admin', 'fake'],
    ['/api/personnel/guard/phantom-facility', 'requireFacilityAccess'],
  ]) {
    const route = routeBy(inventory, 'GET', routePath);
    assert.equal(route.securityStatus, 'UNKNOWN', `${guard} must not inherit similar-name semantics`);
    assert.match(route.evidence.reasons.join(' '), new RegExp(guard));
  }

  assert.equal(routeBy(inventory, 'GET', '/api/personnel/guard/namespaced-role').minimumRole, null);
  assert.equal(routeBy(inventory, 'GET', '/api/personnel/guard/namespaced-exact-admin').minimumRole, null);

  assert.equal(routeBy(inventory, 'GET', '/api/personnel/known/non-security-helper').securityStatus, 'PASS');
});

test('recognizes only reviewed exact audit callsites in handlers', (t) => {
  const rootDir = writeFixture(FIXTURE_FILES);
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const inventory = buildFixtureInventory({ rootDir, publicRoutes: [] });
  for (const routePath of [
    '/api/personnel/audit/admin-log',
    '/api/personnel/audit/god-log',
    '/api/personnel/audit/writer',
    '/api/personnel/audit/login-attempt',
    '/api/personnel/audit/session-refresh',
    '/api/personnel/audit/session-revoke',
    '/api/personnel/audit/device-confirm-remove',
    '/api/personnel/audit/device-force-remove',
    '/api/personnel/audit/admin-session-refresh',
  ]) {
    assert.equal(routeBy(inventory, 'POST', routePath).audited, true, `${routePath} has reviewed audit evidence`);
  }

  for (const routePath of [
    '/api/personnel/audit/logger-info',
    '/api/personnel/audit/random-name',
    '/api/personnel/audit/namespaced-writer',
    '/api/personnel/audit/shadow-prisma',
    '/api/personnel/audit/phantom-middleware',
    '/api/personnel/audit/phantom-admin-middleware',
    '/api/personnel/audit/namespaced-auth-service',
    '/api/personnel/audit/namespaced-device-remove',
    '/api/personnel/audit/similar-device-remove',
  ]) {
    const route = routeBy(inventory, 'POST', routePath);
    assert.equal(route.audited, false, `${routePath} must not count as an audit`);
    assert.match(route.evidence.reasons.join(' '), /no provable.*audit path/);
  }
});

test('rejects shadowed reviewed auth-service audit callsites', (t) => {
  const rootDir = writeFixture(bindingFixture(`
    import { authService } from '../services/authService';
    const router = Router();
    router.post('/check', authenticate, body('name').isString(), async (_req, res) => {
      const authService = fakeAuthService;
      await authService.revokeToken('token');
      res.json({ success: true });
    });
    export default router;
  `));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const route = routeBy(buildInventory({ rootDir, publicRoutes: [] }), 'POST', '/api/binding/check');
  assert.equal(route.audited, false);
  assert.match(route.evidence.reasons.join(' '), /no provable.*audit path/);
});

test('recognizes only exact awaited unconditional admin-domain service boundaries', (t) => {
  const rootDir = writeFixture(bindingFixture(`
    import { body, validationResult } from 'express-validator';
    import { adminDomainService } from '../services/adminDomainService';
    const router = Router();
    router.post('/domain-add', authenticateAdmin, body('domain').isString(), async (req, res) => { if (!validationResult(req).isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await adminDomainService.addDomain('company', 'domain', 'app', {}); res.json({ success: true }); });
    router.post('/domain-verify', authenticateAdmin, body('domain').isString(), async (req, res) => { if (!validationResult(req).isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await adminDomainService.verifyDomain('company', 'domain', {}); res.json({ success: true }); });
    router.delete('/domain-delete', authenticateAdmin, body('domain').isString(), async (req, res) => { if (!validationResult(req).isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await adminDomainService.deleteDomain('company', 'domain', {}); res.json({ success: true }); });
    router.post('/ignored', authenticateAdmin, body('domain').isString(), async (req, res) => { if (!validationResult(req).isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } adminDomainService.addDomain('company', 'domain', 'app', {}); res.json({ success: true }); });
    router.post('/conditional', authenticateAdmin, body('domain').isString(), async (req, res) => { if (!validationResult(req).isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } if (featureFlag) await adminDomainService.addDomain('company', 'domain', 'app', {}); res.json({ success: true }); });
    router.post('/similar', authenticateAdmin, body('domain').isString(), async (req, res) => { if (!validationResult(req).isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await adminDomainService.addDomainNow('company', 'domain', 'app', {}); res.json({ success: true }); });
    router.post('/namespaced', authenticateAdmin, body('domain').isString(), async (req, res) => { if (!validationResult(req).isEmpty()) { res.status(400).json({ error: 'invalid' }); return; } await fake.adminDomainService.addDomain('company', 'domain', 'app', {}); res.json({ success: true }); });
    export default router;
  `));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const inventory = buildFixtureInventory({ rootDir, publicRoutes: [] });
  for (const [method, routePath] of [
    ['POST', '/api/binding/domain-add'],
    ['POST', '/api/binding/domain-verify'],
    ['DELETE', '/api/binding/domain-delete'],
  ]) {
    const route = routeBy(inventory, method, routePath);
    assert.equal(route.audited, true, `${routePath} has an exact atomic service boundary: ${JSON.stringify(route)}`);
  }
  for (const routePath of ['/api/binding/ignored', '/api/binding/conditional', '/api/binding/similar', '/api/binding/namespaced']) {
    assert.equal(routeBy(inventory, 'POST', routePath).audited, false, `${routePath} must not prove the atomic boundary`);
  }

  const shadowRoot = writeFixture(bindingFixture(`
    import { body, validationResult } from 'express-validator';
    import { adminDomainService } from '../services/adminDomainService';
    const router = Router();
    router.post('/shadowed', authenticateAdmin, body('domain').isString(), async (req, res) => {
      if (!validationResult(req).isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      const adminDomainService = fake;
      await adminDomainService.addDomain('company', 'domain', 'app', {});
      res.json({ success: true });
    });
    export default router;
  `));
  t.after(() => fs.rmSync(shadowRoot, { recursive: true, force: true }));
  const shadowInventory = buildFixtureInventory({ rootDir: shadowRoot, publicRoutes: [] });
  assert.equal(routeBy(shadowInventory, 'POST', '/api/binding/shadowed').audited, false);
});

test('requires exact audit provenance, awaited execution and the mutation durable boundary', (t) => {
  const rootDir = writeFixture(bindingFixture(`
    import { body, validationResult } from 'express-validator';
    import { prisma } from '../config/database';
    import { writeAdminAudit } from '../services/adminAuditService';
    import { authService } from '../services/lookalikeAuthService';
    const router = Router();

    router.post('/audit/same-boundary', authenticate, body('name').isString(), async (req, res) => {
      const errors = validationResult(req);
      if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      await prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: 'user-id' }, data: { name: req.body.name } });
        await writeAdminAudit({ action: 'ADMIN_USER_UPDATE' }, tx);
      });
      res.json({ success: true });
    });

    router.post('/audit/wrong-module', authenticate, body('name').isString(), async (req, res) => {
      const errors = validationResult(req);
      if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      await authService.revokeToken('token');
      res.json({ success: true });
    });

    router.post('/audit/ignored-promise', authenticate, body('name').isString(), async (req, res) => {
      const errors = validationResult(req);
      if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      writeAdminAudit({ action: 'ADMIN_USER_UPDATE' });
      res.json({ success: true });
    });

    router.post('/audit/conditional', authenticate, body('name').isString(), async (req, res) => {
      const errors = validationResult(req);
      if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      if (featureFlag) await writeAdminAudit({ action: 'ADMIN_USER_UPDATE' });
      res.json({ success: true });
    });

    router.post('/audit/wrong-boundary', authenticate, body('name').isString(), async (req, res) => {
      const errors = validationResult(req);
      if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      await prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: 'user-id' }, data: { name: req.body.name } });
      });
      await writeAdminAudit({ action: 'ADMIN_USER_UPDATE' });
      res.json({ success: true });
    });

    export default router;
  `));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const inventory = buildInventory({ rootDir, publicRoutes: [] });
  assert.equal(routeBy(inventory, 'POST', '/api/binding/audit/same-boundary').audited, true);

  const adversarialPaths = [
    '/api/binding/audit/wrong-module',
    '/api/binding/audit/ignored-promise',
    '/api/binding/audit/conditional',
    '/api/binding/audit/wrong-boundary',
  ];
  assert.deepEqual(
    adversarialPaths.map((routePath) => routeBy(inventory, 'POST', routePath).audited),
    [false, false, false, false],
  );
  for (const routePath of adversarialPaths) {
    const route = routeBy(inventory, 'POST', routePath);
    assert.match(route.evidence.reasons.join(' '), /no provable.*audit path/);
  }
});

test('recognizes only exact awaited platform administrator management service calls', (t) => {
  const rootDir = writeFixture(bindingFixture(`
    import { body, validationResult } from 'express-validator';
    import { prisma } from '../config/database';
    import { adminUserManagementService } from '../services/adminUserManagementService';
    import { adminUserManagementService as wrongService } from '../services/lookalikeAdminUserManagementService';
    import * as services from '../services/adminUserManagementService';
    const router = Router();
    router.post('/exact', authenticateAdmin, body('name').isString(), async (req, res) => {
      const errors = validationResult(req);
      if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      await adminUserManagementService.create({}, {});
      res.json({ success: true });
    });
    router.post('/wrong-import', authenticateAdmin, body('name').isString(), async (req, res) => {
      const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      await wrongService.create({}, {}); res.json({ success: true });
    });
    router.post('/namespaced', authenticateAdmin, body('name').isString(), async (req, res) => {
      const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      await services.adminUserManagementService.create({}, {}); res.json({ success: true });
    });
    router.post('/similar', authenticateAdmin, body('name').isString(), async (req, res) => {
      const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      await adminUserManagementService.createUnsafe({}, {}); res.json({ success: true });
    });
    router.post('/ignored', authenticateAdmin, body('name').isString(), async (req, res) => {
      const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      adminUserManagementService.create({}, {}); res.json({ success: true });
    });
    router.post('/conditional', authenticateAdmin, body('name').isString(), async (req, res) => {
      const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      if (featureFlag) await adminUserManagementService.create({}, {}); res.json({ success: true });
    });
    router.post('/mutation-outside-wrapper', authenticateAdmin, body('name').isString(), async (req, res) => {
      const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      await adminUserManagementService.update('id', {}, {});
      await prisma.adminUser.update({ where: { id: 'id' }, data: { name: 'unsafe' } });
      res.json({ success: true });
    });
    export default router;
  `));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const inventory = buildInventory({ rootDir, publicRoutes: [] });
  assert.equal(routeBy(inventory, 'POST', '/api/binding/exact').audited, true);
  for (const routePath of [
    '/api/binding/wrong-import',
    '/api/binding/namespaced',
    '/api/binding/similar',
    '/api/binding/ignored',
    '/api/binding/conditional',
    '/api/binding/mutation-outside-wrapper',
  ]) {
    const route = routeBy(inventory, 'POST', routePath);
    assert.equal(route.audited, false, `${routePath} must fail closed`);
    assert.equal(route.securityStatus, 'FAIL');
  }

  const shadowRoot = writeFixture(bindingFixture(`
    import { body, validationResult } from 'express-validator';
    import { adminUserManagementService } from '../services/adminUserManagementService';
    const router = Router();
    router.post('/shadowed', authenticateAdmin, body('name').isString(), async (req, res) => {
      const errors = validationResult(req); if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      const adminUserManagementService = fake;
      await adminUserManagementService.create({}, {});
      res.json({ success: true });
    });
    export default router;
  `));
  t.after(() => fs.rmSync(shadowRoot, { recursive: true, force: true }));
  const shadow = routeBy(buildInventory({ rootDir: shadowRoot, publicRoutes: [] }), 'POST', '/api/binding/shadowed');
  assert.equal(shadow.audited, false);
  assert.equal(shadow.securityStatus, 'FAIL');
});

test('rejects conditional atomic audit services and tenant-client auto-commit mutations', (t) => {
  const directMutationMethods = [
    'create',
    'createMany',
    'delete',
    'deleteMany',
    'update',
    'updateMany',
    'upsert',
  ];
  const rootDir = writeFixture(bindingFixture(`
    import { body, validationResult } from 'express-validator';
    import { getTenantPrisma } from '../config/tenantPrisma';
    import { writeAdminAudit } from '../services/adminAuditService';
    import { authService } from '../services/authService';
    const router = Router();

    router.post('/audit/conditional-atomic', authenticate, body('name').isString(), async (req, res) => {
      const errors = validationResult(req);
      if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      if (featureFlag) await authService.revokeToken('token');
      res.json({ success: true });
    });

    router.post('/audit/tenant-same-boundary', authenticate, body('name').isString(), async (req, res) => {
      const errors = validationResult(req);
      if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      const db = getTenantPrisma(req.user.companyId);
      await db.$transaction(async (tx) => {
        await tx.user.update({ where: { id: 'user-id' }, data: { name: req.body.name } });
        await writeAdminAudit({ action: 'ADMIN_USER_UPDATE' }, tx);
      });
      res.json({ success: true });
    });

    ${directMutationMethods.map((method) => `
      router.post('/audit/tenant-direct-${method}', authenticate, body('name').isString(), async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
        const db = getTenantPrisma(req.user.companyId);
        await writeAdminAudit({ action: 'ADMIN_USER_UPDATE' });
        await db.user.${method}({});
        res.json({ success: true });
      });
    `).join('\n')}

    export default router;
  `));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const inventory = buildInventory({ rootDir, publicRoutes: [] });
  assert.equal(routeBy(inventory, 'POST', '/api/binding/audit/tenant-same-boundary').audited, true);

  const adversarialPaths = [
    '/api/binding/audit/conditional-atomic',
    ...directMutationMethods.map((method) => `/api/binding/audit/tenant-direct-${method}`),
  ];
  assert.deepEqual(
    adversarialPaths.map((routePath) => routeBy(inventory, 'POST', routePath).audited),
    adversarialPaths.map(() => false),
  );
});

test('proves authorization-barrier mutations only from an awaited exact same-tx boundary', async (t) => {
  const wrapper = (callback, invocation = null) => invocation || `
    const result = await runUserAuthorizationMutation(db, companyId, userId, ${callback});
    res.json({ success: true, result });
  `;
  const callback = (mutation, audit) => `async (tx, beginBarrier) => {
    await beginBarrier();
    ${mutation}
    ${audit}
    return { changed: true, value: true };
  }`;
  const mutation = "await tx.user.update({ where: { id: userId }, data: { name: req.body.name } });";
  const audit = "await tx.activityLog.create({ data: { action: 'USER_UPDATE' } });";
  const cases = [
    {
      name: 'real shape',
      source: '../services/authorizationBarrierService',
      body: wrapper(callback(mutation, audit)),
      expected: true,
    },
    {
      name: 'wrong import lookalike',
      source: '../services/lookalikeAuthorizationBarrierService',
      body: wrapper(callback(mutation, audit)),
      expected: false,
    },
    {
      name: 'shadowed binding',
      source: '../services/authorizationBarrierService',
      body: `const runUserAuthorizationMutation = fakeBarrier; ${wrapper(callback(mutation, audit))}`,
      expected: false,
    },
    {
      name: 'reassigned binding',
      source: '../services/authorizationBarrierService',
      prelude: 'runUserAuthorizationMutation = fakeBarrier;',
      body: wrapper(callback(mutation, audit)),
      expected: false,
    },
    {
      name: 'conditional call',
      source: '../services/authorizationBarrierService',
      body: `if (featureFlag) { ${wrapper(callback(mutation, audit))} } res.json({ success: true });`,
      expected: false,
    },
    {
      name: 'conditional barrier plus separately audited transaction',
      source: '../services/authorizationBarrierService',
      body: `
        if (authorizationChanged) {
          await runUserAuthorizationMutation(db, companyId, userId, ${callback(mutation, audit)});
        } else {
          await prisma.$transaction(async (tx) => {
            ${mutation}
            ${audit}
          });
        }
        res.json({ success: true });
      `,
      expected: false,
    },
    {
      name: 'short-circuit call',
      source: '../services/authorizationBarrierService',
      body: `featureFlag && await runUserAuthorizationMutation(db, companyId, userId, ${callback(mutation, audit)}); res.json({ success: true });`,
      expected: false,
    },
    {
      name: 'ignored promise',
      source: '../services/authorizationBarrierService',
      body: `runUserAuthorizationMutation(db, companyId, userId, ${callback(mutation, audit)}); res.json({ success: true });`,
      expected: false,
    },
    {
      name: 'mutation outside callback',
      source: '../services/authorizationBarrierService',
      body: `${wrapper(callback('', audit), `await runUserAuthorizationMutation(db, companyId, userId, ${callback('', audit)});`)} ${mutation} res.json({ success: true });`,
      expected: false,
    },
    {
      name: 'audit outside callback',
      source: '../services/authorizationBarrierService',
      body: `await runUserAuthorizationMutation(db, companyId, userId, ${callback(mutation, '')}); await writeAdminAudit({ action: 'USER_UPDATE' }); res.json({ success: true });`,
      expected: false,
    },
    {
      name: 'different tx audit client',
      source: '../services/authorizationBarrierService',
      body: wrapper(callback(mutation, "await otherTx.activityLog.create({ data: { action: 'USER_UPDATE' } });")),
      expected: false,
    },
    {
      name: 'callback without durable audit',
      source: '../services/authorizationBarrierService',
      body: wrapper(callback(mutation, '')), expected: false,
    },
    {
      name: 'successful response before boundary',
      source: '../services/authorizationBarrierService',
      body: `res.json({ success: true }); await runUserAuthorizationMutation(db, companyId, userId, ${callback(mutation, audit)});`,
      expected: false,
    },
  ];

  for (const fixture of cases) {
    await t.test(fixture.name, (subtest) => {
      const rootDir = writeFixture(bindingFixture(`
        import { body, validationResult } from 'express-validator';
        import { prisma } from '../config/database';
        import { runUserAuthorizationMutation } from '${fixture.source}';
        import { writeAdminAudit } from '../services/adminAuditService';
        ${fixture.prelude || ''}
        const router = Router();
        router.post('/check', authenticate, body('name').isString(), async (req, res) => {
          const errors = validationResult(req);
          if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
          const db = tenantDb;
          const companyId = req.user.companyId;
          const userId = req.user.id;
          ${fixture.body}
        });
        export default router;
      `));
      subtest.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
      const route = routeBy(buildInventory({ rootDir, publicRoutes: [] }), 'POST', '/api/binding/check');
      assert.equal(route.audited, fixture.expected, fixture.name);
      assert.equal(route.securityStatus, fixture.expected ? 'PASS' : 'FAIL', fixture.name);
    });
  }
});

test('proves batch authorization barriers only through the exact awaited three-attempt boundary', async (t) => {
  const callback = (audit = "await writeAdminAudit({ action: 'TENANT_SUSPEND' }, tx);") => `async (tx, beginBarriers) => {
    await beginBarriers(userIds);
    await tx.user.updateMany({ where: { id: { in: userIds } }, data: { updatedAt: new Date() } });
    ${audit}
    return { changedUserIds: userIds, value: true };
  }`;
  const exactLoop = (invocation) => `
    let result;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      result = ${invocation};
      break;
    }
    res.json({ success: true, result });
  `;
  const call = (sourceCallback = callback()) => (
    `await runUsersAuthorizationMutation(db, companyId, ${sourceCallback})`
  );
  const cases = [
    ['exact batch boundary', '../services/authorizationBarrierService', exactLoop(call()), true],
    ['wrong import', '../services/lookalikeAuthorizationBarrierService', exactLoop(call()), false],
    ['ignored promise', '../services/authorizationBarrierService', exactLoop(call().replace(/^await /, '')), false],
    ['four-attempt loop', '../services/authorizationBarrierService', exactLoop(call()).replace('attempt < 3', 'attempt < 4'), false],
    ['conditional inside retry', '../services/authorizationBarrierService', exactLoop(`featureFlag ? ${call()} : false`), false],
    ['audit outside boundary', '../services/authorizationBarrierService', `${exactLoop(call(callback('')))} await writeAdminAudit({ action: 'TENANT_SUSPEND' });`, false],
    ['wrong transaction client', '../services/authorizationBarrierService', exactLoop(call(callback("await writeAdminAudit({ action: 'TENANT_SUSPEND' }, otherTx);"))), false],
  ];

  for (const [name, source, bodySource, expected] of cases) {
    await t.test(name, (subtest) => {
      const rootDir = writeFixture(bindingFixture(`
        import { body, validationResult } from 'express-validator';
        import { writeAdminAudit } from '../services/adminAuditService';
        import { runUsersAuthorizationMutation } from '${source}';
        const router = Router();
        router.post('/batch', authenticate, body('name').isString(), async (req, res) => {
          const errors = validationResult(req);
          if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
          const db = tenantDb;
          const companyId = req.user.companyId;
          const userIds = [req.user.id];
          ${bodySource}
        });
        export default router;
      `));
      subtest.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
      const route = routeBy(buildInventory({ rootDir, publicRoutes: [] }), 'POST', '/api/binding/batch');
      assert.equal(route.audited, expected, name);
      assert.equal(route.securityStatus, expected ? 'PASS' : 'FAIL', name);
    });
  }
});

test('requires fail-closed validationResult consumption after route validators', (t) => {
  const rootDir = writeFixture(FIXTURE_FILES);
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const inventory = buildFixtureInventory({ rootDir, publicRoutes: [] });

  for (const routePath of [
    '/api/personnel',
    '/api/personnel/:id',
    '/api/personnel/validation/direct-inline',
    '/api/personnel/validation/direct-return-response',
    '/api/personnel/validation/safe-literal-payload',
    '/api/personnel/validation/safe-empty-end',
    '/api/personnel/validation/equality-inline',
    '/api/personnel/validation/exact-express-chain',
    '/api/personnel/validation/leading-try',
    '/api/personnel/validation/local-helper',
    '/api/personnel/validation/local-arrow',
  ]) {
    const method = routePath === '/api/personnel/:id' ? 'DELETE' : 'POST';
    const route = routeBy(inventory, method, routePath);
    assert.equal(route.validated, true, `${routePath} consumes validation fail closed`);
    assert.equal(route.securityStatus, 'PASS', `${routePath} has complete mutation controls`);
  }

  for (const routePath of [
    '/api/personnel/validation/ignored',
    '/api/personnel/validation/is-empty-only',
    '/api/personnel/validation/five-hundred',
    '/api/personnel/validation/imported-helper',
    '/api/personnel/validation/namespaced-helper',
    '/api/personnel/validation/similar-helper',
    '/api/personnel/validation/helper-result-ignored',
  ]) {
    const route = routeBy(inventory, 'POST', routePath);
    assert.equal(route.validated, false, `${routePath} must fail closed`);
    assert.equal(route.securityStatus, 'FAIL', `${routePath} cannot pass on a validator chain alone`);
    assert.match(route.evidence.reasons.join(' '), /validationResult consumption/);
  }
});

test('rejects adversarial conditional validation consumption patterns', (t) => {
  const rootDir = writeFixture(FIXTURE_FILES);
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const inventory = buildFixtureInventory({ rootDir, publicRoutes: [] });
  for (const routePath of [
    '/api/personnel/validation/compound-condition',
    '/api/personnel/validation/double-negation',
    '/api/personnel/validation/nested-condition',
    '/api/personnel/validation/nested-callback-return',
    '/api/personnel/validation/short-circuit-status',
    '/api/personnel/validation/unreachable-status',
    '/api/personnel/validation/asi-unreachable-status',
    '/api/personnel/validation/reassigned-alias',
    '/api/personnel/validation/mutable-alias',
    '/api/personnel/validation/shadowed-alias',
    '/api/personnel/validation/parameter-shadowed-alias',
    '/api/personnel/validation/inline-side-effect',
    '/api/personnel/validation/double-return-unreachable',
    '/api/personnel/validation/non-terminal-response',
    '/api/personnel/validation/call-in-response',
    '/api/personnel/validation/alias-call-in-response',
    '/api/personnel/validation/await-in-response',
    '/api/personnel/validation/new-in-response',
    '/api/personnel/validation/assignment-in-response',
    '/api/personnel/validation/getter-in-response',
    '/api/personnel/validation/spread-in-response',
    '/api/personnel/validation/identifier-in-response',
    '/api/personnel/validation/bigint-in-response',
    '/api/personnel/validation/payload-end',
    '/api/personnel/validation/member-mutated-alias',
    '/api/personnel/validation/object-assign-alias',
    '/api/personnel/validation/request-member-logical-assignment',
    '/api/personnel/validation/response-member-logical-assignment',
    '/api/personnel/validation/object-assign-request',
    '/api/personnel/validation/destructured-request-reassignment',
    '/api/personnel/validation/conditional-helper',
    '/api/personnel/validation/side-effect-helper',
    '/api/personnel/validation/reassigned-helper',
    '/api/personnel/validation/local-shadow-helper',
    '/api/personnel/validation/parameter-shadow-helper',
    '/api/personnel/validation/unrelated-handler-parameters',
    '/api/personnel/validation/reassigned-handler-parameters',
    '/api/personnel/validation/unrelated-helper-parameters',
    '/api/personnel/validation/conditional-try',
    '/api/personnel/validation/try-nested-callback',
    '/api/personnel/validation/try-ignored-result',
    '/api/personnel/validation/try-shadowed-alias',
    '/api/personnel/validation/try-reassigned-alias',
    '/api/personnel/validation/try-lookalike',
  ]) {
    const route = routeBy(inventory, 'POST', routePath);
    assert.equal(route.validated, false, `${routePath} has a conditional validation bypass`);
    assert.equal(route.securityStatus, 'FAIL');
    assert.match(route.evidence.reasons.join(' '), /validationResult consumption/);
  }

  const lookalike = routeBy(inventory, 'POST', '/api/personnel/validation/unreviewed-lookalike');
  assert.equal(lookalike.validated, false);
  assert.equal(lookalike.securityStatus, 'FAIL');
  assert.match(lookalike.evidence.reasons.join(' '), /no provable route-level validation/);
});

test('requires stable express-validator bindings and rejects helper destructuring reassignment', (t) => {
  const safeHandler = `
    const router = Router();
    router.post('/check', authenticate, validateUUID('id'), async (req, res) => {
      const errors = validationResult(req);
      if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
      await writeActivityEvent({});
      res.json({ success: true });
    });
    export default router;
  `;
  const cases = [
    safeHandler,
    `import { validationResult as importedValidationResult } from 'express-validator'; ${safeHandler}`,
    `import { validationResult } from 'express-validator'; ${safeHandler.replace('const errors', 'const validationResult = fakeValidationResult; const errors')}`,
    `import { validationResult } from 'express-validator'; ${safeHandler.replace('(req, res)', '(req, res, validationResult)')}`,
    `import { validationResult } from 'express-validator'; ${safeHandler.replace('const errors', 'validationResult = fakeValidationResult; const errors')}`,
    `import { validationResult } from 'express-validator'; const validateUUID = () => (_req, _res, next) => next(); ${safeHandler}`,
    `import { validationResult } from 'express-validator'; import { validateUUID } from '../middleware/validators'; validateUUID = fakeValidator; ${safeHandler}`,
    `import { validationResult } from 'express-validator'; import { validateUUID } from '../middleware/validators'; function shadow(validateUUID) { return validateUUID; } ${safeHandler}`,
    `
      import { validationResult } from 'express-validator';
      const router = Router();
      function rejectInvalidRequest(req, res) {
        const errors = validationResult(req);
        if (errors.isEmpty()) return false;
        res.status(400).json({ error: 'invalid' });
        return true;
      }
      ({ rejectInvalidRequest } = replacementHelpers);
      router.post('/check', authenticate, validateUUID('id'), async (req, res) => {
        if (rejectInvalidRequest(req, res)) return;
        await writeActivityEvent({});
        res.json({ success: true });
      });
      export default router;
    `,
    `
      import { validationResult } from 'express-validator';
      const router = Router();
      const body = fakeBody;
      router.post('/check', authenticate, body('name').isString(), async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) { res.status(400).json({ error: 'invalid' }); return; }
        await writeActivityEvent({});
        res.json({ success: true });
      });
      export default router;
    `,
  ];

  for (const routeSource of cases) {
    const rootDir = writeFixture(bindingFixture(routeSource));
    t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
    const inventory = buildInventory({ rootDir, publicRoutes: [] });
    const route = routeBy(inventory, 'POST', '/api/binding/check');
    assert.equal(route.validated, false, routeSource);
    assert.equal(route.securityStatus, 'FAIL');
  }
});

test('fails closed for unallowlisted public routes and mutation guard gaps', (t) => {
  const rootDir = writeFixture(FIXTURE_FILES);
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const inventory = buildFixtureInventory({ rootDir, publicRoutes: [] });

  assert.equal(routeBy(inventory, 'GET', '/api/health').securityStatus, 'FAIL');
  assert.match(routeBy(inventory, 'GET', '/api/health').evidence.reasons.join(' '), /PUBLIC_ROUTE/);

  const mutation = routeBy(inventory, 'PATCH', '/api/personnel/:id/nickname');
  assert.equal(mutation.securityStatus, 'FAIL');
  assert.match(mutation.evidence.reasons.join(' '), /validation/);
});

test('marks unresolved dynamic route paths UNKNOWN', (t) => {
  const rootDir = writeFixture(FIXTURE_FILES);
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const inventory = buildFixtureInventory({ rootDir, publicRoutes: [] });
  const dynamic = inventory.routes.find((route) => route.securityStatus === 'UNKNOWN');

  assert.ok(dynamic);
  assert.match(dynamic.evidence.reasons.join(' '), /dynamic route path/);
});

test('is deterministic across repeated scans', (t) => {
  const rootDir = writeFixture(FIXTURE_FILES);
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const options = {
    rootDir,
    publicRoutes: ['GET /api/health'],
    reviewedValidationMiddleware: FIXTURE_REVIEWED_VALIDATORS,
  };

  assert.equal(JSON.stringify(buildInventory(options)), JSON.stringify(buildInventory(options)));
});
