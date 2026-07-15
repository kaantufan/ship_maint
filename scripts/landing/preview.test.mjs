import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function findFreePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForPreview(child) {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Landing preview did not start in time')), 5_000);
    const fail = (error) => {
      clearTimeout(timeout);
      reject(error);
    };
    child.once('error', fail);
    child.once('exit', (code) => fail(new Error(`Landing preview exited early with code ${code}`)));
    child.stdout.on('data', (chunk) => {
      if (!chunk.toString().includes('Neryth landing server listening')) return;
      clearTimeout(timeout);
      resolve();
    });
  });
}

test('landing preview serves the generated product page from a configurable local port', async (t) => {
  const port = await findFreePort();
  const child = spawn(process.execPath, ['tests/landing/server.mjs'], {
    cwd: repoRoot,
    env: { ...process.env, LANDING_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    await once(child, 'exit');
  });
  await waitForPreview(child);

  const page = await fetch(`http://127.0.0.1:${port}/tr/urun/`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<nav class="nav"/);
  const [, stylesheet] = html.match(/<link rel="stylesheet" href="([^"]+)"/) ?? [];
  assert.ok(stylesheet, 'generated product page includes a stylesheet');

  const asset = await fetch(`http://127.0.0.1:${port}${stylesheet}`);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type') ?? '', /^text\/css/);
});
