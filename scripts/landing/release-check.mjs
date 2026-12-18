import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { URL } from 'node:url';
import { assertPublicArtifactPath, isApprovedPublicDotDirectory, isPublicTextArtifact } from './artifact-policy.mjs';
import { APPROVED_V61_IMAGES } from './config.mjs';
import { hasForbiddenMetadata, readImageDimensions } from './media-check.mjs';

const namedEntities = Object.freeze({
  af: '\u2061', amp: '&', applyfunction: '\u2061', apos: "'", bsol: '\\', colon: ':', comma: ',', equals: '=', gt: '>',
  emsp: '\u2003', emsp13: '\u2004', emsp14: '\u2005', ensp: '\u2002', hairsp: '\u200a',
  ic: '\u2063', idot: '\u0130', invisibletimes: '\u2062', invisiblecomma: '\u2063', it: '\u2062', lpar: '(', lrm: '\u200e', lt: '<',
  mediumspace: '\u205f', nbsp: ' ', negativeverythinspace: '\u200b', negativethinspace: '\u200b',
  negativemediumspace: '\u200b', negativethickspace: '\u200b', newline: '\n', nobreak: '\u2060', num: '#',
  numsp: '\u2007', period: '.', puncsp: '\u2008', quot: '"', rlm: '\u200f', rpar: ')', semi: ';', shy: '\u00ad',
  sol: '/', tab: '\t', thickspace: '\u205f\u200a', thinspace: '\u2009', thinsp: '\u2009', verythinspace: '\u200a',
  zerowidthspace: '\u200b', zwj: '\u200d', zwnj: '\u200c',
});

const storageTechnologyDisclosure = /document\s*\.\s*cookie|\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/i;
const shortLatencyClaim = /15\s*[- ]\s*minute|15 dakika/i;
const forbiddenText = [
  /\x54\x4f\x44\x4f/i,
  /\x46\x49\x58\x4d\x45/i,
  /placeholder|lorem ipsum|legal review|review-only|evidence request|do not publish|internal only|\b(?:legal|security|privacy|terms|cookie)\s+draft\b|\bdraft\s+(?:legal|security|privacy|terms|cookie)\b|\[draft\]|\bdraft\s*[-:]/i,
  /localhost|127\.0\.0\.1/i,
  /neryth\.app|app\.neryth\.io/i,
  /preview[-_]tweaks|__activate_edit_mode|\bpostMessage\s*\(/i,
  /BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY/i,
  /(?:file:\/\/|\/(?:Users|home|tmp|private\/var|var\/folders|Volumes)\/[^\s"'`<>]+|[A-Z]:\\Users\\|\\\\[^\s\\]+\\[^\s\\]+)/i,
  /(?:OPENAI_API_KEY|GITHUB_TOKEN|JWT_SECRET|DATABASE_URL|\b(?:sk|gh[pousr]|glpat|xox[baprs]|AKIA)-?[A-Za-z0-9_-]{12,}|(?:^|[/\\])\.env(?:[.\s/\\]|$))/im,
  /(?:^|[\s"'`{,;])(?:TOKEN|SECRET|PASSWORD|CREDENTIALS?|API[_-]?KEY|[A-Z][A-Z0-9_]*(?:_TOKEN|_SECRET|_PASSWORD|_CREDENTIALS?|_API_KEY))\s*(?:=|:)\s*["']?[A-Za-z0-9_./+=$-]{4,}/m,
  /(?:offline|çevrim[\s-]*dışı).{0,40}(?:sync|synchronization|senkronizasyon|eşitle)|(?:sync|synchronization|senkronizasyon|eşitle).{0,40}(?:offline|çevrim[\s-]*dışı)/i,
  /never hallucinates|asla (?:uydurmaz|halüsinasyon)|automatic technician assignment|otomatik teknisyen atama/i,
  /audit\s*[- ]\s*ready|denetime hazır|real\s*[- ]\s*time|gerçek zamanlı/i,
  shortLatencyClaim,
  /\b(?:TLS|AES|KMS|SOC|ISO)\b|EU\s*[- ]\s*only|yalnızca AB|Frankfurt|24\s*\/\s*7|7\s*\/\s*24|72\s*[- ]\s*hour|72 saat/i,
  /Neryth\s+(?:Yazılım\s+)?(?:A\.\s*Ş\.?|Ltd\.?|LLC|Inc\.?|GmbH)/i,
  /(?:prompt|provenance|private master|generation metadata).{0,24}(?:manifest|record|asset|image)/i,
  /googletagmanager|google-analytics|\bgtag\s*\(/i,
  storageTechnologyDisclosure,
  /free[\s-]*forever|\blifetime\s+(?:offer|plan|access)|\bunlimited\b|\bsınırsız\b|süresiz\s+ücretsiz/i,
  /(?:checkout|buy)\.paddle\.com|cdn\.paddle\.com\/paddle/i,
];
const forbiddenPublicIdentifiers = [
  /(?:^|[^\p{L}\p{N}])(?:demo|synthetic|sentetik)(?=$|[^\p{L}\p{N}])/iu,
  /(?:^|[^\p{L}\p{N}])(?!(?:DEMO|SYNTHETIC|SENTETIK)\p{Lu})(?:[dD][eE][mM][oO]|[sS][yY][nN][tT][hH][eE][tT][iI][cC]|[sS][eE][nN][tT][eE][tT][iI][kK])(?=\p{Lu}|\p{N})/u,
  /(?<=\p{Ll})(?!(?:DEMO|SYNTHETIC|SENTETIK)\p{Lu})(?:[dD][eE][mM][oO]|[sS][yY][nN][tT][hH][eE][tT][iI][cC]|[sS][eE][nN][tT][eE][tT][iI][kK])(?=$|[^\p{L}\p{N}]|\p{Lu}|\p{N})/u,
  /(?:^|[^\p{L}\p{N}])(?:DEMO|SYNTHETIC|SENTETIK)(?:URL|ID|API)(?=$|[^\p{L}\p{N}])/u,
  /(?<=\p{Ll})(?:DEMO|SYNTHETIC|SENTETIK)(?:URL|ID|API)(?=$|[^\p{L}\p{N}])/u,
  /(?:^|[^\p{L}\p{N}])(?:DEMO|SYNTHETIC|SENTETIK)(?=\p{Lu}\p{Ll})/u,
  /(?<=\p{Ll})(?:DEMO|SYNTHETIC|SENTETIK)(?=\p{Lu}\p{Ll})/u,
];
const apiDisclosure = /(?:^|[^\p{L}\p{N}])(?:API)(?=$|[^\p{L}\p{N}])/iu;
const subprocessorDisclosure = /(?:^|[^\p{L}\p{N}])(?:subprocessors?)(?=$|[^\p{L}\p{N}])/iu;
const turkishSubprocessorDisclosure = /(?:^|[^\p{L}\p{N}])alt\s+işleyen(?:ler|leri)?(?=$|[^\p{L}\p{N}])/iu;
const tenantArchitectureDisclosure = /(?:^|[^\p{L}\p{N}])(?:multi[\s-]+tenant|tenant\s+isolation)(?=$|[^\p{L}\p{N}])/iu;
const forbiddenHtmlDisclosure = [
  /(?:^|[^\p{L}\p{N}])(?:temsili(?:dir)?|illustrative)(?=$|[^\p{L}\p{N}])/iu,
  /(?:^|[^\p{L}\p{N}])(?:RBAC|Open(?:AI|\s+AI|[.\-/·]AI)|GPT|LLM|R(?:\s+|[.\-/·]?)A(?:\s+|[.\-/·]?)G|pgvector|Prisma|Redis|BullMQ|JWT)(?=$|[^\p{L}\p{N}])/iu,
  /(?:^|[^\p{L}\p{N}])(?:webhooks?)(?=$|[^\p{L}\p{N}])/iu,
  apiDisclosure,
  subprocessorDisclosure,
  turkishSubprocessorDisclosure,
  tenantArchitectureDisclosure,
  /(?:^|[^\p{L}\p{N}])(?:(?:11|eleven)(?:\s+(?:supported|operational|configurable)){0,2}(?:\s*-\s*|\s*)sectors?|(?:11|on\s*bir)(?:\s+(?:farklı|desteklenen|operasyonel|yapılandırılabilir)){0,2}(?:\s*-\s*|\s*)sektör(?:ler)?|(?:6|six)(?:\s+(?:supported|operational|configurable)){0,2}(?:\s*-\s*|\s*)roles?|(?:6|altı)(?:\s+(?:farklı|desteklenen|operasyonel|yapılandırılabilir)){0,2}(?:\s*-\s*|\s*)rol(?:ler)?)(?=$|[^\p{L}\p{N}])/iu,
  /(?:^|[^\p{L}\p{N}])(?:manual\s*excerpts?|kılavuz\s*parçalar(?:ı|i))(?=$|[^\p{L}\p{N}])/iu,
  /(?:^|[^\p{L}\p{N}])(?:sample[\s-]+(?:data|records?)|(?:data|records?)[\s-]+sample)(?=$|[^\p{L}\p{N}])/iu,
  /(?:^|[^\p{L}\p{N}])(?:örnek[\s-]+(?:veri(?:ler|leri)?|kayıt(?:lar|ları)?)|(?:veri|kayıt)[\s-]+örne(?:k|ği))(?=$|[^\p{L}\p{N}])/iu,
];
const forbiddenHtmlProsePunctuation = [
  /\p{L}\s*[–—]\s*\p{L}/u,
  /\p{L}\s+-\s+\p{L}/u,
];
const allowedMarketingStemFamilies = [
  /^demonstr(?:able|ably|at(?:e|es|ed|ing|ion|ions|ive|ives|ively))$/u,
  /^demograph(?:ic|ics|ical|ically|y|ies)$/u,
  /^democra(?:cy|cies|t|ts|tic|tically|tize|tizes|tized|tizing|tization|tizations)$/u,
  /^demoli(?:sh|shes|shed|shing|tion|tions|tionist|tionists)$/u,
  /^demot(?:e|es|ed|ing|ion|ions)$/u,
  /^sentetikasyon\p{L}*$/u,
];

function hasForbiddenMarketingStem(value) {
  for (const match of value.matchAll(/(?:^|[^\p{L}\p{N}])((?:demo|synthetic|sentetik)[\p{L}\p{N}]*)/giu)) {
    const token = match[1].toLowerCase();
    if (!allowedMarketingStemFamilies.some((pattern) => pattern.test(token))) return true;
  }
  return false;
}

const htmlBlockTags = 'address|article|aside|blockquote|dd|div|dl|dt|fieldset|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul';
const htmlBlockBoundary = '\u241e';
const allowedHosts = new Set(['neryth.com', 'app.neryth.com', 'schema.org']);
const navigationHosts = new Set(['neryth.com', 'app.neryth.com']);
const allowedNamespaceUrls = new Set([
  'https://www.w3.org/2000/svg',
  'http://www.w3.org/2000/svg',
  'http://www.sitemaps.org/schemas/sitemap/0.9',
  'http://www.w3.org/1999/xhtml',
]);
const absoluteOrigin = /\bhttps?:\/\/[^\s"'<>`]+/gi;
const protocolRelativeOrigin = /(?<!:)\/\/[^\s"'<>`]+/gi;
const forbiddenPublicPath = /(?:^|\/)(?:private[._-]?(?:media|legal)|masters?|prompts?|provenance)(?:\/|[._-]|$)/i;
const urlAttributes = new Set(['action', 'data', 'formaction', 'href', 'poster', 'src', 'xlink:href']);
const subresourceAttributes = new Set([
  'audio:src', 'embed:src', 'form:action', 'iframe:src', 'img:src', 'input:src',
  'object:data', 'script:src', 'source:src', 'video:poster', 'video:src',
]);
const forbiddenBinaryText = [
  /BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY/i,
  /(?:OPENAI_API_KEY|GITHUB_TOKEN|JWT_SECRET|DATABASE_URL|TOKEN|SECRET|PASSWORD|API[_-]?KEY)\s*(?:=|:)/i,
  /(?:file:\/\/|\/(?:Users|home|tmp|private\/var|var\/folders|Volumes)\/)/i,
  /(?:prompt|provenance|generation metadata).{0,24}(?:manifest|record|asset|image)/i,
];
const approvedV61ImageDigests = new Set(Object.values(APPROVED_V61_IMAGES));

export function decodeSecurityEntities(value) {
  let decoded = String(value ?? '');
  for (let pass = 0; pass < 4; pass += 1) {
    const next = decoded
      .replace(/&#x([0-9a-f]+);?/gi, (match, valueHex) => {
        const codePoint = Number.parseInt(valueHex, 16);
        return Number.isSafeInteger(codePoint) && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match;
      })
      .replace(/&#([0-9]+);?/g, (match, valueDecimal) => {
        const codePoint = Number.parseInt(valueDecimal, 10);
        return Number.isSafeInteger(codePoint) && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match;
      })
      .replace(/&([a-z][a-z0-9]*);/gi, (match, name) => namedEntities[name.toLowerCase()] ?? match);
    if (next === decoded) break;
    decoded = next;
  }
  return decoded;
}

function normalizeSecurityText(value) {
  const normalized = decodeSecurityEntities(value)
    .normalize('NFKC')
    .replace(/\u0130/g, 'I')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '');
  return [...normalized].filter((character) => {
    const codePoint = character.codePointAt(0);
    return !(
      codePoint <= 8
      || codePoint === 11
      || codePoint === 12
      || (codePoint >= 14 && codePoint <= 31)
      || codePoint === 127
      || (codePoint >= 0x200b && codePoint <= 0x200f)
      || (codePoint >= 0x202a && codePoint <= 0x202e)
      || codePoint === 0x2060
      || codePoint === 0xfeff
    );
  }).join('').replace(/\s+/g, ' ');
}

function canonicalVisibleSecurityText(value, blockBoundary) {
  return normalizeSecurityText(value)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(new RegExp(`<\\/?(?:${htmlBlockTags})\\b[^>]*>`, 'gi'), blockBoundary)
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\s+/g, ' ');
}

function visibleSecurityText(value) {
  return canonicalVisibleSecurityText(value, htmlBlockBoundary);
}

function joinedVisibleSecurityText(value) {
  return canonicalVisibleSecurityText(value, '');
}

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
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') && !isApprovedPublicDotDirectory(relative)) {
        throw new Error(`Forbidden landing dotfile directory: ${relative}`);
      }
      files.push(...await walk(absolute, relative));
    }
    else if (entry.isFile()) files.push(relative);
    else throw new Error(`unsupported release entry: ${relative}`);
  }
  return files;
}

function decodeCssEscapes(value) {
  return value
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (match, hex) => {
      const codePoint = Number.parseInt(hex, 16);
      return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match;
    })
    .replace(/\\([^\n\r])/g, '$1');
}

function normalizeUrlValue(value) {
  const normalized = decodeSecurityEntities(value)
    .normalize('NFKC')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .replace(/\\/g, '/');
  return [...normalized].filter((character) => {
    const codePoint = character.codePointAt(0);
    return !(
      codePoint <= 32
      || (codePoint >= 127 && codePoint <= 160)
      || (codePoint >= 0x200b && codePoint <= 0x200f)
      || codePoint === 0x2028
      || codePoint === 0x2029
      || codePoint === 0x2060
      || codePoint === 0xfeff
    );
  }).join('');
}

function parseAttributes(source) {
  const attributes = [];
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of source.matchAll(pattern)) {
    const name = decodeSecurityEntities(match[1]).normalize('NFKC').toLowerCase();
    const value = decodeSecurityEntities(match[2] ?? match[3] ?? match[4] ?? '');
    attributes.push(Object.freeze({ name, value }));
  }
  return attributes;
}

function parseHtmlTags(body) {
  const tags = [];
  let cursor = 0;
  while (cursor < body.length) {
    const start = body.indexOf('<', cursor);
    if (start === -1) break;
    if (body.startsWith('<!--', start)) {
      const commentEnd = body.indexOf('-->', start + 4);
      if (commentEnd === -1) throw new Error('unterminated HTML comment');
      cursor = commentEnd + 3;
      continue;
    }

    let nameStart = start + 1;
    while (/\s/.test(body[nameStart] ?? '')) nameStart += 1;
    if (!/[a-z]/i.test(body[nameStart] ?? '')) {
      cursor = start + 1;
      continue;
    }
    let nameEnd = nameStart + 1;
    while (/[\w:-]/.test(body[nameEnd] ?? '')) nameEnd += 1;

    let quote = null;
    let end = -1;
    for (let index = nameEnd; index < body.length; index += 1) {
      const character = body[index];
      if (quote) {
        if (character === quote) quote = null;
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (character === '>') {
        end = index + 1;
        break;
      }
    }
    if (end === -1) throw new Error('unterminated HTML opening tag');

    const name = body.slice(nameStart, nameEnd).toLowerCase();
    tags.push(Object.freeze({
      name,
      attributes: parseAttributes(body.slice(nameEnd, end - 1)),
      raw: body.slice(start, end),
      start,
      end,
    }));

    if (name === 'script') {
      const closing = body.slice(end).match(/<\/script\s*>/i);
      cursor = closing ? end + closing.index + closing[0].length : end;
    } else {
      cursor = end;
    }
  }
  return tags;
}

function attributeMap(tag, file) {
  const attributes = new Map();
  for (const attribute of tag.attributes) {
    if (attributes.has(attribute.name)) throw new Error(`duplicate HTML attribute: ${file}`);
    attributes.set(attribute.name, attribute.value);
  }
  return attributes;
}

function parseAbsoluteUrl(value, file) {
  let parsed;
  try {
    parsed = new URL(value.startsWith('//') ? `https:${value}` : value);
  } catch {
    throw new Error(`unsafe URL value: ${file}`);
  }
  if (parsed.username || parsed.password || parsed.protocol !== 'https:' || parsed.port !== '') {
    throw new Error(`unsafe external navigation: ${file}`);
  }
  return parsed;
}

function isExternalUrl(value) {
  return /^(?:https?:)?\/\//i.test(value);
}

function assertSafeUrlValue(rawValue, { attribute, tag, attributes, file }) {
  const value = normalizeUrlValue(rawValue);
  if (/^(?:javascript|data|vbscript|file|blob):/i.test(value)) throw new Error(`unsafe URL scheme: ${file}`);
  if (attribute === 'formaction' || attribute === 'poster' || (tag === 'object' && attribute === 'data')) {
    throw new Error(`forbidden network attribute: ${file}`);
  }
  if (!isExternalUrl(value)) return;
  const parsed = parseAbsoluteUrl(value, file);
  if (tag === 'a' && attribute === 'href') {
    if (!navigationHosts.has(parsed.hostname.toLowerCase())) throw new Error(`undeclared external navigation: ${file}`);
    return;
  }
  const rel = attributes.get('rel')?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
  if ((tag === 'link' || tag === 'xhtml:link') && attribute === 'href' && rel.length === 1 && ['canonical', 'alternate'].includes(rel[0])) {
    if (parsed.hostname.toLowerCase() !== 'neryth.com') throw new Error(`undeclared metadata origin: ${file}`);
    return;
  }
  throw new Error(`external runtime origin: ${file}`);
}

function assertSafeSrcset(rawValue, file) {
  for (const candidate of rawValue.split(',')) {
    const value = candidate.trim().split(/\s+/)[0] ?? '';
    assertSafeUrlValue(value, { attribute: 'srcset', tag: 'source', attributes: new Map(), file });
  }
}

function assertInlineScripts(body, tags, file) {
  for (const tag of tags.filter(({ name }) => name === 'script')) {
    const attributes = attributeMap(tag, file);
    const closing = body.slice(tag.end).match(/<\/script\s*>/i);
    if (!closing) throw new Error(`unterminated script element: ${file}`);
    const closingStart = tag.end + closing.index;
    const content = body.slice(tag.end, closingStart).trim();
    if (attributes.has('src')) {
      if (content) throw new Error(`inline executable script body: ${file}`);
      continue;
    }
    if (attributes.size !== 1 || attributes.get('type')?.toLowerCase() !== 'application/ld+json') {
      throw new Error(`inline executable script: ${file}`);
    }
    try {
      JSON.parse(content);
    } catch {
      throw new Error(`invalid JSON-LD script: ${file}`);
    }
  }
}

// The opening experience builds its iframes with script; a static HTML file never carries one.
function assertSafeHtml(body, file) {
  const tags = parseHtmlTags(body);
  for (const tag of tags) {
    const attributes = attributeMap(tag, file);
    if (['base', 'embed', 'form', 'iframe', 'object', 'style'].includes(tag.name)) {
      throw new Error(`forbidden HTML element: ${file}`);
    }
    for (const [name, value] of attributes) {
      if (/^on[a-z]/i.test(name)) throw new Error(`inline event handler: ${file}`);
      if (name === 'style') throw new Error(`inline style attribute: ${file}`);
      if (urlAttributes.has(name)) assertSafeUrlValue(value, { attribute: name, tag: tag.name, attributes, file });
      if (name === 'srcset') assertSafeSrcset(value, file);
      if (subresourceAttributes.has(`${tag.name}:${name}`) && isExternalUrl(normalizeUrlValue(value))) {
        throw new Error(`external runtime origin: ${file}`);
      }
    }
    if (attributes.get('target')?.toLowerCase() === '_blank') {
      const rel = attributes.get('rel')?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
      if (!rel.includes('noopener') || !rel.includes('noreferrer')) throw new Error(`unsafe target blank: ${file}`);
    }
    if (tag.name === 'meta' && attributes.get('http-equiv')?.toLowerCase() === 'refresh') {
      const destination = attributes.get('content')?.match(/(?:^|;)\s*url\s*=\s*(.+)$/i)?.[1] ?? '';
      if (!destination.includes('${') && !normalizeUrlValue(destination).startsWith('/')) throw new Error(`unsafe meta refresh: ${file}`);
    }
  }
  assertInlineScripts(body, tags, file);
}

function assertSafeCss(body, file) {
  const css = decodeCssEscapes(decodeSecurityEntities(body));
  if (/@\s*import\b/i.test(css)) throw new Error(`CSS import is forbidden: ${file}`);
  if (/(?:https?:|data:|javascript:|vbscript:|file:|blob:|(?<!:)\/\/)/i.test(css)) {
    throw new Error(`external or unsafe CSS URL token: ${file}`);
  }
  for (const match of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]+))\s*\)/gi)) {
    const value = normalizeUrlValue(match[1] ?? match[2] ?? match[3] ?? '');
    if (/^(?:javascript|data|vbscript|file|blob):/i.test(value)) throw new Error(`unsafe CSS URL: ${file}`);
    if (isExternalUrl(value)) throw new Error(`external runtime origin: ${file}`);
  }
}

function decodeJavaScriptEscapes(value) {
  return value
    .replace(/\\u\{([0-9a-f]{1,6})\}/gi, (match, hex) => {
      const codePoint = Number.parseInt(hex, 16);
      return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match;
    })
    .replace(/\\u([0-9a-f]{4})/gi, (match, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/\\x([0-9a-f]{2})/gi, (match, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
}

function foldStaticStringConcats(value) {
  let folded = value;
  const pattern = /(["'])([a-z0-9_$:/.+-]*)\1\s*\+\s*(["'])([a-z0-9_$:/.+-]*)\3/gi;
  for (let pass = 0; pass < 8; pass += 1) {
    const next = folded.replace(pattern, (match, quote, left, rightQuote, right) => `${quote}${left}${right}${quote}`);
    if (next === folded) break;
    folded = next;
  }
  return folded;
}

function normalizeCodeAccess(body) {
  const decoded = foldStaticStringConcats(decodeJavaScriptEscapes(decodeSecurityEntities(body)))
    .normalize('NFKC')
    .replace(/\?\s*\./g, '.');
  const folded = decoded.replace(
    /\[\s*((?:(?:["'][a-z_$][\w$]*["'])\s*\+\s*)+(?:["'][a-z_$][\w$]*["']))\s*\]/gi,
    (match, expression) => `.${[...expression.matchAll(/["']([a-z_$][\w$]*)["']/gi)].map((part) => part[1]).join('')}`,
  );
  return folded.replace(/\[\s*(?:["']\s*)?([a-z_$][\w$]*)(?:\s*["'])?\s*\]/gi, '.$1');
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function sha256Prefix(bytes) {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 10);
}

function assertBinaryArtifact(bytes, file) {
  const printable = bytes.toString('latin1').replace(/[^\x20-\x7e]+/g, ' ');
  if (forbiddenBinaryText.some((pattern) => pattern.test(printable))) {
    throw new Error(`binary secret or path leak: ${file}`);
  }

  const extension = path.posix.extname(file).toLowerCase();
  if (['.avif', '.webp', '.jpg'].includes(extension)) {
    const fullDigest = createHash('sha256').update(bytes).digest('hex');
    const approvedOriginal = extension === '.jpg' && approvedV61ImageDigests.has(fullDigest);
    if (!readImageDimensions(bytes, extension) || (hasForbiddenMetadata(bytes, extension) && !approvedOriginal)) {
      throw new Error(`invalid or metadata-bearing image artifact: ${file}`);
    }
  } else if (extension === '.png') {
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const expectedSize = /\/favicon-192\.[a-f0-9]{10}\.png$/i.test(file)
      ? 192
      : /\/favicon-512\.[a-f0-9]{10}\.png$/i.test(file) ? 512 : null;
    const iend = bytes.subarray(-8, -4).toString('ascii');
    if (!expectedSize || bytes.length < 33 || !bytes.subarray(0, 8).equals(signature)
      || bytes.subarray(12, 16).toString('ascii') !== 'IHDR'
      || bytes.readUInt32BE(16) !== expectedSize || bytes.readUInt32BE(20) !== expectedSize
      || iend !== 'IEND') {
      throw new Error(`invalid PNG artifact: ${file}`);
    }
  } else if (extension === '.hdr') {
    if (bytes.length < 64 || !bytes.subarray(0, 10).toString('latin1').startsWith('#?RADIANCE')) throw new Error(`invalid HDR artifact: ${file}`);
  } else if (extension === '.woff2') {
    if (bytes.length < 48 || bytes.subarray(0, 4).toString('ascii') !== 'wOF2' || bytes.readUInt32BE(8) !== bytes.length) {
      throw new Error(`invalid WOFF2 artifact: ${file}`);
    }
  } else if (extension === '.ico') {
    if (bytes.length < 22 || !bytes.subarray(0, 6).equals(Buffer.from([0, 0, 1, 0, 1, 0]))) {
      throw new Error(`invalid ICO artifact: ${file}`);
    }
  }

  const hash = file.match(/^assets\/.+\.([a-f0-9]{10})\.[a-z0-9]+$/i)?.[1];
  if (hash && hash !== sha256Prefix(bytes)) throw new Error(`asset content hash mismatch: ${file}`);
}

function assertSafeExecutableText(body, file) {
  const code = normalizeCodeAccess(body);
  const unsafePatterns = [
    /\beval\b/i,
    /\bFunction\b/,
    /\bnew\s+Function\s*\(/i,
    /\bFunction\s*\(/,
    /\.innerHTML\b/i,
    /\.(?:outerHTML|srcdoc)\b/i,
    /\.constructor\s*\(/i,
    /\binsertAdjacentHTML\s*\(/i,
    /\b(?:DOMParser|createContextualFragment|setHTMLUnsafe)\b/i,
    /\bcreateElement\s*\(/i,
    /\bdocument\s*\.\s*write(?:ln)?\s*\(/i,
    /\bimport\s*\(/i,
    /\bsetAttribute\s*\(\s*["']on[a-z]+/i,
    /\b(?:fetch|importScripts|WebSocket|EventSource|Worker|SharedWorker|XMLHttpRequest)\s*\(/i,
    /\b(?:sendBeacon)\s*\(/i,
    /\bnew\s+Image\s*\(/i,
    /\.(?:src|href|action|formAction|poster)\s*=/i,
    /\bsetAttribute\s*\(\s*["'](?:src|href|xlink:href|action|formaction|poster|on[a-z]+)/i,
    /\bset(?:Timeout|Interval)\s*\(\s*["'`]/i,
    /\b(?:import|export)\s+(?:[^;"']+\s+from\s+)?["']\s*(?:https?:|\/\/|data:|javascript:|file:|blob:)/i,
    /\blocation\s*=/i,
    /\blocation\s*\.\s*assign\s*\(/i,
    /\b(?:window\s*\.\s*)?open\s*\(/i,
    /\bserviceWorker\s*\.\s*register\s*\(/i,
  ];
  if (unsafePatterns.some((pattern) => pattern.test(code))) throw new Error(`unsafe executable code: ${file}`);
  for (const match of code.matchAll(/\blocation\s*\.\s*replace\s*\(\s*([^)]*)\)/gi)) {
    const approvedGatewayCall = /(?:^|\/)gateway(?:\.[a-f0-9]{10})?\.js$/i.test(file)
      && /^(?:destinations\[locale\]|destinations\.locale)$/.test(match[1].trim());
    if (!approvedGatewayCall) throw new Error(`unsafe executable redirect: ${file}`);
  }
  if (/\bconsole\s*(?:\.|\[)/i.test(code) || /sourceMappingURL\s*=/i.test(code)) {
    throw new Error(`debug or source-map code: ${file}`);
  }
}

// Pinned bundles only (see auditPinnedBundle): the XML namespace identifiers React's DOM code names, and React's production error decoder
// base URL (a string it prints in messages, never requested).
const pinnedBundleNamespaces = new Set([
  'http://www.w3.org/1998/Math/MathML',
  'http://www.w3.org/1999/xlink',
  'http://www.w3.org/XML/1998/namespace',
]);
const pinnedBundleLiterals = Object.freeze(['https://react.dev/errors/']);
// In JavaScript, "//" also appears in regular-expression literals and divisions; a pinned bundle is checked for host-like protocol-relative URLs only.
// Host-like: any run of slashes before a dotted host (any script's letters), or a string that starts with // and a dotless host ("//evil/x").
const hostLikeProtocolRelativeOrigin = /(?<![:/\\])\/\/+(?=(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+(?:[/:?#]|["'`\s]|$))[^\s"'<>`]+|(?<=["'`])\/\/+(?=[\p{L}\p{N}-]+(?:[/:?#]|["'`\s]|$))[^\s"'<>`]+/gu;

function assertAllowedOrigins(body, file, { pinned = false } = {}) {
  const origins = [];
  const text = pinned ? pinnedBundleLiterals.reduce((rest, literal) => rest.split(literal).join(''), body) : body;
  absoluteOrigin.lastIndex = 0;
  for (const match of text.matchAll(absoluteOrigin)) origins.push(match[0]);
  const relativePattern = pinned ? hostLikeProtocolRelativeOrigin : protocolRelativeOrigin;
  relativePattern.lastIndex = 0;
  for (const match of text.matchAll(relativePattern)) {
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
    const isNamespace = allowedNamespaceUrls.has(namespaceUrl) || (pinned && pinnedBundleNamespaces.has(namespaceUrl));
    const isApprovedWebOrigin = parsed.protocol === 'https:'
      && parsed.port === ''
      && allowedHosts.has(parsed.hostname.toLowerCase());
    if (parsed.username || parsed.password || (!isApprovedWebOrigin && !isNamespace)) {
      throw new Error(`undeclared external origin: ${file}`);
    }
  }
}

function identifierSecurityText(normalizedBody, extension) {
  if (extension === '.css') return normalizeSecurityText(decodeCssEscapes(normalizedBody));
  if (extension === '.js') return normalizeSecurityText(decodeJavaScriptEscapes(normalizedBody));
  return normalizedBody;
}

function auditText(body, file, publicCopy) {
  const normalizedBody = normalizeSecurityText(body);
  const visibleBody = visibleSecurityText(body);
  const joinedVisibleBody = joinedVisibleSecurityText(body);
  const extension = path.posix.extname(file).toLowerCase();
  const cookieNotice = /^(?:tr\/cerez-politikasi|en\/cookies)\/index\.html$/.test(file);
  const legalNotice = /^(?:tr\/(?:legal\/app\/)?(?:gizlilik|kullanim-kosullari|cerez-politikasi|iade-politikasi|guvenlik|dpa|hesap-silme)|en\/(?:legal\/app\/)?(?:privacy|terms|cookies|refunds|security|dpa|account-deletion))\/index\.html$/.test(file);
  const pricingPage = /^(?:tr\/fiyatlandirma|en\/pricing)\/index\.html$/.test(file);
  const legalDisclosureAllowlist = new Set([
    apiDisclosure,
    subprocessorDisclosure,
    turkishSubprocessorDisclosure,
    tenantArchitectureDisclosure,
  ]);
  const hasForbiddenGeneralText = forbiddenText.some((pattern) => {
    if (cookieNotice && (pattern === storageTechnologyDisclosure || pattern === shortLatencyClaim)) return false;
    return pattern.test(normalizedBody) || pattern.test(visibleBody);
  });
  const hasForbiddenIdentifier = publicCopy
    && forbiddenPublicIdentifiers.some((pattern) => pattern.test(identifierSecurityText(normalizedBody, extension)));
  const hasForbiddenHtmlCopy = publicCopy && extension === '.html' && (
    hasForbiddenMarketingStem(normalizedBody)
    || hasForbiddenMarketingStem(visibleBody)
    || hasForbiddenMarketingStem(joinedVisibleBody)
    || forbiddenHtmlDisclosure.some((pattern) => {
      if ((legalNotice || pricingPage) && legalDisclosureAllowlist.has(pattern)) return false;
      return pattern.test(normalizedBody) || pattern.test(visibleBody) || pattern.test(joinedVisibleBody);
    })
    || forbiddenHtmlProsePunctuation.some((pattern) => pattern.test(visibleBody))
  );
  if (hasForbiddenGeneralText || hasForbiddenIdentifier || hasForbiddenHtmlCopy) {
    throw new Error(`forbidden content: ${file}`);
  }
  // HTML character references are decoded by the browser in attribute values,
  // not into new markup. Parse raw markup and decode each attribute in
  // parseAttributes() so escaped documentation cannot become a synthetic tag.
  assertSafeHtml(String(body), file);
  if (extension === '.css') assertSafeCss(String(body), file);
  assertSafeExecutableText(normalizedBody, file);
  assertAllowedOrigins(normalizedBody, file);
}

export function auditReleaseText(body, file = 'unknown') {
  auditText(body, file, true);
}

// A script or stylesheet of the pinned opening experience. Its sha256 is pinned in the manifest, so the executable-pattern scan written for
// hand-authored files is not applied; origins, CSS network tokens and private keys or local paths are still audited. Only the third-party
// libraries (the chunks named here, written into this gate, not read from the manifest) skip the copy rules too. Every other pinned script
// and stylesheet is the experience's own, and its visible strings must pass the words rules of a page (auditPinnedApp).
export const LIBRARY_CHUNKS = Object.freeze([/^assets\/vendor-three-[A-Za-z0-9_-]+\.js$/, /^assets\/vendor-react-[A-Za-z0-9_-]+\.js$/]);
const pinnedLeakPatterns = [forbiddenBinaryText[0], forbiddenBinaryText[2]];
const offlineClaim = /without (?:a |an )?(?:connection|internet)|no (?:connection|internet)|offline|bağlantı olmadan|bağlantı yok|internet yok|internetsiz|çevrim\s*dışı/i;
const offlineLimit = /7 güne kadar|up to 7 days/i;
const offlineRoles = /Saha işi yapma yetkisi olan roller|roles allowed to do field work/i;
const stringLiteral = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
// What a visitor can read in a script or stylesheet is a string literal; property names and code are not text. Every literal passes the
// demo / synthetic word rule and the offline-claim rule; a literal of prose (two words or more) also passes the forbidden-phrase list.
const proseLiteral = /\p{L}{2,}\s+\p{L}{2,}/u;
function auditPinnedApp(normalizedBody, file) {
  const extension = path.posix.extname(file).toLowerCase();
  for (const [literal] of normalizedBody.matchAll(stringLiteral)) {
    if (forbiddenPublicIdentifiers.some((pattern) => pattern.test(identifierSecurityText(literal, extension)))
      || (proseLiteral.test(literal) && forbiddenText.some((pattern) => pattern.test(literal)))) {
      throw new Error(`forbidden content: ${file}`);
    }
    if (offlineClaim.test(literal) && !(offlineLimit.test(literal) && offlineRoles.test(literal))) {
      throw new Error(`offline claim without its 7-day limit and role restriction: ${file}`);
    }
  }
}
function auditPinnedBundle(body, file) {
  const normalizedBody = normalizeSecurityText(body);
  if (pinnedLeakPatterns.some((pattern) => pattern.test(normalizedBody))) throw new Error(`forbidden content: ${file}`);
  if (path.posix.extname(file).toLowerCase() === '.css') assertSafeCss(String(body), file);
  assertAllowedOrigins(normalizedBody, file, { pinned: true });
  if (!LIBRARY_CHUNKS.some((pattern) => pattern.test(file))) auditPinnedApp(normalizedBody, file);
}

const approvedSourceAuditPaths = new Set([
  'templates/v61-layout.mjs',
  'templates/gateway.mjs',
  'config.mjs',
  'escape-html.mjs',
]);

function assertApprovedSourceAuditPath(file) {
  if (typeof file !== 'string') throw new TypeError('Landing source audit path must be a string');
  const normalized = file.replaceAll('\\', '/');
  const segments = normalized.split('/');
  const isSafeRelativePath = normalized
    && !normalized.startsWith('/')
    && segments.every((segment) => segment && segment !== '.' && segment !== '..' && !segment.startsWith('.'));
  const isApprovedPath = approvedSourceAuditPaths.has(normalized)
    || (normalized.startsWith('v61-source/') && normalized.length > 'v61-source/'.length);
  if (!isSafeRelativePath || !isApprovedPath) {
    throw new Error(`forbidden landing source audit path: ${file}`);
  }
  return normalized;
}

export function auditSourceText(body, file = 'unknown') {
  auditText(body, assertApprovedSourceAuditPath(file), false);
}

// pinned: Map(path -> sha256) of the opening experience's files (scripts/landing/experience.mjs).
export async function checkRelease(rootDir, manifest, { pinned = new Map() } = {}) {
  if (!Array.isArray(manifest)) throw new TypeError('release manifest must be an array');
  const files = await walk(rootDir);
  const declared = new Set();
  for (const entry of manifest) {
    if (typeof entry !== 'string') throw new TypeError('release manifest entries must be strings');
    const normalized = assertPublicArtifactPath(normalizeRelative(entry), { pinned: pinned.has(normalizeRelative(entry)) });
    if (declared.has(normalized)) throw new Error(`duplicate manifest file: ${normalized}`);
    declared.add(normalized);
  }

  for (const file of files) {
    const isPinned = pinned.has(file);
    assertPublicArtifactPath(file, { pinned: isPinned });
    if (!declared.has(file)) throw new Error(`undeclared file: ${file}`);
    if (forbiddenPublicPath.test(file)) throw new Error(`forbidden private path: ${file}`);
    if (/\.png$/i.test(file) && !/^assets\/favicon-(?:192|512)\.[a-f0-9]{10}\.png$/i.test(file)) throw new Error(`forbidden public PNG: ${file}`);
    const bytes = await readFile(path.join(rootDir, file));
    if (isPinned && sha256Hex(bytes) !== pinned.get(file)) throw new Error(`pinned file differs from its declared digest: ${file}`);
    const extension = path.posix.extname(file).toLowerCase();
    if (isPinned && (extension === '.js' || extension === '.css')) auditPinnedBundle(bytes.toString('utf8'), file);
    else if (isPublicTextArtifact(file)) auditReleaseText(bytes.toString('utf8'), file);
    else assertBinaryArtifact(bytes, file);
  }

  for (const file of declared) {
    if (!files.includes(file)) throw new Error(`missing declared file: ${file}`);
  }
  for (const file of pinned.keys()) {
    if (!declared.has(file)) throw new Error(`pinned file is not declared: ${file}`);
  }
}
