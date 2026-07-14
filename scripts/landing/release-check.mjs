import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { URL } from 'node:url';

const TEXT_EXT = /\.(?:html|css|js|mjs|json|xml|txt|webmanifest|svg)$/i;
const forbiddenText = [
  /\x54\x4f\x44\x4f/i,
  /\x46\x49\x58\x4d\x45/i,
  /placeholder|lorem ipsum|legal review|review-only|evidence request|do not publish|internal only|\b(?:legal|security|privacy|terms|cookie)\s+draft\b|\bdraft\s+(?:legal|security|privacy|terms|cookie)\b|\[draft\]|\bdraft\s*[-:]/i,
  /localhost|127\.0\.0\.1/i,
  /neryth\.app|app\.neryth\.io/i,
  /preview[-_]tweaks|__activate_edit_mode|\bpostMessage\s*\(/i,
  /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/i,
  /(?:file:\/\/|\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Z]:\\Users\\)/i,
  /(?:OPENAI_API_KEY|GITHUB_TOKEN|JWT_SECRET|DATABASE_URL|\bsk-[A-Za-z0-9_-]{16,}|(?:^|[/\\])\.env(?:[.\s/\\]|$))/i,
  /(?:offline|çevrimdışı).{0,32}(?:sync|eşitle)|(?:sync|eşitle).{0,32}(?:offline|çevrimdışı)/i,
  /never hallucinates|asla (?:uydurmaz|halüsinasyon)|automatic technician assignment|otomatik teknisyen atama/i,
  /audit[- ]ready|denetime hazır|real[- ]time|gerçek zamanlı|15[- ]minute|15 dakika/i,
  /\b(?:TLS|AES|KMS|SOC|ISO)\b|EU[- ]only|yalnızca AB|Frankfurt|24\s*\/\s*7|7\s*\/\s*24|72[- ]hour|72 saat/i,
  /Neryth\s+(?:Yazılım\s+)?(?:A\.Ş\.?|Ltd\.?|LLC|Inc\.?|GmbH)/i,
  /(?:prompt|provenance|private master|generation metadata).{0,24}(?:manifest|record|asset|image)/i,
  /googletagmanager|google-analytics|\bgtag\s*\(/i,
  /document\.cookie|\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/i,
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
const forbiddenPublicPath = /(?:^|\/)(?:private-(?:media|legal)|masters?|prompts?|provenance)(?:\/|[._-])/i;
const executableInlineScript = /<script\b(?![^>]*\bsrc\s*=)(?![^>]*\btype\s*=\s*["']application\/ld\+json["'])[^>]*>/i;
const unsafeCode = /\beval\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\(|\.innerHTML\b|insertAdjacentHTML\s*\(|createElement\s*\(\s*["']script["']\s*\)/i;
const unsafeUrl = /(?:href|src|action)\s*=\s*["']\s*(?:javascript|data):|url\(\s*["']?data:/i;
const debugCode = /\bconsole\.(?:log|debug)\s*\(|\/\/[#@]\s*sourceMappingURL=/i;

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
    const isNamespace = allowedNamespaceUrls.has(namespaceUrl);
    const isApprovedWebOrigin = parsed.protocol === 'https:'
      && parsed.port === ''
      && allowedHosts.has(parsed.hostname.toLowerCase());
    if (parsed.username || parsed.password || (!isApprovedWebOrigin && !isNamespace)) {
      throw new Error(`undeclared external origin: ${file}`);
    }
  }
}

function assertNoExternalRuntimeOrigins(body, file) {
  const runtimePatterns = [
    /\b(?:src|srcset|action)\s*=\s*["']\s*(?:https?:)?\/\//i,
    /<link\b[^>]*\brel\s*=\s*["'][^"']*\b(?:stylesheet|preload|modulepreload|icon|manifest)\b[^"']*["'][^>]*\bhref\s*=\s*["']\s*(?:https?:)?\/\//i,
    /<link\b[^>]*\bhref\s*=\s*["']\s*(?:https?:)?\/\/[^"']+["'][^>]*\brel\s*=\s*["'][^"']*\b(?:stylesheet|preload|modulepreload|icon|manifest)\b/i,
    /url\(\s*["']?(?:https?:)?\/\//i,
    /\b(?:fetch|importScripts|WebSocket|EventSource)\s*\(\s*["'](?:https?:)?\/\//i,
    /\b(?:import|Worker|SharedWorker)\s*\(\s*["'](?:https?:)?\/\//i,
  ];
  if (runtimePatterns.some((pattern) => pattern.test(body))) throw new Error(`external runtime origin: ${file}`);
}

function assertSafeTargetBlank(body, file) {
  for (const match of body.matchAll(/<a\b[^>]*\btarget\s*=\s*["']_blank["'][^>]*>/gi)) {
    const tag = match[0];
    const rel = tag.match(/\brel\s*=\s*["']([^"']*)["']/i)?.[1]?.toLowerCase().split(/\s+/) ?? [];
    if (!rel.includes('noopener') || !rel.includes('noreferrer')) throw new Error(`unsafe target blank: ${file}`);
  }
}

export function auditReleaseText(body, file = 'unknown') {
  if (forbiddenText.some((pattern) => pattern.test(body))) throw new Error(`forbidden content: ${file}`);
  if (executableInlineScript.test(body)) throw new Error(`inline executable script: ${file}`);
  if (unsafeCode.test(body)) throw new Error(`unsafe executable code: ${file}`);
  if (unsafeUrl.test(body)) throw new Error(`unsafe URL scheme: ${file}`);
  if (/<style\b|\sstyle\s*=\s*["']|<(?:form|iframe)\b/i.test(body)) throw new Error(`inline style, form, or frame: ${file}`);
  if (/\.js$/i.test(file) && debugCode.test(body)) throw new Error(`debug or source-map code: ${file}`);
  assertSafeTargetBlank(body, file);
  assertNoExternalRuntimeOrigins(body, file);
  assertAllowedOrigins(body, file);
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
    if (forbiddenPublicPath.test(file)) throw new Error(`forbidden private path: ${file}`);
    if (/\.png$/i.test(file) && !/^(?:favicon-(?:192|512)\.png)$/i.test(file)) throw new Error(`forbidden public PNG: ${file}`);
    if (!TEXT_EXT.test(file)) continue;

    const body = await readFile(path.join(rootDir, file), 'utf8');
    auditReleaseText(body, file);
  }

  for (const file of declared) {
    if (!files.includes(file)) throw new Error(`missing declared file: ${file}`);
  }
}
