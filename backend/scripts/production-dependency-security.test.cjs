const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));

test('selected production dependency versions are locked', () => {
  for (const [name, version] of Object.entries({
    multer: '2.3.0',
    nodemailer: '9.1.1',
    sharp: '0.35.4',
    '@xmldom/xmldom': '0.8.15',
    'js-yaml': '4.3.2',
  })) {
    assert.equal(lock.packages[`node_modules/${name}`]?.version, version, `${name} must be locked to ${version}`);
    const actual = JSON.parse(readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8'));
    assert.equal(actual.version, version, `${name} must actually resolve to the reviewed version`);
    for (const [entry, item] of Object.entries(lock.packages)) {
      if (entry.endsWith(`/node_modules/${name}`)) assert.equal(item.version, version, `${name} nested copy must not remain vulnerable`);
    }
  }
});

test('selected modules retain the backend runtime API contracts', async () => {
  const multer = require('multer');
  assert.equal(typeof multer, 'function');
  assert.equal(typeof multer.memoryStorage, 'function');
  assert.equal(typeof multer({ storage: multer.memoryStorage() }).single('file'), 'function');

  const yaml = require('js-yaml');
  assert.deepEqual(yaml.load('enabled: true\ncount: 2'), { enabled: true, count: 2 });
  assert.throws(() => yaml.load('value: !!js/function >\n  function() {}'), /unknown tag/i);

  const nodemailer = require('nodemailer');
  const transport = nodemailer.createTransport({ jsonTransport: true });
  const sent = await transport.sendMail({ from: 'sender@example.test', to: 'recipient@example.test', subject: 'contract', text: 'local test' });
  assert.equal(JSON.parse(sent.message).subject, 'contract');

  const sharp = require('sharp');
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#336699' } }).png().toBuffer();
  assert.deepEqual(await sharp(png).metadata().then(({ width, height, format }) => ({ width, height, format })), { width: 2, height: 2, format: 'png' });

  const { DOMParser } = require('@xmldom/xmldom');
  const document = new DOMParser().parseFromString('<root><item>ok</item></root>', 'application/xml');
  assert.equal(document.documentElement.firstChild.textContent, 'ok');
});
