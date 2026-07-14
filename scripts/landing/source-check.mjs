import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertAuditableSourcePath, isSourceTextArtifact } from './artifact-policy.mjs';
import { auditReleaseText } from './release-check.mjs';

const landingRoot = path.dirname(fileURLToPath(import.meta.url));
const forbiddenSourceName = /(?:^|\/)(?:private[._-]?(?:media|legal)|masters?|prompts?|provenance)(?:\/|[._-]|$)/i;
const sourceInputs = Object.freeze([
  path.join(landingRoot, 'public-src'),
  path.join(landingRoot, 'content', 'tr.mjs'),
  path.join(landingRoot, 'content', 'en.mjs'),
  path.join(landingRoot, 'templates'),
  path.join(landingRoot, 'config.mjs'),
  path.join(landingRoot, 'mailto.mjs'),
  path.join(landingRoot, 'escape-html.mjs'),
]);

async function walk(entry, prefix = '') {
  const metadata = await lstat(entry);
  if (metadata.isSymbolicLink()) throw new Error(`Landing source audit rejects symlinks: ${prefix || entry}`);
  if (metadata.isFile()) return [{ absolute: entry, relative: prefix || path.basename(entry) }];
  if (!metadata.isDirectory()) throw new Error(`Landing source audit rejects unsupported entries: ${prefix || entry}`);
  const files = [];
  for (const child of (await readdir(entry, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name))) {
    files.push(...await walk(path.join(entry, child.name), path.posix.join(prefix, child.name)));
  }
  return files;
}

export async function checkLandingSources(inputs = sourceInputs) {
  const files = [];
  for (const input of inputs) {
    const relative = path.relative(landingRoot, input).replaceAll(path.sep, '/');
    const prefix = relative.startsWith('../') ? path.basename(input) : relative;
    files.push(...await walk(input, prefix));
  }
  let audited = 0;
  for (const file of files) {
    if (forbiddenSourceName.test(file.relative)) throw new Error(`Landing source audit rejects private material: ${file.relative}`);
    assertAuditableSourcePath(file.relative);
    if (!isSourceTextArtifact(file.relative)) continue;
    auditReleaseText(await readFile(file.absolute, 'utf8'), file.relative);
    audited += 1;
  }
  return Object.freeze({ checked: files.length, audited });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await checkLandingSources();
  console.log(`Landing source audit: PASS (${result.checked} source files, ${result.audited} text artifacts audited)`);
}
