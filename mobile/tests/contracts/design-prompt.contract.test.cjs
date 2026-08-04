const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '../../..');

test('preserves the approved master prompt and four wave addenda verbatim', () => {
  const source = fs.readFileSync(path.join(repoRoot, '.superpowers/sdd/mobile-task-2-design-prompt.md'), 'utf8');
  const pack = fs.readFileSync(path.join(repoRoot, 'docs/mobile/design/CLAUDE_DESIGN_PROMPT_PACK.md'), 'utf8');
  const master = source.match(/```text\n([\s\S]*?)\n```/)[1];
  const waves = [...source.matchAll(/^- \*\*(Dalga [1-4][^*]*)\*\* (.+)$/gm)]
    .map((match) => `- **${match[1]}** ${match[2]}`);

  assert.ok(pack.includes(master));
  assert.equal(waves.length, 4);
  for (const wave of waves) assert.ok(pack.includes(wave), wave);
  assert.ok(pack.includes('Each wave must state that accessibility review, role-matrix review, EN/TR/AR content expansion, and real-device prototype testing are required before conversion into product code.'));
});
