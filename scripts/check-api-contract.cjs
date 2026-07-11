#!/usr/bin/env node

/**
 * Static frontend/backend API contract gate.
 *
 * It verifies literal/template axios calls made through the shared `api` client
 * against the Express routes mounted in backend/src/routes/index.ts. A literal
 * client segment never matches a backend `:param` segment; this is intentional
 * and catches mistakes such as `/purchase-orders/stats` falling through to
 * `/:id` when the real static endpoint is missing.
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

const mounts = [];
for (const match of indexSource.matchAll(/v1\.use\(\s*['"]([^'"]+)['"]\s*,[\s\S]*?\b(\w+Routes)\s*\)/g)) {
  const file = importFiles.get(match[2]);
  if (file) mounts.push({ prefix: normalize(match[1]), file: path.join(routesDir, file) });
}
for (const match of indexSource.matchAll(/router\.use\(\s*['"]([^'"]+)['"]\s*,\s*(\w+Routes)\s*\)/g)) {
  const file = importFiles.get(match[2]);
  if (file) mounts.push({ prefix: normalize(match[1]), file: path.join(routesDir, file) });
}

const backendRoutes = [];
const collectRoutes = (source, prefix, file) => {
  const routeRegex = /router\.(get|post|put|patch|delete)\s*\(\s*(['"`])([^'"`]+)\2/g;
  for (const match of source.matchAll(routeRegex)) {
    backendRoutes.push({
      method: match[1].toUpperCase(),
      path: normalize(`${prefix}/${match[3]}`),
      file,
    });
  }
};

for (const mount of mounts) collectRoutes(read(mount.file), mount.prefix, mount.file);
collectRoutes(indexSource, '', indexFile);

const frontendCalls = [];
const callRegex = /\bapi\.(get|post|put|patch|delete)\s*(?:<[^>]+>)?\s*\(\s*(['"`])([^'"`]+)\2/g;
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

const missing = frontendCalls.filter((call) => !backendRoutes.some((route) =>
  route.method === call.method && routeMatches(call.path, route.path)
));

if (missing.length) {
  console.error('Frontend API calls without an exact backend route contract:');
  for (const item of missing) {
    console.error(`- ${item.method} ${item.path} (${path.relative(root, item.file)})`);
  }
  process.exit(1);
}

console.log(`API contract check passed: ${frontendCalls.length} client calls matched ${backendRoutes.length} backend routes.`);
