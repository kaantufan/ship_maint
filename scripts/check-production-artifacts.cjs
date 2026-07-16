#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const failures = [];

function walk(relativeRoot) {
  const absoluteRoot = path.join(root, relativeRoot);
  if (!fs.existsSync(absoluteRoot)) {
    failures.push(`Required artifact directory is missing: ${relativeRoot}`);
    return [];
  }
  const files = [];
  const pending = [absoluteRoot];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(absolute);
      if (entry.isFile()) files.push(path.relative(root, absolute).split(path.sep).join('/'));
    }
  }
  return files;
}

function reject(files, pattern, reason) {
  for (const file of files) {
    if (pattern.test(file)) failures.push(`${reason}: ${file}`);
  }
}

const backendFiles = walk('backend/dist');
const frontendFiles = walk('frontend/dist');
const landingFiles = walk('landing_page');

if (!backendFiles.includes('backend/dist/index.js')) {
  failures.push('Backend production entrypoint is missing: backend/dist/index.js');
}

reject(backendFiles, /(?:\.map|\.d\.ts|\.ts)$/u, 'Backend artifact exposes source/declaration metadata');
reject(backendFiles, /(?:^|\/)(?:__tests__|[^/]+\.(?:test|spec)\.js)(?:\/|$)/u, 'Backend artifact contains test code');
reject(frontendFiles, /\.map$/u, 'Frontend artifact contains a source map');
reject(landingFiles, /(?:^|\/)node_modules(?:\/|$)/u, 'Public landing artifact contains node_modules');
reject(landingFiles, /(?:^|\/)(?:\.env(?:\..*)?|package(?:-lock)?\.json|[^/]+\.(?:map|ts|tsx|mjs|test\.[^/]+))$/u, 'Public landing artifact contains a development/private file');

const dockerignore = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8').split(/\r?\n/u);
if (!dockerignore.includes('landing_page/node_modules')) {
  failures.push('.dockerignore must exclude landing_page/node_modules explicitly');
}

if (failures.length > 0) {
  console.error('Production artifact security gate failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`Production artifact security gate passed (${backendFiles.length} backend, ${frontendFiles.length} frontend, ${landingFiles.length} landing files).`);
