const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(
  path.join(root, 'tests/e2e/release-suite-manifest.json'),
  'utf8',
));
const runner = fs.readFileSync(
  path.join(root, 'scripts/run-guarded-predeploy-acceptance.sh'),
  'utf8',
);
const frontendStyles = fs.readFileSync(
  path.join(root, 'frontend/src/index.css'),
  'utf8',
);

const lightTheme = frontendStyles.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
const lightToken = (name) => {
  const value = lightTheme.match(new RegExp(`--${name}:\\s*(\\d+)\\s+(\\d+)\\s+(\\d+)\\s*;`));
  assert.ok(value, `light theme token --${name} is missing or is not an RGB triplet`);
  return value.slice(1).map(Number);
};
const composite = (foreground, background, alpha) => foreground.map((channel, index) => (
  (channel * alpha) + (background[index] * (1 - alpha))
));
const luminance = (rgb) => {
  const [red, green, blue] = rgb.map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.04045
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return (0.2126 * red) + (0.7152 * green) + (0.0722 * blue);
};
const contrast = (first, second) => {
  const lighter = Math.max(luminance(first), luminance(second));
  const darker = Math.min(luminance(first), luminance(second));
  return (lighter + 0.05) / (darker + 0.05);
};

test('release manifest requires all RTL and accessibility browser journeys to pass', () => {
  const group = manifest.groups.find((candidate) => (
    candidate.phase === 'full'
      && candidate.runner === 'playwright'
      && candidate.repoRelativeFile === 'tests/e2e/accessibility-core.spec.ts'
  ));

  assert.ok(group, 'full accessibility browser group is missing');
  assert.equal(group.expectedStatus, 'passed');
  assert.deepEqual(group.criticalTags, ['a11y', 'rtl']);
  assert.deepEqual(group.fullTitlePaths, [
    'Accessibility core state contract > critical routes retain guarded state and semantic source contracts',
    'Accessibility core state contract > guarded browser axe scan covers the core route matrix when explicitly enabled',
    'Accessibility core state contract > Arabic selection drives a keyboard-safe RTL login layout in a real browser',
  ]);
});

test('guarded full rehearsal explicitly enables the loopback accessibility journey', () => {
  const source = fs.readFileSync(
    path.join(root, 'tests/e2e/accessibility-core.spec.ts'),
    'utf8',
  );

  assert.match(runner, /E2E_ENABLE_ACCESSIBILITY_CORE=1/);
  assert.match(runner, /E2E_BASE_URL="http:\/\/localhost:\$\{BACKEND_PORT\}"/);
  assert.match(runner, /--workers=1 --retries=0 --forbid-only/);
  assert.doesNotMatch(source, /\btest(?:Info)?\.skip\s*\(/);
  assert.match(source, /throw new Error\('Accessibility browser evidence/);
});

test('authenticated header keeps breadcrumb contrast on an opaque theme surface', () => {
  const headerRules = Array.from(
    frontendStyles.matchAll(/(?:\.dark\s+)?\.header-glass\s*\{([^}]*)\}/g),
    (match) => match[1],
  );

  assert.equal(headerRules.length, 2, 'light and dark header surface rules must both be explicit');
  for (const rule of headerRules) {
    assert.match(rule, /background-color:\s*rgb\(var\(--n-bg-0\)\)\s*;/);
    assert.doesNotMatch(rule, /background(?:-color)?:[^;]*\/[\s]*0?\./);
  }
});

test('light success badges retain AA text contrast on their semantic tint', () => {
  const surface = lightToken('n-panel');
  const success = lightToken('n-ok');
  const successText = lightToken('n-ok-strong');
  const tintedSurface = composite(success, surface, 0.1);

  assert.ok(
    contrast(successText, tintedSurface) >= 4.5,
    'success badge text must retain at least 4.5:1 contrast on its tinted surface',
  );
});
