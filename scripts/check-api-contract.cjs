#!/usr/bin/env node

/**
 * Static frontend/backend API contract gate.
 *
 * It verifies literal/template axios calls made through the shared tenant and
 * platform-admin API clients against the Express routes mounted in
 * backend/src/routes/index.ts. A literal client segment never matches a backend
 * `:param` segment; this is intentional and catches mistakes such as
 * `/purchase-orders/stats` falling through to `/:id` when the real static
 * endpoint is missing.
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const routesDir = path.join(root, 'backend/src/routes');
const frontendRoots = [
  path.join(root, 'frontend/src/services'),
  path.join(root, 'frontend/src/pages'),
  path.join(root, 'frontend/src/hooks'),
  path.join(root, 'frontend/src/components'),
];

const read = (file) => fs.readFileSync(file, 'utf8');
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  return entry.isDirectory() ? walk(full) : [full];
});
const normalize = (value) => {
  const withoutQuery = value
    .split('?')[0]
    .replace(/\$\{[^}]+\}/g, ':param')
    .replace(/:param$/, (suffix, offset, whole) => whole[offset - 1] === '/' ? suffix : '');
  const clean = `/${withoutQuery}`.replace(/\/+/g, '/').replace(/\/$/, '');
  return clean || '/';
};

const indexFile = path.join(routesDir, 'index.ts');
const indexSource = read(indexFile);
const importFiles = new Map();
for (const match of indexSource.matchAll(/import\s+(\w+)(?:\s*,[^;]+)?\s+from\s+['"]\.\/([^'"]+)['"]/g)) {
  importFiles.set(match[1], `${match[2]}.ts`);
}

const findClosingParenthesis = (source, openingIndex) => {
  let depth = 0;
  let quote = null;
  let inLineComment = false;
  let inBlockComment = false;
  for (let index = openingIndex; index < source.length; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    if (inLineComment) {
      if (character === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (character === '*' && next === '/') {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (character === '\\') {
        index += 1;
      } else if (character === quote) {
        quote = null;
      }
      continue;
    }
    if (character === '/' && next === '/') {
      inLineComment = true;
      index += 1;
    } else if (character === '/' && next === '*') {
      inBlockComment = true;
      index += 1;
    } else if (character === "'" || character === '"' || character === '`') {
      quote = character;
    } else if (character === '(') {
      depth += 1;
    } else if (character === ')' && --depth === 0) {
      return index;
    }
  }
  return -1;
};

const splitTopLevelArguments = (source) => {
  const argumentsList = [];
  const delimiters = [];
  let start = 0;
  let quote = null;
  let inLineComment = false;
  let inBlockComment = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    if (inLineComment) {
      if (character === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (character === '*' && next === '/') {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (character === '\\') {
        index += 1;
      } else if (character === quote) {
        quote = null;
      }
      continue;
    }
    if (character === '/' && next === '/') {
      inLineComment = true;
      index += 1;
    } else if (character === '/' && next === '*') {
      inBlockComment = true;
      index += 1;
    } else if (character === "'" || character === '"' || character === '`') {
      quote = character;
    } else if (character === '(' || character === '[' || character === '{') {
      delimiters.push(character);
    } else if (character === ')' || character === ']' || character === '}') {
      delimiters.pop();
    } else if (character === ',' && delimiters.length === 0) {
      argumentsList.push(source.slice(start, index));
      start = index + 1;
    }
  }
  argumentsList.push(source.slice(start));
  return argumentsList;
};

const collectMounts = (receiver) => {
  const receiverPattern = new RegExp(`\\b${receiver}\\.use\\s*\\(`, 'g');
  for (let match = receiverPattern.exec(indexSource); match; match = receiverPattern.exec(indexSource)) {
    const openingIndex = match.index + match[0].lastIndexOf('(');
    const closingIndex = findClosingParenthesis(indexSource, openingIndex);
    if (closingIndex === -1) continue;
    receiverPattern.lastIndex = closingIndex + 1;
    const args = splitTopLevelArguments(indexSource.slice(openingIndex + 1, closingIndex));
    const pathMatch = args[0]?.trim().match(/^(['"])([^'"]+)\1$/);
    if (!pathMatch) continue;
    for (const argument of args.slice(1)) {
      const identifier = argument
        .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*(?:\n|$)/g, '')
        .trim()
        .match(/^(\w+Routes)$/)?.[1];
      const file = identifier && importFiles.get(identifier);
      if (file) mounts.push({ prefix: normalize(pathMatch[2]), file: path.join(routesDir, file) });
    }
  }
};

const mounts = [];
collectMounts('v1');
collectMounts('router');

const backendRoutes = [];
const collectRoutes = (source, prefix, file) => {
  const routeRegex = /router\.(get|post|put|patch|delete)\s*\(\s*(['"`])([^'"`]+)\2/g;
  let order = 0;
  for (const match of source.matchAll(routeRegex)) {
    backendRoutes.push({
      method: match[1].toUpperCase(),
      path: normalize(`${prefix}/${match[3]}`),
      file,
      order: order++,
    });
  }
};

for (const mount of mounts) collectRoutes(read(mount.file), mount.prefix, mount.file);
collectRoutes(indexSource, '', indexFile);

const frontendCalls = [];
const callRegex = /\b(?:api|adminApi)\.(get|post|put|patch|delete)\s*(?:<[^>]+>)?\s*\(\s*(['"`])([^'"`]+)\2/g;
const fetchRegex = /\bfetch\s*\(\s*(['"`])([^'"`]+)\1/g;
for (const base of frontendRoots) {
  for (const file of walk(base).filter((name) => /\.(ts|tsx)$/.test(name))) {
    const source = read(file);
    for (const match of source.matchAll(callRegex)) {
      // Concatenated URLs such as '/surveys' + query are checked at their base path.
      frontendCalls.push({
        method: match[1].toUpperCase(),
        path: normalize(match[3]),
        file,
      });
    }
    for (const match of source.matchAll(fetchRegex)) {
      const requestBlock = source.slice(match.index, match.index + 500);
      const method = requestBlock.match(/\bmethod\s*:\s*['"](GET|POST|PUT|PATCH|DELETE)['"]/i)?.[1]
        ?.toUpperCase() ?? 'GET';
      const requestPath = match[2]
        .replace(/^\$\{API_BASE_URL\}/, '')
        .replace(/^\/api(?:\/v1)?(?=\/|$)/, '');
      frontendCalls.push({ method, path: normalize(requestPath), file });
    }
  }
}

const routeMatches = (clientPath, serverPath) => {
  const client = clientPath.split('/').filter(Boolean);
  const server = serverPath.split('/').filter(Boolean);
  if (client.length !== server.length) return false;
  return client.every((segment, index) => {
    const target = server[index];
    if (segment.startsWith(':')) return target.startsWith(':');
    if (target.startsWith(':')) {
      return index === client.length - 1
        && client.slice(0, index).some((candidate) => candidate.startsWith(':'));
    }
    return segment === target;
  });
};

// Express evaluates routes in registration order. This deliberately looser
// matcher models whether an earlier parameterized route can consume a request
// that has a later, exact contract match. Client-side dynamic segments do not
// match server literals here because their runtime value is unknowable.
const expressRouteMatches = (clientPath, serverPath) => {
  const client = clientPath.split('/').filter(Boolean);
  const server = serverPath.split('/').filter(Boolean);
  if (client.length !== server.length) return false;
  return client.every((segment, index) => {
    const target = server[index];
    if (target.startsWith(':')) return true;
    return !segment.startsWith(':') && segment === target;
  });
};

const missing = frontendCalls.filter((call) => !backendRoutes.some((route) =>
  route.method === call.method && routeMatches(call.path, route.path)
));

const shadowed = frontendCalls.flatMap((call) => {
  const exactRoutes = backendRoutes.filter((route) =>
    route.method === call.method && routeMatches(call.path, route.path)
  );
  return exactRoutes.flatMap((exact) => backendRoutes
    .filter((candidate) =>
      candidate.file === exact.file
      && candidate.method === exact.method
      && candidate.order < exact.order
      && expressRouteMatches(call.path, candidate.path)
    )
    .map((candidate) => ({ call, exact, candidate }))
  );
});

if (missing.length) {
  console.error('Frontend API calls without an exact backend route contract:');
  for (const item of missing) {
    console.error(`- ${item.method} ${item.path} (${path.relative(root, item.file)})`);
  }
  process.exit(1);
}

if (shadowed.length) {
  console.error('Frontend API calls shadowed by an earlier Express route:');
  for (const item of shadowed) {
    console.error(
      `- ${item.call.method} ${item.call.path} (${path.relative(root, item.call.file)})`
      + ` is consumed by ${item.candidate.path} before ${item.exact.path}`
    );
  }
  process.exit(1);
}

const viteConfig = read(path.join(root, 'frontend/vite.config.ts'));
const serviceWorker = read(path.join(root, 'frontend/src/pwa/serviceWorker.ts'));
const apiNetworkOnlyRule = /matcher:\s*\/\\\/api\\\/\.\*\/i[\s\S]{0,300}?handler:\s*new NetworkOnly\(\)/;
if (!apiNetworkOnlyRule.test(serviceWorker) || /cacheName:\s*['"]api-cache['"]/.test(serviceWorker)) {
  console.error('Authenticated /api GET responses must use NetworkOnly and must not use a shared api-cache.');
  process.exit(1);
}
const navigationNetworkFirstRule = /request\.mode\s*===\s*['"]navigate['"][\s\S]{0,500}?handler:\s*new NetworkFirst\(/;
const htmlExcludedFromPrecache = /globPatterns:\s*\[[^\]]+\]/.test(viteConfig)
  && !/globPatterns:\s*\[[^\]]*html/.test(viteConfig);
if (!navigationNetworkFirstRule.test(serviceWorker) || !htmlExcludedFromPrecache) {
  console.error('HTML navigation must prefer the network and must not use the precached SPA shell.');
  process.exit(1);
}

const currentServiceWorker = 'sw-network-only-v4.js';
const cacheSecurity = read(path.join(root, 'frontend/src/utils/cacheSecurity.ts'));
const versionedWorkerConfigured = new RegExp(
  `swDest:\\s*['"]${currentServiceWorker.replace('.', '\\.')}['"]`
).test(viteConfig);
const versionedWorkerAttested = cacheSecurity.includes(`CURRENT_SW_PATH = '/${currentServiceWorker}'`)
  && cacheSecurity.includes('registrations.every(isCurrentRegistration)')
  && !cacheSecurity.includes('neryth:security:api-cache-migration');
if (!versionedWorkerConfigured || !versionedWorkerAttested) {
  console.error('The PWA must positively attest the versioned NetworkOnly worker across rollback/redeploy cycles.');
  process.exit(1);
}

console.log(`API contract check passed: ${frontendCalls.length} client calls matched ${backendRoutes.length} backend routes.`);
