// The prebuilt opening experience (3D home pages and sector pages), pinned file by file.
// scripts/landing/experience/manifest.json lists every shipped file with its size and sha256; files/ holds exactly those bytes.
//   node scripts/landing/experience.mjs          verify files/ against the manifest
//   node scripts/landing/experience.mjs --write  regenerate the manifest after replacing files/ with a new package
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXPERIENCE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'experience');
// Files the package needs from the regular build, by public path and digest (the approved hero photograph).
const REQUIRED = Object.freeze([{ path: 'assets/hero.31c818210f.jpg', sha256: '31c818210fa772b6064e5526442e300e56743fcd21e02234d1f217b66ca8f6b1' }]);
const SAFE_PATH = /^(?!.*(?:^|\/)\.)[A-Za-z0-9_][A-Za-z0-9._\-/]*$/;

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function walk(dir, prefix = '') {
  const files = [];
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name))) {
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...await walk(path.join(dir, entry.name), relative));
    else if (entry.isFile()) files.push(relative);
    else throw new Error(`experience entry is not a regular file: ${relative}`);
  }
  return files;
}

function assertEntryShape(entry) {
  if (!entry || typeof entry.path !== 'string' || !SAFE_PATH.test(entry.path) || entry.path.split('/').includes('..')
    || !Number.isSafeInteger(entry.bytes) || !/^[a-f0-9]{64}$/.test(entry.sha256 ?? '')) {
    throw new Error(`invalid experience manifest entry: ${JSON.stringify(entry)}`);
  }
}

// Returns { files: [{ path, bytes: Buffer, sha256 }], pins: Map(path -> sha256), required }.
// Throws when a declared file is missing, differs from its digest or size, or when files/ holds a file the manifest does not declare.
export async function loadExperience(dir = EXPERIENCE_DIR) {
  const manifest = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'));
  if (manifest.schema !== 1 || !Array.isArray(manifest.files) || manifest.files.length === 0) throw new Error('invalid experience manifest');
  const filesDir = path.join(dir, 'files');
  const declared = new Set();
  const files = [];
  for (const entry of manifest.files) {
    assertEntryShape(entry);
    if (declared.has(entry.path)) throw new Error(`duplicate experience file: ${entry.path}`);
    declared.add(entry.path);
    const bytes = await readFile(path.join(filesDir, entry.path)).catch(() => { throw new Error(`missing experience file: ${entry.path}`); });
    if (bytes.byteLength !== entry.bytes || sha256(bytes) !== entry.sha256) throw new Error(`experience file differs from its declared digest: ${entry.path}`);
    files.push({ path: entry.path, bytes, sha256: entry.sha256 });
  }
  for (const file of await walk(filesDir)) {
    if (!declared.has(file)) throw new Error(`undeclared experience file: ${file}`);
  }
  return Object.freeze({ files, pins: new Map(files.map((file) => [file.path, file.sha256])), required: REQUIRED });
}

async function writeManifest(dir = EXPERIENCE_DIR) {
  const filesDir = path.join(dir, 'files');
  const files = [];
  for (const file of await walk(filesDir)) {
    const bytes = await readFile(path.join(filesDir, file));
    files.push({ path: file, bytes: bytes.byteLength, sha256: sha256(bytes) });
  }
  await writeFile(path.join(dir, 'manifest.json'), `${JSON.stringify({ schema: 1, files }, null, 1)}\n`);
  return files.length;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--write')) console.log(`EXPERIENCE MANIFEST: ${await writeManifest()} files written`);
  else console.log(`EXPERIENCE MANIFEST: ${(await loadExperience()).files.length} files verified`);
}
