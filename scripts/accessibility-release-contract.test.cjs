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
  assert.match(runner, /E2E_ENABLE_ACCESSIBILITY_CORE=1/);
  assert.match(runner, /E2E_BASE_URL="http:\/\/localhost:\$\{BACKEND_PORT\}"/);
  assert.match(runner, /--workers=1 --retries=0 --forbid-only/);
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
