const fs = require('node:fs');
const path = require('node:path');

const read = (file) => fs.readFileSync(file, 'utf8');

const fail = (message) => {
  throw new Error(message);
};

const assertContract = (condition, message) => {
  if (!condition) fail(message);
};

const loadTypeScript = (root) => {
  const frontendRoot = path.join(root, 'frontend');
  try {
    return require(require.resolve('typescript', { paths: [frontendRoot] }));
  } catch {
    fail('TypeScript compiler could not be resolved from frontend/node_modules.');
  }
};

const parseSource = (ts, file) => {
  assertContract(fs.existsSync(file), `Required PWA source is missing: ${path.relative(path.dirname(file), file)}`);
  return ts.createSourceFile(
    file,
    read(file),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
};

const visit = (ts, node, callback) => {
  callback(node);
  ts.forEachChild(node, (child) => visit(ts, child, callback));
};

const propertyName = (ts, node) => {
  if (ts.isIdentifier(node) || ts.isStringLiteral(node)) return node.text;
  return undefined;
};

const objectProperties = (ts, object, name) => object.properties.filter((property) => (
  (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))
  && propertyName(ts, property.name) === name
));

const objectProperty = (ts, object, name, context) => {
  const properties = objectProperties(ts, object, name);
  assertContract(properties.length === 1, `${context} must define exactly one ${name} property.`);
  const [property] = properties;
  return ts.isShorthandPropertyAssignment(property) ? property.name : property.initializer;
};

const optionalObjectProperty = (ts, object, name) => {
  const properties = objectProperties(ts, object, name);
  assertContract(properties.length <= 1, `PWA config must not define duplicate ${name} properties.`);
  if (properties.length === 0) return undefined;
  const [property] = properties;
  return ts.isShorthandPropertyAssignment(property) ? property.name : property.initializer;
};

const stringLiteral = (ts, node, context) => {
  assertContract(ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node), `${context} must be a string literal.`);
  return node.text;
};

const identifierName = (ts, node) => (ts.isIdentifier(node) ? node.text : undefined);

const findCallObject = (ts, source, predicate, context) => {
  const matches = [];
  visit(ts, source, (node) => {
    if (
      ts.isCallExpression(node)
      && predicate(node.expression)
      && node.arguments.length > 0
      && ts.isObjectLiteralExpression(node.arguments[0])
    ) {
      matches.push(node.arguments[0]);
    }
  });
  assertContract(matches.length === 1, `${context} must have exactly one object-literal call.`);
  return matches[0];
};

const findNewObject = (ts, source, constructorName, context) => {
  const matches = [];
  visit(ts, source, (node) => {
    if (
      ts.isNewExpression(node)
      && identifierName(ts, node.expression) === constructorName
      && node.arguments?.length === 1
      && ts.isObjectLiteralExpression(node.arguments[0])
    ) {
      matches.push(node.arguments[0]);
    }
  });
  assertContract(matches.length === 1, `${context} must construct exactly one ${constructorName} with an object literal.`);
  return matches[0];
};

const findVariableInitializer = (ts, source, variableName, context) => {
  const matches = [];
  visit(ts, source, (node) => {
    if (
      ts.isVariableDeclaration(node)
      && identifierName(ts, node.name) === variableName
      && node.initializer
    ) {
      matches.push(node.initializer);
    }
  });
  assertContract(matches.length === 1, `${context} must define exactly one ${variableName} variable.`);
  return matches[0];
};

const hasExactNamedImport = (ts, source, moduleName, importedName) => source.statements.some((statement) => (
  ts.isImportDeclaration(statement)
  && ts.isStringLiteral(statement.moduleSpecifier)
  && statement.moduleSpecifier.text === moduleName
  && statement.importClause?.namedBindings
  && ts.isNamedImports(statement.importClause.namedBindings)
  && statement.importClause.namedBindings.elements.some((element) => (
    !element.propertyName && element.name.text === importedName
  ))
));

const resolveRelativeSource = (baseDirectory, specifier, context) => {
  assertContract(specifier.startsWith('./') || specifier.startsWith('../'), `${context} must use a relative import.`);
  const candidate = path.resolve(baseDirectory, specifier);
  const resolved = path.extname(candidate) ? candidate : `${candidate}.ts`;
  const allowedRoot = path.resolve(baseDirectory, '..');
  assertContract(
    resolved === allowedRoot || resolved.startsWith(`${allowedRoot}${path.sep}`),
    `${context} escapes the frontend source tree.`,
  );
  assertContract(fs.existsSync(resolved), `${context} does not resolve to an existing source file.`);
  return resolved;
};

const isPropertyAccess = (ts, node, owner, property) => (
  ts.isPropertyAccessExpression(node)
  && identifierName(ts, node.expression) === owner
  && node.name.text === property
);

const containsNavigationPredicate = (ts, node) => {
  let found = false;
  visit(ts, node, (candidate) => {
    if (!ts.isBinaryExpression(candidate)) return;
    const operator = candidate.operatorToken.kind;
    const equality = operator === ts.SyntaxKind.EqualsEqualsEqualsToken
      || operator === ts.SyntaxKind.EqualsEqualsToken;
    if (!equality) return;
    const leftIsMode = isPropertyAccess(ts, candidate.left, 'request', 'mode');
    const rightIsMode = isPropertyAccess(ts, candidate.right, 'request', 'mode');
    const leftIsNavigate = ts.isStringLiteral(candidate.left) && candidate.left.text === 'navigate';
    const rightIsNavigate = ts.isStringLiteral(candidate.right) && candidate.right.text === 'navigate';
    if ((leftIsMode && rightIsNavigate) || (rightIsMode && leftIsNavigate)) found = true;
  });
  return found;
};

const hasRequestBinding = (ts, matcher) => matcher.parameters.some((parameter) => (
  ts.isObjectBindingPattern(parameter.name)
  && parameter.name.elements.some((element) => (
    !element.propertyName && identifierName(ts, element.name) === 'request'
  ))
));

const handlerConstructor = (ts, rule, context) => {
  const handler = objectProperty(ts, rule, 'handler', context);
  assertContract(ts.isNewExpression(handler), `${context} handler must be constructed directly.`);
  const name = identifierName(ts, handler.expression);
  assertContract(Boolean(name), `${context} handler must use a named strategy constructor.`);
  return name;
};

const verifyWorkerEntry = (ts, workerSource, workerFile) => {
  const matchingImports = workerSource.statements.filter((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) return false;
    const clause = statement.importClause;
    if (!clause?.namedBindings || !ts.isNamedImports(clause.namedBindings)) return false;
    return clause.namedBindings.elements.some((element) => (
      (element.propertyName?.text ?? element.name.text) === 'createNerythServiceWorker'
    ));
  });
  assertContract(
    matchingImports.length === 1,
    'Worker entry must import createNerythServiceWorker exactly once.',
  );
  const importDeclaration = matchingImports[0];
  const importElement = importDeclaration.importClause.namedBindings.elements.find((element) => (
    (element.propertyName?.text ?? element.name.text) === 'createNerythServiceWorker'
  ));
  const localFactoryName = importElement.name.text;
  const serviceWorkerFile = resolveRelativeSource(
    path.dirname(workerFile),
    importDeclaration.moduleSpecifier.text,
    'Worker entry service-worker import',
  );

  let linked = false;
  visit(ts, workerSource, (node) => {
    if (
      !ts.isCallExpression(node)
      || node.arguments.length !== 0
      || !ts.isPropertyAccessExpression(node.expression)
      || node.expression.name.text !== 'addEventListeners'
      || !ts.isCallExpression(node.expression.expression)
    ) {
      return;
    }
    const factoryCall = node.expression.expression;
    linked = identifierName(ts, factoryCall.expression) === localFactoryName
      && factoryCall.arguments.length === 1
      && ts.isPropertyAccessExpression(factoryCall.arguments[0])
      && isPropertyAccess(ts, factoryCall.arguments[0], 'self', '__SW_MANIFEST');
  });
  assertContract(
    linked,
    'Worker entry must install createNerythServiceWorker(self.__SW_MANIFEST).addEventListeners().',
  );
  return serviceWorkerFile;
};

const verifyRuntimeRules = (ts, source) => {
  const runtimeInitializer = findVariableInitializer(
    ts,
    source,
    'nerythRuntimeCaching',
    'Service-worker runtime caching',
  );
  assertContract(
    ts.isArrayLiteralExpression(runtimeInitializer),
    'nerythRuntimeCaching must be an array literal so rule order is attestable.',
  );
  const rules = runtimeInitializer.elements;
  assertContract(
    rules.every((rule) => ts.isObjectLiteralExpression(rule)),
    'Every runtime caching rule must be an object literal.',
  );

  let apiIndex = -1;
  let navigationIndex = -1;
  let imageIndex = -1;
  rules.forEach((rule, index) => {
    const matcher = objectProperty(ts, rule, 'matcher', `Runtime rule ${index}`);
    const handler = handlerConstructor(ts, rule, `Runtime rule ${index}`);
    if (ts.isRegularExpressionLiteral(matcher) && matcher.getText(source) === '/\\/api\\/.*/i') {
      assertContract(handler === 'NetworkOnly', 'The authenticated API rule must use NetworkOnly.');
      assertContract(apiIndex === -1, 'The authenticated API rule must be unique.');
      apiIndex = index;
    }
    if (
      (ts.isArrowFunction(matcher) || ts.isFunctionExpression(matcher))
      && hasRequestBinding(ts, matcher)
      && containsNavigationPredicate(ts, matcher)
    ) {
      assertContract(handler === 'NetworkFirst', 'The navigation rule must use NetworkFirst.');
      assertContract(navigationIndex === -1, 'The navigation rule must be unique.');
      navigationIndex = index;
    }
    if (
      ts.isRegularExpressionLiteral(matcher)
      && matcher.getText(source) === '/\\.(?:png|jpg|jpeg|gif|webp|avif|ico|bmp)$/i'
    ) {
      assertContract(handler === 'CacheFirst', 'The public image rule must use CacheFirst.');
      assertContract(imageIndex === -1, 'The public image rule must be unique.');
      imageIndex = index;
    }
  });

  assertContract(apiIndex >= 0, 'A literal authenticated /api NetworkOnly rule is required.');
  assertContract(navigationIndex >= 0, 'A literal navigation NetworkFirst rule is required.');
  assertContract(imageIndex >= 0, 'A literal public-image CacheFirst rule is required.');
  assertContract(
    apiIndex < navigationIndex && apiIndex < imageIndex,
    'The /api NetworkOnly rule must appear before navigation and image cache rules.',
  );
};

const verifyServiceWorker = (ts, serviceWorkerFile) => {
  const source = parseSource(ts, serviceWorkerFile);
  for (const importedName of ['CacheFirst', 'NetworkFirst', 'NetworkOnly', 'Serwist']) {
    assertContract(
      hasExactNamedImport(ts, source, 'serwist', importedName),
      `Service worker must import ${importedName} directly from serwist.`,
    );
  }
  verifyRuntimeRules(ts, source);
  const serwistOptions = findNewObject(ts, source, 'Serwist', 'Service worker');
  assertContract(
    identifierName(ts, objectProperty(ts, serwistOptions, 'runtimeCaching', 'Service worker')) === 'nerythRuntimeCaching',
    'Serwist must consume the attested nerythRuntimeCaching array.',
  );
  assertContract(
    identifierName(ts, objectProperty(ts, serwistOptions, 'precacheEntries', 'Service worker')) === 'precacheEntries',
    'Serwist must receive the injected precacheEntries parameter.',
  );
  const precacheOptions = objectProperty(ts, serwistOptions, 'precacheOptions', 'Service worker');
  assertContract(
    ts.isObjectLiteralExpression(precacheOptions),
    'Serwist precacheOptions must be an object literal.',
  );
  const cleanup = objectProperty(ts, precacheOptions, 'cleanupOutdatedCaches', 'Service-worker precacheOptions');
  assertContract(cleanup.kind === ts.SyntaxKind.TrueKeyword, 'Serwist must enable cleanupOutdatedCaches.');
  assertContract(
    optionalObjectProperty(ts, precacheOptions, 'navigateFallback') === undefined,
    'Service-worker navigateFallback must remain disabled.',
  );
};

const verifyRegistration = (ts, frontendRoot, expectedWorkerUrl) => {
  const registrationFile = path.join(frontendRoot, 'src/lib/pwaRegistration.ts');
  const source = parseSource(ts, registrationFile);
  const workerUrl = stringLiteral(
    ts,
    findVariableInitializer(ts, source, 'SERVICE_WORKER_URL', 'Service-worker registration'),
    'SERVICE_WORKER_URL',
  );
  assertContract(
    workerUrl === expectedWorkerUrl,
    'SERVICE_WORKER_URL must exactly match the Serwist swUrl.',
  );
  let registrationCallFound = false;
  visit(ts, source, (node) => {
    if (
      !ts.isCallExpression(node)
      || !ts.isPropertyAccessExpression(node.expression)
      || !isPropertyAccess(ts, node.expression, 'serviceWorker', 'register')
      || node.arguments.length !== 2
      || identifierName(ts, node.arguments[0]) !== 'SERVICE_WORKER_URL'
      || !ts.isObjectLiteralExpression(node.arguments[1])
    ) {
      return;
    }
    const options = node.arguments[1];
    const scope = stringLiteral(ts, objectProperty(ts, options, 'scope', 'Service-worker registration'), 'registration scope');
    const updateViaCache = stringLiteral(
      ts,
      objectProperty(ts, options, 'updateViaCache', 'Service-worker registration'),
      'registration updateViaCache',
    );
    if (scope === '/' && updateViaCache === 'none') registrationCallFound = true;
  });
  assertContract(
    registrationCallFound,
    'Registration must pass SERVICE_WORKER_URL with scope "/" and updateViaCache "none".',
  );
};

const verifyCacheAttestation = (ts, frontendRoot, expectedWorkerUrl) => {
  const file = path.join(frontendRoot, 'src/utils/cacheSecurity.ts');
  const source = parseSource(ts, file);
  const currentPath = stringLiteral(
    ts,
    findVariableInitializer(ts, source, 'CURRENT_SW_PATH', 'Cache security'),
    'CURRENT_SW_PATH',
  );
  assertContract(
    currentPath === expectedWorkerUrl,
    'CURRENT_SW_PATH must exactly match the registered service-worker URL.',
  );
  let positiveAttestation = false;
  let legacyMigrationMarker = false;
  visit(ts, source, (node) => {
    if (
      ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'every'
      && identifierName(ts, node.expression.expression) === 'registrations'
      && node.arguments.length === 1
      && identifierName(ts, node.arguments[0]) === 'isCurrentRegistration'
    ) {
      positiveAttestation = true;
    }
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      && node.text === 'neryth:security:api-cache-migration'
    ) {
      legacyMigrationMarker = true;
    }
  });
  assertContract(
    positiveAttestation && !legacyMigrationMarker,
    'Cache security must positively attest every current registration without the legacy migration bypass.',
  );
};

const verifyPwaContract = (root) => {
  const ts = loadTypeScript(root);
  const frontendRoot = path.join(root, 'frontend');
  const viteFile = path.join(frontendRoot, 'vite.config.ts');
  const viteSource = parseSource(ts, viteFile);
  assertContract(
    hasExactNamedImport(ts, viteSource, '@serwist/vite', 'serwist'),
    'Vite config must import serwist directly from @serwist/vite.',
  );
  const viteOptions = findCallObject(
    ts,
    viteSource,
    (expression) => identifierName(ts, expression) === 'serwist',
    'Vite Serwist config',
  );
  const swSrc = stringLiteral(ts, objectProperty(ts, viteOptions, 'swSrc', 'Vite Serwist config'), 'swSrc');
  const swDest = stringLiteral(ts, objectProperty(ts, viteOptions, 'swDest', 'Vite Serwist config'), 'swDest');
  const swUrl = stringLiteral(ts, objectProperty(ts, viteOptions, 'swUrl', 'Vite Serwist config'), 'swUrl');
  assertContract(
    path.basename(swDest) === swDest && swDest.endsWith('.js') && swUrl === `/${swDest}`,
    'Serwist swDest and swUrl must describe the same root-scoped JavaScript worker.',
  );
  const globPatterns = objectProperty(ts, viteOptions, 'globPatterns', 'Vite Serwist config');
  assertContract(
    ts.isArrayLiteralExpression(globPatterns)
      && globPatterns.elements.length === 1
      && stringLiteral(ts, globPatterns.elements[0], 'globPatterns entry') === '**/*.{js,css,svg,png,woff,woff2}',
    'Precache globPatterns must use the exact HTML-free asset allow-list.',
  );
  assertContract(
    optionalObjectProperty(ts, viteOptions, 'navigateFallback') === undefined,
    'Vite Serwist navigateFallback must remain disabled.',
  );
  const injectionPoint = stringLiteral(
    ts,
    objectProperty(ts, viteOptions, 'injectionPoint', 'Vite Serwist config'),
    'injectionPoint',
  );
  assertContract(
    injectionPoint === 'self.__SW_MANIFEST',
    'Serwist must inject the precache manifest at self.__SW_MANIFEST.',
  );

  const workerFile = path.resolve(frontendRoot, swSrc);
  assertContract(
    workerFile.startsWith(`${frontendRoot}${path.sep}`) && fs.existsSync(workerFile),
    'Serwist swSrc must resolve to an existing file inside frontend.',
  );
  const workerSource = parseSource(ts, workerFile);
  const serviceWorkerFile = verifyWorkerEntry(ts, workerSource, workerFile);
  verifyServiceWorker(ts, serviceWorkerFile);
  verifyRegistration(ts, frontendRoot, swUrl);
  verifyCacheAttestation(ts, frontendRoot, swUrl);

  return { swSrc, swDest, swUrl, serviceWorkerFile };
};

module.exports = { verifyPwaContract };
