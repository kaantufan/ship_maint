import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const defaultOut = path.join(repoRoot, 'landing_page');
const marker = '.generated-by-neryth-landing';

async function renderFiles(outDir) {
  const html = '<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Neryth</title></head><body><a href="#main-content">İçeriğe geç</a><main id="main-content"><h1>Bakımın dili değişir.</h1></main></body></html>';
  await writeFile(path.join(outDir, marker), 'generated\n');
  await writeFile(path.join(outDir, 'landing.html'), html);
  return [marker, 'landing.html'];
}

export async function buildLanding({ outDir = defaultOut, publish = true } = {}) {
  const staging = await mkdtemp(path.join(tmpdir(), 'neryth-landing-build-'));
  const files = await renderFiles(staging);
  if (!publish) {
    await mkdir(outDir, { recursive: true });
    for (const file of files) await writeFile(path.join(outDir, file), await readFile(path.join(staging, file)));
    await rm(staging, { recursive: true, force: true });
    return { files, assetMap: {} };
  }
  await rm(outDir, { recursive: true, force: true });
  await rename(staging, outDir);
  return { files, assetMap: {} };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildLanding();
