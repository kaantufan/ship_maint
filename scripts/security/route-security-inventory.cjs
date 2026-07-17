#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);
const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// This is deliberately an exact method + normalized-path allowlist. Public
// access must be reviewed here; path prefixes and regular expressions are not
// accepted because they can silently bless newly added endpoints.
const PUBLIC_ROUTES = Object.freeze([
  'GET /robots.txt',
  'GET /api/health',
  'GET /api/health/live',
  'GET /api/health/ready',
  'GET /api/internal/check-domain',
  'GET /api/csrf-token',
  'GET /api/files/download',
  'GET /api/auth/branding',
  'GET /api/auth/verify-email',
  'POST /api/auth/login',
  'POST /api/auth/refresh',
  'POST /api/auth/logout',
  'POST /api/auth/verify-email',
  'POST /api/auth/set-password',
  'POST /api/auth/forgot-password',
  'POST /api/auth/reset-password',
  'POST /api/auth/admin/login',
  'POST /api/auth/admin/login/passkey/verify',
  'POST /api/auth/admin/login/recovery',
  'POST /api/auth/admin/session/refresh',
  'GET /api/register/check-subdomain/:subdomain',
  'POST /api/register',
  'GET /api/scan/:entityType/:entityId',
  'GET /api/branding/public',
  'POST /api/devices/confirm-delete',
  'POST /api/error-report',
  'POST /api/integrations/webhook/receive',
]);

function middlewareCapabilities(overrides = {}) {
  return Object.freeze({
    auth: false,
    role: false,
    facility: false,
    validation: false,
    audit: false,
    stepUp: false,
    ...overrides,
  });
}

// Security middleware semantics are reviewed by exact identifier. A similar
// name must not inherit capabilities: new guards stay UNKNOWN until a reviewer
// adds their complete capability record here.
const MIDDLEWARE_CAPABILITY_REGISTRY = Object.freeze({
  authenticate: middlewareCapabilities({ auth: true }),
  authenticateAdmin: middlewareCapabilities({ auth: true }),
  authenticateAny: middlewareCapabilities({ auth: true }),
  authenticateApiKey: middlewareCapabilities({ auth: true }),
  externalApiKeyAuth: middlewareCapabilities({ auth: true }),
  requirePlatformAdmin: middlewareCapabilities({ role: true }),
  requireExactTenantAdmin: middlewareCapabilities({ role: true }),
  requireRole: middlewareCapabilities({ role: true }),

  // These guards authorize an already established admin identity/session. They
  // do not parse or verify credentials and therefore cannot replace
  // authenticateAdmin on their own.
  requireAdminPermission: middlewareCapabilities({ role: true }),
  requireAdminStepUp: middlewareCapabilities({ stepUp: true }),
  requireFreshAdminStepUp: middlewareCapabilities({ stepUp: true }),
  requireNonRecoveryAdminSession: middlewareCapabilities(),
  requirePrivilegedAnalyticsAccess: middlewareCapabilities({ role: true }),

  facilityResolver: middlewareCapabilities({ facility: true }),
  checkFacilityAccess: middlewareCapabilities({ facility: true }),
  resolveSLAContext: middlewareCapabilities({ facility: true }),
  resolveResourceSLAContext: middlewareCapabilities({ facility: true }),

  auditMiddleware: middlewareCapabilities({ audit: true }),
});

const GENERIC_STRUCTURE_VALIDATORS = new Set([
  'enforceJsonContentType',
  'sanitizeInput',
  'validatePayloadStructure',
]);

// Custom validators are security evidence only after their implementation has
// been reviewed. Similar names must not gain validation capability implicitly.
const REVIEWED_VALIDATION_MIDDLEWARE = Object.freeze([
  'validateApiKeyCreate',
  'validateAttachBody',
  'validateBomCreate',
  'validateBomUpdate',
  'validateBrandingUploadContent',
  'validateCertificateCreate',
  'validateCertificateUpdate',
  'validateChecklistItem',
  'validateDocumentUploadContent',
  'validateFacilityCreate',
  'validateFacilityTypeCreate',
  'validateFacilityTypeUpdate',
  'validateFacilityUpdate',
  'validateInventoryAdjustment',
  'validateInventoryDelete',
  'validateInventoryFacilityAssignment',
  'validateInventoryItemCreate',
  'validateInventoryItemUpdate',
  'validateMaintenanceCreate',
  'validateMaintenanceReview',
  'validateMaintenanceTypeCreate',
  'validateMaintenanceTypeUpdate',
  'validateMaintenanceUpdate',
  'validateManualUploadContent',
  'validatePOStatusChange',
  'validatePartCreate',
  'validatePartUpdate',
  'validatePredictionFacilitySelector',
  'validateRankCreate',
  'validateRankUpdate',
  'validateRepeatCheck',
  'validateRunningHoursLog',
  'validateStatusUpdate',
  'validateSupplierCreate',
  'validateSupplierUpdate',
  'validateSurveyCreate',
  'validateSurveyUpdate',
  'validateSystemCreate',
  'validateSystemUpdate',
  'validateUUID',
  'validateWaitingReason',
  'validateWebhookCreate',
  'validateWorkOrderAssign',
  'validateWorkOrderComplete',
  'validateWorkOrderCreate',
  'validateWorkOrderStatusChange',
  'validateWorkOrderUpdate',
]);

const REVIEWED_LOCAL_VALIDATOR_SOURCES = Object.freeze({
  validateAttachBody: 'backend/src/routes/sla.ts',
  validateBrandingUploadContent: 'backend/src/routes/branding.ts',
  validateDocumentUploadContent: 'backend/src/routes/documents.ts',
  validateManualUploadContent: 'backend/src/routes/manuals.ts',
  validatePOStatusChange: 'backend/src/routes/purchaseOrders.ts',
  validatePredictionFacilitySelector: 'backend/src/routes/predictions.ts',
  validateStatusUpdate: 'backend/src/routes/surveys.ts',
  validateSurveyCreate: 'backend/src/routes/surveys.ts',
  validateSurveyUpdate: 'backend/src/routes/surveys.ts',
});

const REVIEWED_VALIDATOR_IMPORT_SOURCES = new Set([
  '../middleware',
  '../middleware/validators',
]);

const REVIEWED_AUDIT_IMPORT_SOURCES = Object.freeze({
  adminDomainService: '../services/adminDomainService',
  adminUserManagementService: '../services/adminUserManagementService',
  authService: '../services/authService',
  getTenantPrisma: '../config/tenantPrisma',
  logActivity: new Set(['../middleware', '../middleware/audit']),
  prisma: '../config/database',
  rotateRefreshToken: '../services/adminSessionService',
  runUserAuthorizationMutation: '../services/authorizationBarrierService',
  runUsersAuthorizationMutation: '../services/authorizationBarrierService',
  writeActivityEvent: '../services/activityEventService',
  writeAdminAudit: '../services/adminAuditService',
});

const REVIEWED_AUDIT_MODELS = new Set([
  'activityLog',
  'adminActivityLog',
  'adminAuditLog',
  'godAuditLog',
]);

const EXPRESS_VALIDATOR_MIDDLEWARE_FACTORIES = new Set([
  'body',
  'check',
  'oneOf',
  'param',
  'query',
]);

function normalizeSlashes(value) {
  const normalized = value.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (normalized === '/') return '/';
  return normalized.length > 1 ? normalized.replace(/\/$/, '') : normalized;
}

function combinePaths(prefix, suffix) {
  const left = prefix && prefix !== '/' ? prefix : '';
  const right = suffix && suffix !== '/' ? suffix : '';
  return normalizeSlashes(`/${left}/${right}`);
}

function normalizeApiPath(routePath) {
  const normalized = normalizeSlashes(routePath || '/');
  if (normalized === '/api/v1') return '/api';
  if (normalized.startsWith('/api/v1/')) return `/api/${normalized.slice('/api/v1/'.length)}`;
  return normalized;
}

function relativeFile(rootDir, filePath) {
  return path.relative(rootDir, filePath).split(path.sep).join('/');
}

function decodeQuoted(raw) {
  const body = raw.slice(1, -1);
  return body.replace(/\\(['"`\\/bfnrt])/g, (_match, escaped) => {
    const controls = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
    return controls[escaped] || escaped;
  });
}

function tokenize(source) {
  const tokens = [];
  let index = 0;
  let line = 1;

  const push = (type, value, start, end, tokenLine, raw = source.slice(start, end)) => {
    tokens.push({ type, value, start, end, line: tokenLine, raw });
  };

  while (index < source.length) {
    const char = source[index];
    if (/\s/.test(char)) {
      if (char === '\n') line += 1;
      index += 1;
      continue;
    }

    if (char === '/' && source[index + 1] === '/') {
      index += 2;
      while (index < source.length && source[index] !== '\n') index += 1;
      continue;
    }

    if (char === '/' && source[index + 1] === '*') {
      index += 2;
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        if (source[index] === '\n') line += 1;
        index += 1;
      }
      index = Math.min(index + 2, source.length);
      continue;
    }

    if (char === '"' || char === "'") {
      const start = index;
      const tokenLine = line;
      const quote = char;
      index += 1;
      while (index < source.length) {
        if (source[index] === '\\') {
          index += 2;
          continue;
        }
        if (source[index] === quote) {
          index += 1;
          break;
        }
        if (source[index] === '\n') line += 1;
        index += 1;
      }
      const raw = source.slice(start, index);
      push('string', decodeQuoted(raw), start, index, tokenLine, raw);
      continue;
    }

    if (char === '`') {
      const start = index;
      const tokenLine = line;
      let dynamic = false;
      index += 1;
      while (index < source.length) {
        if (source[index] === '\\') {
          index += 2;
          continue;
        }
        if (source[index] === '$' && source[index + 1] === '{') dynamic = true;
        if (source[index] === '`') {
          index += 1;
          break;
        }
        if (source[index] === '\n') line += 1;
        index += 1;
      }
      const raw = source.slice(start, index);
      push(dynamic ? 'template' : 'string', dynamic ? raw : decodeQuoted(raw), start, index, tokenLine, raw);
      continue;
    }

    if (/[A-Za-z_$]/.test(char)) {
      const start = index;
      const tokenLine = line;
      index += 1;
      while (index < source.length && /[A-Za-z0-9_$]/.test(source[index])) index += 1;
      push('identifier', source.slice(start, index), start, index, tokenLine);
      continue;
    }

    push('punctuation', char, index, index + 1, line);
    index += 1;
  }

  return tokens;
}

function matchingTokenIndex(tokens, openIndex, openValue, closeValue) {
  let depth = 0;
  for (let index = openIndex; index < tokens.length; index += 1) {
    if (tokens[index].value === openValue) depth += 1;
    else if (tokens[index].value === closeValue) depth -= 1;
    if (depth === 0) return index;
  }
  return -1;
}

function matchingTokenIndexBackward(tokens, closeIndex, openValue, closeValue) {
  let depth = 0;
  for (let index = closeIndex; index >= 0; index -= 1) {
    if (tokens[index].value === closeValue) depth += 1;
    else if (tokens[index].value === openValue) depth -= 1;
    if (depth === 0) return index;
  }
  return -1;
}

function exactValidationResultCall(tokens, index) {
  return tokens[index]?.type === 'identifier'
    && tokens[index].value === 'validationResult'
    && tokens[index - 1]?.value !== '.'
    && tokens[index + 1]?.value === '('
    && tokens[index + 2]?.type === 'identifier'
    && tokens[index + 2].value === 'req'
    && tokens[index + 3]?.value === ')';
}

function parameterBindingIndexes(tokens) {
  const bindings = new Set();
  const addIdentifiers = (start, end) => {
    for (let index = start; index < end; index += 1) {
      if (tokens[index]?.type === 'identifier') bindings.add(index);
    }
  };

  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value === 'function') {
      let open = index + 1;
      while (open < tokens.length && tokens[open].value !== '(' && tokens[open].value !== '{') open += 1;
      if (tokens[open]?.value === '(') {
        const close = matchingTokenIndex(tokens, open, '(', ')');
        if (close !== -1) addIdentifiers(open + 1, close);
      }
    }

    if (tokens[index].value === 'catch' && tokens[index + 1]?.value === '(') {
      const close = matchingTokenIndex(tokens, index + 1, '(', ')');
      if (close !== -1) addIdentifiers(index + 2, close);
    }

    if (tokens[index].value === '=' && tokens[index + 1]?.value === '>') {
      if (tokens[index - 1]?.type === 'identifier') {
        bindings.add(index - 1);
      } else if (tokens[index - 1]?.value === ')') {
        const open = matchingTokenIndexBackward(tokens, index - 1, '(', ')');
        if (open !== -1) addIdentifiers(open + 1, index - 1);
      }
    }
  }

  return bindings;
}

function assignmentOperatorLength(tokens, index) {
  const value = tokens[index]?.value;
  if (
    value === '='
    && tokens[index - 1]?.value !== '='
    && tokens[index + 1]?.value !== '='
    && tokens[index + 1]?.value !== '>'
    && !['!', '<', '>'].includes(tokens[index - 1]?.value)
  ) return 1;
  if (
    ['+', '-', '*', '/', '%', '^'].includes(value)
    && tokens[index + 1]?.value === '='
  ) return 2;
  if (
    ['&', '|', '?'].includes(value)
    && tokens[index + 1]?.value === value
    && tokens[index + 2]?.value === '='
  ) return 3;
  if (value === '*' && tokens[index + 1]?.value === '*' && tokens[index + 2]?.value === '=') return 3;
  if (['&', '|'].includes(value) && tokens[index + 1]?.value === '=') return 2;
  return 0;
}

function isDestructuringAssignmentTarget(tokens, index) {
  for (let openIndex = index - 1; openIndex >= 0; openIndex -= 1) {
    const open = tokens[openIndex]?.value;
    if (!['{', '['].includes(open)) continue;
    const close = open === '{' ? '}' : ']';
    const closeIndex = matchingTokenIndex(tokens, openIndex, open, close);
    if (closeIndex > index && assignmentOperatorLength(tokens, closeIndex + 1) > 0) return true;
  }
  return false;
}

function isObjectMutationTarget(tokens, index) {
  for (let callIndex = 0; callIndex < tokens.length - 4; callIndex += 1) {
    const isMutator = (
      tokens[callIndex]?.value === 'Object'
      && tokens[callIndex + 1]?.value === '.'
      && ['assign', 'defineProperty', 'defineProperties'].includes(tokens[callIndex + 2]?.value)
    ) || (
      tokens[callIndex]?.value === 'Reflect'
      && tokens[callIndex + 1]?.value === '.'
      && ['set', 'defineProperty', 'deleteProperty'].includes(tokens[callIndex + 2]?.value)
    );
    if (!isMutator || tokens[callIndex + 3]?.value !== '(') continue;
    const parsed = splitCallArguments(tokens, callIndex + 3);
    const firstArgument = parsed.args[0];
    if (firstArgument && index >= firstArgument[0] && index <= firstArgument[1]) return true;
  }
  return false;
}

function memberExpressionEnd(tokens, index) {
  let cursor = index + 1;
  while (cursor < tokens.length) {
    if (tokens[cursor]?.value === '.' && tokens[cursor + 1]?.type === 'identifier') {
      cursor += 2;
      continue;
    }
    if (tokens[cursor]?.value === '[') {
      const close = matchingTokenIndex(tokens, cursor, '[', ']');
      if (close === -1) return cursor;
      cursor = close + 1;
      continue;
    }
    break;
  }
  return cursor;
}

function isIdentifierMutation(tokens, index) {
  const memberEnd = memberExpressionEnd(tokens, index);
  if (assignmentOperatorLength(tokens, memberEnd) > 0) return true;
  if (
    ['+', '-'].includes(tokens[memberEnd]?.value)
    && tokens[memberEnd + 1]?.value === tokens[memberEnd]?.value
  ) return true;
  if (
    ['+', '-'].includes(tokens[index - 1]?.value)
    && tokens[index - 2]?.value === tokens[index - 1]?.value
  ) return true;
  if (tokens[index - 1]?.value === 'delete') return true;
  return isDestructuringAssignmentTarget(tokens, index)
    || isObjectMutationTarget(tokens, index);
}

function isExactAliasIsEmptyUse(tokens, index) {
  return tokens[index + 1]?.value === '.'
    && tokens[index + 2]?.value === 'isEmpty'
    && tokens[index + 3]?.value === '('
    && tokens[index + 4]?.value === ')';
}

function validationResultAliases(tokens) {
  const candidates = new Map();
  for (let index = 0; index < tokens.length; index += 1) {
    if (!exactValidationResultCall(tokens, index)) continue;
    if (
      tokens[index - 1]?.value !== '='
      || tokens[index - 2]?.type !== 'identifier'
      || tokens[index - 3]?.value !== 'const'
    ) continue;
    const alias = tokens[index - 2].value;
    if (!candidates.has(alias)) candidates.set(alias, []);
    candidates.get(alias).push(index - 2);
  }

  const aliases = new Set();
  const parameterBindings = parameterBindingIndexes(tokens);
  for (const [alias, declarations] of candidates) {
    if (declarations.length !== 1) continue;
    const declarationIndex = declarations[0];
    const isReassignedOrShadowed = tokens.some((token, index) => {
      if (token.type !== 'identifier' || token.value !== alias || index === declarationIndex) return false;
      if (parameterBindings.has(index)) return true;
      if (['const', 'let', 'var', 'function', 'class'].includes(tokens[index - 1]?.value)) return true;
      if (isIdentifierMutation(tokens, index)) return true;
      return !isExactAliasIsEmptyUse(tokens, index);
    });
    if (!isReassignedOrShadowed) aliases.add(alias);
  }
  return aliases;
}

function isValidationIsEmptyExpression(tokens, aliases) {
  return (
    tokens.length === 5
    && tokens[0]?.type === 'identifier'
    && aliases.has(tokens[0].value)
    && tokens[1]?.value === '.'
    && tokens[2]?.value === 'isEmpty'
    && tokens[3]?.value === '('
    && tokens[4]?.value === ')'
  ) || (
    tokens.length === 8
    && exactValidationResultCall(tokens, 0)
    && tokens[4]?.value === '.'
    && tokens[5]?.value === 'isEmpty'
    && tokens[6]?.value === '('
    && tokens[7]?.value === ')'
  );
}

function validationConditionState(tokens, aliases) {
  if (isValidationIsEmptyExpression(tokens, aliases)) return 'empty';
  if (tokens[0]?.value === '!' && isValidationIsEmptyExpression(tokens.slice(1), aliases)) {
    return 'not-empty';
  }
  if (
    tokens.length >= 4
    && tokens.at(-4)?.value === '='
    && tokens.at(-3)?.value === '='
    && tokens.at(-2)?.value === '='
    && tokens.at(-1)?.value === 'false'
    && isValidationIsEmptyExpression(tokens.slice(0, -4), aliases)
  ) return 'not-empty';
  return null;
}

function topLevelTokenIndexes(tokens) {
  const indexes = [];
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;

  for (let index = 0; index < tokens.length; index += 1) {
    const value = tokens[index].value;
    if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) indexes.push(index);
    if (value === '(') parenDepth += 1;
    else if (value === ')') parenDepth -= 1;
    else if (value === '[') bracketDepth += 1;
    else if (value === ']') bracketDepth -= 1;
    else if (value === '{') braceDepth += 1;
    else if (value === '}') braceDepth -= 1;
  }

  return indexes;
}

function hasStableImportedBinding(tokens, name, importIndex) {
  const parameterBindings = parameterBindingIndexes(tokens);
  return !tokens.some((token, index) => {
    if (token.type !== 'identifier' || token.value !== name || index === importIndex) return false;
    if (parameterBindings.has(index)) return true;
    if (['const', 'let', 'var', 'function', 'class'].includes(tokens[index - 1]?.value)) return true;
    return isIdentifierMutation(tokens, index);
  });
}

function stableExpressValidatorBindings(tokens) {
  const candidates = new Map();
  const topLevel = new Set(topLevelTokenIndexes(tokens));

  for (let index = 0; index < tokens.length; index += 1) {
    if (!topLevel.has(index) || tokens[index]?.value !== 'import' || tokens[index + 1]?.value !== '{') continue;
    const close = matchingTokenIndex(tokens, index + 1, '{', '}');
    if (
      close === -1
      || tokens[close + 1]?.value !== 'from'
      || tokens[close + 2]?.type !== 'string'
      || tokens[close + 2].value !== 'express-validator'
    ) continue;

    for (let bindingIndex = index + 2; bindingIndex < close; bindingIndex += 1) {
      const binding = tokens[bindingIndex];
      if (
        binding?.type !== 'identifier'
        || !['{', ','].includes(tokens[bindingIndex - 1]?.value)
        || ![',', '}'].includes(tokens[bindingIndex + 1]?.value)
      ) continue;
      if (!candidates.has(binding.value)) candidates.set(binding.value, []);
      candidates.get(binding.value).push(bindingIndex);
    }
  }

  return new Set([...candidates]
    .filter(([name, declarationIndexes]) => (
      declarationIndexes.length === 1
      && hasStableImportedBinding(tokens, name, declarationIndexes[0])
    ))
    .map(([name]) => name));
}

function stableNamedImportBindings(tokens) {
  const candidates = new Map();
  const topLevel = new Set(topLevelTokenIndexes(tokens));

  for (let index = 0; index < tokens.length; index += 1) {
    if (!topLevel.has(index) || tokens[index]?.value !== 'import' || tokens[index + 1]?.value !== '{') continue;
    const close = matchingTokenIndex(tokens, index + 1, '{', '}');
    if (close === -1 || tokens[close + 1]?.value !== 'from' || tokens[close + 2]?.type !== 'string') continue;
    for (let bindingIndex = index + 2; bindingIndex < close; bindingIndex += 1) {
      const binding = tokens[bindingIndex];
      if (
        binding?.type !== 'identifier'
        || !['{', ','].includes(tokens[bindingIndex - 1]?.value)
        || ![',', '}'].includes(tokens[bindingIndex + 1]?.value)
      ) continue;
      if (!candidates.has(binding.value)) candidates.set(binding.value, []);
      candidates.get(binding.value).push({
        index: bindingIndex,
        source: tokens[close + 2].value,
      });
    }
  }

  return new Map([...candidates]
    .filter(([name, declarations]) => (
      declarations.length === 1
      && hasStableImportedBinding(tokens, name, declarations[0].index)
    ))
    .map(([name, declarations]) => [name, declarations[0].source]));
}

function stableReviewedValidatorBindings(tokens, relativePath, reviewedValidators) {
  const candidates = new Map();
  const topLevel = new Set(topLevelTokenIndexes(tokens));
  const addCandidate = (name, index) => {
    if (!reviewedValidators.has(name)) return;
    if (!candidates.has(name)) candidates.set(name, []);
    candidates.get(name).push(index);
  };

  for (let index = 0; index < tokens.length; index += 1) {
    if (!topLevel.has(index) || tokens[index]?.value !== 'import' || tokens[index + 1]?.value !== '{') continue;
    const close = matchingTokenIndex(tokens, index + 1, '{', '}');
    if (
      close === -1
      || tokens[close + 1]?.value !== 'from'
      || tokens[close + 2]?.type !== 'string'
      || !REVIEWED_VALIDATOR_IMPORT_SOURCES.has(tokens[close + 2].value)
    ) continue;

    for (let bindingIndex = index + 2; bindingIndex < close; bindingIndex += 1) {
      const binding = tokens[bindingIndex];
      if (
        binding?.type === 'identifier'
        && ['{', ','].includes(tokens[bindingIndex - 1]?.value)
        && [',', '}'].includes(tokens[bindingIndex + 1]?.value)
      ) addCandidate(binding.value, bindingIndex);
    }
  }

  for (const [name, expectedSource] of Object.entries(REVIEWED_LOCAL_VALIDATOR_SOURCES)) {
    if (relativePath !== expectedSource || !reviewedValidators.has(name)) continue;
    for (let index = 0; index < tokens.length; index += 1) {
      if (
        topLevel.has(index)
        && tokens[index]?.value === name
        && ['const', 'function'].includes(tokens[index - 1]?.value)
      ) addCandidate(name, index);
    }
  }

  return new Set([...candidates]
    .filter(([name, declarationIndexes]) => (
      declarationIndexes.length === 1
      && hasStableImportedBinding(tokens, name, declarationIndexes[0])
    ))
    .map(([name]) => name));
}

function parameterNames(tokens, openParen) {
  const split = splitCallArguments(tokens, openParen);
  if (split.unclosed) return [];
  return split.args.map((range) => (
    tokens[range[0]]?.type === 'identifier' ? tokens[range[0]].value : null
  ));
}

function hasRequestResponseParameters(names) {
  return names.length >= 2 && names[0] === 'req' && names[1] === 'res';
}

function hasStableRequestResponseBindings(tokens) {
  const parameterBindings = parameterBindingIndexes(tokens);
  return !tokens.some((token, index) => {
    if (token.type !== 'identifier' || !['req', 'res'].includes(token.value)) return false;
    if (parameterBindings.has(index)) return true;
    if (['const', 'let', 'var', 'function', 'class'].includes(tokens[index - 1]?.value)) return true;
    return isIdentifierMutation(tokens, index);
  });
}

function rootFunctionInfo(tokens) {
  const topLevel = topLevelTokenIndexes(tokens);
  const firstSemicolon = topLevel.find((index) => tokens[index].value === ';') ?? tokens.length;
  let openBrace = -1;
  let names = [];
  let wrapped = false;

  const functionIndex = topLevel.find((index) => tokens[index].value === 'function');
  if (functionIndex !== undefined && functionIndex <= 1) {
    let openParen = functionIndex + 1;
    while (openParen < tokens.length && tokens[openParen].value !== '(' && tokens[openParen].value !== '{') openParen += 1;
    if (tokens[openParen]?.value === '(') {
      const closeParen = matchingTokenIndex(tokens, openParen, '(', ')');
      names = parameterNames(tokens, openParen);
      openBrace = topLevel.find((index) => index > closeParen && tokens[index].value === '{') ?? -1;
      wrapped = closeParen !== -1;
    }
  } else {
    const arrowEquals = topLevel.find((index, offset) => (
      index < firstSemicolon
      && tokens[index].value === '='
      && topLevel[offset + 1] === index + 1
      && tokens[index + 1]?.value === '>'
    ));
    if (arrowEquals !== undefined) {
      if (tokens[arrowEquals - 1]?.value === ')') {
        const openParen = matchingTokenIndexBackward(tokens, arrowEquals - 1, '(', ')');
        if (openParen !== -1) names = parameterNames(tokens, openParen);
      } else if (tokens[arrowEquals - 1]?.type === 'identifier') {
        names = [tokens[arrowEquals - 1].value];
      }
      openBrace = topLevel.find((index) => index > arrowEquals + 1 && tokens[index].value === '{') ?? -1;
      wrapped = true;
    }
  }

  if (openBrace === -1) return { body: tokens, names, wrapped: false };
  const closeBrace = matchingTokenIndex(tokens, openBrace, '{', '}');
  return {
    body: closeBrace === -1 ? tokens : tokens.slice(openBrace + 1, closeBrace),
    names,
    wrapped: wrapped && closeBrace !== -1,
  };
}

function isClientErrorStatusAt(tokens, index) {
  if (
    tokens[index]?.type !== 'identifier'
    || tokens[index].value !== 'res'
    || tokens[index - 1]?.value === '.'
    || tokens[index + 1]?.value !== '.'
    || tokens[index + 2]?.value !== 'status'
    || tokens[index + 3]?.value !== '('
  ) return false;

  const closeIndex = matchingTokenIndex(tokens, index + 3, '(', ')');
  if (closeIndex === -1) return false;
  const statusCode = tokens.slice(index + 4, closeIndex).map((token) => token.value).join('');
  return /^4\d\d$/.test(statusCode);
}

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function parseSafeLiteral(tokens, startIndex = 0) {
  const token = tokens[startIndex];
  if (!token) return -1;
  if (token.type === 'string') return startIndex + 1;
  if (token.type === 'identifier' && ['true', 'false', 'null'].includes(token.value)) {
    return startIndex + 1;
  }

  let index = startIndex;
  if (tokens[index]?.value === '-') index += 1;
  const numberStart = index;
  while (/^\d$/.test(tokens[index]?.value || '')) index += 1;
  if (index > numberStart) {
    if (tokens[index]?.value === '.') {
      index += 1;
      const fractionStart = index;
      while (/^\d$/.test(tokens[index]?.value || '')) index += 1;
      if (index === fractionStart) return -1;
    }
    return index;
  }

  if (token.value === '[') {
    index = startIndex + 1;
    if (tokens[index]?.value === ']') return index + 1;
    while (index < tokens.length) {
      index = parseSafeLiteral(tokens, index);
      if (index === -1) return -1;
      if (tokens[index]?.value === ']') return index + 1;
      if (tokens[index]?.value !== ',') return -1;
      index += 1;
      if (tokens[index]?.value === ']') return index + 1;
    }
    return -1;
  }

  if (token.value === '{') {
    index = startIndex + 1;
    if (tokens[index]?.value === '}') return index + 1;
    while (index < tokens.length) {
      const key = tokens[index];
      if (!key || !['identifier', 'string'].includes(key.type) || UNSAFE_OBJECT_KEYS.has(key.value)) return -1;
      index += 1;
      if (tokens[index]?.value !== ':') return -1;
      index = parseSafeLiteral(tokens, index + 1);
      if (index === -1) return -1;
      if (tokens[index]?.value === '}') return index + 1;
      if (tokens[index]?.value !== ',') return -1;
      index += 1;
      if (tokens[index]?.value === '}') return index + 1;
    }
  }

  return -1;
}

function isExactSafeLiteral(tokens) {
  return tokens.length > 0 && parseSafeLiteral(tokens) === tokens.length;
}

function topLevelStatements(tokens) {
  const statements = [];
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;

  const pushStatement = (end) => {
    const statement = tokens.slice(start, end).filter((token) => token.value !== ';');
    if (statement.length > 0) statements.push(statement);
  };

  for (let index = 0; index < tokens.length; index += 1) {
    const value = tokens[index].value;
    if (value === ';' && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      pushStatement(index);
      start = index + 1;
      continue;
    }
    if (value === '(') parenDepth += 1;
    else if (value === ')') parenDepth -= 1;
    else if (value === '[') bracketDepth += 1;
    else if (value === ']') bracketDepth -= 1;
    else if (value === '{') braceDepth += 1;
    else if (value === '}') braceDepth -= 1;
  }
  pushStatement(tokens.length);
  return statements;
}

function isExactClientErrorResponse(tokens) {
  if (!isClientErrorStatusAt(tokens, 0)) return false;
  const statusClose = matchingTokenIndex(tokens, 3, '(', ')');
  const methodIndex = statusClose + 2;
  const argumentOpen = statusClose + 3;
  if (
    tokens[statusClose + 1]?.value !== '.'
    || !['json', 'send', 'end'].includes(tokens[methodIndex]?.value)
    || tokens[argumentOpen]?.value !== '('
  ) return false;

  const argumentClose = matchingTokenIndex(tokens, argumentOpen, '(', ')');
  if (argumentClose !== tokens.length - 1) return false;
  const argumentTokens = tokens.slice(argumentOpen + 1, argumentClose);
  if (tokens[methodIndex].value === 'end') return argumentTokens.length === 0;
  return argumentTokens.length === 0 || isExactSafeLiteral(argumentTokens);
}

function hasExactClientErrorTermination(tokens, expectedReturnBoolean = null) {
  const statements = topLevelStatements(tokens);
  if (expectedReturnBoolean === null) {
    if (
      statements.length === 1
      && statements[0][0]?.value === 'return'
      && statements[0][1]?.line === statements[0][0]?.line
    ) return isExactClientErrorResponse(statements[0].slice(1));
    return statements.length === 2
      && isExactClientErrorResponse(statements[0])
      && isUnconditionalReturnBoolean(statements[1], null);
  }

  return statements.length === 2
    && isExactClientErrorResponse(statements[0])
    && isUnconditionalReturnBoolean(statements[1], expectedReturnBoolean);
}

function isUnconditionalReturnBoolean(tokens, value) {
  const meaningful = tokens.filter((token) => token.value !== ';');
  return value === null
    ? meaningful.length === 1 && meaningful[0].value === 'return'
    : meaningful.length === 2
      && meaningful[0].value === 'return'
      && meaningful[1].value === String(value);
}

function isUnconditionalHandlerTermination(tokens) {
  const meaningful = tokens.filter((token) => token.value !== ';');
  return meaningful.length === 1
    && ['return', 'throw'].includes(meaningful[0].value);
}

function consequentRange(tokens, startIndex) {
  if (tokens[startIndex]?.value === '{') {
    const closeIndex = matchingTokenIndex(tokens, startIndex, '{', '}');
    return closeIndex === -1 ? null : { start: startIndex + 1, end: closeIndex, next: closeIndex + 1 };
  }

  let end = startIndex;
  while (end < tokens.length && tokens[end].value !== ';') end += 1;
  return { start: startIndex, end, next: Math.min(end + 1, tokens.length) };
}

function leadingTryBody(tokens) {
  const topLevel = topLevelTokenIndexes(tokens)
    .filter((index) => tokens[index]?.value !== ';');
  const tryIndex = topLevel[0];
  if (
    tryIndex === undefined
    || tokens[tryIndex]?.value !== 'try'
    || tokens[tryIndex + 1]?.value !== '{'
  ) return null;

  const closeIndex = matchingTokenIndex(tokens, tryIndex + 1, '{', '}');
  if (closeIndex === -1) return null;
  return tokens.slice(tryIndex + 2, closeIndex);
}

function validationBindingIsLeading(tokens, ifIndex, aliases) {
  const preceding = tokens.slice(0, ifIndex);
  if (preceding.length === 0) return true;
  const statements = topLevelStatements(preceding);
  if (statements.length !== 1) return false;
  const statement = statements[0];
  return statement.length === 7
    && statement[0]?.value === 'const'
    && statement[1]?.type === 'identifier'
    && aliases.has(statement[1].value)
    && statement[2]?.value === '='
    && exactValidationResultCall(statement, 3);
}

function candidateConsumesValidation(tokens, requireLeadingBinding = false) {
  const aliases = validationResultAliases(tokens);
  if (aliases.size === 0 && !tokens.some((_token, index) => exactValidationResultCall(tokens, index))) {
    return false;
  }
  const topLevel = new Set(topLevelTokenIndexes(tokens));

  for (let index = 0; index < tokens.length; index += 1) {
    if (!topLevel.has(index) || tokens[index].value !== 'if' || tokens[index + 1]?.value !== '(') continue;
    if (requireLeadingBinding && !validationBindingIsLeading(tokens, index, aliases)) continue;
    const conditionClose = matchingTokenIndex(tokens, index + 1, '(', ')');
    if (conditionClose === -1) continue;
    const state = validationConditionState(tokens.slice(index + 2, conditionClose), aliases);
    if (!state) continue;

    const consequent = consequentRange(tokens, conditionClose + 1);
    if (!consequent) continue;
    const consequentTokens = tokens.slice(consequent.start, consequent.end);

    if (
      state === 'not-empty'
      && hasExactClientErrorTermination(consequentTokens)
    ) return true;

    if (state === 'empty' && isUnconditionalReturnBoolean(consequentTokens, false)) {
      const rejectedPath = tokens.slice(consequent.next);
      if (hasExactClientErrorTermination(rejectedPath, true)) return true;
    }
  }

  return false;
}

function hasInlineValidationConsumption(source, unwrapRootFunction = true, hasValidationResultBinding = false) {
  if (!hasValidationResultBinding) return false;
  const sourceTokens = tokenize(source);
  const root = unwrapRootFunction ? rootFunctionInfo(sourceTokens) : null;
  if (unwrapRootFunction && (!root?.wrapped || !hasRequestResponseParameters(root.names))) return false;
  const tokens = root?.body || sourceTokens;
  if (!hasStableRequestResponseBindings(tokens)) return false;
  if (candidateConsumesValidation(tokens)) return true;
  const tryBody = leadingTryBody(tokens);
  return tryBody !== null && candidateConsumesValidation(tryBody, true);
}

function stableModuleConsumerBinding(tokens, name, declarationIndex) {
  const topLevel = new Set(topLevelTokenIndexes(tokens));
  return !tokens.some((token, index) => {
    if (token.type !== 'identifier' || token.value !== name || index === declarationIndex) {
      return false;
    }
    const declaration = ['const', 'let', 'var', 'function', 'class'].includes(tokens[index - 1]?.value);
    if (declaration) return topLevel.has(index);
    return isIdentifierMutation(tokens, index);
  });
}

function localValidationConsumers(source, tokens, hasValidationResultBinding) {
  const candidates = new Map();
  let braceDepth = 0;

  const addCandidate = (name, declarationIndex) => {
    if (candidates.has(name)) candidates.set(name, -1);
    else candidates.set(name, declarationIndex);
  };

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.value === '}') braceDepth -= 1;

    if (braceDepth === 0 && token.value === 'function' && tokens[index + 1]?.type === 'identifier') {
      const name = tokens[index + 1].value;
      let openParen = index + 2;
      while (openParen < tokens.length && tokens[openParen].value !== '(' && tokens[openParen].value !== '{') openParen += 1;
      const names = tokens[openParen]?.value === '(' ? parameterNames(tokens, openParen) : [];
      const closeParen = tokens[openParen]?.value === '('
        ? matchingTokenIndex(tokens, openParen, '(', ')')
        : -1;
      let openBrace = closeParen + 1;
      while (openBrace < tokens.length && tokens[openBrace].value !== '{') openBrace += 1;
      if (openBrace < tokens.length && hasRequestResponseParameters(names)) {
        const closeBrace = matchingTokenIndex(tokens, openBrace, '{', '}');
        if (
          closeBrace !== -1
          && hasInlineValidationConsumption(
            source.slice(tokens[openBrace].end, tokens[closeBrace].start),
            false,
            hasValidationResultBinding,
          )
        ) {
          addCandidate(name, index + 1);
        }
      }
    }

    if (
      braceDepth === 0
      && token.value === 'const'
      && tokens[index + 1]?.type === 'identifier'
      && tokens[index + 2]?.value === '='
    ) {
      const name = tokens[index + 1].value;
      let arrow = index + 3;
      while (
        arrow < tokens.length - 1
        && tokens[arrow].value !== ';'
        && !(tokens[arrow].value === '=' && tokens[arrow + 1].value === '>')
      ) arrow += 1;
      if (!(tokens[arrow]?.value === '=' && tokens[arrow + 1]?.value === '>')) continue;
      let names = [];
      if (tokens[arrow - 1]?.value === ')') {
        const openParen = matchingTokenIndexBackward(tokens, arrow - 1, '(', ')');
        if (openParen !== -1) names = parameterNames(tokens, openParen);
      } else if (tokens[arrow - 1]?.type === 'identifier') {
        names = [tokens[arrow - 1].value];
      }
      let openBrace = arrow + 2;
      while (openBrace < tokens.length && tokens[openBrace].value !== '{' && tokens[openBrace].value !== ';') openBrace += 1;
      if (tokens[openBrace]?.value === '{' && hasRequestResponseParameters(names)) {
        const closeBrace = matchingTokenIndex(tokens, openBrace, '{', '}');
        if (
          closeBrace !== -1
          && hasInlineValidationConsumption(
            source.slice(tokens[openBrace].end, tokens[closeBrace].start),
            false,
            hasValidationResultBinding,
          )
        ) {
          addCandidate(name, index + 1);
        }
      }
    }

    if (token.value === '{') braceDepth += 1;
  }

  return [...candidates]
    .filter(([name, declarationIndex]) => (
      declarationIndex >= 0 && stableModuleConsumerBinding(tokens, name, declarationIndex)
    ))
    .map(([name]) => name)
    .sort();
}

function handlerCallsValidationConsumer(handler, consumerNames) {
  if (consumerNames.length === 0) return false;
  const consumers = new Set(consumerNames);
  const root = rootFunctionInfo(tokenize(handler));
  if (!root.wrapped || !hasRequestResponseParameters(root.names)) return false;
  const consumersShadowedByParameters = new Set(root.names.filter((name) => consumers.has(name)));
  const tokens = root.body;
  if (!hasStableRequestResponseBindings(tokens)) return false;
  const topLevel = new Set(topLevelTokenIndexes(tokens));

  for (let index = 0; index < tokens.length; index += 1) {
    if (!topLevel.has(index) || tokens[index].value !== 'if' || tokens[index + 1]?.value !== '(') continue;
    const conditionClose = matchingTokenIndex(tokens, index + 1, '(', ')');
    if (conditionClose === -1) continue;
    const condition = tokens.slice(index + 2, conditionClose);
    if (
      condition.length !== 6
      || condition[0].type !== 'identifier'
      || !consumers.has(condition[0].value)
      || condition[1].value !== '('
      || condition[2].value !== 'req'
      || condition[3].value !== ','
      || condition[4].value !== 'res'
      || condition[5].value !== ')'
    ) continue;
    if (consumersShadowedByParameters.has(condition[0].value)) continue;
    const consumerOccurrences = tokens.filter((token) => (
      token.type === 'identifier' && token.value === condition[0].value
    )).length;
    if (consumerOccurrences !== 1) continue;

    const consequent = consequentRange(tokens, conditionClose + 1);
    if (!consequent) continue;
    if (isUnconditionalHandlerTermination(tokens.slice(consequent.start, consequent.end))) return true;
  }

  return false;
}

function handlerConsumesValidation(handler, consumerNames, hasValidationResultBinding) {
  return hasInlineValidationConsumption(handler, true, hasValidationResultBinding)
    || handlerCallsValidationConsumer(handler, consumerNames);
}

function splitCallArguments(tokens, openIndex) {
  const args = [];
  let start = openIndex + 1;
  let parenDepth = 1;
  let bracketDepth = 0;
  let braceDepth = 0;

  for (let index = openIndex + 1; index < tokens.length; index += 1) {
    const value = tokens[index].value;
    if (value === '(') parenDepth += 1;
    else if (value === ')') parenDepth -= 1;
    else if (value === '[') bracketDepth += 1;
    else if (value === ']') bracketDepth -= 1;
    else if (value === '{') braceDepth += 1;
    else if (value === '}') braceDepth -= 1;

    if (parenDepth === 0) {
      if (index > start) args.push([start, index - 1]);
      return { args, closeIndex: index };
    }

    if (value === ',' && parenDepth === 1 && bracketDepth === 0 && braceDepth === 0) {
      if (index > start) args.push([start, index - 1]);
      start = index + 1;
    }
  }

  return { args, closeIndex: tokens.length - 1, unclosed: true };
}

function expressionFromRange(source, tokens, range) {
  if (!range) return '';
  return source.slice(tokens[range[0]].start, tokens[range[1]].end).trim();
}

function singleIdentifier(tokens, range) {
  if (!range || range[0] !== range[1]) return null;
  return tokens[range[0]].type === 'identifier' ? tokens[range[0]].value : null;
}

function literalPath(tokens, range) {
  if (!range || range[0] !== range[1]) return null;
  return tokens[range[0]].type === 'string' ? tokens[range[0]].value : null;
}

function routerVariables(tokens) {
  const variables = new Set();
  for (let index = 0; index < tokens.length - 4; index += 1) {
    if (!['const', 'let', 'var'].includes(tokens[index].value)) continue;
    if (tokens[index + 1].type !== 'identifier' || tokens[index + 2].value !== '=') continue;
    if (tokens[index + 3].value === 'Router' && tokens[index + 4].value === '(') {
      variables.add(tokens[index + 1].value);
    }
  }
  return variables;
}

function defaultExportIdentifier(tokens) {
  for (let index = 0; index < tokens.length - 2; index += 1) {
    if (tokens[index].value === 'export' && tokens[index + 1].value === 'default' && tokens[index + 2].type === 'identifier') {
      return tokens[index + 2].value;
    }
  }
  return null;
}

function defaultImports(source, filePath) {
  const imports = new Map();
  const pattern = /import\s+([A-Za-z_$][\w$]*)(?:\s*,\s*\{[^}]*\})?\s+from\s+['"](\.\.?\/[^'"]+)['"]\s*;/g;
  for (const match of source.matchAll(pattern)) {
    const unresolved = path.resolve(path.dirname(filePath), match[2]);
    const candidates = [`${unresolved}.ts`, path.join(unresolved, 'index.ts')];
    const resolved = candidates.find((candidate) => fs.existsSync(candidate));
    if (resolved) imports.set(match[1], resolved);
  }
  return imports;
}

function parseSourceFile(rootDir, filePath, reviewedValidators, includeApp = false) {
  const source = fs.readFileSync(filePath, 'utf8');
  const tokens = tokenize(source);
  const relativePath = relativeFile(rootDir, filePath);
  const expressValidatorBindings = stableExpressValidatorBindings(tokens);
  const stableImportBindings = stableNamedImportBindings(tokens);
  const reviewedValidatorBindings = stableReviewedValidatorBindings(tokens, relativePath, reviewedValidators);
  const hasValidationResultBinding = expressValidatorBindings.has('validationResult');
  const routers = routerVariables(tokens);
  if (includeApp) routers.add('app');
  const operations = new Map([...routers].map((router) => [router, []]));

  for (let index = 0; index < tokens.length - 3; index += 1) {
    const owner = tokens[index].value;
    const method = tokens[index + 2].value;
    if (!routers.has(owner) || tokens[index + 1].value !== '.' || tokens[index + 3].value !== '(') continue;
    if (method !== 'use' && !HTTP_METHODS.has(method)) continue;

    const parsed = splitCallArguments(tokens, index + 3);
    const args = parsed.args;
    if (args.length === 0) continue;
    operations.get(owner).push({
      owner,
      method,
      args,
      line: tokens[index].line,
      position: tokens[index].start,
      source,
      tokens,
      filePath,
      unclosed: Boolean(parsed.unclosed),
    });
    index = parsed.closeIndex;
  }

  return {
    filePath,
    relativePath,
    source,
    tokens,
    imports: defaultImports(source, filePath),
    expressValidatorBindings,
    stableImportBindings,
    reviewedValidatorBindings,
    hasValidationResultBinding,
    validationConsumers: localValidationConsumers(source, tokens, hasValidationResultBinding),
    routers,
    defaultExport: defaultExportIdentifier(tokens),
    operations,
  };
}

function listRouteFiles(rootDir) {
  const routeDir = path.join(rootDir, 'backend/src/routes');
  if (!fs.existsSync(routeDir)) return [];
  return fs.readdirSync(routeDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts'))
    .map((entry) => path.join(routeDir, entry.name))
    .sort();
}

function expressionName(expression) {
  return expression.trim().replace(/^\.\.\./, '').split(/[.([]/, 1)[0].trim();
}

function capabilitiesForExpression(expression) {
  return MIDDLEWARE_CAPABILITY_REGISTRY[expressionName(expression)] || null;
}

function isAuthMiddleware(expression) {
  return capabilitiesForExpression(expression)?.auth === true;
}

function roleFromMiddleware(expression) {
  const normalized = expression.trim();
  const name = expressionName(normalized);
  if (name !== 'requireRole' && name !== 'requireExactTenantAdmin' && name !== 'requirePlatformAdmin') {
    return null;
  }
  const roleMatch = normalized.match(/requireRole\(\s*(?:UserRole\.)?['"]?([A-Z_]+)['"]?\s*\)/);
  if (name === 'requireRole' && roleMatch) return roleMatch[1];
  if (name === 'requireExactTenantAdmin' && /^requireExactTenantAdmin$/.test(normalized)) return 'ADMIN';
  if (name === 'requirePlatformAdmin' && /^requirePlatformAdmin$/.test(normalized)) return 'PLATFORM_ADMIN';
  return null;
}

function unresolvedAuthorizationMiddleware(expression) {
  const name = expressionName(expression);
  if (!name) return false;
  if (/\.\s*(?:authorize|can|has|require)[A-Z][A-Za-z0-9_$]*/.test(expression)) return true;
  if (name === 'requireRole') return roleFromMiddleware(expression) === null;
  if (MIDDLEWARE_CAPABILITY_REGISTRY[name]) return false;

  return /^authorize[A-Z]/.test(name)
    || /^can[A-Z].*Middleware$/.test(name)
    || /^has[A-Z].*Permission$/.test(name)
    || /^require[A-Z].*(?:Access|Session|Capability|Permission|StepUp|Facility)$/.test(name)
    || (/^requireExact.*Role$/.test(name) && roleFromMiddleware(expression) === null)
    || ['hasPermission', 'requireAdminPermission', 'requireApiPermission'].includes(name);
}

function isFacilityMiddleware(expression) {
  return capabilitiesForExpression(expression)?.facility === true;
}

function isExactExpressValidatorCallChain(expression, expressValidatorBindings) {
  const tokens = tokenize(expression.trim());
  if (
    tokens[0]?.type !== 'identifier'
    || !EXPRESS_VALIDATOR_MIDDLEWARE_FACTORIES.has(tokens[0].value)
    || !expressValidatorBindings?.has(tokens[0].value)
    || tokens[1]?.value !== '('
  ) return false;

  let cursor = matchingTokenIndex(tokens, 1, '(', ')');
  if (cursor === -1) return false;
  cursor += 1;

  while (cursor < tokens.length) {
    if (
      tokens[cursor]?.value !== '.'
      || tokens[cursor + 1]?.type !== 'identifier'
      || tokens[cursor + 2]?.value !== '('
    ) return false;
    const close = matchingTokenIndex(tokens, cursor + 2, '(', ')');
    if (close === -1) return false;
    cursor = close + 1;
  }

  return true;
}

function isValidationMiddleware(
  expression,
  reviewedValidationMiddleware,
  reviewedValidatorBindings,
  expressValidatorBindings,
) {
  const name = expressionName(expression);
  if (!name || GENERIC_STRUCTURE_VALIDATORS.has(name)) return false;
  if (capabilitiesForExpression(expression)?.validation === true) return true;
  if (reviewedValidationMiddleware.has(name) && reviewedValidatorBindings?.has(name)) return true;
  return isExactExpressValidatorCallChain(expression, expressValidatorBindings);
}

function isRateLimitMiddleware(expression) {
  const name = expressionName(expression);
  return /(?:Limiter|RateLimit|RateLimiter)$/.test(name) || /^rateLimit$/i.test(name);
}

function isExplicitAuditMiddleware(expression) {
  return expressionName(expression) !== 'auditMiddleware'
    && capabilitiesForExpression(expression)?.audit === true;
}

function hasReviewedImportSource(stableImportBindings, name) {
  const actual = stableImportBindings?.get(name);
  const expected = REVIEWED_AUDIT_IMPORT_SOURCES[name];
  return expected instanceof Set ? expected.has(actual) : actual === expected;
}

function stableTenantClientBindings(tokens, stableImportBindings) {
  if (
    !hasReviewedImportSource(stableImportBindings, 'getTenantPrisma')
    || !hasStableImportedBinding(tokens, 'getTenantPrisma', -1)
  ) return new Set();

  const candidates = new Map();
  for (let index = 0; index < tokens.length - 4; index += 1) {
    if (
      tokens[index]?.value !== 'const'
      || tokens[index + 1]?.type !== 'identifier'
      || tokens[index + 2]?.value !== '='
      || tokens[index + 3]?.value !== 'getTenantPrisma'
      || tokens[index + 4]?.value !== '('
    ) continue;
    const name = tokens[index + 1].value;
    if (!candidates.has(name)) candidates.set(name, []);
    candidates.get(name).push(index + 1);
  }

  return new Set([...candidates]
    .filter(([name, declarations]) => (
      declarations.length === 1
      && hasStableImportedBinding(tokens, name, declarations[0])
    ))
    .map(([name]) => name));
}

function transactionBoundaries(tokens, stableImportBindings) {
  const tenantClients = stableTenantClientBindings(tokens, stableImportBindings);
  const stablePrisma = hasReviewedImportSource(stableImportBindings, 'prisma')
    && hasStableImportedBinding(tokens, 'prisma', -1);
  const boundaries = [];

  const callbackBoundary = (callback, owner, ownerIndex, parameterCount) => {
    if (!callback) return null;
    let arrow = -1;
    for (let cursor = callback[0]; cursor < callback[1]; cursor += 1) {
      if (tokens[cursor]?.value === '=' && tokens[cursor + 1]?.value === '>') {
        arrow = cursor;
        break;
      }
    }
    if (arrow === -1 || tokens[arrow + 2]?.value !== '{') return null;

    let names = [];
    if (tokens[arrow - 1]?.type === 'identifier') {
      names = [tokens[arrow - 1].value];
    } else if (tokens[arrow - 1]?.value === ')') {
      const openParen = matchingTokenIndexBackward(tokens, arrow - 1, '(', ')');
      if (!['runUserAuthorizationMutation', 'runUsersAuthorizationMutation'].includes(owner)) {
        names = openParen === -1 ? [] : parameterNames(tokens, openParen);
      } else {
        const parsedParameters = openParen === -1 ? null : splitCallArguments(tokens, openParen);
        names = !parsedParameters || parsedParameters.unclosed
          ? []
          : parsedParameters.args.map((range) => (
            range[1] === range[0] && tokens[range[0]]?.type === 'identifier'
              ? tokens[range[0]].value
              : null
          ));
      }
    }
    const closeBrace = matchingTokenIndex(tokens, arrow + 2, '{', '}');
    if (names.length !== parameterCount || closeBrace === -1 || closeBrace > callback[1]) return null;
    return {
      start: arrow + 3,
      end: closeBrace,
      owner,
      ownerIndex,
      txName: names[0],
      kind: ['runUserAuthorizationMutation', 'runUsersAuthorizationMutation'].includes(owner)
        ? 'authorizationBarrier'
        : 'prismaTransaction',
    };
  };

  for (let index = 0; index < tokens.length - 4; index += 1) {
    const owner = tokens[index]?.value;
    const reviewedOwner = (owner === 'prisma' && stablePrisma) || tenantClients.has(owner);
    if (
      !reviewedOwner
      || tokens[index - 1]?.value !== 'await'
      || tokens[index + 1]?.value !== '.'
      || tokens[index + 2]?.value !== '$transaction'
      || tokens[index + 3]?.value !== '('
    ) continue;

    const call = splitCallArguments(tokens, index + 3);
    if (call.unclosed) continue;
    const boundary = callbackBoundary(call.args[0], owner, index, 1);
    if (boundary) boundaries.push(boundary);
  }

  const stableBarriers = ['runUserAuthorizationMutation', 'runUsersAuthorizationMutation']
    .filter((name) => hasReviewedImportSource(stableImportBindings, name)
      && hasStableImportedBinding(tokens, name, -1));
  for (const barrierName of stableBarriers) {
    const controlled = controlledExecutionRanges(tokens, 0, tokens.length);
    for (let index = 0; index < tokens.length - 2; index += 1) {
      const containingControlRanges = controlled.filter((range) => index >= range.start && index < range.end);
      const exactRetryCall = isExactThreeAttemptRetryLoop(tokens, index)
        && containingControlRanges.length === 1;
      if (
        tokens[index]?.value !== barrierName
        || tokens[index - 1]?.value !== 'await'
        || tokens[index + 1]?.value !== '('
        || (containingControlRanges.length > 0 && !exactRetryCall)
        || hasConditionalOperatorBeforeCall(tokens, index, 0)
      ) continue;
      const call = splitCallArguments(tokens, index + 1);
      const callbackIndex = barrierName === 'runUsersAuthorizationMutation' ? 2 : 3;
      if (call.unclosed || call.args.length <= callbackIndex) continue;
      const boundary = callbackBoundary(call.args[callbackIndex], barrierName, index, 2);
      if (
        boundary
        && isUnconditionalAwaitedCall(
          tokens,
          { start: index, end: call.closeIndex },
          null,
          exactRetryCall,
        )
      ) boundaries.push({ ...boundary, callEnd: call.closeIndex });
    }
  }

  return boundaries;
}

function isExactThreeAttemptRetryLoop(tokens, callIndex) {
  const expectedHeader = ['let', 'attempt', '=', '0', ';', 'attempt', '<', '3', ';', 'attempt', '+', '=', '1'];
  for (let index = callIndex - 1; index >= 0; index -= 1) {
    if (tokens[index]?.value !== 'for' || tokens[index + 1]?.value !== '(') continue;
    const headerClose = matchingTokenIndex(tokens, index + 1, '(', ')');
    if (headerClose === -1 || tokens[headerClose + 1]?.value !== '{') continue;
    const bodyClose = matchingTokenIndex(tokens, headerClose + 1, '{', '}');
    if (bodyClose === -1 || callIndex <= headerClose + 1 || callIndex >= bodyClose) continue;
    const header = tokens.slice(index + 2, headerClose).map((token) => token.value);
    return header.length === expectedHeader.length
      && header.every((value, position) => value === expectedHeader[position]);
  }
  return false;
}

function nestedFunctionRanges(tokens) {
  const ranges = [];
  for (let index = 0; index < tokens.length - 2; index += 1) {
    if (tokens[index]?.value === '=' && tokens[index + 1]?.value === '>' && tokens[index + 2]?.value === '{') {
      const close = matchingTokenIndex(tokens, index + 2, '{', '}');
      if (close !== -1) ranges.push({ start: index + 3, end: close });
      continue;
    }
    if (tokens[index]?.value !== 'function') continue;
    let open = index + 1;
    while (open < tokens.length && tokens[open]?.value !== '{') open += 1;
    if (tokens[open]?.value !== '{') continue;
    const close = matchingTokenIndex(tokens, open, '{', '}');
    if (close !== -1) ranges.push({ start: open + 1, end: close });
  }
  return ranges;
}

function controlledExecutionRanges(tokens, scopeStart, scopeEnd) {
  const ranges = [];
  const addConsequent = (start) => {
    const range = consequentRange(tokens, start);
    if (range) ranges.push({ start: range.start, end: range.end });
    return range;
  };

  for (let index = scopeStart; index < scopeEnd; index += 1) {
    const keyword = tokens[index]?.value;
    if (['if', 'for', 'while', 'switch'].includes(keyword) && tokens[index + 1]?.value === '(') {
      const conditionClose = matchingTokenIndex(tokens, index + 1, '(', ')');
      if (conditionClose === -1) continue;
      const consequent = addConsequent(conditionClose + 1);
      if (keyword === 'if' && consequent && tokens[consequent.next]?.value === 'else') {
        addConsequent(consequent.next + 1);
      }
      continue;
    }
    if (keyword === 'do') {
      addConsequent(index + 1);
      continue;
    }
    if (['catch', 'finally'].includes(keyword)) {
      let bodyStart = index + 1;
      if (tokens[bodyStart]?.value === '(') {
        const close = matchingTokenIndex(tokens, bodyStart, '(', ')');
        bodyStart = close === -1 ? scopeEnd : close + 1;
      }
      addConsequent(bodyStart);
    }
  }
  return ranges;
}

function nestingDepths(tokens) {
  const depths = [];
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  for (const token of tokens) {
    depths.push({ paren, bracket, brace });
    if (token.value === '(') paren += 1;
    else if (token.value === ')') paren -= 1;
    else if (token.value === '[') bracket += 1;
    else if (token.value === ']') bracket -= 1;
    else if (token.value === '{') brace += 1;
    else if (token.value === '}') brace -= 1;
  }
  return depths;
}

function hasConditionalOperatorBeforeCall(tokens, callIndex, scopeStart) {
  const depths = nestingDepths(tokens);
  const target = depths[callIndex];
  for (let index = callIndex - 1; index >= scopeStart; index -= 1) {
    const depth = depths[index];
    if (depth.brace < target.brace) break;
    if (depth.paren !== target.paren || depth.bracket !== target.bracket || depth.brace !== target.brace) continue;
    if (tokens[index]?.value === ';') break;
    if (tokens[index]?.value === '?') return true;
    if (
      ['&', '|'].includes(tokens[index]?.value)
      && tokens[index - 1]?.value === tokens[index].value
    ) return true;
  }
  return false;
}

function isUnconditionalAwaitedCall(tokens, call, boundary, allowConditional = false) {
  if (tokens[call.start - 1]?.value !== 'await') return false;
  const scopeStart = boundary?.start ?? 0;
  const scopeEnd = boundary?.end ?? tokens.length;
  if (call.start < scopeStart || call.end >= scopeEnd) return false;

  const nestedRanges = nestedFunctionRanges(tokens)
    .filter((range) => call.start >= range.start && call.start < range.end);
  if (nestedRanges.some((range) => !boundary || range.start !== boundary.start || range.end !== boundary.end)) {
    return false;
  }

  if (!allowConditional) {
    if (controlledExecutionRanges(tokens, scopeStart, scopeEnd)
      .some((range) => call.start >= range.start && call.start < range.end)) return false;
    if (hasConditionalOperatorBeforeCall(tokens, call.start, scopeStart)) return false;
  }
  return true;
}

function auditCalls(tokens, stableImportBindings, boundaries) {
  const calls = [];
  const stableHandlerBinding = (name) => (
    hasReviewedImportSource(stableImportBindings, name)
    && hasStableImportedBinding(tokens, name, -1)
  );
  const boundaryAt = (index) => boundaries
    .filter((boundary) => index >= boundary.start && index < boundary.end)
    .sort((left, right) => (left.end - left.start) - (right.end - right.start))[0] || null;

  for (let index = 0; index < tokens.length; index += 1) {
    let open = -1;
    let kind = null;
    let atomic = false;
    let client = null;

    if (
      ['writeActivityEvent', 'logActivity', 'writeAdminAudit', 'rotateRefreshToken'].includes(tokens[index]?.value)
      && tokens[index - 1]?.value !== '.'
      && tokens[index + 1]?.value === '('
      && stableHandlerBinding(tokens[index].value)
    ) {
      kind = tokens[index].value;
      atomic = kind === 'rotateRefreshToken';
      open = index + 1;
    } else if (
      tokens[index]?.value === 'adminUserManagementService'
      && tokens[index + 1]?.value === '.'
      && ['create', 'deactivate', 'resetPassword', 'update'].includes(tokens[index + 2]?.value)
      && tokens[index + 3]?.value === '('
      && stableHandlerBinding('adminUserManagementService')
    ) {
      kind = `adminUserManagementService.${tokens[index + 2].value}`;
      atomic = true;
      open = index + 3;
    } else if (
      tokens[index]?.value === 'adminDomainService'
      && tokens[index + 1]?.value === '.'
      && ['addDomain', 'deleteDomain', 'verifyDomain'].includes(tokens[index + 2]?.value)
      && tokens[index + 3]?.value === '('
      && stableHandlerBinding('adminDomainService')
    ) {
      kind = `adminDomainService.${tokens[index + 2].value}`;
      atomic = true;
      open = index + 3;
    } else if (
      tokens[index]?.value === 'authService'
      && tokens[index + 1]?.value === '.'
      && [
        'confirmDeviceSessionRemoval',
        'recordLoginAttempt',
        'refreshTokens',
        'removeDeviceSession',
        'revokeToken',
      ].includes(tokens[index + 2]?.value)
      && tokens[index + 3]?.value === '('
      && stableHandlerBinding('authService')
    ) {
      kind = `authService.${tokens[index + 2].value}`;
      atomic = true;
      open = index + 3;
    } else if (
      tokens[index]?.type === 'identifier'
      && tokens[index + 1]?.value === '.'
      && REVIEWED_AUDIT_MODELS.has(tokens[index + 2]?.value)
      && tokens[index + 3]?.value === '.'
      && tokens[index + 4]?.value === 'create'
      && tokens[index + 5]?.value === '('
    ) {
      const boundary = boundaryAt(index);
      const isPrisma = tokens[index].value === 'prisma' && stableHandlerBinding('prisma');
      const isTransactionClient = boundary?.txName === tokens[index].value;
      if (!isPrisma && !isTransactionClient) continue;
      kind = 'auditModel.create';
      client = tokens[index].value;
      open = index + 5;
    }

    if (open === -1) continue;
    const close = matchingTokenIndex(tokens, open, '(', ')');
    if (close === -1) continue;
    calls.push({ start: index, end: close, open, kind, atomic, client, boundary: boundaryAt(index) });
    index = close;
  }
  return calls;
}

function auditUsesBoundaryClient(tokens, call, boundary) {
  if (!boundary) return call.client !== 'tx';
  if (call.kind === 'auditModel.create') return call.client === boundary.txName;
  if (call.kind !== 'writeAdminAudit') return false;
  const parsed = splitCallArguments(tokens, call.open);
  return !parsed.unclosed && singleIdentifier(tokens, parsed.args.at(-1)) === boundary.txName;
}

function hasDirectPrismaWrite(tokens, stableImportBindings, boundaries, auditCallIndexes) {
  const stablePrisma = hasReviewedImportSource(stableImportBindings, 'prisma')
    && hasStableImportedBinding(tokens, 'prisma', -1);
  const tenantClients = stableTenantClientBindings(tokens, stableImportBindings);
  const writeMethods = new Set([
    'create',
    'createMany',
    'createManyAndReturn',
    'delete',
    'deleteMany',
    'update',
    'updateMany',
    'updateManyAndReturn',
    'upsert',
  ]);
  const rawWriteMethods = new Set(['$executeRaw', '$executeRawUnsafe']);
  return tokens.some((token, index) => {
    const reviewedOwner = (token.value === 'prisma' && stablePrisma) || tenantClients.has(token.value);
    if (!reviewedOwner || auditCallIndexes.has(index)) return false;
    const directRawWrite = tokens[index + 1]?.value === '.'
      && rawWriteMethods.has(tokens[index + 2]?.value)
      && tokens[index + 3]?.value === '(';
    const directModelWrite = tokens[index + 1]?.value === '.'
      && tokens[index + 3]?.value === '.'
      && writeMethods.has(tokens[index + 4]?.value)
      && tokens[index + 5]?.value === '(';
    if (
      !directRawWrite
      && !directModelWrite
    ) return false;
    return !boundaries.some((boundary) => index >= boundary.start && index < boundary.end);
  });
}

function handlerHasExplicitAudit(handler, stableImportBindings) {
  const parsedHandler = rootFunctionInfo(tokenize(handler));
  if (!parsedHandler.wrapped) return false;
  const tokens = parsedHandler.body;
  const boundaries = transactionBoundaries(tokens, stableImportBindings);
  const stableBarriers = ['runUserAuthorizationMutation', 'runUsersAuthorizationMutation']
    .filter((name) => hasReviewedImportSource(stableImportBindings, name)
      && hasStableImportedBinding(tokens, name, -1));
  for (const barrierName of stableBarriers) {
    const unprovedBarrierCall = tokens.some((token, index) => (
      token.value === barrierName
      && tokens[index - 1]?.value !== '.'
      && tokens[index + 1]?.value === '('
      && !boundaries.some((boundary) => (
        boundary.kind === 'authorizationBarrier' && boundary.ownerIndex === index
      ))
    ));
    if (unprovedBarrierCall) return false;
  }
  const calls = auditCalls(tokens, stableImportBindings, boundaries);
  const validCalls = calls.filter((call) => {
    if (!auditUsesBoundaryClient(tokens, call, call.boundary)) return false;
    return isUnconditionalAwaitedCall(tokens, call, call.boundary);
  });
  if (validCalls.length === 0) return false;

  const writeMethods = new Set([
    'create', 'createMany', 'createManyAndReturn', 'delete', 'deleteMany',
    'update', 'updateMany', 'updateManyAndReturn', 'upsert',
  ]);
  const boundaryHasMutation = (boundary) => tokens.some((token, index) => {
    if (
      index < boundary.start
      || index >= boundary.end
      || token.value !== boundary.txName
      || tokens[index + 1]?.value !== '.'
    ) return false;

    let open = -1;
    if (
      tokens[index + 2]?.type === 'identifier'
      && !REVIEWED_AUDIT_MODELS.has(tokens[index + 2].value)
      && tokens[index + 3]?.value === '.'
      && writeMethods.has(tokens[index + 4]?.value)
      && tokens[index + 5]?.value === '('
    ) open = index + 5;
    else if (
      ['$executeRaw', '$executeRawUnsafe'].includes(tokens[index + 2]?.value)
      && tokens[index + 3]?.value === '('
    ) open = index + 3;
    if (open === -1) return false;

    const close = matchingTokenIndex(tokens, open, '(', ')');
    return close !== -1
      && isUnconditionalAwaitedCall(tokens, { start: index, end: close }, boundary);
  });
  const successfulResponseIndexes = [];
  const controlled = controlledExecutionRanges(tokens, 0, tokens.length);
  const nested = nestedFunctionRanges(tokens);
  for (let index = 0; index < tokens.length - 3; index += 1) {
    if (
      tokens[index]?.value !== 'res'
      || tokens[index + 1]?.value !== '.'
      || controlled.some((range) => index >= range.start && index < range.end)
      || nested.some((range) => index >= range.start && index < range.end)
      || hasConditionalOperatorBeforeCall(tokens, index, 0)
    ) continue;

    if (
      ['json', 'send', 'end'].includes(tokens[index + 2]?.value)
      && tokens[index + 3]?.value === '('
    ) {
      successfulResponseIndexes.push(index);
      continue;
    }
    if (tokens[index + 2]?.value !== 'status' || tokens[index + 3]?.value !== '(') continue;
    const statusClose = matchingTokenIndex(tokens, index + 3, '(', ')');
    if (
      statusClose !== -1
      && tokens[statusClose + 1]?.value === '.'
      && ['json', 'send', 'end'].includes(tokens[statusClose + 2]?.value)
      && tokens[statusClose + 3]?.value === '('
    ) successfulResponseIndexes.push(index);
  }

  // A transaction is a durable mutation boundary. Every such boundary in the
  // handler must carry its own awaited audit write; an audit after commit is a
  // separate auto-commit and cannot prove rollback coupling.
  if (boundaries.some((boundary) => !validCalls.some((call) => call.boundary === boundary))) return false;
  if (boundaries.some((boundary) => boundary.kind === 'authorizationBarrier' && !boundaryHasMutation(boundary))) return false;
  if (boundaries.some((boundary) => (
    boundary.kind === 'authorizationBarrier'
    && !successfulResponseIndexes.some((index) => index > boundary.callEnd)
  ))) return false;

  const auditCallIndexes = new Set(calls.map((call) => call.start));
  if (hasDirectPrismaWrite(tokens, stableImportBindings, boundaries, auditCallIndexes)) return false;
  return true;
}

function middlewareEvidence(expression) {
  const compact = expression.replace(/\s+/g, ' ').trim();
  if (compact.length <= 160) return compact;
  const name = expressionName(compact);
  return name ? `${name}(...)` : '<inline-middleware>';
}

function pathHasPrefix(routePath, prefix) {
  const normalizedRoute = normalizeSlashes(routePath);
  const normalizedPrefix = normalizeSlashes(prefix);
  return normalizedPrefix === '/'
    || normalizedRoute === normalizedPrefix
    || normalizedRoute.startsWith(`${normalizedPrefix}/`);
}

function securityForVariant(variant, publicRoutes, reviewedValidationMiddleware) {
  const method = variant.method.toUpperCase();
  const canonicalPath = normalizeApiPath(variant.path);
  const key = `${method} ${canonicalPath}`;
  const publicRoute = publicRoutes.has(key);
  const middleware = variant.middleware;
  const auth = middleware.some(isAuthMiddleware);
  const roles = middleware.map(roleFromMiddleware).filter(Boolean);
  const minimumRole = roles.length === 0 ? null : roles[roles.length - 1];
  const facilityGuard = middleware.some(isFacilityMiddleware);
  const hasRouteValidation = middleware.some((expression) => (
    isValidationMiddleware(
      expression,
      reviewedValidationMiddleware,
      variant.reviewedValidatorBindings,
      variant.expressValidatorBindings,
    )
  ));
  const validated = hasRouteValidation
    && handlerConsumesValidation(
      variant.handler,
      variant.validationConsumers || [],
      variant.hasValidationResultBinding === true,
    );
  const rateLimited = middleware.some(isRateLimitMiddleware);
  const hasGlobalAudit = middleware.some((expression) => expressionName(expression) === 'auditMiddleware');
  const hasUserAuthentication = middleware.some((expression) => expressionName(expression) === 'authenticate');
  const handlerUsesJson = /\.json\s*\(/.test(variant.handler);
  const audited = MUTATION_METHODS.has(method) && (
    middleware.some(isExplicitAuditMiddleware)
    || handlerHasExplicitAudit(variant.handler, variant.stableImportBindings)
    || (hasGlobalAudit && hasUserAuthentication && handlerUsesJson)
  );
  const unresolvedAuthorization = middleware
    .filter(unresolvedAuthorizationMiddleware)
    .map(expressionName)
    .filter(Boolean);
  const reasons = [...variant.reasons];

  if (variant.dynamic) {
    reasons.push('unresolved dynamic route path');
  } else {
    if (!auth && !publicRoute) reasons.push('missing auth and no exact PUBLIC_ROUTE allowlist entry');
    if (MUTATION_METHODS.has(method)) {
      if (!validated) {
        reasons.push(hasRouteValidation
          ? 'mutation has route-level validators but no provable fail-closed validationResult consumption'
          : 'mutation has no provable route-level validation');
      }
      if (!audited) reasons.push('mutation has no provable successful req.user/res.json or explicit audit path');
      if (!auth && publicRoute && !rateLimited) reasons.push('public mutation has no provable rate limiter');
    }
    for (const name of unresolvedAuthorization) {
      reasons.push(`unresolved custom security guard semantics: ${name}`);
    }
  }

  return {
    ...variant,
    method,
    canonicalPath,
    publicRoute,
    auth,
    minimumRole,
    facilityGuard,
    validated,
    rateLimited,
    audited,
    securityStatus: variant.dynamic || unresolvedAuthorization.length > 0
      ? 'UNKNOWN'
      : (reasons.length > 0 ? 'FAIL' : 'PASS'),
    reasons: [...new Set(reasons)].sort(),
  };
}

function weakestRole(variants) {
  const roles = variants.map((variant) => variant.minimumRole);
  if (roles.some((role) => role === null)) return null;
  const unique = [...new Set(roles)];
  return unique.length === 1 ? unique[0] : unique.sort().join('|');
}

function mergeVariants(variants) {
  const aliases = [...new Set(variants.map((variant) => variant.path))].sort();
  const reasons = [...new Set(variants.flatMap((variant) => variant.reasons))];
  const statuses = new Set(variants.map((variant) => variant.securityStatus));
  const securityStatus = statuses.has('UNKNOWN') ? 'UNKNOWN' : (statuses.has('FAIL') ? 'FAIL' : 'PASS');
  const all = (field) => variants.every((variant) => variant[field]);

  if (new Set(variants.map((variant) => variant.minimumRole)).size > 1) {
    reasons.push('alias security mismatch for minimumRole');
  }

  for (const field of ['auth', 'facilityGuard', 'validated', 'rateLimited', 'audited']) {
    const values = new Set(variants.map((variant) => variant[field]));
    if (values.size > 1) reasons.push(`alias security mismatch for ${field}`);
  }

  return {
    method: variants[0].method,
    path: variants[0].canonicalPath,
    auth: all('auth'),
    minimumRole: weakestRole(variants),
    facilityGuard: all('facilityGuard'),
    validated: all('validated'),
    rateLimited: all('rateLimited'),
    audited: all('audited'),
    securityStatus: reasons.some((reason) => reason.startsWith('alias security mismatch')) && securityStatus === 'PASS'
      ? 'FAIL'
      : securityStatus,
    evidence: {
      aliases,
      sources: [...new Set(variants.map((variant) => `${variant.source}:${variant.line}`))].sort(),
      middleware: [...new Set(variants.flatMap((variant) => variant.middleware).map(middlewareEvidence))].sort(),
      reasons: [...new Set(reasons)].sort(),
      occurrences: variants.length,
      publicRoute: variants.every((variant) => variant.publicRoute),
    },
  };
}

function buildInventory({
  rootDir = process.cwd(),
  publicRoutes = PUBLIC_ROUTES,
  reviewedValidationMiddleware = REVIEWED_VALIDATION_MIDDLEWARE,
} = {}) {
  const absoluteRoot = path.resolve(rootDir);
  const indexFile = path.join(absoluteRoot, 'backend/src/index.ts');
  if (!fs.existsSync(indexFile)) throw new Error(`Missing backend entrypoint: ${indexFile}`);

  const reviewedValidatorSet = new Set(reviewedValidationMiddleware);
  const files = [indexFile, ...listRouteFiles(absoluteRoot)];
  const parsedFiles = new Map(files.map((filePath) => [
    filePath,
    parseSourceFile(absoluteRoot, filePath, reviewedValidatorSet, filePath === indexFile),
  ]));
  const defaultRouters = new Map();
  for (const parsed of parsedFiles.values()) {
    if (parsed.defaultExport && parsed.routers.has(parsed.defaultExport)) {
      defaultRouters.set(parsed.filePath, parsed.defaultExport);
    }
  }

  const variants = [];
  const visitedOperations = new Set();
  const publicRouteSet = new Set(publicRoutes);

  const visit = (filePath, routerName, prefix, inheritedRules, mountMiddleware, stack) => {
    const parsed = parsedFiles.get(filePath);
    if (!parsed || !parsed.operations.has(routerName)) return;
    const nodeKey = `${filePath}#${routerName}`;
    if (stack.includes(nodeKey)) {
      variants.push({
        method: 'UNKNOWN',
        path: combinePaths(prefix, '/__router_cycle__'),
        middleware: mountMiddleware,
        handler: '',
        source: parsed.relativePath,
        line: 1,
        dynamic: true,
        reasons: ['router mount cycle'],
      });
      return;
    }

    const localRules = [...inheritedRules];
    const operations = [...parsed.operations.get(routerName)].sort((a, b) => a.position - b.position);
    for (const operation of operations) {
      visitedOperations.add(`${filePath}:${routerName}:${operation.position}`);
      const firstPath = literalPath(operation.tokens, operation.args[0]);
      const hasLiteralPath = firstPath !== null;
      const expressions = operation.args.map((range) => expressionFromRange(operation.source, operation.tokens, range));

      if (operation.method === 'use') {
        const middlewareStart = hasLiteralPath ? 1 : 0;
        const candidateRange = operation.args[operation.args.length - 1];
        const candidate = singleIdentifier(operation.tokens, candidateRange);
        let target = null;
        if (candidate && parsed.routers.has(candidate)) {
          target = { filePath, routerName: candidate };
        } else if (candidate && parsed.imports.has(candidate)) {
          const targetFile = parsed.imports.get(candidate);
          const targetRouter = defaultRouters.get(targetFile);
          if (targetRouter) target = { filePath: targetFile, routerName: targetRouter };
        }

        if (target) {
          const mountPath = hasLiteralPath ? firstPath : '/';
          const guards = expressions.slice(middlewareStart, -1);
          visit(
            target.filePath,
            target.routerName,
            combinePaths(prefix, mountPath),
            localRules,
            [...mountMiddleware, ...guards],
            [...stack, nodeKey],
          );
        } else {
          const rulePath = hasLiteralPath ? combinePaths(prefix, firstPath) : prefix;
          const ruleMiddleware = expressions.slice(middlewareStart);
          localRules.push({ path: rulePath, middleware: ruleMiddleware });
        }
        continue;
      }

      const dynamic = !hasLiteralPath;
      const localPath = dynamic ? '/__dynamic_route__' : firstPath;
      const routePath = combinePaths(prefix, localPath);
      const applicable = localRules
        .filter((rule) => pathHasPrefix(routePath, rule.path))
        .flatMap((rule) => rule.middleware);
      const routeMiddleware = expressions.slice(1, -1);
      variants.push({
        method: operation.method,
        path: routePath,
        middleware: [...applicable, ...mountMiddleware, ...routeMiddleware],
        handler: expressions.at(-1) || '',
        reviewedValidatorBindings: parsed.reviewedValidatorBindings,
        expressValidatorBindings: parsed.expressValidatorBindings,
        stableImportBindings: parsed.stableImportBindings,
        hasValidationResultBinding: parsed.hasValidationResultBinding,
        validationConsumers: parsed.validationConsumers,
        source: parsed.relativePath,
        line: operation.line,
        dynamic: dynamic || operation.unclosed,
        reasons: operation.unclosed ? ['unclosed route call'] : [],
      });
    }
  };

  visit(indexFile, 'app', '/', [], [], []);

  // A registered route that is not reachable from app.use('/api', routes) is
  // inventory evidence, not something to silently omit.
  for (const parsed of parsedFiles.values()) {
    for (const [routerName, operations] of parsed.operations.entries()) {
      for (const operation of operations) {
        if (operation.method === 'use') continue;
        const operationKey = `${parsed.filePath}:${routerName}:${operation.position}`;
        if (visitedOperations.has(operationKey)) continue;
        variants.push({
          method: operation.method,
          path: `/__unmounted__/${path.basename(parsed.filePath, '.ts')}/__dynamic_route__`,
          middleware: [],
          handler: '',
          source: parsed.relativePath,
          line: operation.line,
          dynamic: true,
          reasons: ['route registration is not reachable from the Express app mount graph'],
        });
      }
    }
  }

  // Non-standard app mounters cannot be expanded by this static parser. Keep a
  // fail-closed marker so Bull Board or future dynamic registrars stay visible.
  const appParsed = parsedFiles.get(indexFile);
  const dynamicMountPattern = /\b(mount[A-Za-z0-9_$]+)\s*\(\s*app\b/g;
  for (const match of appParsed.source.matchAll(dynamicMountPattern)) {
    const line = appParsed.source.slice(0, match.index).split('\n').length;
    variants.push({
      method: 'UNKNOWN',
      path: `/__dynamic_mount__/${match[1]}`,
      middleware: [],
      handler: '',
      source: appParsed.relativePath,
      line,
      dynamic: true,
      reasons: [`dynamic app mount ${match[1]} requires manual inventory`],
    });
  }

  const securedVariants = variants.map((variant) => (
    securityForVariant(variant, publicRouteSet, reviewedValidatorSet)
  ));
  const groups = new Map();
  for (const variant of securedVariants) {
    const key = `${variant.method} ${variant.canonicalPath}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(variant);
  }

  const routes = [...groups.values()]
    .map(mergeVariants)
    .sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  const summary = {
    total: routes.length,
    pass: routes.filter((route) => route.securityStatus === 'PASS').length,
    fail: routes.filter((route) => route.securityStatus === 'FAIL').length,
    unknown: routes.filter((route) => route.securityStatus === 'UNKNOWN').length,
  };

  return {
    schemaVersion: 1,
    generatedFrom: files.map((filePath) => relativeFile(absoluteRoot, filePath)).sort(),
    publicRouteAllowlist: [...publicRouteSet].sort(),
    summary,
    routes,
  };
}

function parseCli(argv) {
  const options = { format: 'json', out: null, check: false };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--format') options.format = argv[++index];
    else if (argv[index] === '--out') options.out = argv[++index];
    else if (argv[index] === '--check') options.check = true;
    else throw new Error(`Unknown argument: ${argv[index]}`);
  }
  if (options.format !== 'json') throw new Error(`Unsupported format: ${options.format}`);
  return options;
}

function runCli() {
  const options = parseCli(process.argv.slice(2));
  const inventory = buildInventory({ rootDir: process.cwd() });
  const serialized = `${JSON.stringify(inventory, null, 2)}\n`;
  if (options.out) {
    const outputPath = path.resolve(options.out);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, serialized, { encoding: 'utf8', mode: 0o600 });
  } else {
    process.stdout.write(serialized);
  }
  if (options.check && (inventory.summary.fail > 0 || inventory.summary.unknown > 0)) {
    process.exitCode = 1;
  }
}

module.exports = {
  MIDDLEWARE_CAPABILITY_REGISTRY,
  PUBLIC_ROUTES,
  buildInventory,
  normalizeApiPath,
  tokenize,
};

if (require.main === module) {
  try {
    runCli();
  } catch (error) {
    process.stderr.write(`route-security-inventory: ${error.message}\n`);
    process.exitCode = 2;
  }
}
