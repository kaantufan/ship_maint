'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const genMapping = require('../../frontend/node_modules/@jridgewell/gen-mapping');
const traceMapping = require('../../frontend/node_modules/@jridgewell/trace-mapping');
const {
  ARGUMENT_NAMES,
  parseFixedArguments,
  produceSourceMapArtifacts,
} = require('./source-map-artifact.cjs');
const { parseSourceMapArtifact } = require('./provider-direct-gates.cjs');
const {
  canonicalBytes,
  sha256,
  validateSourceMapArtifact,
} = require('../lib/staging-gate-contract.cjs');

const SOURCE_SHA = '1'.repeat(40);
const IMAGE_DIGEST = `sha256:${'2'.repeat(64)}`;
const CONTAINER_ID = '3'.repeat(64);

function privateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(directory, 0o700);
  return directory;
}

function executable(file, bytes) {
  fs.writeFileSync(file, bytes, { mode: 0o700 });
  fs.chmodSync(file, 0o700);
  return file;
}

function octal(value, length) {
  return Buffer.from(`${value.toString(8).padStart(length - 2, '0')}\0 `, 'ascii');
}

function tar(entries) {
  const chunks = [];
  for (const [name, bytesValue] of entries) {
    const bytes = Buffer.isBuffer(bytesValue) ? bytesValue : Buffer.from(bytesValue);
    assert.ok(Buffer.byteLength(name) <= 100);
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, 'utf8');
    octal(0o600, 8).copy(header, 100);
    octal(501, 8).copy(header, 108);
    octal(20, 8).copy(header, 116);
    octal(bytes.length, 12).copy(header, 124);
    octal(0, 12).copy(header, 136);
    header.fill(0x20, 148, 156);
    header[156] = '0'.charCodeAt(0);
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    octal(checksum, 8).copy(header, 148);
    chunks.push(header, bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512));
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

function sourceMapFixture() {
  const mapping = new genMapping.GenMapping({ file: 'wrong.js' });
  const source = '../../src/probe.ts';
  genMapping.setSourceContent(mapping, source, 'export function namedProbe() { return 1; }');
  genMapping.addSegment(mapping, 0, 9, source, 0, 16, 'namedProbe');
  return Buffer.from(JSON.stringify(genMapping.toEncodedMap(mapping)), 'utf8');
}

function setup() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-source-map-test-')));
  fs.chmodSync(root, 0o700);
  const projectRoot = privateDirectory(path.join(root, 'project'));
  const frontend = privateDirectory(path.join(projectRoot, 'frontend'));
  const viteBin = privateDirectory(path.join(frontend, 'node_modules', 'vite', 'bin'));
  fs.writeFileSync(path.join(frontend, 'package.json'), '{}\n', { mode: 0o600 });
  fs.writeFileSync(path.join(viteBin, 'vite.js'), '#!/usr/bin/env node\n', { mode: 0o600 });
  const tools = privateDirectory(path.join(root, 'tools'));
  const gitExecutable = executable(path.join(tools, 'git'), 'fake git\n');
  const nodeExecutable = executable(path.join(tools, 'node'), 'fake node\n');
  const dockerExecutable = executable(path.join(tools, 'docker'), 'fake docker\n');
  const state = privateDirectory(path.join(root, 'state'));
  const values = {
    runId: '20260815T010203Z-source-map', sourceSha: SOURCE_SHA, projectRoot,
    gitExecutable, nodeExecutable, dockerExecutable,
    dockerExecutableSha256: sha256(fs.readFileSync(dockerExecutable)),
    dockerContext: 'colima-neryth-staging',
    buildDirectory: path.join(state, 'build'), servedDirectory: path.join(state, 'served'),
    viteEnvDirectory: path.join(state, 'vite-env'), frontendImageDigest: IMAGE_DIGEST,
    artifactOutput: path.join(state, 'source-map-artifact.json'),
    manifestOutput: path.join(state, 'source-map-manifest.json'),
  };
  const argv = ARGUMENT_NAMES.flatMap((name) => {
    const key = name.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    return [name, values[key]];
  });
  return { root, args: parseFixedArguments(argv) };
}

function fakeRun(context, imageMutation = null) {
  const calls = [];
  let created = false;
  let removed = false;
  const response = (status, stdout = '', stderr = '') => ({
    status,
    stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout),
    stderr: Buffer.isBuffer(stderr) ? stderr : Buffer.from(stderr),
  });
  function run(executablePath, argv, options = {}) {
    calls.push([executablePath, [...argv]]);
    if (executablePath === context.args.gitExecutable) {
      if (argv.includes('rev-parse')) return response(0, `${SOURCE_SHA}\n`);
      if (argv.includes('status')) return response(0);
    }
    if (executablePath === context.args.nodeExecutable) {
      if (argv[0] === '--version') return response(0, 'v22.13.0\n');
      assert.deepEqual(argv.slice(1), [
        'build', '--mode', 'production', '--outDir', context.args.buildDirectory,
        '--emptyOutDir', '--sourcemap', 'hidden',
      ]);
      assert.equal(options.cwd, path.join(context.args.projectRoot, 'frontend'));
      assert.equal(options.env.NODE_ENV, 'production');
      assert.equal(options.env.NERYTH_RELEASE_VITE_ENV_DIR, context.args.viteEnvDirectory);
      assert.equal(options.env.VITE_NERYTH_RELEASE_SHA, SOURCE_SHA);
      const assets = privateDirectory(path.join(context.args.buildDirectory, 'assets'));
      fs.writeFileSync(path.join(assets, 'app-ABC123.js'),
        'function n(){return 1}\n//# sourceMappingURL=app-ABC123.js.map\n', { mode: 0o600 });
      fs.writeFileSync(path.join(assets, 'app-ABC123.js.map'), sourceMapFixture(), { mode: 0o600 });
      fs.writeFileSync(path.join(assets, 'charts-vendor-ZZZ999.js'),
        'import"./app-ABC123.js";\n', { mode: 0o600 });
      fs.writeFileSync(path.join(assets, 'charts-vendor-ZZZ999.js.map'), JSON.stringify({
        version: 3, file: 'charts-vendor-ZZZ999.js', sources: [], sourcesContent: [], names: [], mappings: '',
      }), { mode: 0o600 });
      fs.writeFileSync(path.join(context.args.buildDirectory, 'index.html'), '<script src="/assets/app-ABC123.js"></script>\n', { mode: 0o600 });
      return response(0);
    }
    if (executablePath === context.args.dockerExecutable) {
      assert.deepEqual(argv.slice(0, 2), ['--context', 'colima-neryth-staging']);
      const command = argv.slice(2);
      if (command[0] === 'image' && command[1] === 'inspect') {
        return response(0, JSON.stringify([{ Id: IMAGE_DIGEST, RepoDigests: [] }]));
      }
      if (command[0] === 'container' && command[1] === 'create') { created = true; return response(0, `${CONTAINER_ID}\n`); }
      if (command[0] === 'container' && command[1] === 'rm') { removed = true; return response(0); }
      if (command[0] === 'container' && command[1] === 'inspect') {
        const target = command[2];
        if (created && !removed && (target === CONTAINER_ID || target.startsWith('neryth-sourcemap-'))) {
          return response(0, JSON.stringify([{
            Id: CONTAINER_ID,
            Image: IMAGE_DIGEST,
            Config: { Labels: {
              'com.neryth.staging.source-map-run': context.args.runId,
              'com.neryth.source-sha': context.args.sourceSha,
            } },
          }]));
        }
        return response(1, '', 'not found');
      }
      if (command[0] === 'container' && command[1] === 'export') {
        const assetRoot = path.join(context.args.servedDirectory, 'assets');
        const entries = fs.readdirSync(assetRoot).filter((name) => name.endsWith('.js')).sort()
          .map((name) => [`srv/app/assets/${name}`, fs.readFileSync(path.join(assetRoot, name))]);
        entries.push(['srv/app/index.html', '<html></html>']);
        const appJs = fs.readFileSync(path.join(assetRoot, 'app-ABC123.js'));
        return response(0, tar(imageMutation ? imageMutation(entries, appJs) : entries));
      }
    }
    throw new Error(`unexpected fake command: ${executablePath} ${argv.join(' ')}`);
  }
  return { run, calls, wasRemoved: () => removed };
}

test('produces canonical private source-map artifacts from an exact hidden Vite build and exact image export', () => {
  const context = setup();
  const docker = fakeRun(context);
  const published = produceSourceMapArtifacts(context.args, { run: docker.run, traceMapping });

  assert.equal(fs.statSync(context.args.artifactOutput).mode & 0o777, 0o600);
  assert.equal(fs.statSync(context.args.manifestOutput).mode & 0o777, 0o600);
  assert.equal(fs.statSync(context.args.buildDirectory).mode & 0o777, 0o700);
  assert.equal(fs.statSync(context.args.servedDirectory).mode & 0o777, 0o700);
  assert.equal(fs.statSync(context.args.viteEnvDirectory).mode & 0o777, 0o700);
  const artifactBytes = fs.readFileSync(context.args.artifactOutput);
  const artifact = JSON.parse(artifactBytes);
  assert.deepEqual(artifactBytes, canonicalBytes(artifact));
  validateSourceMapArtifact(artifact, {
    sourceSha: SOURCE_SHA,
    servedJsSetSha256: artifact.servedJsSetSha256,
    hiddenSourceMapSetSha256: artifact.hiddenSourceMapSetSha256,
  });
  assert.equal(parseSourceMapArtifact(artifactBytes, SOURCE_SHA).files.length, 2);
  assert.equal(artifact.files.length, 2);
  assert.equal(artifact.schemaVersion, 2);
  assert.equal(artifact.files[0].probe.originalFunction, 'namedProbe');
  assert.match(artifact.files[0].probe.originalSource, /^sources\/000-/);
  assert.equal(artifact.files[1].minifiedName, '~/assets/charts-vendor-ZZZ999.js');
  assert.equal(artifact.files[1].probe, null);
  assert.doesNotMatch(fs.readFileSync(path.join(context.args.servedDirectory, 'assets', 'app-ABC123.js'), 'utf8'),
    /sourceMappingURL/);
  assert.equal(fs.existsSync(path.join(context.args.servedDirectory, 'assets', 'app-ABC123.js.map')), false);
  const manifestBytes = fs.readFileSync(context.args.manifestOutput);
  const manifest = JSON.parse(manifestBytes);
  assert.deepEqual(manifestBytes, canonicalBytes(manifest));
  assert.deepEqual(manifest, {
    schemaVersion: 3,
    sourceSha: SOURCE_SHA,
    frontendImageDigest: IMAGE_DIGEST,
    servedJsSetSha256: artifact.servedJsSetSha256,
    hiddenSourceMapSetSha256: artifact.hiddenSourceMapSetSha256,
    sourceMapArtifact: { path: context.args.artifactOutput, sha256: sha256(artifactBytes) },
    mapsExcludedFromImage: true,
  });
  assert.equal(published.manifest.sha256, sha256(fs.readFileSync(context.args.manifestOutput)));
  assert.equal(docker.wasRemoved(), true);
  assert.equal(docker.calls.filter(([, args]) => args.includes('create')).length, 1);
  assert.equal(docker.calls.filter(([, args]) => args.includes('export')).length, 1);
  assert.equal(docker.calls.filter(([, args]) => args.includes('rm')).length, 1);
});

test('rejects hostile source-map leakage in the frontend image and still removes the verifier container', () => {
  const context = setup();
  const docker = fakeRun(context, (entries) => [...entries,
    ['srv/app/assets/app-ABC123.js.map', sourceMapFixture()]]);
  assert.throws(() => produceSourceMapArtifacts(context.args, { run: docker.run, traceMapping }),
    /leaked a source-map file/);
  assert.equal(docker.wasRemoved(), true);
  assert.equal(fs.existsSync(context.args.artifactOutput), false);
  assert.equal(fs.existsSync(context.args.manifestOutput), false);
});

test('rejects hostile sourceMappingURL leakage in image JavaScript before accepting hashes', () => {
  const context = setup();
  const docker = fakeRun(context, (entries, js) => entries.map(([name, bytes]) => [name,
    name.endsWith('.js') ? Buffer.concat([js, Buffer.from('//# sourceMappingURL=leak.map\n')]) : bytes]));
  assert.throws(() => produceSourceMapArtifacts(context.args, { run: docker.run, traceMapping }),
    /leaked a sourceMappingURL directive/);
  assert.equal(docker.wasRemoved(), true);
});

test('rejects an image whose served JavaScript bytes differ without source-map leakage', () => {
  const context = setup();
  const docker = fakeRun(context, (entries) => entries.map(([name, bytes]) => [name,
    name.endsWith('.js') ? Buffer.from('function altered(){return 2}\n') : bytes]));
  assert.throws(() => produceSourceMapArtifacts(context.args, { run: docker.run, traceMapping }),
    /served JavaScript hashes differ/);
  assert.equal(docker.wasRemoved(), true);
});

test('recovers a run-owned container when create reports failure after creating it', () => {
  const context = setup();
  const docker = fakeRun(context);
  const uncertainRun = (executablePath, argv, options) => {
    const result = docker.run(executablePath, argv, options);
    if (executablePath === context.args.dockerExecutable
      && argv[2] === 'container' && argv[3] === 'create') return { ...result, status: 125 };
    return result;
  };
  assert.throws(() => produceSourceMapArtifacts(context.args, { run: uncertainRun, traceMapping }),
    /container create failed closed/);
  assert.equal(docker.wasRemoved(), true);
  assert.equal(fs.existsSync(context.args.artifactOutput), false);
});

test('O_EXCL publication preserves an occupied manifest and publishes no partial artifact', () => {
  const context = setup();
  fs.writeFileSync(context.args.manifestOutput, 'occupied\n', { mode: 0o600 });
  const docker = fakeRun(context);
  assert.throws(() => produceSourceMapArtifacts(context.args, { run: docker.run, traceMapping }),
    /source-map manifest already exists/);
  assert.equal(fs.existsSync(context.args.artifactOutput), false);
  assert.equal(fs.readFileSync(context.args.manifestOutput, 'utf8'), 'occupied\n');
});

test('fixed argv rejects reordered or additional arguments', () => {
  const context = setup();
  const argv = ARGUMENT_NAMES.flatMap((name) => {
    const key = name.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    return [name, context.args[key]];
  });
  assert.throws(() => parseFixedArguments([argv[2], argv[3], argv[0], argv[1], ...argv.slice(4)]),
    /exact fixed argument vector/);
  assert.throws(() => parseFixedArguments([...argv, '--extra', 'value']), /exact fixed argument vector/);
});

test('production producer contains no legacy placeholder marker', () => {
  const source = fs.readFileSync(path.join(__dirname, 'source-map-artifact.cjs'), 'utf8');
  assert.equal(source.includes(['BLOCKED', 'EXTERNAL', 'INPUT'].join('_')), false);
});
