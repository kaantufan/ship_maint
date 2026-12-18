const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

const reviewedVersions = Object.freeze({
  express: '4.22.3',
  'body-parser': '1.20.9',
  qs: '6.16.1',
  multer: '2.5.0',
  nodemailer: '10.1.7',
  'ip-address': '10.7.4',
  undici: '7.30.1',
  sharp: '0.35.5',
  '@xmldom/xmldom': '0.8.15',
  'proxy-addr': '2.0.8',
  dompurify: '3.5.0',
  'follow-redirects': '1.16.2',
  'source-map-js': '1.2.2',
  // GHSA-mrhx-c7xc-m3w5 has no zod 3 fix; every consumer (shared, LangChain, OpenAI, chromium-bidi) shares zod 4.
  zod: '4.6.7',
});

// Packages that left the production graph with LangChain 0.3 stay pinned by override if they return.
const reviewedWhenPresent = Object.freeze({
  'js-yaml': '4.3.2',
});

// Bull Board already uses a separate Express 5 / body-parser 2 dependency branch.
const retainedParallelVersions = Object.freeze({
  express: ['5.2.1'],
  'body-parser': ['2.4.0'],
});

function assertReviewedCopies(packages, name, version) {
  const copies = Object.entries(packages).filter(([entry]) => entry.endsWith(`/node_modules/${name}`)
    || entry === `node_modules/${name}`);
  assert.ok(copies.length > 0, `${name} must remain present in the dependency graph`);
  const allowedVersions = [version, ...(retainedParallelVersions[name] || [])];
  for (const [entry, item] of copies) {
    assert.ok(allowedVersions.includes(item.version),
      `${entry} must be locked to reviewed ${name} ${allowedVersions.join(' or ')}; found ${item.version}`);
  }
  assert.equal(packages[`node_modules/${name}`]?.version, version, `${name} direct resolution must remain ${version}`);
  return copies;
}

for (const [name, version] of Object.entries(reviewedVersions)) {
  test(`${name} locks and installs only the reviewed production version`, () => {
    for (const [entry, item] of assertReviewedCopies(lock.packages, name, version)) {
      const actual = JSON.parse(readFileSync(path.join(root, entry, 'package.json'), 'utf8'));
      assert.equal(actual.version, item.version, `${entry} must actually resolve to the reviewed version`);
    }
  });
}

for (const [name, version] of Object.entries(reviewedWhenPresent)) {
  test(`${name} stays overridden to the reviewed version and any locked copy uses it`, () => {
    assert.equal(manifest.overrides[name], version);
    const copies = Object.entries(lock.packages).filter(([entry]) => entry.endsWith(`/node_modules/${name}`)
      || entry === `node_modules/${name}`);
    for (const [entry, item] of copies) {
      assert.equal(item.version, version, `${entry} must be locked to reviewed ${name} ${version}`);
    }
  });
}

test('direct dependency ranges retain the reviewed security minimum and Node floor', () => {
  for (const name of ['express', 'multer', 'nodemailer']) {
    assert.equal(manifest.dependencies[name], `^${reviewedVersions[name]}`);
    assert.equal(lock.packages[''].dependencies[name], manifest.dependencies[name]);
  }
  assert.equal(manifest.engines.node, '>=22.13.0');
});

test('security contract rejects each superseded version, including nested copies', () => {
  for (const [name, versions] of Object.entries({
    express: ['4.22.2'], 'body-parser': ['1.20.6', '1.20.8'], qs: ['6.15.2', '6.16.0'], multer: ['2.3.0', '2.4.0'],
    nodemailer: ['9.1.1', '10.0.12'], 'ip-address': ['10.4.0', '10.5.1', '10.7.0', '10.7.2', '10.7.3'], undici: ['7.29.0', '7.29.1'],
    sharp: ['0.35.4'], 'proxy-addr': ['2.0.7'], dompurify: ['3.4.13', '3.4.16', '3.4.17'],
    'follow-redirects': ['1.16.0', '1.16.1'], 'source-map-js': ['1.2.1'], zod: ['3.25.76', '4.6.5'],
  })) {
    const expected = reviewedVersions[name];
    for (const version of versions) {
      assert.throws(() => assertReviewedCopies({ [`node_modules/${name}`]: { version } }, name, expected),
        { code: 'ERR_ASSERTION' });
      assert.throws(() => assertReviewedCopies({
        [`node_modules/${name}`]: { version: expected },
        [`node_modules/parent/node_modules/${name}`]: { version },
      }, name, expected), { code: 'ERR_ASSERTION' });
    }
    assert.throws(() => assertReviewedCopies({}, name, expected), { code: 'ERR_ASSERTION' });
  }
});

test('real multer memory uploads retain whitelist and bounded-size failures', { timeout: 2_000 }, async () => {
  const multer = require('multer');
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 16 },
    fileFilter: (_req, file, callback) => {
      if (file.mimetype === 'application/pdf') callback(null, true);
      else callback(new Error('Invalid file type'));
    },
  }).single('file');

  function parseUpload(mimetype, content) {
    const boundary = 'dependency-contract-boundary';
    const body = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="manual.pdf"\r\nContent-Type: ${mimetype}\r\n\r\n${content}\r\n--${boundary}--\r\n`);
    const request = Readable.from([body]);
    request.headers = {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'content-length': String(body.length),
    };
    return new Promise((resolve, reject) => upload(request, {}, (error) => {
      if (error) reject(error);
      else resolve(request.file);
    }));
  }

  const file = await parseUpload('application/pdf', '%PDF-1.7');
  assert.equal(file.mimetype, 'application/pdf');
  assert.equal(file.buffer.toString(), '%PDF-1.7');
  assert.equal(file.size, 8);
  assert.equal(file.path, undefined);
  await assert.rejects(parseUpload('application/x-msdownload', 'executable'), /Invalid file type/);
  await assert.rejects(parseUpload('application/pdf', 'x'.repeat(17)), { code: 'LIMIT_FILE_SIZE' });
});

test('selected modules retain the backend runtime API contracts', async () => {
  const multer = require('multer');
  assert.equal(typeof multer, 'function');
  assert.equal(typeof multer.memoryStorage, 'function');
  assert.equal(typeof multer({ storage: multer.memoryStorage() }).single('file'), 'function');

  const nodemailer = require('nodemailer');
  assert.equal(typeof nodemailer.createTransport, 'function');
  const addressparser = require('nodemailer/lib/addressparser');
  assert.equal(typeof addressparser, 'function');
  assert.deepEqual(addressparser('"Maintenance, Crew" <crew@example.test>', { flatten: true }),
    [{ name: 'Maintenance, Crew', address: 'crew@example.test' }]);
  assert.deepEqual(addressparser('Crew: one@example.test, two@example.test;', { flatten: true }),
    [{ name: '', address: 'one@example.test' }, { name: '', address: 'two@example.test' }]);
  const transport = nodemailer.createTransport({ jsonTransport: true });
  const sent = await transport.sendMail({ from: 'sender@example.test', to: 'recipient@example.test', subject: 'contract', text: 'local test' });
  const message = JSON.parse(sent.message);
  assert.equal(message.subject, 'contract');
  assert.equal(message.text, 'local test');
  assert.deepEqual(message.to, [{ name: '', address: 'recipient@example.test' }]);
  assert.deepEqual(sent.envelope, { from: 'sender@example.test', to: ['recipient@example.test'] });
  transport.close();

  const { ipKeyGenerator } = require('express-rate-limit');
  assert.equal(ipKeyGenerator('192.0.2.1'), '192.0.2.1');
  assert.equal(ipKeyGenerator('2001:db8::1'), '2001:db8::/56');
  assert.equal(ipKeyGenerator('2001:db8::ffff'), ipKeyGenerator('2001:db8::1'));

  const sharp = require('sharp');
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#336699' } }).png().toBuffer();
  assert.deepEqual(await sharp(png).metadata().then(({ width, height, format }) => ({ width, height, format })), { width: 2, height: 2, format: 'png' });

  const { DOMParser } = require('@xmldom/xmldom');
  const document = new DOMParser().parseFromString('<root><item>ok</item></root>', 'application/xml');
  assert.equal(document.documentElement.firstChild.textContent, 'ok');
});
