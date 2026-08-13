const path = require('node:path');
const { createAppHandler } = require('zapier-platform-core');

async function main() {
  const validate = createAppHandler(path.join(__dirname, 'index.js'));
  const result = await validate({
    command: 'validate',
    bundle: {},
    calledFromCli: true,
  });
  const errors = result?.results;

  if (result?.status !== 'SUCCESS' || !Array.isArray(errors) || errors.length !== 0) {
    process.stderr.write('Zapier schema validation failed.\n');
    process.exitCode = 1;
    return;
  }

  process.stdout.write('ZAPIER_SCHEMA_VALID errors=0\n');
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'Zapier schema validation failed.'}\n`);
  process.exitCode = 1;
});
