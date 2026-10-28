const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const mobileRoot = path.resolve(__dirname, '../..');
// Every published @expo/cli (57.x through 58.x) declares zod ^3.25.76, and no zod 3 release fixes
// GHSA-mrhx-c7xc-m3w5 (fixed in 4.6.6). @expo/cli only uses zod for DevTools plugin descriptors and
// MCP CLI extension schemas through APIs that zod 4 keeps, so it shares the app's zod 4 copy instead.
const cliRoot = path.join(mobileRoot, 'node_modules/expo/node_modules/@expo/cli');
const cliRequire = createRequire(path.join(cliRoot, 'build/bin/cli'));
const plugin = {
  packageName: 'neryth-devtools-control', packageRoot: '/nonexistent/neryth-devtools-control',
  cliExtensions: {
    description: 'Neryth control', entryPoint: 'cli.js',
    commands: [{ name: 'inspect', title: 'Inspect', environments: ['cli', 'mcp'], parameters: [
      { name: 'count', type: 'number', description: 'Count' }, { name: 'label', type: 'text' }, { name: 'force', type: 'confirm' },
    ] }],
  },
};

test('@expo/cli resolves the single fixed zod 4 copy through a scoped override', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(mobileRoot, 'package.json')));
  assert.deepEqual(manifest.overrides['@expo/cli'], { zod: '$zod' });
  assert.equal(manifest.dependencies.zod, '^4.6.7');
  const lock = JSON.parse(fs.readFileSync(path.join(mobileRoot, 'package-lock.json')));
  const copies = Object.entries(lock.packages).filter(([key]) => key === 'node_modules/zod' || key.endsWith('/node_modules/zod'));
  assert.deepEqual(copies.map(([key, entry]) => [key, entry.version]), [['node_modules/zod', '4.6.7']]);
  assert.equal(lock.packages['node_modules/expo'].version, '57.0.26');
  const zodPackage = cliRequire.resolve('zod/package.json');
  assert.equal(zodPackage, path.join(mobileRoot, 'node_modules/zod/package.json'));
  assert.equal(JSON.parse(fs.readFileSync(zodPackage)).version, '4.6.7');
});

test('DevTools plugin descriptor and output schemas keep their accept/reject behaviour under zod 4', () => {
  const schema = cliRequire(path.join(cliRoot, 'build/src/start/server/DevToolsPlugin.schema.js'));
  const { DevToolsPlugin } = cliRequire(path.join(cliRoot, 'build/src/start/server/DevToolsPlugin.js'));
  assert.equal(schema.PluginSchema.safeParse(plugin).success, true);
  assert.equal(new DevToolsPlugin(plugin, mobileRoot).packageName, plugin.packageName);
  for (const invalid of [{ ...plugin, packageName: '' }, { ...plugin, packageRoot: 1 }, { ...plugin, cliExtensions: { ...plugin.cliExtensions, commands: [] } },
    { ...plugin, cliExtensions: { ...plugin.cliExtensions, commands: [{ ...plugin.cliExtensions.commands[0], environments: ['web'] }] } }]) {
    const result = schema.PluginSchema.safeParse(invalid);
    assert.equal(result.success, false);
    assert.ok(result.error.issues.length > 0);
    assert.throws(() => new DevToolsPlugin(invalid, mobileRoot), /Invalid plugin configuration/u);
  }
  const output = schema.DevToolsPluginOutputSchema.safeParse([
    { type: 'text', text: 'ok', level: 'info' }, { type: 'image', url: 'https://example.invalid/a.png' }, { type: 'audio', url: 'https://example.invalid/a.mp3', text: 'clip' },
  ]);
  assert.equal(output.success, true);
  assert.equal(output.data.length, 3);
  for (const invalid of [[{ type: 'image', url: 'not a url' }], [{ type: 'text', text: 'x', level: 'debug' }], [{ type: 'video', url: 'https://example.invalid' }]]) {
    const result = schema.DevToolsPluginOutputSchema.safeParse(invalid);
    assert.equal(result.success, false);
    assert.ok(result.error.issues.map(issue => issue.message).join(', ').length > 0);
  }
});

test('MCP CLI extension schema stays strict, typed and JSON-schema serialisable under zod 4', () => {
  const { createMCPDevToolsExtensionSchema } = cliRequire(path.join(cliRoot, 'build/src/start/server/createMCPDevToolsExtensionSchema.js'));
  const mcp = createMCPDevToolsExtensionSchema(plugin);
  assert.deepEqual(mcp.parse({ command: 'inspect', count: 2, label: 'a', force: true }), { command: 'inspect', count: 2, label: 'a', force: true });
  assert.deepEqual(mcp.parse({ command: 'inspect' }), { command: 'inspect' });
  for (const invalid of [{}, { command: 'other' }, { command: 'inspect', extra: 1 }, { command: 'inspect', count: '2' }, { command: 'inspect', force: 'yes' }]) {
    assert.equal(mcp.safeParse(invalid).success, false);
  }
  const jsonSchema = cliRequire('zod').z.toJSONSchema(mcp);
  assert.equal(jsonSchema.additionalProperties, false);
  assert.deepEqual(jsonSchema.required, ['command']);
  assert.deepEqual(jsonSchema.properties.command.enum, ['inspect']);
  assert.throws(() => createMCPDevToolsExtensionSchema({ ...plugin, cliExtensions: undefined }), /has no commands defined/u);
});
