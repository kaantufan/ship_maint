const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '../../..');

test('preserves the tracked approved master prompt and four wave addenda verbatim', () => {
  const pack = fs.readFileSync(path.join(repoRoot, 'docs/mobile/design/CLAUDE_DESIGN_PROMPT_PACK.md'), 'utf8');
  const master = pack.match(/```text\n([\s\S]*?)\n```/)?.[1];
  const waves = [...pack.matchAll(/^- \*\*(Dalga [1-4][^*]*)\*\* (.+)$/gm)]
    .map((match) => `- **${match[1]}** ${match[2]}`);
  const reviewRequirement = 'Each wave must state that accessibility review, role-matrix review, EN/TR/AR content expansion, and real-device prototype testing are required before conversion into product code.';

  assert.equal(typeof master, 'string');
  assert.equal(waves.length, 4);
  assert.ok(pack.includes(reviewRequirement));
  const approvedPayload = [master, ...waves, reviewRequirement].join('\n---\n');
  assert.equal(
    crypto.createHash('sha256').update(approvedPayload).digest('hex'),
    'cadbff9137bac9a44c03920698c0508ccb2c978ce2ab24d59bc1d9225561a7af',
  );
});
