import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { URL } from 'node:url';

const TEXT_EXT = /\.(?:html|css|js|mjs|json|xml|txt|webmanifest|svg)$/i;
const forbiddenText = [
  /\x54\x4f\x44\x4f/i,
  /\x46\x49\x58\x4d\x45/i,
  /placeholder|lorem ipsum|legal review|do not publish|internal only|\b(?:legal|security|privacy|terms|cookie)\s+draft\b|\bdraft\s+(?:legal|security|privacy|terms|cookie)\b|\[draft\]|\bdraft\s*[-:]/i,
  /localhost|127\.0\.0\.1/i,
  /neryth\.app|app\.neryth\.io/i,
  /__activate_edit_mode|\bpostMessage\s*\(/i,
  /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/i,
];
const forbiddenExt = /\.(?:map|zip|bak|backup|log|pem|key|tar|tar\.gz|tgz|7z|rar|old|orig|tmp|swp|DS_Store)$/i;
const allowedHosts = new Set(['neryth.com', 'app.neryth.com', 'schema.org']);
// XML/SVG namespace identifiers are inert metadata, not browser fetch origins.
// They are allowed only as exact standards namespaces used by generated assets.
const allowedNamespaceUrls = new Set([
  'https://www.w3.org/2000/svg',
  'http://www.w3.org/2000/svg',
  'http://www.sitemaps.org/schemas/sitemap/0.9',
]);
const absoluteOrigin = /\bhttps?:\/\/[^\s"'<>`]+/gi;
const protocolRelativeOrigin = /(?<!:)\/\/[^\s"'<>`]+/gi;

function normalizeRelative(file) {
  const normalized = file.replaceAll('\\', '/');
  if (!normalized || normalized.startsWith('/') || normalized.split('/').includes('..')) {
    throw new Error(`invalid manifest path: ${file}`);
  }
  return normalized;
}

async function walk(dir, prefix = '') {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const relative = path.posix.join(prefix, entry.name);
    const absolute = path.join(dir, entry.name);
    const metadata = await lstat(absolute);
    if (metadata.isSymbolicLink()) throw new Error(`forbidden symlink: ${relative}`);
    if (entry.isDirectory()) files.push(...await walk(absolute, relative));
    else if (entry.isFile()) files.push(relative);
    else throw new Error(`unsupported release entry: ${relative}`);
  }
  return files;
}

function assertAllowedOrigins(body, file) {
  const origins = [];
  absoluteOrigin.lastIndex = 0;
  for (const match of body.matchAll(absoluteOrigin)) origins.push(match[0]);
  protocolRelativeOrigin.lastIndex = 0;
  for (const match of body.matchAll(protocolRelativeOrigin)) {
    const normalized = `//${match[0].slice(2).replace(/^\/+/, '')}`;
    origins.push(`https:${normalized}`);
  }

  for (const origin of origins) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error(`undeclared external origin: ${file}`);
    }
    const namespaceUrl = `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/$/, '')}`;
    if (parsed.username || parsed.password || (!allowedHosts.has(parsed.hostname.toLowerCase()) && !allowedNamespaceUrls.has(namespaceUrl))) {
      throw new Error(`undeclared external origin: ${file}`);
    }
  }
}

export async function checkRelease(rootDir, manifest) {
  if (!Array.isArray(manifest)) throw new TypeError('release manifest must be an array');
  const files = await walk(rootDir);
  const declared = new Set();
  for (const entry of manifest) {
    if (typeof entry !== 'string') throw new TypeError('release manifest entries must be strings');
    const normalized = normalizeRelative(entry);
    if (declared.has(normalized)) throw new Error(`duplicate manifest file: ${normalized}`);
    declared.add(normalized);
  }

  for (const file of files) {
    if (!declared.has(file)) throw new Error(`undeclared file: ${file}`);
    if (forbiddenExt.test(file)) throw new Error(`forbidden extension: ${file}`);
    if (!TEXT_EXT.test(file)) continue;

    const body = await readFile(path.join(rootDir, file), 'utf8');
    if (forbiddenText.some((pattern) => pattern.test(body))) throw new Error(`forbidden content: ${file}`);
    assertAllowedOrigins(body, file);
  }

  for (const file of declared) {
    if (!files.includes(file)) throw new Error(`missing declared file: ${file}`);
  }
}
