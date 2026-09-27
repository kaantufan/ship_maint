import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const defaultProvenancePath = resolve(defaultRoot, 'scripts/mobile-security/neryth-session-fence-provenance.json');
const ignoredGeneratedDirectories = new Set(['android/build', 'ios/build']);

function fail(message) {
  throw new Error(`neryth-session-fence provenance ${message}`);
}

async function sourceInventory(moduleRoot) {
  const entries = [];
  async function walk(directory, prefix = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      if ([...ignoredGeneratedDirectories].some((ignored) => name === ignored || name.startsWith(`${ignored}/`))) continue;
      const path = resolve(directory, entry.name);
      const info = await lstat(path);
      if (info.isSymbolicLink()) fail(`contains symlink source ${name}`);
      if (info.isDirectory()) {
        await walk(path, name);
      } else if (info.isFile()) {
        if (info.nlink !== 1) fail(`contains hard-linked source ${name}`);
        entries.push({ path: name, sha256: createHash('sha256').update(await readFile(path)).digest('hex') });
      } else {
        fail(`contains unsupported filesystem entry ${name}`);
      }
    }
  }
  await walk(moduleRoot);
  return entries.sort((left, right) => left.path.localeCompare(right.path));
}

function treeDigest(files) {
  return createHash('sha256')
    .update(files.map(({ path, sha256 }) => `${path}\0${sha256}\n`).join(''))
    .digest('hex');
}

export async function verifySessionFenceProvenance(root = defaultRoot, options = {}) {
  const repositoryRoot = resolve(root);
  const provenance = options.provenance ?? JSON.parse(await readFile(options.provenancePath ?? defaultProvenancePath, 'utf8'));
  if (provenance?.schemaVersion !== 1 || provenance.name !== 'neryth-session-fence'
    || provenance.version !== '1.0.0' || provenance.lockPath !== 'modules/neryth-session-fence'
    || typeof provenance.reviewBasis !== 'string' || provenance.reviewBasis.length === 0
    || !Array.isArray(provenance.sourceFiles) || !/^[a-f0-9]{64}$/u.test(provenance.treeSha256 ?? '')) {
    fail('record is invalid');
  }

  const mobileRoot = resolve(repositoryRoot, 'mobile');
  const modulePath = resolve(mobileRoot, provenance.lockPath);
  if (relative(mobileRoot, modulePath).startsWith(`..${sep}`)) fail('source path escapes mobile root');
  const mobileRealPath = await realpath(mobileRoot);
  const moduleInfo = await lstat(modulePath).catch(() => null);
  if (!moduleInfo?.isDirectory() || moduleInfo.isSymbolicLink()) fail('source root is missing, non-directory, or symlinked');
  let linkRealPath;
  let sourceRealPath;
  try {
    [linkRealPath, sourceRealPath] = await Promise.all([
      realpath(resolve(mobileRoot, 'node_modules/neryth-session-fence')),
      realpath(modulePath),
    ]);
  } catch {
    fail('installed link or source is missing');
  }
  if (linkRealPath !== sourceRealPath) fail('installed link does not resolve to the reviewed source');
  if (sourceRealPath !== resolve(mobileRealPath, provenance.lockPath)) fail('source root escapes the canonical mobile root');

  const [manifest, lock, packageManifest] = await Promise.all([
    readFile(resolve(mobileRoot, 'package.json'), 'utf8').then(JSON.parse),
    readFile(resolve(mobileRoot, 'package-lock.json'), 'utf8').then(JSON.parse),
    readFile(resolve(modulePath, 'package.json'), 'utf8').then(JSON.parse),
  ]);
  const fileDependency = 'file:modules/neryth-session-fence';
  if (manifest.dependencies?.['neryth-session-fence'] !== fileDependency) fail('root dependency is not the exact file dependency');
  const packages = lock?.packages;
  if (!packages || packages['']?.dependencies?.['neryth-session-fence'] !== fileDependency) fail('lock root dependency differs from the exact file dependency');
  const link = packages['node_modules/neryth-session-fence'];
  const target = packages[provenance.lockPath];
  if (link?.link !== true || link.resolved !== provenance.lockPath) fail('lock link does not resolve to the reviewed source path');
  if (target?.link === true || (target?.name !== undefined && target.name !== provenance.name)
    || target?.version !== provenance.version) fail('lock target identity/version differs from reviewed local identity');
  if (packageManifest.name !== provenance.name || packageManifest.version !== provenance.version) fail('source package identity/version differs from reviewed local identity');

  const actualFiles = await sourceInventory(modulePath);
  if (JSON.stringify(actualFiles) !== JSON.stringify(provenance.sourceFiles)) fail('source file inventory or hashes differ from the reviewed inventory');
  const actualTreeSha256 = treeDigest(actualFiles);
  if (actualTreeSha256 !== provenance.treeSha256) fail('source tree hash differs from the reviewed tree hash');
  return { name: provenance.name, version: provenance.version, lockPath: provenance.lockPath, treeSha256: actualTreeSha256 };
}
