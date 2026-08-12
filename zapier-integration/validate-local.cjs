const { spawnSync } = require('node:child_process');
const path = require('node:path');

const cli = path.join(__dirname, 'node_modules', '.bin', 'zapier-platform');
const result = spawnSync(cli, ['validate'], { cwd: __dirname, encoding: 'utf8' });
const output = `${result.stdout || ''}${result.stderr || ''}`;
process.stdout.write(output);

if (
  result.status !== 0
  || /structurally invalid|address concerns|not allowed to have the additional property/i.test(output)
) {
  process.exitCode = result.status || 1;
}
