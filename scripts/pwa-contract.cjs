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
    ) {
      matches.push(node);
    }
  });
  assertContract(
    matches.length === 1
      && matches[0].arguments?.length === 1
      && ts.isObjectLiteralExpression(matches[0].arguments[0]),
    `${context} must construct exactly one ${constructorName} with an object literal.`,
  );
  return matches[0].arguments[0];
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

const exactImportInventory = (ts, statement, moduleName, expectedImports) => {
  if (
    !ts.isImportDeclaration(statement)
    || !ts.isStringLiteral(statement.moduleSpecifier)
    || statement.moduleSpecifier.text !== moduleName
    || !statement.importClause
    || statement.importClause.isTypeOnly
    || statement.importClause.name
    || !statement.importClause.namedBindings
    || !ts.isNamedImports(statement.importClause.namedBindings)
  ) {
    return false;
  }
  const elements = statement.importClause.namedBindings.elements;
  return elements.length === expectedImports.length
    && elements.every((element, index) => (
      !element.propertyName
      && element.name.text === expectedImports[index].name
      && element.isTypeOnly === Boolean(expectedImports[index].typeOnly)
    ));
};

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

const memberAccessName = (ts, node) => {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (
    ts.isElementAccessExpression(node)
    && (ts.isStringLiteral(node.argumentExpression)
      || ts.isNoSubstitutionTemplateLiteral(node.argumentExpression))
  ) {
    return node.argumentExpression.text;
  }
  return undefined;
};

const hasModifier = (ts, node, kind) => Boolean(
  ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((modifier) => modifier.kind === kind),
);

const isExactNavigationMatcher = (ts, matcher) => {
  if (
    !ts.isArrowFunction(matcher)
    || matcher.modifiers
    || matcher.typeParameters
    || matcher.parameters.length !== 1
    || matcher.equalsGreaterThanToken.kind !== ts.SyntaxKind.EqualsGreaterThanToken
    || !ts.isBinaryExpression(matcher.body)
    || matcher.body.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken
  ) {
    return false;
  }
  const [parameter] = matcher.parameters;
  if (
    parameter.dotDotDotToken
    || parameter.questionToken
    || parameter.initializer
    || !ts.isObjectBindingPattern(parameter.name)
    || parameter.name.elements.length !== 1
  ) {
    return false;
  }
  const [binding] = parameter.name.elements;
  return !binding.dotDotDotToken
    && !binding.propertyName
    && !binding.initializer
    && identifierName(ts, binding.name) === 'request'
    && isPropertyAccess(ts, matcher.body.left, 'request', 'mode')
    && ts.isStringLiteral(matcher.body.right)
    && matcher.body.right.text === 'navigate';
};

const handlerConstructor = (ts, rule, context) => {
  const handler = objectProperty(ts, rule, 'handler', context);
  assertContract(ts.isNewExpression(handler), `${context} handler must be constructed directly.`);
  const name = identifierName(ts, handler.expression);
  assertContract(Boolean(name), `${context} handler must use a named strategy constructor.`);
  return name;
};

const exactConstDeclaration = (ts, statement, name, exported) => {
  if (
    !ts.isVariableStatement(statement)
    || statement.declarationList.declarations.length !== 1
    || !(statement.declarationList.flags & ts.NodeFlags.Const)
    || hasModifier(ts, statement, ts.SyntaxKind.ExportKeyword) !== exported
  ) {
    return undefined;
  }
  const [declaration] = statement.declarationList.declarations;
  return identifierName(ts, declaration.name) === name ? declaration : undefined;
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
  const valueImports = workerSource.statements.filter((statement) => (
    ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly
  ));
  assertContract(
    valueImports.length === 1
      && valueImports[0] === importDeclaration
      && importDeclaration.importClause.namedBindings.elements.length === 1
      && !importElement.propertyName
      && localFactoryName === 'createNerythServiceWorker',
    'Worker entry must have exactly one value import: the unaliased createNerythServiceWorker factory.',
  );
  const serviceWorkerFile = resolveRelativeSource(
    path.dirname(workerFile),
    importDeclaration.moduleSpecifier.text,
    'Worker entry service-worker import',
  );

  const factoryCalls = [];
  const listenerCalls = [];
  visit(ts, workerSource, (node) => {
    if (ts.isCallExpression(node) && identifierName(ts, node.expression) === localFactoryName) {
      factoryCalls.push(node);
    }
    if (
      ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'addEventListeners'
    ) {
      listenerCalls.push(node);
    }
  });
  assertContract(
    factoryCalls.length === 1 && listenerCalls.length === 1,
    'Worker entry must contain exactly one factory call and one addEventListeners install call.',
  );
  const [factoryCall] = factoryCalls;
  const [listenerCall] = listenerCalls;
  const linked = listenerCall.arguments.length === 0
    && ts.isPropertyAccessExpression(listenerCall.expression)
    && listenerCall.expression.expression === factoryCall
    && factoryCall.arguments.length === 1
    && ts.isPropertyAccessExpression(factoryCall.arguments[0])
    && isPropertyAccess(ts, factoryCall.arguments[0], 'self', '__SW_MANIFEST');
  assertContract(
    linked,
    'Worker entry must install createNerythServiceWorker(self.__SW_MANIFEST).addEventListeners().',
  );
  const runtimeStatements = workerSource.statements.filter((statement) => {
    if (ts.isImportDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
      return false;
    }
    return !hasModifier(ts, statement, ts.SyntaxKind.DeclareKeyword);
  });
  assertContract(
    runtimeStatements.length === 1
      && ts.isExpressionStatement(runtimeStatements[0])
      && runtimeStatements[0].expression === listenerCall,
    'Worker entry must contain no alternate runtime setup path.',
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
    rules.length === 7 && rules.every((rule) => ts.isObjectLiteralExpression(rule)),
    'Runtime caching must contain exactly the seven approved ordered object-literal rules.',
  );
  const expectedRules = [
    { matcherKind: 'identifier', matcher: 'isProtectedMediaRequest', handler: 'NetworkOnly' },
    { matcherKind: 'regex', matcher: '/\\/api\\/.*/i', handler: 'NetworkOnly' },
    { matcherKind: 'navigation', handler: 'NetworkFirst' },
    {
      matcherKind: 'regex',
      matcher: '/^https:\\/\\/fonts\\.googleapis\\.com\\/.*/i',
      handler: 'StaleWhileRevalidate',
    },
    {
      matcherKind: 'regex',
      matcher: '/^https:\\/\\/fonts\\.gstatic\\.com\\/.*/i',
      handler: 'CacheFirst',
    },
    {
      matcherKind: 'regex',
      matcher: '/^https:\\/\\/cdn\\.jsdelivr\\.net\\/.*/i',
      handler: 'StaleWhileRevalidate',
    },
    {
      matcherKind: 'regex',
      matcher: '/\\.(?:png|jpg|jpeg|gif|webp|avif|ico|bmp)$/i',
      handler: 'CacheFirst',
    },
  ];
  rules.forEach((rule, index) => {
    const expected = expectedRules[index];
    assertContract(
      rule.properties.length === 2,
      `Runtime rule ${index} must contain only matcher and handler properties.`,
    );
    const matcher = objectProperty(ts, rule, 'matcher', `Runtime rule ${index}`);
    const handler = handlerConstructor(ts, rule, `Runtime rule ${index}`);
    const matcherMatches = (
      expected.matcherKind === 'identifier'
      && identifierName(ts, matcher) === expected.matcher
    ) || (
      expected.matcherKind === 'regex'
      && ts.isRegularExpressionLiteral(matcher)
      && matcher.getText(source) === expected.matcher
    ) || (
      expected.matcherKind === 'navigation'
      && isExactNavigationMatcher(ts, matcher)
    );
    assertContract(
      matcherMatches && handler === expected.handler,
      `Runtime rule ${index} must be the approved ${expected.matcherKind} matcher with ${expected.handler}.`,
    );
  });
};

const verifyServiceWorker = (ts, serviceWorkerFile) => {
  const source = parseSource(ts, serviceWorkerFile);
  let alternateListenerPath = false;
  visit(ts, source, (node) => {
    if (
      (ts.isIdentifier(node) && node.text === 'self')
      || ['addEventListener', 'addEventListeners', 'onfetch'].includes(memberAccessName(ts, node))
      || (
        ts.isCallExpression(node)
        && ts.isIdentifier(node.expression)
        && ['addEventListener', 'addEventListeners'].includes(node.expression.text)
      )
    ) {
      alternateListenerPath = true;
    }
  });
  assertContract(
    !alternateListenerPath,
    'Service worker source must not contain an alternate runtime or fetch-listener installation path.',
  );
  const expectedSerwistImports = [
    { name: 'CacheFirst' },
    { name: 'CacheableResponsePlugin' },
    { name: 'ExpirationPlugin' },
    { name: 'NetworkFirst' },
    { name: 'NetworkOnly' },
    { name: 'PrecacheEntry', typeOnly: true },
    { name: 'RuntimeCaching', typeOnly: true },
    { name: 'Serwist' },
    { name: 'StaleWhileRevalidate' },
  ];
  assertContract(
    source.statements.length === 5
      && exactImportInventory(ts, source.statements[0], 'serwist', expectedSerwistImports)
      && exactImportInventory(
        ts,
        source.statements[1],
        '../utils/protectedMediaCache',
        [{ name: 'isProtectedMediaRequest' }],
      ),
    'Service worker must begin with only the exact approved pure import inventory.',
  );
  const helperDeclaration = exactConstDeclaration(
    ts,
    source.statements[2],
    'boundedCachePlugins',
    false,
  );
  const runtimeDeclaration = exactConstDeclaration(
    ts,
    source.statements[3],
    'nerythRuntimeCaching',
    true,
  );
  const factoryDeclaration = exactConstDeclaration(
    ts,
    source.statements[4],
    'createNerythServiceWorker',
    true,
  );
  assertContract(
    helperDeclaration
      && ts.isArrowFunction(helperDeclaration.initializer)
      && runtimeDeclaration
      && ts.isArrayLiteralExpression(runtimeDeclaration.initializer)
      && factoryDeclaration
      && ts.isArrowFunction(factoryDeclaration.initializer),
    'Service worker top level must contain only the approved helper, runtime array, and factory declarations.',
  );
  for (const importedName of ['CacheFirst', 'NetworkFirst', 'NetworkOnly', 'Serwist', 'StaleWhileRevalidate']) {
    assertContract(
      hasExactNamedImport(ts, source, 'serwist', importedName),
      `Service worker must import ${importedName} directly from serwist.`,
    );
  }
  assertContract(
    hasExactNamedImport(
      ts,
      source,
      '../utils/protectedMediaCache',
      'isProtectedMediaRequest',
    ),
    'Service worker must import isProtectedMediaRequest from the protected-media policy.',
  );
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
  const registerAccesses = [];
  visit(ts, source, (node) => {
    if (memberAccessName(ts, node) === 'register') registerAccesses.push(node);
  });
  assertContract(
    registerAccesses.length === 1
      && ts.isCallExpression(registerAccesses[0].parent)
      && registerAccesses[0].parent.expression === registerAccesses[0],
    'Registration source must contain exactly one direct register call and no alternate register access.',
  );
  const registrationCall = registerAccesses[0].parent;
  assertContract(
    isPropertyAccess(ts, registrationCall.expression, 'serviceWorker', 'register')
      && registrationCall.arguments.length === 2
      && identifierName(ts, registrationCall.arguments[0]) === 'SERVICE_WORKER_URL'
      && ts.isObjectLiteralExpression(registrationCall.arguments[1]),
    'Registration must pass SERVICE_WORKER_URL with literal options.',
  );
  const options = registrationCall.arguments[1];
  const scope = stringLiteral(ts, objectProperty(ts, options, 'scope', 'Service-worker registration'), 'registration scope');
  const updateViaCache = stringLiteral(
    ts,
    objectProperty(ts, options, 'updateViaCache', 'Service-worker registration'),
    'registration updateViaCache',
  );
  assertContract(
    scope === '/' && updateViaCache === 'none',
    'Registration must use scope "/" and updateViaCache "none".',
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
  const purgeFunctions = [];
  const attestationCalls = [];
  let legacyMigrationMarker = false;
  visit(ts, source, (node) => {
    if (
      ts.isFunctionDeclaration(node)
      && identifierName(ts, node.name) === 'purgeLegacyApiCache'
    ) {
      purgeFunctions.push(node);
    }
    if (
      ts.isCallExpression(node)
      && isPropertyAccess(ts, node.expression, 'registrations', 'every')
      && node.arguments.length === 1
      && identifierName(ts, node.arguments[0]) === 'isCurrentRegistration'
    ) {
      attestationCalls.push(node);
    }
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      && node.text === 'neryth:security:api-cache-migration'
    ) {
      legacyMigrationMarker = true;
    }
  });
  assertContract(
    purgeFunctions.length === 1 && purgeFunctions[0].body,
    'Cache security must define purgeLegacyApiCache exactly once with a body.',
  );
  const [purgeFunction] = purgeFunctions;
  const workerContainerParameter = purgeFunction.parameters[1];
  assertContract(
    purgeFunction.parameters.length === 2
      && identifierName(ts, workerContainerParameter?.name) === 'workerContainer'
      && Boolean(workerContainerParameter.initializer)
      && ts.isCallExpression(workerContainerParameter.initializer)
      && identifierName(ts, workerContainerParameter.initializer.expression) === 'browserWorkerContainer'
      && workerContainerParameter.initializer.arguments.length === 0,
    'purgeLegacyApiCache must receive workerContainer from the browserWorkerContainer default.',
  );
  const registrationDeclarations = [];
  const registrationSourceCalls = [];
  const registrationCollectionCalls = [];
  const registrationIdentifiers = [];
  let registrationSourceReassigned = false;
  visit(ts, purgeFunction.body, (node) => {
    if (
      ts.isVariableDeclaration(node)
      && identifierName(ts, node.name) === 'registrations'
    ) {
      registrationDeclarations.push(node);
    }
    if (ts.isIdentifier(node) && node.text === 'registrations') {
      registrationIdentifiers.push(node);
    }
    if (
      ts.isCallExpression(node)
      && isPropertyAccess(ts, node.expression, 'workerContainer', 'getRegistrations')
    ) {
      registrationSourceCalls.push(node);
    }
    if (
      ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && identifierName(ts, node.expression.expression) === 'registrations'
    ) {
      registrationCollectionCalls.push(node);
    }
    if (
      ts.isBinaryExpression(node)
      && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
      && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      && (
        identifierName(ts, node.left) === 'registrations'
        || identifierName(ts, node.left) === 'workerContainer'
        || (
          (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left))
          && ['registrations', 'workerContainer'].includes(identifierName(ts, node.left.expression))
        )
      )
    ) {
      registrationSourceReassigned = true;
    }
  });
  const registrationDeclaration = registrationDeclarations[0];
  const registrationInitializer = registrationDeclaration?.initializer;
  const registrationCall = ts.isAwaitExpression(registrationInitializer)
    ? registrationInitializer.expression
    : undefined;
  const registrationIdentifiersValid = registrationIdentifiers.every((identifier) => {
    if (identifier === registrationDeclaration?.name) return true;
    const parent = identifier.parent;
    if (
      ts.isPropertyAccessExpression(parent)
      && parent.expression === identifier
      && parent.name.text === 'every'
      && ts.isCallExpression(parent.parent)
      && parent.parent === attestationCalls[0]
    ) {
      return true;
    }
    return ts.isCallExpression(parent)
      && parent.arguments.includes(identifier)
      && identifierName(ts, parent.expression) === 'unregisterWorkers';
  });
  const registrationStatementIndex = purgeFunction.body.statements.findIndex((statement) => (
    ts.isVariableStatement(statement)
    && statement.declarationList.declarations.includes(registrationDeclaration)
  ));
  const attestationBranches = purgeFunction.body.statements.filter((statement) => {
    if (
      !ts.isIfStatement(statement)
      || statement.elseStatement
      || !attestationCalls.includes(statement.expression)
    ) {
      return false;
    }
    const branch = statement.thenStatement;
    const returned = ts.isBlock(branch)
      && branch.statements.length === 1
      && ts.isReturnStatement(branch.statements[0])
      ? branch.statements[0]
      : branch;
    return ts.isReturnStatement(returned)
      && returned.expression?.kind === ts.SyntaxKind.FalseKeyword;
  });
  const attestationStatementIndex = purgeFunction.body.statements.findIndex((statement) => {
    let containsAttestation = false;
    visit(ts, statement, (node) => {
      if (node === attestationCalls[0]) containsAttestation = true;
    });
    return containsAttestation;
  });
  assertContract(
    registrationDeclarations.length === 1
      && registrationSourceCalls.length === 1
      && !registrationSourceReassigned
      && registrationIdentifiersValid
      && registrationStatementIndex >= 0
      && registrationStatementIndex < attestationStatementIndex
      && ts.isVariableStatement(purgeFunction.body.statements[registrationStatementIndex])
      && purgeFunction.body.statements[registrationStatementIndex].declarationList.declarations.length === 1
      && Boolean(purgeFunction.body.statements[registrationStatementIndex].declarationList.flags & ts.NodeFlags.Const)
      && !registrationDeclaration.type
      && !registrationDeclaration.exclamationToken
      && registrationCall === registrationSourceCalls[0]
      && registrationCall.arguments.length === 0
      && !registrationCall.questionDotToken
      && !registrationCall.expression.questionDotToken
      && registrationCollectionCalls.length === 1
      && registrationCollectionCalls[0] === attestationCalls[0],
    'purgeLegacyApiCache must source registrations exactly once from const registrations = await workerContainer.getRegistrations() before attestation.',
  );
  assertContract(
    attestationCalls.length === 1
      && attestationBranches.length === 1
      && !legacyMigrationMarker,
    'purgeLegacyApiCache must directly return false from its sole registrations.every(isCurrentRegistration) attestation branch.',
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
