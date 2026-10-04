const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const repository = path.resolve(__dirname, '../../..');
const provenancePath = path.join(repository, 'scripts/mobile-e2e/android-build-template-provenance.json');
const loadVerifier = () => import(pathToFileURL(
  path.join(repository, 'scripts/mobile-e2e/android-build-template-provenance.mjs'),
).href);

test('mobile contracts verify the frozen Android CNG inputs before native work', async () => {
  const { deriveAndroidBuildTemplate } = await loadVerifier();
  // Reuse the native runner's guard without CNG generation, Gradle or a device.
  // This also verifies the installed locked template and both derived outputs.
  const { manifest } = deriveAndroidBuildTemplate(repository);
  const inputs = manifest.cng.inputs.map(({ relativePath }) => relativePath);
  assert.ok(inputs.includes('mobile/scripts/verify-release-config.cjs'));
  assert.deepEqual(
    fs.readdirSync(path.join(repository, 'mobile/plugins')).sort(),
    inputs.filter((entry) => entry.startsWith('mobile/plugins/')).map((entry) => path.basename(entry)).sort(),
  );
});

test('the Android CNG guard rejects changed input bytes before reading native templates', async (t) => {
  const { deriveAndroidBuildTemplate } = await loadVerifier();
  const manifest = JSON.parse(fs.readFileSync(provenancePath, 'utf8'));
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-cng-input-contract-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const { relativePath } of manifest.cng.inputs) {
    const target = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(repository, relativePath), target);
  }
  for (const { relativePath } of manifest.cng.inputs) {
    const target = path.join(root, relativePath);
    const original = fs.readFileSync(target);
    fs.appendFileSync(target, '\n');
    try {
      assert.throws(() => deriveAndroidBuildTemplate(root), {
        message: `Android build provenance CNG input drifted: ${relativePath}`,
      });
    } finally {
      fs.writeFileSync(target, original);
    }
  }
});
