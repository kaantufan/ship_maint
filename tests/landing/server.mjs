import { createServer } from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const HOST = '127.0.0.1';
const configuredPort = Number.parseInt(process.env.LANDING_PORT ?? '4176', 10);
if (!Number.isSafeInteger(configuredPort) || configuredPort < 1 || configuredPort > 65_535) {
  throw new Error('LANDING_PORT must be an integer between 1 and 65535');
}
export const PORT = configuredPort;
export const LANDING_ROOT = path.resolve(fileURLToPath(new URL('../../landing_page/', import.meta.url)));

export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; frame-src 'self'; form-action 'none'; manifest-src 'self'";
export const PERMISSIONS_POLICY = 'accelerometer=(), autoplay=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()';

const CONTENT_TYPES = Object.freeze({
  '.avif': 'image/avif',
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
});

function send(response, status, body, contentType = 'text/plain; charset=utf-8', method = 'GET', cacheControl = 'no-store') {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  response.writeHead(status, {
    'Cache-Control': cacheControl,
    'Content-Length': payload.byteLength,
    'Content-Security-Policy': CSP,
    'Content-Type': contentType,
    'Permissions-Policy': PERMISSIONS_POLICY,
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
  });
  if (method !== 'HEAD') response.end(payload);
  else response.end();
}

function rejectDecodedPath(decodedPath) {
  return decodedPath.includes('\0')
    || decodedPath.includes('\\')
    || decodedPath.split('/').some((segment) => segment === '..');
}

function resolveRequestPath(pathname) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return { error: 400 };
  }

  if (!decodedPath.startsWith('/') || rejectDecodedPath(decodedPath)) return { error: 403 };

  let relativePath = decodedPath.replace(/^\/+/, '');
  if (!relativePath) relativePath = 'landing.html';
  else if (relativePath.endsWith('/')) relativePath += 'index.html';

  const candidate = path.resolve(LANDING_ROOT, relativePath);
  const relativeToRoot = path.relative(LANDING_ROOT, candidate);
  if (relativeToRoot.startsWith(`..${path.sep}`) || relativeToRoot === '..' || path.isAbsolute(relativeToRoot)) {
    return { error: 403 };
  }
  return { candidate };
}

async function readLandingFile(candidate) {
  let realCandidate;
  try {
    realCandidate = await fs.realpath(candidate);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return { error: 404 };
    return { error: 500 };
  }

  const relativeToRoot = path.relative(LANDING_ROOT, realCandidate);
  if (relativeToRoot.startsWith(`..${path.sep}`) || relativeToRoot === '..' || path.isAbsolute(relativeToRoot)) {
    return { error: 403 };
  }

  let stats;
  try {
    stats = await fs.stat(realCandidate);
  } catch {
    return { error: 404 };
  }
  if (!stats.isFile()) return { error: 404 };

  try {
    return { body: await fs.readFile(realCandidate), realCandidate };
  } catch {
    return { error: 500 };
  }
}

export function createLandingServer({ root = LANDING_ROOT } = {}) {
  if (path.resolve(root) !== LANDING_ROOT) {
    throw new Error('Landing server root must be the generated landing_page directory');
  }

  return createServer(async (request, response) => {
    const method = request.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD');
      send(response, 405, 'Method not allowed', undefined, method);
      return;
    }

    let url;
    try {
      url = new URL(request.url ?? '/', `http://${HOST}:${PORT}`);
    } catch {
      send(response, 400, 'Bad request', undefined, method);
      return;
    }

    const resolved = resolveRequestPath(url.pathname);
    if (resolved.error) {
      send(response, resolved.error, resolved.error === 403 ? 'Forbidden' : 'Bad request', undefined, method);
      return;
    }

    const file = await readLandingFile(resolved.candidate);
    if (file.error) {
      send(response, file.error, file.error === 403 ? 'Forbidden' : file.error === 404 ? 'Not found' : 'Internal server error', undefined, method);
      return;
    }

    const extension = path.extname(file.realCandidate).toLowerCase();
    const publicPath = path.relative(LANDING_ROOT, file.realCandidate).replaceAll(path.sep, '/');
    const cacheControl = /^assets\/.+(?:\.[a-f0-9]{10}|-[\w-]{8})\.[a-z0-9]+$/i.test(publicPath)   // both hash forms, as the production rule serves every existing /assets/ file
      ? 'public, max-age=31536000, immutable'
      : 'no-store';
    send(response, 200, file.body, CONTENT_TYPES[extension] ?? 'application/octet-stream', method, cacheControl);
  });
}

export function startLandingServer() {
  const server = createLandingServer();
  server.listen(PORT, HOST, () => {
    process.stdout.write(`Neryth landing server listening on http://${HOST}:${PORT}\n`);
  });
  let shuttingDown = false;
  const close = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.closeAllConnections?.();
    server.closeIdleConnections?.();
    server.close(() => process.exit(0));
    const fallback = setTimeout(() => process.exit(0), 1_000);
    fallback.unref?.();
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  return server;
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (invokedPath === import.meta.url) startLandingServer();
