import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const defaultOut = path.join(repoRoot, 'landing_page');
const marker = '.generated-by-neryth-landing';
const defaultFsOps = { chmod, mkdtemp, mkdir, readFile, rename, rm, writeFile };
const PUBLIC_DIR_MODE = 0o755;
const PUBLIC_FILE_MODE = 0o644;

function assertSafeTarget(target) {
  const isRepoAncestor = repoRoot.startsWith(`${target}${path.sep}`);
  if (target === repoRoot || target === path.parse(target).root || isRepoAncestor) {
    throw new Error(`Refusing to publish landing output to unsafe target: ${target}`);
  }
}

async function setPublicModes(outDir, files, fsOps) {
  await fsOps.chmod(outDir, PUBLIC_DIR_MODE);
  for (const file of files) await fsOps.chmod(path.join(outDir, file), PUBLIC_FILE_MODE);
}

async function rollbackAfterBackupCleanupFailure({ backup, parent, target, targetName, fsOps, cleanupError }) {
  const failedTarget = path.join(parent, `.${targetName}.failed-${randomUUID()}`);
  let movedPublishedTarget = false;
  try {
    await fsOps.rename(target, failedTarget);
    movedPublishedTarget = true;
    await fsOps.rename(backup, target);
  } catch (rollbackError) {
    if (movedPublishedTarget) {
      try {
        await fsOps.rename(failedTarget, target);
      } catch (restoreError) {
        throw new AggregateError(
          [cleanupError, rollbackError, restoreError],
          'Landing publish failed during backup cleanup and rollback',
          { cause: restoreError },
        );
      }
    }
    throw new AggregateError(
      [cleanupError, rollbackError],
      'Landing publish failed during backup cleanup and rollback',
      { cause: rollbackError },
    );
  }

  try {
    await fsOps.rm(failedTarget, { recursive: true, force: true });
  } catch (removeError) {
    throw new AggregateError(
      [cleanupError, removeError],
      'Landing publish rollback restored the previous target but cleanup failed',
      { cause: removeError },
    );
  }
  throw new AggregateError(
    [cleanupError],
    'Landing publish failed during backup cleanup; previous target restored',
    { cause: cleanupError },
  );
}

async function renderFiles(outDir, fsOps) {
  const html = '<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Neryth</title></head><body><a href="#main-content">İçeriğe geç</a><main id="main-content"><h1>Bakımın dili değişir.</h1></main></body></html>';
  await fsOps.writeFile(path.join(outDir, marker), 'generated\n');
  await fsOps.writeFile(path.join(outDir, 'landing.html'), html);
  return [marker, 'landing.html'];
}

export async function buildLanding({ outDir = defaultOut, publish = true, fsOps: providedFsOps } = {}) {
  const fsOps = { ...defaultFsOps, ...providedFsOps };
  const target = path.resolve(outDir);
  assertSafeTarget(target);
  const parent = path.dirname(target);
  const targetName = path.basename(target);
  await fsOps.mkdir(parent, { recursive: true });
  const staging = await fsOps.mkdtemp(path.join(parent, `.${targetName}.staging-`));
  let stagingOwned = true;
  let result;
  let operationError;

  try {
    const files = await renderFiles(staging, fsOps);
    await setPublicModes(staging, files, fsOps);
    if (!publish) {
      await fsOps.mkdir(target, { recursive: true });
      for (const file of files) await fsOps.writeFile(path.join(target, file), await fsOps.readFile(path.join(staging, file)));
      await setPublicModes(target, files, fsOps);
      result = { files, assetMap: {} };
    } else {
      const backup = path.join(parent, `.${targetName}.backup-${randomUUID()}`);
      let hadTarget = false;
      try {
        await fsOps.rename(target, backup);
        hadTarget = true;
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }

      try {
        await fsOps.rename(staging, target);
        stagingOwned = false;
      } catch (error) {
        if (hadTarget) {
          try {
            await fsOps.rename(backup, target);
          } catch (rollbackError) {
            throw new AggregateError(
              [error, rollbackError],
              'Landing publish failed and rollback failed',
              { cause: rollbackError },
            );
          }
        }
        throw error;
      }

      if (hadTarget) {
        try {
          await fsOps.rm(backup, { recursive: true, force: true });
        } catch (cleanupError) {
          await rollbackAfterBackupCleanupFailure({ backup, parent, target, targetName, fsOps, cleanupError });
        }
      }
      result = { files, assetMap: {} };
    }
  } catch (error) {
    operationError = error;
  }

  let stagingCleanupError;
  if (stagingOwned) {
    try {
      await fsOps.rm(staging, { recursive: true, force: true });
    } catch (cleanupError) {
      stagingCleanupError = cleanupError;
    }
  }
  if (operationError && stagingCleanupError) {
    throw new AggregateError(
      [operationError, stagingCleanupError],
      'Landing staging cleanup failed after build failure',
      { cause: stagingCleanupError },
    );
  }
  if (operationError) throw operationError;
  if (stagingCleanupError) throw stagingCleanupError;
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildLanding();
