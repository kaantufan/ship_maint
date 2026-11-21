import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { redactEvidence, redactEvidenceFile, validateRedactedEvidence } from './redact-evidence.mjs';

function assertWellFormedUiXml(xml) {
  const xmlSpace = (character) => character === ' ' || character === '\t' || character === '\r' || character === '\n';
  const onlyXmlSpace = (value) => [...value].every(xmlSpace);
  const illegalXmlCharacter = (value) => [...value].some((character) => {
    const codePoint = character.codePointAt(0);
    return !(codePoint === 0x9 || codePoint === 0xa || codePoint === 0xd
      || (codePoint >= 0x20 && codePoint <= 0xd7ff)
      || (codePoint >= 0xe000 && codePoint <= 0xfffd)
      || (codePoint >= 0x10000 && codePoint <= 0x10ffff));
  });
  const nameStart = (character) => /^[A-Za-z_\p{ID_Start}]$/u.test(character || '');
  const nameCharacter = (character) => /^[A-Za-z0-9_.\-\p{ID_Continue}]$/u.test(character || '');
  const validName = (name) => {
    const parts = name.split(':');
    return parts.length <= 2 && parts.every((part) => part.length > 0
      && nameStart(part[0]) && [...part.slice(1)].every(nameCharacter));
  };
  const assertEntities = (value) => {
    let offset = 0;
    while (offset < value.length) {
      const ampersand = value.indexOf('&', offset);
      if (ampersand < 0) return;
      const semicolon = value.indexOf(';', ampersand + 1);
      assert.ok(semicolon >= 0, `unterminated XML entity in ${value}`);
      const entity = value.slice(ampersand + 1, semicolon);
      assert.ok(/^(?:amp|lt|gt|quot|apos|#[0-9]+|#x[0-9A-Fa-f]+)$/.test(entity), `invalid XML entity &${entity};`);
      if (entity.startsWith('#')) {
        const codePoint = Number.parseInt(entity.slice(2) || entity.slice(1), entity[1]?.toLowerCase() === 'x' ? 16 : 10);
        assert.ok(Number.isSafeInteger(codePoint)
          && (codePoint === 0x9 || codePoint === 0xa || codePoint === 0xd
            || (codePoint >= 0x20 && codePoint <= 0xd7ff)
            || (codePoint >= 0xe000 && codePoint <= 0x10ffff)), `illegal XML entity &${entity};`);
      }
      offset = semicolon + 1;
    }
  };
  const findTagEnd = (start) => {
    let quote = '';
    for (let offset = start + 1; offset < xml.length; offset += 1) {
      const character = xml[offset];
      if (quote) {
        if (character === quote) quote = '';
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (character === '>') {
        return offset;
      }
    }
    return -1;
  };
  const readName = (start, end) => {
    if (!nameStart(xml[start])) return undefined;
    let offset = start + 1;
    while (offset < end && (nameCharacter(xml[offset]) || xml[offset] === ':')) offset += 1;
    const value = xml.slice(start, offset);
    return validName(value) ? { value, end: offset } : undefined;
  };
  const parseOpening = (start, end) => {
    const selfClosing = xml[end - 1] === '/';
    const contentEnd = selfClosing ? end - 1 : end;
    const opening = readName(start + 1, contentEnd);
    assert.ok(opening, `invalid XML opening tag near ${xml.slice(start, end + 1)}`);
    const names = new Set();
    let offset = opening.end;
    if (offset < contentEnd) {
      assert.equal(xmlSpace(xml[offset]), true, `missing XML space after opening name ${opening.value}`);
    }
    while (offset < contentEnd) {
      while (offset < contentEnd && xmlSpace(xml[offset])) offset += 1;
      if (offset === contentEnd) break;
      const attribute = readName(offset, contentEnd);
      assert.ok(attribute, `invalid XML attribute near ${xml.slice(start, end + 1)}`);
      assert.equal(names.has(attribute.value), false, `duplicate XML attribute ${attribute.value}`);
      names.add(attribute.value);
      offset = attribute.end;
      while (offset < contentEnd && xmlSpace(xml[offset])) offset += 1;
      assert.equal(xml[offset], '=', `missing XML attribute assignment for ${attribute.value}`);
      offset = offset + 1;
      while (offset < contentEnd && xmlSpace(xml[offset])) offset += 1;
      const quote = xml[offset];
      assert.ok(quote === '"' || quote === "'", `unquoted XML attribute ${attribute.value}`);
      const valueStart = offset + 1;
      offset = valueStart;
      while (offset < contentEnd && xml[offset] !== quote) {
        assert.notEqual(xml[offset], '<', `raw < in XML attribute ${attribute.value}`);
        offset += 1;
      }
      assert.ok(offset < contentEnd, `unterminated XML attribute ${attribute.value}`);
      assert.equal(illegalXmlCharacter(xml.slice(valueStart, offset)), false, `illegal XML attribute character ${attribute.value}`);
      assertEntities(xml.slice(valueStart, offset));
      offset += 1;
      if (offset < contentEnd) {
        assert.equal(xmlSpace(xml[offset]), true, `missing XML space after attribute ${attribute.value}`);
      }
    }
    assert.equal(offset, contentEnd, `trailing XML opening-tag data near ${xml.slice(start, end + 1)}`);
    return { name: opening.value, selfClosing };
  };

  const stack = [];
  let rootSeen = false;
  let rootClosed = false;
  let declarationSeen = false;
  let nonDeclarationMarkupSeen = false;
  let offset = 0;
  while (offset < xml.length) {
    if (xml[offset] !== '<') {
      const next = xml.indexOf('<', offset);
      const end = next < 0 ? xml.length : next;
      assert.equal(xml.slice(offset, end).includes(']]>'), false, 'raw ]]> in XML text');
      assert.equal(illegalXmlCharacter(xml.slice(offset, end)), false, 'illegal XML text character');
      assertEntities(xml.slice(offset, end));
      if (stack.length === 0) assert.equal(onlyXmlSpace(xml.slice(offset, end)), true, 'non-whitespace XML outside root');
      offset = end;
      continue;
    }
    if (xml.startsWith('<!--', offset)) {
      const close = xml.indexOf('-->', offset + 4);
      const comment = close < 0 ? '' : xml.slice(offset + 4, close);
      assert.ok(close >= 0 && !comment.includes('--') && !comment.endsWith('-'), 'malformed XML comment');
      assert.equal(illegalXmlCharacter(comment), false, 'illegal XML comment character');
      nonDeclarationMarkupSeen = true;
      offset = close + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', offset)) {
      const close = xml.indexOf(']]>', offset + 9);
      assert.ok(close >= 0 && stack.length > 0, 'malformed XML CDATA');
      assert.equal(illegalXmlCharacter(xml.slice(offset + 9, close)), false, 'illegal XML CDATA character');
      nonDeclarationMarkupSeen = true;
      offset = close + 3;
      continue;
    }
    if (xml.startsWith('<?', offset)) {
      const close = xml.indexOf('?>', offset + 2);
      assert.ok(close >= 0, 'unterminated XML processing instruction');
      const body = xml.slice(offset + 2, close);
      if (/^xml(?:[ \t\r\n]|$)/.test(body)) {
        assert.equal(offset, 0, 'XML declaration must start at byte zero');
        assert.equal(declarationSeen, false, 'duplicate XML declaration');
        assert.equal(nonDeclarationMarkupSeen, false, 'XML declaration must be first markup');
        assert.match(
          body,
          /^xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(['"])1\.[01]\1(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(['"])[A-Za-z][A-Za-z0-9._-]*\2)?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(['"])(?:yes|no)\3)?[ \t\r\n]*$/,
          'malformed XML declaration',
        );
        declarationSeen = true;
      } else {
        const target = /^([A-Za-z_:\p{ID_Start}][A-Za-z0-9_.:\-\p{ID_Continue}]*)(?:([ \t\r\n])[\s\S]*)?$/u.exec(body);
        assert.ok(target && validName(target[1]) && !/^xml$/i.test(target[1]), 'invalid XML PI target');
        assert.equal(illegalXmlCharacter(body), false, 'illegal XML PI character');
        nonDeclarationMarkupSeen = true;
      }
      offset = close + 2;
      continue;
    }
    assert.equal(xml.startsWith('<!', offset), false, 'unsupported XML declaration/doctype');
    const end = findTagEnd(offset);
    assert.ok(end >= 0, 'unterminated XML tag');
    const raw = xml.slice(offset, end + 1);
    if (/^<\//.test(raw)) {
      const closing = readName(offset + 2, end);
      assert.ok(closing, `invalid XML closing tag ${raw}`);
      assert.equal(onlyXmlSpace(xml.slice(closing.end, end)), true, `trailing XML closing-tag data ${raw}`);
      assert.equal(stack.pop(), closing.value, `mismatched XML closing tag ${raw}`);
      if (stack.length === 0) rootClosed = true;
    } else {
      const opening = parseOpening(offset, end);
      assert.equal(rootClosed, false, 'multiple XML roots');
      if (stack.length === 0) {
        assert.equal(rootSeen, false, 'multiple XML roots');
        rootSeen = true;
      }
      if (!opening.selfClosing) stack.push(opening.name);
      else if (stack.length === 0) rootClosed = true;
      nonDeclarationMarkupSeen = true;
    }
    offset = end + 1;
  }
  assert.equal(rootSeen, true, 'XML root is missing');
  assert.equal(rootClosed, true, 'XML root is not closed');
  assert.deepEqual(stack, [], 'XML tags were not balanced');
}

test('native UI XML keeps boolean password metadata and stays well-formed while redacting real secrets', () => {
  const secret = 'native-password-actual-secret';
  const input = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<hierarchy rotation="0">',
    '  <node index="0" text="Sign in" class="android.widget.EditText" package="com.neryth.cmms"',
    '      enabled="true" clickable="true" password="false" focused="false" bounds="[0,0][1080,120]" />',
    '  <node index="1" text="••••••••" class="android.widget.EditText" package="com.neryth.cmms"',
    '      enabled="true" clickable="true" password="true" focused="true" bounds="[0,120][1080,240]" />',
    `  <node index="2" text="secret" password="${secret}" enabled="true" />`,
    '</hierarchy>',
  ].join('\n');

  const output = redactEvidence(input, [secret]);
  validateRedactedEvidence(output, [secret]);
  assert.match(output, /password="false"/);
  assert.match(output, /password="true"/);
  assert.match(output, /password="\[REDACTED_VALUE\]"/);
  assert.doesNotMatch(output, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assertWellFormedUiXml(output);
});

test('XML boolean exemption is limited to namespace-free nodes inside a native hierarchy', () => {
  const hostileInput = [
    '<credential kind="login" password="true"/>',
    '<hierarchy password="true"/>',
    '<node password="true"/>',
    '<foo><node password="true"/></foo>',
    '<hierarchy><credential kind="login" password="true"/></hierarchy>',
    '<hierarchy><credential><node password="true"/></credential></hierarchy>',
    '<android:hierarchy><node password="true"/></android:hierarchy>',
    '<hierarchy><android:node password="true"/></hierarchy>',
    '<hierarchy xmlns="urn:hostile"><node password="true"/></hierarchy>',
    '<hierarchy><node xmlns="urn:hostile" password="true"/></hierarchy>',
    '<Hierarchy><node password="true"/></Hierarchy>',
    '<hierarchy><Node password="true"/></hierarchy>',
  ].join('\n');
  const hostileOutput = redactEvidence(hostileInput);
  assert.equal(hostileOutput, '[REDACTED_XML]');
  assert.doesNotMatch(hostileOutput, /password="(?:true|false)"/);
  assert.doesNotThrow(() => validateRedactedEvidence(hostileOutput));
  assert.throws(
    () => validateRedactedEvidence('<credential kind="login" password="true"/>'),
    /XML password metadata is outside the native hierarchy contract/,
  );

  const validNestedInput = [
    '<hierarchy rotation="0">',
    '  <node class="android.widget.FrameLayout" password="true">',
    '    <node class="android.widget.EditText" password="false"/>',
    '  </node>',
    '</hierarchy>',
  ].join('\n');
  const validNestedOutput = redactEvidence(validNestedInput);
  assert.match(validNestedOutput, /<node class="android\.widget\.FrameLayout" password="true">/);
  assert.match(validNestedOutput, /<node class="android\.widget\.EditText" password="false"\/>/);
  assertWellFormedUiXml(validNestedOutput);
});

test('large native hierarchies preserve exactly every valid node boolean without broad XML exemptions', () => {
  const nodeCount = 1_000;
  const input = [
    '<hierarchy rotation="0">',
    ...Array.from({ length: nodeCount }, (_value, index) => (
      `  <node index="${index}" class="android.widget.EditText" password="${index % 2 === 0 ? 'false' : 'true'}" />`
    )),
    '</hierarchy>',
  ].join('\n');
  const output = redactEvidence(input);
  assert.equal((output.match(/password="(?:true|false)"/g) ?? []).length, nodeCount);
  assert.doesNotMatch(output, /password="\[REDACTED_VALUE\]"/);
  assertWellFormedUiXml(output);
});

test('deep native hierarchies preserve every valid boolean with constant-depth parser metadata', () => {
  const depth = 4_096;
  const input = [
    '<hierarchy rotation="0">',
    ...Array.from({ length: depth }, (_value, index) => (
      `<node index="${index}" password="${index % 2 === 0 ? 'false' : 'true'}">`
    )),
    ...Array.from({ length: depth }, () => '</node>'),
    '</hierarchy>',
  ].join('\n');
  const output = redactEvidence(input);
  assert.equal(output, input);
  assert.equal((output.match(/password="(?:true|false)"/g) ?? []).length, depth);
  assertWellFormedUiXml(output);
});

test('namespace-qualified secret attributes invalidate XML exemptions and are redacted', () => {
  const input = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<hierarchy xmlns:auth="urn:neryth:auth" xmlns:password="urn:credential-secret">',
    '  <node password="true" auth:password="namespace-password-secret"',
    '      auth:accessToken="namespace-token-secret" xmlns:password="namespace-xml-secret" />',
    '</hierarchy>',
  ].join('\n');
  const output = redactEvidence(input);
  assert.match(output, /password="\[REDACTED_VALUE\]"/);
  assert.match(output, /auth:password="\[REDACTED_VALUE\]"/);
  assert.match(output, /auth:accessToken="\[REDACTED_VALUE\]"/);
  assert.match(output, /xmlns:password="\[REDACTED_VALUE\]"/);
  assert.doesNotMatch(output, /namespace-password-secret|namespace-token-secret|namespace-xml-secret/);
  assertWellFormedUiXml(output);
});

test('redacts every hostile multi-prefix secret suffix without entropy reliance', () => {
  const input = [
    '<hierarchy>',
    '  <node password="false" a:b:token="plainsecret" a::token="x" π:token="π-secret" :token="z"',
    '      a:b:PaSsWoRd="p" a::AUTHORIZATION="auth" />',
    '</hierarchy>',
  ].join('\n');
  const output = redactEvidence(input);
  assert.equal(output, '[REDACTED_XML]');
  const secretAttributes = [
    ['a:b:token', 'plainsecret'],
    ['a::token', 'x'],
    ['π:token', 'π-secret'],
    [':token', 'z'],
    ['a:b:PaSsWoRd', 'p'],
    ['a::AUTHORIZATION', 'auth'],
  ];
  for (const [, secret] of secretAttributes) {
    const escapedSecret = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.doesNotMatch(output, new RegExp(escapedSecret));
  }
  validateRedactedEvidence(output);

  const validUnicodePrefix = '<hierarchy><node π:token="plainsecret" password="false"/></hierarchy>';
  const validUnicodeOutput = redactEvidence(validUnicodePrefix);
  assert.match(validUnicodeOutput, /π:token="\[REDACTED_VALUE\]"/);
  assert.match(validUnicodeOutput, /password="\[REDACTED_VALUE\]"/);
  assertWellFormedUiXml(validUnicodeOutput);
});

test('XML boolean exemption fails closed for truncated, multiple-root, prefixed and suffixed fragments', () => {
  const hostileInputs = [
    '<hierarchy><node password="true"/>',
    '<hierarchy><node password="true"/></hierarchy><hierarchy><node password="false"/></hierarchy>',
    'diagnostic prefix <hierarchy><node password="true"/></hierarchy>',
    '<hierarchy><node password="false"/></hierarchy> diagnostic suffix',
    '<hierarchy><node password="true"/></hierarchy>\n<node password="false"/>',
  ];
  for (const input of hostileInputs) {
    const output = redactEvidence(input);
    assert.equal(output, '[REDACTED_XML]');
    assert.doesNotThrow(() => validateRedactedEvidence(output));
  }
});

test('XML entity-encoded attribute content is boundedly decoded and fail-safe redacted', () => {
  const input = [
    '<hierarchy rotation="0">',
    '  <node text="{&quot;token&quot;:&quot;plainsecret&quot;}"',
    '      content-desc="token&#61;plainsecret" resource-id="keep&amp;literal"',
    '      password="false" />',
    '  <node text="&#x7b;&quot;auth&#x3a;token&quot;&#x3a;&quot;hex-secret&quot;&#x7d;"',
    '      content-desc="&amp;#x7b;&amp;quot;token&amp;quot;&amp;#x3a;&amp;quot;deep-secret&amp;quot;&amp;#x7d;"',
    '      hint="&unknown;unknown-entity-secret" password="true" />',
    '</hierarchy>',
  ].join('\n');
  const output = redactEvidence(input);
  validateRedactedEvidence(output);
  for (const secret of ['plainsecret', 'hex-secret', 'deep-secret', 'unknown-entity-secret']) {
    assert.doesNotMatch(output, new RegExp(secret));
  }
  assert.match(output, /text="\[REDACTED_VALUE\]"/g);
  assert.match(output, /content-desc="\[REDACTED_VALUE\]"/g);
  assert.match(output, /password="false"/);
  assert.match(output, /password="true"/);
  assert.match(output, /resource-id="keep&amp;literal"/);
  assertWellFormedUiXml(output);
});

test('XML entity decoding applies the complete credential redaction boundary', () => {
  const uuid = '11111111-1111-4111-8111-111111111111';
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.signatureABC123';
  const highEntropy = 'AbCdEf0123456789'.repeat(4);
  const input = [
    '<hierarchy>',
    `  <node text="crew&#64;example.com" content-desc="crew&amp;#x40;example.com" password="false" />`,
    `  <node text="id-${uuid.slice(0, -1)}&#x31;" content-desc="${jwt.replaceAll('.', '&#46;')}" password="true" />`,
    `  <node text="&#x41;${highEntropy.slice(1)}" hint="Save &amp; continue" />`,
    '</hierarchy>',
  ].join('\n');
  assert.throws(
    () => validateRedactedEvidence(input),
    /XML attribute contains an unredacted credential/,
  );
  const output = redactEvidence(input);
  validateRedactedEvidence(output);
  for (const secret of [
    'crew@example.com', 'crew&#64;example.com', 'crew&amp;#x40;example.com',
    `&#x41;${highEntropy.slice(1)}`, uuid, jwt, highEntropy,
  ]) {
    assert.equal(output.includes(secret), false, secret);
  }
  assert.equal((output.match(/text="\[REDACTED_VALUE\]"/g) ?? []).length, 3);
  assert.match(output, /content-desc="\[REDACTED_VALUE\]"/);
  assert.match(output, /password="false"/);
  assert.match(output, /password="true"/);
  assert.match(output, /hint="Save &amp; continue"/);
  assertWellFormedUiXml(output);
});

test('XML entity credentials in malformed or noncanonical regions fail closed', () => {
  const uuid = '11111111-1111-4111-8111-111111111111';
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.signatureABC123';
  const cases = [
    {
      input: '<hierarchy><node text="crew&#64;example.com"',
      secrets: ['crew@example.com', 'crew&#64;example.com'],
    },
    {
      input: '<?xml version="1.0"?><hierarchy><node text="crew&#64;example.com"',
      secrets: ['crew@example.com', 'crew&#64;example.com'],
    },
    {
      input: '<hierarchy><node text="crew&64;example.com"',
      secrets: ['crew&64;example.com'],
    },
    {
      input: `<hierarchy><node ??? text="id-${uuid.slice(0, -1)}&#x31;" /></hierarchy>`,
      secrets: [uuid, `id-${uuid.slice(0, -1)}&#x31;`],
    },
    {
      input: '<hierarchy><node text="crew&#64;example.com" text="safe" /></hierarchy>',
      secrets: ['crew@example.com', 'crew&#64;example.com'],
    },
    {
      input: '<hierarchy><!-- crew&#64;example.com --></hierarchy>',
      secrets: ['crew@example.com', 'crew&#64;example.com'],
    },
    {
      input: `<hierarchy><!-- id-${uuid.slice(0, -1)}&#x31; --></hierarchy>`,
      secrets: [uuid, `id-${uuid.slice(0, -1)}&#x31;`],
    },
    {
      input: '<hierarchy>crew&#64;example.com</hierarchy>',
      secrets: ['crew@example.com', 'crew&#64;example.com'],
    },
    {
      input: `<hierarchy>${jwt.replaceAll('.', '&#46;')}</hierarchy>`,
      secrets: [jwt, jwt.replaceAll('.', '&#46;')],
    },
    {
      input: `<hierarchy><![CDATA[${jwt.replaceAll('.', '&#46;')}]]></hierarchy>`,
      secrets: [jwt, jwt.replaceAll('.', '&#46;')],
    },
    {
      input: '<!-- crew&#64;example.com -->',
      secrets: ['crew@example.com', 'crew&#64;example.com'],
    },
    {
      input: '<![CDATA[crew&#64;example.com]]>',
      secrets: ['crew@example.com', 'crew&#64;example.com'],
    },
  ];
  for (const { input, secrets } of cases) {
    assert.throws(
      () => validateRedactedEvidence(input),
      /XML entity-bearing evidence is malformed or outside the UI hierarchy contract/,
    );
    const output = redactEvidence(input);
    assert.equal(output, '[REDACTED_XML]');
    for (const secret of secrets) assert.equal(output.includes(secret), false, secret);
    assert.doesNotThrow(() => validateRedactedEvidence(output));
  }
});

test('XML entity fail-closed handling does not alter benign non-UI logs or JUnit markup', () => {
  const samples = [
    '{"message":"x < y && retry"}',
    'GET /diagnostic?query=expected<500&safe=1',
    '<testsuite name="A &amp; B"><testcase/></testsuite>',
    '<!-- A &amp; B -->',
    '<!-- A & B --><testsuite/>',
    '<testsuite><!-- A & B &unknown; --><testcase/></testsuite>',
    '<testsuite><system-out><![CDATA[A & B &unknown;]]></system-out></testsuite>',
    '<?audit A & B &unknown;?><root/>',
  ];
  for (const input of samples) {
    const output = redactEvidence(input);
    assert.equal(output, input);
    assert.doesNotThrow(() => validateRedactedEvidence(output));
  }
});

test('XML candidate classification consumes a complete Misc prolog without hiding secret elements', () => {
  const cases = [
    [
      '<!--a--><!--b--><root><token>abc</token></root>',
      '<!--a--><!--b--><root><token>[REDACTED_XML_TEXT]</token></root>',
    ],
    [
      '<!--a--><?audit safe?><!--b--><?trace x?><root><token>abc</token></root>',
      '<!--a--><?audit safe?><!--b--><?trace x?><root><token>[REDACTED_XML_TEXT]</token></root>',
    ],
    [
      '<?audit token=abc?><!--a--><?trace safe?><!--b--><root/>',
      '<?audit [REDACTED_XML_TEXT]?><!--a--><?trace safe?><!--b--><root/>',
    ],
  ];
  for (const [input, expected] of cases) {
    assert.throws(() => validateRedactedEvidence(input), /XML|credential|secret/i, input);
    const output = redactEvidence(input);
    assert.equal(output, expected, input);
    assertWellFormedUiXml(output);
    validateRedactedEvidence(output);
    assert.equal(redactEvidence(output), output, `${input} must be idempotent`);
  }

  const benign = '<!--a--><!--b--><?audit A & B?><testsuite><testcase/></testsuite>';
  assert.equal(redactEvidence(benign), benign);
  assert.doesNotThrow(() => assertWellFormedUiXml(benign));
  assert.doesNotThrow(() => validateRedactedEvidence(benign));

  for (const malformed of [
    '<!--a--><!--b--><root><token>abc</root>',
    '<!--a--><?audit safe?><root><token>abc</root>',
    '<!--a--><?xml version="1.0"?><root><token>abc</token></root>',
    '<!--a--><!--b--><root><token>abc</token></root>tail',
  ]) {
    assert.throws(() => validateRedactedEvidence(malformed), /XML|credential|secret/i, malformed);
    const output = redactEvidence(malformed);
    assert.equal(output, '[REDACTED_XML]', malformed);
    validateRedactedEvidence(output);
  }

  const largeProlog = `${'<!--x-->'.repeat(10_000)}<root><token>abc</token></root>`;
  const largeOutput = redactEvidence(largeProlog);
  assert.equal((largeOutput.match(/<!--x-->/g) ?? []).length, 10_000);
  assert.match(largeOutput, /<root><token>\[REDACTED_XML_TEXT\]<\/token><\/root>$/);
  assertWellFormedUiXml(largeOutput);
  validateRedactedEvidence(largeOutput);
  assert.equal(redactEvidence(largeOutput), largeOutput);
});

test('XML lexical names fail closed for JWT and high-entropy tokens while benign long names remain intact', async () => {
  const jwtName = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.signatureABC123';
  const hexName = 'abcdef0123456789abcdef0123456789abcdef01';
  const hostile = [
    `<${jwtName}>safe</${jwtName}>`,
    `<root ${jwtName}="safe"/>`,
    `<root ${hexName}="safe"/>`,
    `<?${jwtName} safe?><root/>`,
  ];
  for (const input of hostile) {
    assert.throws(() => validateRedactedEvidence(input), /XML|credential|secret/i, input);
    const output = redactEvidence(input);
    assert.equal(output, '[REDACTED_XML]', input);
    validateRedactedEvidence(output);
    assert.equal(redactEvidence(output), output, `${input} must be idempotent`);
  }

  for (const hexNameVariant of ['a'.repeat(40), 'A'.repeat(40), 'aB'.repeat(20)]) {
    for (const input of [
      `<${hexNameVariant}>safe</${hexNameVariant}>`,
      `<root ${hexNameVariant}="ordinary"/>`,
      `<?${hexNameVariant} safe?><root/>`,
    ]) {
      assert.throws(() => validateRedactedEvidence(input), /XML|credential|secret/i, input);
      const output = redactEvidence(input);
      assert.equal(output, '[REDACTED_XML]', input);
      assert.doesNotThrow(() => validateRedactedEvidence(output));
      assert.equal(redactEvidence(output), output);
    }
  }

  const benignName = 'diagnostic-node'.repeat(6);
  const benign = `<${benignName} ${benignName.slice(0, 20)}="safe"/>`;
  assert.equal(redactEvidence(benign), benign);
  assert.doesNotThrow(() => assertWellFormedUiXml(benign));
  assert.doesNotThrow(() => validateRedactedEvidence(benign));

  const rawJwt = `${jwtName} safe`;
  for (let index = 0; index < 32; index += 1) {
    assert.throws(() => validateRedactedEvidence(rawJwt), /JWT|credential|secret/i);
  }
  await Promise.all(Array.from({ length: 32 }, async () => {
    assert.throws(() => validateRedactedEvidence(rawJwt), /JWT|credential|secret/i);
  }));
  assert.doesNotThrow(() => validateRedactedEvidence('[REDACTED_JWT]'));
});

test('XML lexical hexadecimal names fail closed at the full universal-token bounds', () => {
  for (const name of ['f'.repeat(40), 'F'.repeat(128), 'aB'.repeat(64)]) {
    for (const input of [
      `<${name}/>`,
      `<root ${name}="ordinary"/>`,
      `<?${name}?><root/>`,
    ]) {
      assert.throws(() => validateRedactedEvidence(input), /XML|credential|secret/i, input);
      const output = redactEvidence(input);
      assert.equal(output, '[REDACTED_XML]', input);
      assert.doesNotThrow(() => validateRedactedEvidence(output));
    }
  }
});

test('strict XML redaction preserves structure across nested text, CDATA and PI boundaries', () => {
  const knownSecret = 'password123';
  const cases = [
    '<root>pass<em>word</em>123</root>',
    '<root><a>pass</a><b>word123</b></root>',
    '<root>pass<em><![CDATA[word]]></em>123</root>',
    '<root>pass<!-- benign -->word123</root>',
    '<root>pass&amp;#119;ord123</root>',
    '<root>pass&#x77;ord123</root>',
    '<root><![CDATA[token&#61;abc]]></root>',
    '<root><![CDATA[A & B token&#61;abc]]></root>',
    '<root><!-- token&#61;abc --></root>',
    '<root><!-- A & B token&#61;abc --></root>',
  ];
  for (const input of cases) {
    assert.throws(() => validateRedactedEvidence(input, [knownSecret]), /XML|Known secret/);
    const output = redactEvidence(input, [knownSecret]);
    assertWellFormedUiXml(output);
    assert.doesNotMatch(output, /password123|pass(?:&|<|!)#?119?ord123/);
    validateRedactedEvidence(output, [knownSecret]);
    assert.equal(redactEvidence(output, [knownSecret]), output, `XML output must be idempotent: ${input}`);
  }

  const parentAndChild = '<token>abc<password>def</password>ghi</token>';
  const redactedParentAndChild = redactEvidence(parentAndChild);
  assert.match(redactedParentAndChild, /^<token>\[REDACTED_XML_TEXT\]<password>\[REDACTED_XML_TEXT\]<\/password>\[REDACTED_XML_TEXT\]<\/token>$/);
  assertWellFormedUiXml(redactedParentAndChild);
  validateRedactedEvidence(redactedParentAndChild);
  assert.equal(redactEvidence(redactedParentAndChild), redactedParentAndChild);

  for (const input of [
    '<root><![CDATA[token&#61;abc]]></root>',
    '<root><![CDATA[A & B token&#61;abc]]></root>',
    '<root><![CDATA[token&amp;amp;amp;amp;#61;abc]]></root>',
  ]) {
    const encodedCdata = redactEvidence(input);
    assert.equal(encodedCdata, '<root><![CDATA[[REDACTED_XML_TEXT]]]></root>');
    assertWellFormedUiXml(encodedCdata);
    validateRedactedEvidence(encodedCdata);
    assert.equal(redactEvidence(encodedCdata), encodedCdata);
  }

  const encodedComment = redactEvidence('<root><!-- token&#61;abc --></root>');
  assert.equal(encodedComment, '<root><!--[REDACTED_XML_TEXT]--></root>');
  assertWellFormedUiXml(encodedComment);
  validateRedactedEvidence(encodedComment);
  assert.equal(redactEvidence(encodedComment), encodedComment);

  const mixedComment = redactEvidence('<root><!-- A & B token&#61;abc --></root>');
  assert.equal(mixedComment, '<root><!--[REDACTED_XML_TEXT]--></root>');
  validateRedactedEvidence(mixedComment);
  assert.equal(redactEvidence(mixedComment), mixedComment);

  for (const input of [
    '<root><!--token&amp;amp;amp;amp;#61;abc--></root>',
    '<?audit token&amp;amp;amp;amp;#61;abc?><root/>',
  ]) {
    assert.throws(() => validateRedactedEvidence(input), /XML|credential|secret/i);
    const output = redactEvidence(input);
    assert.doesNotMatch(output, /token(?:&|=|#)/);
    assertWellFormedUiXml(output);
    validateRedactedEvidence(output);
    assert.equal(redactEvidence(output), output);
  }
});

test('bounded lexical XML shadow scans late encoded credentials through large CDATA and PI payloads', () => {
  const filler = 'x'.repeat(600 * 1024);
  const cases = [
    `<root><![CDATA[${filler} token&#61;late]]></root>`,
    `<?audit ${filler} token&#61;late?><root/>`,
  ];
  for (const input of cases) {
    assert.throws(() => validateRedactedEvidence(input), /XML|credential|secret/i);
    const output = redactEvidence(input);
    assert.doesNotMatch(output, /token&#61;late|token=late/);
    assertWellFormedUiXml(output);
    validateRedactedEvidence(output);
    assert.equal(redactEvidence(output), output);
  }
});

test('lexical XML shadow accepts long zero-padded numeric references without an unbounded lookahead', () => {
  const decimalReference = `&#${'0'.repeat(64)}61;`;
  const hexReference = `&#x${'0'.repeat(64)}3D;`;
  for (const input of [
    `<root><![CDATA[token${decimalReference}abc]]></root>`,
    `<root><!--token${hexReference}abc--></root>`,
    `<?audit token${hexReference}abc?><root/>`,
  ]) {
    assert.throws(() => validateRedactedEvidence(input), /XML|credential|secret/i);
    const output = redactEvidence(input);
    assert.doesNotMatch(output, /token(?:&|=|#)/);
    assertWellFormedUiXml(output);
    validateRedactedEvidence(output);
    assert.equal(redactEvidence(output), output);
  }
});

test('lexical XML shadow fails closed when entity decoding reaches its bounded depth', () => {
  const encodedEquals = (layers) => `&${'amp;'.repeat(layers)}#61;`;
  for (const [kind, source] of [
    ['CDATA', (value) => `<root><![CDATA[token${value}abc]]></root>`],
    ['comment', (value) => `<root><!--token${value}abc--></root>`],
    ['PI', (value) => `<?audit token${value}abc?><root/>`],
  ]) {
    for (const layers of [3, 4, 5, 6]) {
      const input = source(encodedEquals(layers));
      assert.throws(() => validateRedactedEvidence(input), /XML|credential|secret/i, `${kind}/${layers}`);
      const output = redactEvidence(input);
      assert.doesNotMatch(output, /token(?:&|=|#)/, `${kind}/${layers}`);
      assertWellFormedUiXml(output);
      validateRedactedEvidence(output);
      assert.equal(redactEvidence(output), output, `${kind}/${layers} must be idempotent`);
    }
  }
});

test('XML processing instructions redact only data and preserve their target', () => {
  const cases = [
    ['<?audit token=abc?><root/>', '<?audit [REDACTED_XML_TEXT]?><root/>'],
    ['<?audit authorization: bearer abc?><root/>', '<?audit [REDACTED_XML_TEXT]?><root/>'],
    ['<?token abc?><root/>', '<?token [REDACTED_XML_TEXT]?><root/>'],
    ['<?password true?><root/>', '<?password [REDACTED_XML_TEXT]?><root/>'],
    ['<?auth:token plainsecret?><root/>', '<?auth:token [REDACTED_XML_TEXT]?><root/>'],
    ['<?audit token&#61;abc?><root/>', '<?audit [REDACTED_XML_TEXT]?><root/>'],
    ['<?audit A & B token&#61;abc?><root/>', '<?audit [REDACTED_XML_TEXT]?><root/>'],
    ['<?token [REDACTED_XML_TEXT]-suffix?><root/>', '<?token [REDACTED_XML_TEXT]?><root/>'],
    ['<root>authorization: bearer abc</root>', '<root>[REDACTED_XML_TEXT]</root>'],
  ];
  for (const [input, expected] of cases) {
    assert.throws(() => validateRedactedEvidence(input), /XML|credential|secret/i);
    const output = redactEvidence(input);
    assert.equal(output, expected);
    assertWellFormedUiXml(output);
    validateRedactedEvidence(output);
    assert.equal(redactEvidence(output), output);
  }

  for (const input of [
    '<?audit A & B?><root/>',
    '<?ns:a safe?><root/>',
  ]) {
    assert.equal(redactEvidence(input), input);
    assert.doesNotThrow(() => assertWellFormedUiXml(input));
    assert.doesNotThrow(() => validateRedactedEvidence(input));
  }

  const malformed = ['<?xml?><root/>', '<?audit token=abc?><root></root', '<root><a></root>'];
  for (const input of malformed) {
    assert.throws(() => validateRedactedEvidence(input), /XML|credential|secret/i, input);
    const output = redactEvidence(input);
    assert.equal(output, '[REDACTED_XML]', input);
    assert.doesNotThrow(() => validateRedactedEvidence(output));
  }

  for (const malformedXml of [
    '<root token="[REDACTED_VALUE]"',
    '<root token="[REDACTED_VALUE]\'>',
    '<root></other>',
    '<root/><other/>',
    '<root>&unknown;</root>',
    '<root a="x"b="y"/>',
    '<?xml version="1.0"encoding="UTF-8"?><root/>',
    '<?xml\u00a0version="1.0"?><root/>',
    '<root\u00a0a="x"/>',
    '<?audit\u00a0safe?><root/>',
    '<root safe="x\u0001y"/>',
    '<root>safe\u000Btext</root>',
    '<root><!--safe\u0001data--></root>',
    '<root><!--safe---></root>',
  ]) {
    assert.throws(() => assertWellFormedUiXml(malformedXml), /XML|root|tag|entity|attribute/i, malformedXml);
  }

  const legalDeclarations = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><root/>',
    '<?xml version="1.0" standalone="yes"?><root/>',
    "<?xml version='1.1' encoding='UTF-8'?><root/>",
  ];
  for (const input of legalDeclarations) {
    assert.equal(redactEvidence(input), input);
    assert.doesNotThrow(() => validateRedactedEvidence(input));
    assert.equal(redactEvidence(input), redactEvidence(input));
  }
  for (const input of [
    '<?xml version="2.0"?><root/>',
    '<?xml encoding="UTF-8" version="1.0"?><root/>',
    '<?xml version="1.0" version="1.1"?><root/>',
    '<?xml version="1.0" token="plainsecret"?><root/>',
    ' <?xml version="1.0"?><root/>',
    '<?xml\u00a0version="1.0"?><root/>',
    '<root\u00a0a="x"/>',
    '<root a="x"b="y"/>',
    '<?xml version="1.0"encoding="UTF-8"?><root/>',
    '<root>safe]]>text</root>',
    '<root>safe\u0000text</root>',
    '<root>safe\u000Btext</root>',
    '<root><!--safe\u0001data--></root>',
    '<root><!--safe---></root>',
    '<?audit\u00a0safe?><root/>',
  ]) {
    assert.throws(() => validateRedactedEvidence(input), /XML|credential|secret/i, input);
    assert.equal(redactEvidence(input), '[REDACTED_XML]', input);
  }
  for (const input of [
    '<root safe="x\u0001y"/>',
    '<root safe="x<y"/>',
    '<root safe="<"/>',
  ]) {
    assert.throws(() => validateRedactedEvidence(input), /XML|credential|secret/i, input);
    const output = redactEvidence(input);
    assert.equal(output, '<root safe="[REDACTED_VALUE]"/>', input);
    assert.doesNotThrow(() => assertWellFormedUiXml(output));
    assert.doesNotThrow(() => validateRedactedEvidence(output));
  }
});

test('XML candidate known secrets never cross markup boundaries', () => {
  const input = '<root>abc</root>';
  const output = redactEvidence(input, ['abc</root>']);
  assert.equal(output, '[REDACTED_XML]');
  validateRedactedEvidence(output, ['abc</root>']);
  assert.equal(redactEvidence(output, ['abc</root>']), output);

  const structured = '<root>authorization: bearer abc</root>';
  const structuredOutput = redactEvidence(structured, ['authorization: bearer abc</root>']);
  assert.equal(structuredOutput, '<root>[REDACTED_XML_TEXT]</root>');
  assertWellFormedUiXml(structuredOutput);
  validateRedactedEvidence(structuredOutput, ['authorization: bearer abc</root>']);

  const safeLongName = `<testsuite><${'diagnostic-node'.repeat(6)} /></testsuite>`;
  assert.equal(redactEvidence(safeLongName), safeLongName);
  assertWellFormedUiXml(safeLongName);
  assert.doesNotThrow(() => validateRedactedEvidence(safeLongName));
});

test('strict XML parser fails closed at a bounded element budget without retaining a hostile tree', () => {
  const childCount = 50_001;
  const input = `<root>${'<item/>'.repeat(childCount)}</root>`;
  assert.throws(() => validateRedactedEvidence(input), /XML evidence exceeds|XML/);
  const output = redactEvidence(input);
  assert.equal(output, '[REDACTED_XML]');
  assert.doesNotThrow(() => validateRedactedEvidence(output));
  assert.equal(redactEvidence(output), output);
});

test('redacts qualified, escaped and property-path secret keys without changing delimiters', () => {
  const input = [
    '{"auth:token":"plainsecret","a:b:token":"colon-secret","a::token":"double-colon-secret",',
    ' "π:token":"unicode-prefix-secret",":password":"malformed-prefix-secret",',
    ' "pass\\u0077ord":"unicode-escaped-secret","auth\\u003Atoken":"escaped-suffix-secret",',
    ' "broken\\u00ZZ":"malformed-escape-secret","safe":"keep"}',
    String.raw`{'auth:token':'plainsecret','a:b:token':'single-colon-secret','a::PaSsWoRd':'single-case-secret','broken\q':'malformed-single-secret','safe':'keep'}`,
    '?auth:token=plainsecret&a:b:token=colon-query-secret&π:token=unicode-query-secret',
    '&:password=malformed-query-secret&pass%77ord=encoded-password-secret&auth%3Atoken=encoded-suffix-secret',
    '&pass%2577ord=double-encoded-password-secret&bad%ZZ=malformed-percent-secret&safe=keep&safe%20key=keep',
    'credentials.password = plainsecret',
    'session.refresh_token=refresh-property-secret',
    'obj?.password=optional-property-secret',
    'κ.password=unicode-property-secret',
    'obj.κ.password=unicode-final-property-secret',
    'obj?.[password]=optional-bracket-property-secret',
    'obj?.["password"]="optional-quoted-bracket-property-secret"',
    "obj?.['password']='optional-single-bracket-property-secret'",
    'config[password]=bracket-property-secret',
    'config["password"]="quoted-bracket-property-secret"',
    "config['password']='single-quoted-bracket-property-secret'",
    'safe.path = keep',
    '{"message":"{\\"password\\":\\"plainsecret\\"}"}',
    String.raw`payload={\"password\":\"plainsecret\"}`,
    '?payload=%7B%22password%22%3A%22plainsecret%22%7D',
  ].join('\n');

  const output = redactEvidence(input);
  validateRedactedEvidence(output);
  for (const secret of [
    'plainsecret', 'colon-secret', 'double-colon-secret', 'unicode-prefix-secret', 'malformed-prefix-secret',
    'unicode-escaped-secret', 'escaped-suffix-secret', 'malformed-escape-secret', 'single-colon-secret',
    'single-case-secret', 'malformed-single-secret', 'colon-query-secret', 'unicode-query-secret',
    'malformed-query-secret', 'encoded-password-secret', 'encoded-suffix-secret', 'double-encoded-password-secret',
    'malformed-percent-secret', 'refresh-property-secret', 'optional-property-secret', 'unicode-property-secret',
    'unicode-final-property-secret', 'optional-bracket-property-secret',
    'optional-quoted-bracket-property-secret', 'optional-single-bracket-property-secret', 'bracket-property-secret',
    'quoted-bracket-property-secret', 'single-quoted-bracket-property-secret',
  ]) {
    assert.doesNotMatch(output, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), secret);
  }
  assert.match(output, /"auth:token":"\[REDACTED_JSON\]"/);
  assert.match(output, /"pass\\u0077ord":"\[REDACTED_JSON\]"/);
  assert.match(output, /'auth:token':'\[REDACTED_OBJECT\]'/);
  assert.match(output, /\?auth:token=\[REDACTED_QUERY\]/);
  assert.match(output, /pass%77ord=\[REDACTED_QUERY\]/);
  assert.match(output, /auth%3Atoken=\[REDACTED_QUERY\]/);
  assert.match(output, /safe=keep/);
  assert.match(output, /safe%20key=keep/);
  assert.match(output, /credentials\.password = \[REDACTED_PROPERTY\]/);
  assert.match(output, /obj\?\.password=\[REDACTED_PROPERTY\]/);
  assert.match(output, /κ\.password=\[REDACTED_PROPERTY\]/);
  assert.match(output, /obj\.κ\.password=\[REDACTED_PROPERTY\]/);
  assert.match(output, /obj\?\.\[password\]=\[REDACTED_PROPERTY\]/);
  assert.match(output, /obj\?\.\["password"\]="\[REDACTED_PROPERTY\]"/);
  assert.match(output, /obj\?\.\['password'\]='\[REDACTED_PROPERTY\]'/);
  assert.match(output, /config\[password\]=\[REDACTED_PROPERTY\]/);
  assert.match(output, /config\["password"\]="\[REDACTED_PROPERTY\]"/);
  assert.match(output, /safe\.path = keep/);

  const outerJson = JSON.parse(redactEvidence('{"auth:token":"secret","safe":"keep"}'));
  assert.equal(outerJson.safe, 'keep');
  const nestedJson = JSON.parse(output.split('\n').find((line) => line.startsWith('{"message"')));
  assert.equal(nestedJson.message, '{"password":"[REDACTED_JSON]"}');
  const encodedPayload = new URL(`https://redaction.invalid/${output.split('\n').at(-1)}`).searchParams.get('payload');
  assert.equal(encodedPayload, '{"password":"[REDACTED_JSON]"}');
});

test('malformed property brackets do not hide later secret assignments', () => {
  const input = [
    'safe[unterminated',
    'credentials.password=plainsecret',
    'safe["unterminated',
    'session.refresh_token=refresh-secret',
    'safe[unterminated credentials.password=second-secret',
    'safe["a=b"].password=quoted-bracket-prefix-secret',
  ].join('\n');
  const output = redactEvidence(input);
  validateRedactedEvidence(output);
  assert.match(output, /credentials\.password=\[REDACTED_PROPERTY\]/g);
  assert.match(output, /session\.refresh_token=\[REDACTED_PROPERTY\]/g);
  assert.doesNotMatch(output, /plainsecret|refresh-secret|second-secret|quoted-bracket-prefix-secret/);
  assert.match(output, /safe\["a=b"\]\.password=\[REDACTED_PROPERTY\]/);
});

test('redacts primitive and compound JSON/object secret values while preserving safe syntax', () => {
  const jsonInput = '{"password":123456,"a:b:token":true,"π:refresh_token":null,'
    + '"challenge_token":987654,"nested":{"password":{"value":"secret"}},"safe":"keep",'
    + '"items":[{"auth:token":false}]}';
  const jsonOutput = redactEvidence(jsonInput);
  validateRedactedEvidence(jsonOutput);
  const json = JSON.parse(jsonOutput);
  assert.equal(json.password, '[REDACTED_JSON]');
  assert.equal(json['a:b:token'], '[REDACTED_JSON]');
  assert.equal(json['π:refresh_token'], '[REDACTED_JSON]');
  assert.equal(json.challenge_token, '[REDACTED_JSON]');
  assert.equal(json.nested.password, '[REDACTED_JSON]');
  assert.equal(json.items[0]['auth:token'], '[REDACTED_JSON]');
  assert.equal(json.safe, 'keep');

  const objectOutput = redactEvidence(
    "{'password':123456,'a:b:token':true,'refresh_token':null,'nested':{'password':[1,2,3]},'safe':'keep'}",
  );
  assert.match(objectOutput, /'password':'\[REDACTED_OBJECT\]'/);
  assert.match(objectOutput, /'a:b:token':'\[REDACTED_OBJECT\]'/);
  assert.match(objectOutput, /'refresh_token':'\[REDACTED_OBJECT\]'/);
  assert.match(objectOutput, /'nested':\{'password':'\[REDACTED_OBJECT\]'\}/);
  assert.match(objectOutput, /'safe':'keep'/);

  const escapedOutput = redactEvidence(String.raw`payload={\"password\":123,\"safe\":true}`);
  assert.match(escapedOutput, /payload=\{\\"password\\":\\"\[REDACTED_JSON\]\\",\\"safe\\":true\}/);
  const escapedCompoundOutput = redactEvidence(
    String.raw`payload={\"password\":{\"nested\":\"compound-secret\"},\"items\":[{\"token\":\"array-secret\"}]}`,
  );
  assert.match(escapedCompoundOutput, /payload=\{\\"password\\":\\"\[REDACTED_JSON\]\\",\\"items\\":\[\{\\"token\\":\\"\[REDACTED_JSON\]\\"\}\]\}/);
  assert.doesNotMatch(escapedCompoundOutput, /compound-secret|array-secret/);
  const encodedOutput = redactEvidence('?payload=%7B%22auth%3Atoken%22%3Afalse%7D');
  assert.equal(
    decodeURIComponent(encodedOutput.slice('?payload='.length)),
    '{"auth:token":"[REDACTED_JSON]"}',
  );
});

test('boundedly redacts nested JSON-string and query encodings without leaking at the depth limit', () => {
  const base = JSON.stringify({ password: 'plainsecret', safe: 'keep' });
  for (const depth of [2, 3]) {
    let input = base;
    for (let index = 0; index < depth; index += 1) input = JSON.stringify(input);
    const output = redactEvidence(input);
    validateRedactedEvidence(output);
    assert.doesNotMatch(output, /plainsecret/);
    let observed = JSON.parse(output);
    for (let index = 0; index < depth; index += 1) observed = JSON.parse(observed);
    assert.equal(observed.password, '[REDACTED_JSON]');
    assert.equal(observed.safe, 'keep');
  }

  let beyondLimit = base;
  for (let index = 0; index < 7; index += 1) beyondLimit = JSON.stringify(beyondLimit);
  const boundedOutput = redactEvidence(beyondLimit);
  validateRedactedEvidence(boundedOutput);
  assert.doesNotMatch(boundedOutput, /plainsecret/);
  assert.doesNotThrow(() => JSON.parse(boundedOutput));

  for (const depth of [1, 2, 3]) {
    let encoded = base;
    for (let index = 0; index < depth; index += 1) encoded = encodeURIComponent(encoded);
    const output = redactEvidence(`?payload=${encoded}&safe=keep`);
    validateRedactedEvidence(output);
    const payload = new URL(`https://redaction.invalid/${output}`).searchParams.get('payload');
    let decoded = payload;
    for (let index = 0; index < depth; index += 1) decoded = decodeURIComponent(decoded);
    const observed = JSON.parse(decoded);
    assert.equal(observed.password, '[REDACTED_JSON]');
    assert.equal(observed.safe, 'keep');
  }
  assert.equal(redactEvidence('?safe=%25&keep=1'), '?safe=%25&keep=1');
  const malformed = redactEvidence('?payload=%7B%22password%22%3A%22bad%ZZ%22%7D&safe=keep');
  assert.match(malformed, /payload=\[REDACTED_QUERY\]&safe=keep/);
  assert.doesNotMatch(malformed, /bad/);

  for (const depth of [1, 2, 3, 4]) {
    let encoded = depth === 1 ? 'x#token=plainsecret' : 'https://redaction.invalid/cb#access_token=plainsecret';
    for (let index = 0; index < depth; index += 1) encoded = encodeURIComponent(encoded);
    const output = redactEvidence(`?next=${encoded}&safe=keep`);
    validateRedactedEvidence(output);
    assert.doesNotMatch(output, /plainsecret/);
    assert.match(output, /safe=keep/);
  }
  const rawNestedQuery = redactEvidence('?next=?token=plainsecret&safe=keep');
  assert.equal(rawNestedQuery, '?next=?token=[REDACTED_QUERY]&safe=keep');
  let deeplyNestedQuery = 'token=plainsecret';
  for (let index = 0; index < 6; index += 1) deeplyNestedQuery = `?next=${deeplyNestedQuery}`;
  const boundedNestedQuery = redactEvidence(`?next=${deeplyNestedQuery}&safe=keep`);
  validateRedactedEvidence(boundedNestedQuery);
  assert.doesNotMatch(boundedNestedQuery, /plainsecret/);
});

test('known secrets are redacted through bounded JSON and URL encodings in arbitrary context', () => {
  const jsonCases = [
    ['quote', 'abc"defg'],
    ['backslash', String.raw`abc\defg`],
    ['newline', 'abc\ndefg'],
  ];
  for (const [label, secret] of jsonCases) {
    const input = JSON.stringify({ message: secret, safe: 'keep' });
    assert.throws(() => validateRedactedEvidence(input, [secret]), /Known secret remained/);
    const output = redactEvidence(input, [secret]);
    assert.equal(output, '{"message":"[REDACTED_KNOWN_SECRET]","safe":"keep"}', label);
    assert.equal(JSON.parse(output).safe, 'keep', label);
    validateRedactedEvidence(output, [secret]);
    assert.equal(redactEvidence(output, [secret]), output, `${label} output must be byte-idempotent`);
  }

  const querySecret = 'abc/defg';
  const queryInput = '?message=abc%252Fdefg&safe=keep';
  assert.throws(() => validateRedactedEvidence(queryInput, [querySecret]), /Known secret remained/);
  const queryOutput = redactEvidence(queryInput, [querySecret]);
  assert.equal(queryOutput, '?message=[REDACTED_KNOWN_SECRET]&safe=keep');
  validateRedactedEvidence(queryOutput, [querySecret]);
  assert.equal(redactEvidence(queryOutput, [querySecret]), queryOutput);
});

test('redaction markers remain atomic and byte-idempotent across evidence formats', () => {
  const cases = [
    [
      'property',
      'ctx.auth.realm.token=[REDACTED_PROPERTY]',
    ],
    [
      'bracket property',
      'config[password]=[REDACTED_PROPERTY]',
    ],
    [
      'JSON',
      '{"password":"[REDACTED_JSON]"}',
    ],
    [
      'object',
      "{'password':'[REDACTED_OBJECT]'}",
    ],
    [
      'query',
      '?token=[REDACTED_QUERY]',
    ],
    [
      'XML',
      '<hierarchy><node password="false" text="[REDACTED_VALUE]"/></hierarchy>',
    ],
  ];
  for (const [label, input] of cases) {
    const output = redactEvidence(input);
    assert.equal(output, input, `${label} marker should remain unchanged`);
    validateRedactedEvidence(output);
    assert.equal(redactEvidence(output), output, `${label} output must be byte-idempotent`);
  }

  const knownSecretInput = 'ctx.auth.realm.token=lowvalue safe=ok';
  const knownSecretOutput = redactEvidence(knownSecretInput, ['lowvalue']);
  assert.equal(knownSecretOutput, 'ctx.auth.realm.token=[REDACTED_KNOWN_SECRET] safe=ok');
  assert.equal(redactEvidence(knownSecretOutput, ['lowvalue']), knownSecretOutput);
  validateRedactedEvidence(knownSecretOutput, ['lowvalue']);
});

test('validator rejects low-entropy secret-key values in every supported syntax', () => {
  const rawCases = [
    '{"token":"abc"}',
    '{token: abc}',
    '?token=abc',
    'ctx.token=abc',
    '<root token="abc"/>',
    '<hierarchy><node auth:token="abc"/></hierarchy>',
  ];
  for (const input of rawCases) {
    assert.throws(() => validateRedactedEvidence(input), /secret|credential/i, input);
    const output = redactEvidence(input);
    validateRedactedEvidence(output);
    assert.equal(redactEvidence(output), output, `redacted output must be idempotent: ${input}`);
  }

  const validUiXml = '<hierarchy><node password="false"/></hierarchy>';
  assert.doesNotThrow(() => validateRedactedEvidence(validUiXml));
  assert.equal(redactEvidence(validUiXml), validUiXml);
});

test('marker-looking secret values cannot hide a suffix', () => {
  const rawCases = [
    'token=[REDACTED_FAKE]lowvalue',
    '{token: [REDACTED_FAKE]lowvalue}',
    'ctx.token=[REDACTED_FAKE]lowvalue',
    'token=[REDACTED_VALUE]-real-secret',
  ];
  for (const input of rawCases) {
    assert.throws(() => validateRedactedEvidence(input), /secret|credential/i, input);
    const output = redactEvidence(input);
    assert.doesNotMatch(output, /lowvalue|real-secret/);
    validateRedactedEvidence(output);
    assert.equal(redactEvidence(output), output, `spoof output must be idempotent: ${input}`);
  }

  for (const input of [
    'token=[REDACTED_VALUE]',
    '{token: [REDACTED_VALUE]}',
    'ctx.token=[REDACTED_PROPERTY]',
  ]) {
    assert.doesNotThrow(() => validateRedactedEvidence(input));
    assert.equal(redactEvidence(input), input);
  }
});

test('known-secret matching covers bounded standard and URL-safe base64 variants', () => {
  const cases = [
    ['password123', 'cGFzc3dvcmQxMjM'],
    ['~~~????', 'fn5-Pz8_Pw'],
  ];
  for (const [secret, encoded] of cases) {
    assert.throws(() => validateRedactedEvidence(`message=${encoded}`, [secret]), /Known secret/);
    const output = redactEvidence(`message=${encoded}`, [secret]);
    assert.equal(output, 'message=[REDACTED_KNOWN_SECRET]');
    validateRedactedEvidence(output, [secret]);
    assert.equal(redactEvidence(output, [secret]), output);
  }
});

test('nonmatching deep property chains remain bounded and structurally unchanged', () => {
  const input = `${'a.'.repeat(16_384)}safe`;
  assert.equal(redactEvidence(input), input);
});

test('repeated malformed property brackets recover in linear time without hiding later data', () => {
  const input = `${'a['.repeat(16_384)}safe\ncredentials.password=bracket-recovery-secret`;
  const output = redactEvidence(input);
  assert.match(output, /credentials\.password=\[REDACTED_PROPERTY\]/);
  assert.doesNotMatch(output, /bracket-recovery-secret/);
  const newline = input.indexOf('\n');
  assert.equal(output.slice(0, newline), input.slice(0, newline));
});

test('unterminated escaped JSON strings do not trigger repeated suffix rescans', () => {
  const input = '{"safe":"' + '\\"'.repeat(32_768) + 'x\ncredentials.password=escaped-quote-recovery-secret';
  const output = redactEvidence(input);
  assert.match(output, /credentials\.password=\[REDACTED_PROPERTY\]/);
  assert.doesNotMatch(output, /escaped-quote-recovery-secret/);
});

test('structured redactor removes headers, JSON, query, Prisma and multiline credentials', () => {
  const secret = 'ExactSecretAa1!_0123456789';
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJtb2JpbGUtdGVzdCJ9.abcdefghijklmnopqrstuvwxyz0123456789ABCDE';
  const input = [
    `Authorization: Bearer ${jwt}`,
    `{"password" : "${secret}", "accessToken":"${jwt}"}`,
    `Prisma error data: { refresh_token = '${secret}' }`,
    `https://neryth.local/upload?cap=${encodeURIComponent(secret)}&expires=1`,
    `secret:\n  "${secret}"`,
    `Bearer ${jwt}`,
    'Authorization: Bearer= aaa.bbb.ccc',
    'password":"SecretAa1!',
    'accessToken":"aaa.bbb.ccc"',
    'PrismaClientKnownRequestError metadata={"refreshToken":"aaa.bbb.ccc"}',
    'https://neryth.local/upload?signature=aaa.bbb.ccc&token=SecretAa1!',
    `/private/tmp/neryth-mobile-e2e.${'a'.repeat(32)}/storage`,
    'backend/src/__tests__/integration/mobile-push-revocation.postgres.test.ts',
  ].join('\n');
  const output = redactEvidence(input, [secret, 'aaa.bbb.ccc', 'SecretAa1!']);
  validateRedactedEvidence(output, [secret, 'aaa.bbb.ccc', 'SecretAa1!']);
  assert.doesNotMatch(output, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(output, /eyJhbGci/);
  assert.doesNotMatch(output, /aaa\.bbb\.ccc|SecretAa1!/);
  assert.match(output, new RegExp(`${'a'.repeat(32)}/storage`));
  assert.doesNotMatch(output, /mobile-push-revocation\.postgres\.test\.ts/);
  assert.match(output, /REDACTED/);
});

test('redaction preserves hash-bound mobile and shared source inventory identifiers', () => {
  const identity = {
    commit: 'a'.repeat(40),
    tree: 'e'.repeat(40),
    pgImage: `sha256:${'f'.repeat(64)}`,
    redisImage: `sha256:${'1'.repeat(64)}`,
    files: [
      { path: 'mobile/scripts/verify-e2e-release-boundary.cjs', bytes: 1, mode: '644', sha256: 'b'.repeat(64) },
      { path: 'mobile/src/app/(tabs)/index.tsx', bytes: 2, mode: '644', sha256: 'c'.repeat(64) },
      { path: 'shared/types/mobile/contracts.ts', bytes: 3, mode: '755', sha256: 'd'.repeat(64) },
    ],
  };
  const canonical = (value) => JSON.stringify(value, (_key, nested) => {
    if (!nested || Array.isArray(nested) || typeof nested !== 'object') return nested;
    return Object.fromEntries(Object.entries(nested).sort(([left], [right]) => left.localeCompare(right)));
  });
  const sourceSha256 = crypto.createHash('sha256').update(canonical(identity)).digest('hex');
  const input = JSON.stringify({ ...identity, sourceSha256 });
  const safeIdentifiers = new Set([
    identity.commit, identity.tree, sourceSha256,
    ...identity.files.map((file) => file.sha256),
    identity.pgImage.slice('sha256:'.length), identity.redisImage.slice('sha256:'.length),
  ]);
  const output = redactEvidence(input, [], new Set(identity.files.map((file) => file.path)), safeIdentifiers);
  assert.equal(output, input);
  assert.doesNotMatch(output, /REDACTED/);
  const { sourceSha256: observedHash, ...observedIdentity } = JSON.parse(output);
  assert.equal(crypto.createHash('sha256').update(canonical(observedIdentity)).digest('hex'), observedHash);
});

test('redaction does not trust arbitrary path-shaped high entropy outside an inventory path field', () => {
  const secretPath = `mobile/${'AbCdEf0123456789'.repeat(4)}/credential`;
  const legitimatePath = 'mobile/scripts/verify-e2e-release-boundary.cjs';
  const output = redactEvidence(JSON.stringify({
    path: legitimatePath,
    diagnostic: secretPath,
  }), [], new Set([legitimatePath]));
  validateRedactedEvidence(output, [], new Set([legitimatePath]));
  assert.match(output, new RegExp(legitimatePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(output, new RegExp(secretPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(output, /REDACTED_HIGH_ENTROPY/);
});

test('redaction never trusts a hash-like field name without an artifact-bound value', () => {
  const unknown = crypto.randomBytes(32).toString('hex');
  const commit = crypto.randomBytes(20).toString('hex');
  const digest = crypto.randomBytes(32).toString('hex');
  const output = redactEvidence([
    unknown,
    JSON.stringify({ diagnostic: unknown, commit, sourceSha256: digest, pgImage: `postgres@sha256:${digest}` }),
  ].join('\n'));
  validateRedactedEvidence(output);
  assert.doesNotMatch(output, new RegExp(unknown, 'g'));
  assert.doesNotMatch(output, new RegExp(commit, 'g'));
  assert.doesNotMatch(output, new RegExp(digest, 'g'));
  assert.throws(() => validateRedactedEvidence(`unknown=${unknown}`), /hexadecimal|High-entropy/);
  assert.throws(
    () => validateRedactedEvidence(JSON.stringify({ sha256: unknown })),
    /hexadecimal|High-entropy/,
  );
});

test('unknown hexadecimal tokens are rejected across delimiters regardless of entropy', () => {
  const lowEntropy = 'a'.repeat(64);
  const highEntropy = '0123456789abcdef'.repeat(4);
  const boundary40 = 'b'.repeat(40);
  const boundary128 = 'c'.repeat(128);
  const cases = [
    `unknown=${lowEntropy}`,
    `unknown:${lowEntropy}`,
    `"${lowEntropy}"`,
    `["${lowEntropy}"]`,
    `?digest=${lowEntropy}&page=1`,
    `encoded=${lowEntropy}==`,
    `unknown=${highEntropy}`,
    `unknown=${boundary40}`,
    `unknown=${boundary128}`,
    `encoded=${'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'}==`,
  ];
  for (const value of cases) {
    assert.throws(
      () => validateRedactedEvidence(value),
      /hexadecimal credential-like|High-entropy credential-like/,
      value,
    );
    const redacted = redactEvidence(value);
    validateRedactedEvidence(redacted);
    assert.match(redacted, /REDACTED_HIGH_ENTROPY/, value);
  }

  const trusted = 'fedcba98765432100123456789abcdef'.repeat(2);
  const unknown = 'e'.repeat(64);
  const identifiers = new Set([trusted]);
  const trustedSyntaxes = [
    `trusted=${trusted}`,
    `trusted:${trusted}`,
    `"${trusted}"`,
    `["${trusted}"]`,
    `?digest=${trusted}&page=1`,
    `encoded=${trusted}==`,
  ];
  for (const value of trustedSyntaxes) {
    const redacted = redactEvidence(`${value}\nunknown=${unknown}`, [], new Set(), identifiers);
    validateRedactedEvidence(redacted, [], new Set(), identifiers);
    assert.match(redacted, new RegExp(trusted), value);
    assert.doesNotMatch(redacted, new RegExp(unknown), value);

    assert.throws(
      () => validateRedactedEvidence(value),
      /hexadecimal credential-like|High-entropy credential-like/,
      value,
    );
    const untrusted = redactEvidence(value);
    validateRedactedEvidence(untrusted);
    assert.doesNotMatch(untrusted, new RegExp(trusted), value);
  }
});

test('file redaction preserves only paths bound by a valid source inventory self-hash', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-inventory-'));
  try {
    const identity = {
      commit: 'a'.repeat(40),
      tree: 'b'.repeat(40),
      pgImage: 'sha256:' + 'c'.repeat(64),
      redisImage: 'sha256:' + 'd'.repeat(64),
      files: [
        { path: 'mobile/scripts/verify-e2e-release-boundary.cjs', bytes: 10, mode: '644', sha256: 'e'.repeat(64) },
        { path: 'mobile/patches/expo-screen-capture+57.0.4.patch', bytes: 4432, mode: '644', sha256: 'f'.repeat(64) },
        { path: 'mobile/src/app/(tabs)/assets/[recordId].tsx', bytes: 512, mode: '644', sha256: '1'.repeat(64) },
      ],
    };
    const canonical = (value) => {
      if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
      if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
      return JSON.stringify(value);
    };
    const inventory = {
      schemaVersion: 1,
      ...identity,
      sourceSha256: crypto.createHash('sha256').update(canonical(identity)).digest('hex'),
    };
    const input = path.join(root, 'source-inventory.json');
    const output = path.join(root, 'redacted.json');
    fs.writeFileSync(input, JSON.stringify(inventory), { mode: 0o600 });
    redactEvidenceFile(input, output);
    assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), inventory);

    const invalidInput = path.join(root, 'not-source-inventory.json');
    const invalidOutput = path.join(root, 'invalid-redacted.json');
    fs.writeFileSync(invalidInput, JSON.stringify(inventory), { mode: 0o600 });
    redactEvidenceFile(invalidInput, invalidOutput);
    assert.match(fs.readFileSync(invalidOutput, 'utf8'), /REDACTED_HIGH_ENTROPY/);

    for (const unsafePath of [
      'mobile/patches/../../../../secret+value',
      'mobile/patches/../secret+value',
      'mobile//patches/expo+57.patch',
      '/mobile/patches/expo+57.patch',
      'mobile/patches/expo+57.patch?token=secret',
      'mobile/patches/expo+57.patch\nsecret',
      'mobile/patches/expo+57.patch"secret',
      'mobile/src/app/[recordId].tsx"secret',
    ]) {
      const unsafeIdentity = {
        ...identity,
        files: [{ ...identity.files[1], path: unsafePath }],
      };
      fs.writeFileSync(input, JSON.stringify({
        schemaVersion: 1,
        ...unsafeIdentity,
        sourceSha256: crypto.createHash('sha256').update(canonical(unsafeIdentity)).digest('hex'),
      }), { mode: 0o600 });
      const rejectedOutput = path.join(root, 'rejected.json');
      assert.throws(() => redactEvidenceFile(input, rejectedOutput), /unsafe file entry/, unsafePath);
      assert.equal(fs.existsSync(rejectedOutput), false, unsafePath);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('file redaction fails closed on oversized input and never leaves an output', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-'));
  try {
    const input = path.join(root, 'large.log');
    const output = path.join(root, 'redacted.log');
    fs.writeFileSync(input, Buffer.alloc((8 * 1024 * 1024) + 1, 65), { mode: 0o600 });
    assert.throws(() => redactEvidenceFile(input, output), /bounded size/);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('raw backend, gateway, build and Maestro logs redact spoofed hash fields', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-spoof-'));
  try {
    for (const name of ['backend.log', 'gateway.log', 'xcode-build-settings.log', 'maestro-offline.raw.log']) {
      const unknown = crypto.randomBytes(32).toString('hex');
      const input = path.join(root, name);
      const output = path.join(root, `${name}.redacted`);
      fs.writeFileSync(input, JSON.stringify({ sha256: unknown, sourceSha256: unknown, commit: unknown.slice(0, 40) }), { mode: 0o600 });
      redactEvidenceFile(input, output);
      const redacted = fs.readFileSync(output, 'utf8');
      assert.doesNotMatch(redacted, new RegExp(unknown));
      assert.match(redacted, /REDACTED_HIGH_ENTROPY/);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('known native summary preserves only hashes at its validated schema paths', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-native-'));
  try {
    const trusted = crypto.randomBytes(32).toString('hex');
    const spoofed = crypto.randomBytes(32).toString('hex');
    const summary = {
      schemaVersion: 2,
      status: 'PASS',
      sourceCommit: crypto.randomBytes(20).toString('hex'),
      platform: 'IOS_SIMULATOR',
      deviceProfile: 'phone',
      stages: Array.from({ length: 10 }, (_value, index) => ({ stage: String(index) })),
      application: {
        bundleIdentifier: 'com.neryth.cmms',
        binarySha256: trusted,
        jsBundleSha256: trusted,
        privacyManifestSha256: trusted,
      },
      cameraFixture: { sourceSha256: trusted, expectedSanitizedSha256: trusted, exifExpected: false },
      diagnostic: { sha256: spoofed },
    };
    const input = path.join(root, 'native-summary.json');
    const output = path.join(root, 'redacted.json');
    fs.writeFileSync(input, JSON.stringify(summary), { mode: 0o600 });
    redactEvidenceFile(input, output);
    const redacted = fs.readFileSync(output, 'utf8');
    assert.match(redacted, new RegExp(trusted));
    assert.doesNotMatch(redacted, new RegExp(spoofed));
    assert.match(redacted, /REDACTED_HIGH_ENTROPY/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('strict fixture manifest v2 redacts every identity and binds its raw source hash', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-config-'));
  try {
    const runNonce = crypto.randomBytes(16).toString('hex');
    const databaseFingerprint = crypto.randomBytes(32).toString('hex');
    const commit = crypto.randomBytes(20).toString('hex');
    const tree = crypto.randomBytes(20).toString('hex');
    const id = '00000000-0000-4000-8000-000000000001';
    const nativeScenario = {
      companyId: id, principalId: id, facilityId: id, workOrderId: id, assetId: id,
      checklistItemIds: [], completedBatchCount: 0, operationSet: [], receiptSet: { recovery: [], review: [] },
    };
    const paidAccess = { subscriptionId: id, status: 'ACTIVE', source: 'ADMIN' };
    const value = {
      schemaVersion: 2, runNonce, nativePlatform: 'ANDROID_EMULATOR', companyId: id, databaseFingerprint,
      uploadHostname: 'fixture.local', uploadOrigin: 'https://fixture.local/', storageRoot: '/private/tmp/fixture',
      accountAccess: paidAccess,
      fixture: {
        facilityId: id, systemId: id, assetId: id, workOrderId: id, checklistItemIds: [id],
        principalIds: {
          technician: id, requester: id, manager: id, otherTechnician: id, decoyTechnician: id,
        },
        emails: {
          technician: 'crew@example.com', requester: 'requester@example.com', manager: 'manager@example.com',
          otherTechnician: 'other@example.com', decoyTechnician: 'decoy@example.com',
          readOnlyTechnician: 'readonly@example.com', privacyTechnician: 'privacy@example.com',
        },
        meter: { baseReading: 100, expectedVersion: 1 },
        accounts: {
          readOnly: {
            companyId: id, facilityId: id, principalId: id, email: 'readonly@example.com',
            accountAccess: {
              subscriptionId: id, status: 'CANCELED', source: 'ADMIN', mode: 'READ_ONLY',
              readOnlyEndsAt: '2099-01-01T00:00:00.000Z',
            },
          },
          privacy: {
            companyId: id, facilityId: id, principalId: id, email: 'privacy@example.com',
            deviceId: id, deletionRequestId: id,
            accountAccess: {
              ...paidAccess, mode: 'PRIVACY_STATUS_ONLY', deletionRequestedAt: '2026-08-26T00:00:00.000Z',
            },
          },
        },
        scenarios: {
          baseline: { companyId: id, principalId: id, facilityId: id, workOrderIds: [id] },
          multiWork: {
            companyId: id, principalId: id, facilityId: id, workOrderIds: [id],
            workGraphs: [{
              workOrderId: id, checklistItemIds: [], assetId: id, workOrderVersion: 1, expectedVersion: 1,
            }],
          },
          multipartConflict: {
            companyId: id, principalId: id, facilityId: id, workOrderId: id,
            checklistItemIds: [id], assetId: id, expectedVersion: 1, injectedVersion: 2,
          },
          approval: {
            companyId: id, principalId: id, facilityId: id, workOrderId: id, maintenanceRecordId: id,
            expectedVersion: 7, expectedInitialReviewStatus: 'PENDING', command: 'APPROVE',
            expectedReviewStatus: 'APPROVED',
          },
          deviceRevocation: { companyId: id, principalId: id, targetDeviceId: id },
          nativeVerification: { baseline: nativeScenario, multipartConflict: nativeScenario, approval: nativeScenario },
        },
        scope: {
          decoyCompanyId: id, unauthorizedFacilityId: id, otherPrincipalWorkOrderId: id,
          unauthorizedFacilityWorkOrderId: id, decoyWorkOrderId: id, otherPrincipalId: id,
          otherDeviceId: id, decoyDeviceId: id, readOnlyCompanyId: id, readOnlyPrincipalId: id,
          privacyCompanyId: id, privacyPrincipalId: id, privacyDeletionRequestId: id,
        },
      },
    };
    const input = path.join(root, 'manifest.json');
    const output = path.join(root, 'manifest.redacted.json');
    const raw = JSON.stringify(value);
    fs.writeFileSync(input, raw, { mode: 0o600 });
    redactEvidenceFile(input, output);
    const redacted = fs.readFileSync(output, 'utf8');
    assert.doesNotMatch(redacted, new RegExp(runNonce));
    assert.doesNotMatch(redacted, /crew@example\.com|00000000-0000-4000-8000-000000000001/);
    assert.equal(JSON.parse(redacted).redaction.sourceSha256, crypto.createHash('sha256').update(raw).digest('hex'));
    assert.equal(JSON.parse(redacted).nativePlatform, 'ANDROID_EMULATOR');
    fs.rmSync(output);
    fs.writeFileSync(input, JSON.stringify({ ...value, unexpected: true }), { mode: 0o600 });
    assert.throws(() => redactEvidenceFile(input, output), /strict schema v2 boundary/);
    const hostileNested = globalThis.structuredClone(value);
    hostileNested.fixture.scenarios.approval.unexpected = true;
    fs.writeFileSync(input, JSON.stringify(hostileNested), { mode: 0o600 });
    assert.throws(() => redactEvidenceFile(input, output), /strict schema v2 boundary/);

    for (const nativePlatform of ['NONE', 'IOS_SIMULATOR', 'ANDROID_EMULATOR']) {
      fs.rmSync(output, { force: true });
      fs.writeFileSync(input, JSON.stringify({ ...value, nativePlatform }), { mode: 0o600 });
      redactEvidenceFile(input, output);
      assert.equal(JSON.parse(fs.readFileSync(output, 'utf8')).nativePlatform, nativePlatform);
    }
    fs.rmSync(output, { force: true });
    fs.writeFileSync(input, JSON.stringify({ ...value, nativePlatform: 'DESKTOP' }), { mode: 0o600 });
    assert.throws(() => redactEvidenceFile(input, output), /strict schema v2 boundary/);
    fs.writeFileSync(input, JSON.stringify(Object.fromEntries(
      Object.entries(value).filter(([key]) => key !== 'nativePlatform'),
    )), { mode: 0o600 });
    assert.throws(() => redactEvidenceFile(input, output), /strict schema v2 boundary/);

    const configInput = path.join(root, 'config.json');
    const configOutput = path.join(root, 'config.redacted.json');
    fs.writeFileSync(configInput, JSON.stringify({
      schemaVersion: 1, runNonce, commit, tree, gatewayPort: 41001, backendPort: 41002,
      databaseName: `neryth_mobile_push_race_${runNonce.slice(0, 12)}`,
      uploadHostname: 'Kaans-Mac.local',
      apiOrigin: 'https://127.0.0.1:41001/',
      nativePlatform: null, deviceProfile: null,
    }), { mode: 0o600 });
    redactEvidenceFile(configInput, configOutput);
    const redactedConfig = fs.readFileSync(configOutput, 'utf8');
    assert.match(redactedConfig, new RegExp(commit));
    assert.doesNotMatch(redactedConfig, /Kaans-Mac\.local/);
    assert.equal(JSON.parse(redactedConfig).uploadHostname, '[REDACTED_UPLOAD_HOSTNAME]');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('conflict injection artifact is strict and redacts its exact work order identity', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-conflict-'));
  try {
    const workOrderId = '00000000-0000-4000-8000-000000000123';
    const input = path.join(root, 'conflict-injection.json');
    const output = path.join(root, 'redacted.json');
    const value = {
      schemaVersion: 1, status: 'INJECTED', scenario: 'multipartConflict',
      workOrderId, fromVersion: 1, toVersion: 2,
    };
    fs.writeFileSync(input, JSON.stringify(value), { mode: 0o600 });
    redactEvidenceFile(input, output);
    const redacted = fs.readFileSync(output, 'utf8');
    assert.doesNotMatch(redacted, new RegExp(workOrderId));
    assert.match(redacted, /REDACTED_ID/);
    fs.rmSync(output);
    fs.writeFileSync(input, JSON.stringify({ ...value, extra: true }), { mode: 0o600 });
    assert.throws(() => redactEvidenceFile(input, output), /Conflict injection evidence/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Android diagnostic evidence preserves only exact platform-bound artifact hashes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-android-'));
  try {
    const trusted = crypto.randomBytes(32).toString('hex');
    const debugPackageScan = crypto.randomBytes(32).toString('hex');
    const templateProvenance = crypto.randomBytes(32).toString('hex');
    const spoofed = crypto.randomBytes(32).toString('hex');
    const zero = '0'.repeat(64);
    const runNonce = crypto.randomBytes(16).toString('hex');
    const port = 5554 + ((Number.parseInt(runNonce.slice(0, 8), 16) % 16) * 2);
    const summary = {
      schemaVersion: 2,
      status: 'EXPECTED_HASH_UNPINNED',
      sourceCommit: crypto.randomBytes(20).toString('hex'),
      platform: 'ANDROID_EMULATOR',
      deviceProfile: 'phone',
      stages: Array.from({ length: 10 }, (_value, index) => ({ stage: String(index) })),
      application: {
        package: 'com.neryth.cmms', apkSha256: trusted, jsBundleSha256: trusted,
        jsBundleBytes: 4 * 1024 * 1024,
        manifestSha256: trusted, networkSecurityConfigSha256: trusted,
        debugPackageScanSha256: debugPackageScan,
        nativeLibrariesInventorySha256: trusted, nativeAbis: ['arm64-v8a'],
      },
      emulator: {
        name: `neryth_e2e_${runNonce}_phone`, serial: `emulator-${port}`, port,
        api: 36, abi: 'arm64-v8a', owned: true, deviceProfile: 'phone', configSha256: trusted,
      },
      toolchain: { androidSdkInventorySha256: trusted, androidTemplateProvenanceSha256: templateProvenance },
      debugTrust: { runCaResourceSha256: trusted, runCaFingerprintSha256: trusted },
      releaseBoundary: {
        manifestSha256: trusted, networkSecurityConfigSha256: trusted,
        aabManifestSha256: trusted, aabNetworkSecurityConfigSha256: trusted,
        releaseScanSha256: trusted, jsBundleSha256: trusted, apkSha256: trusted, aabSha256: trusted,
      },
      connectivity: { reverseReceiptSha256: trusted },
      cameraFixture: { sourceSha256: trusted, expectedSanitizedSha256: zero, exifExpected: false },
      boundaries: { finalScreenshotSha256: trusted },
      diagnostic: { sha256: spoofed },
    };
    const summaryInput = path.join(root, 'native-summary.json');
    const summaryOutput = path.join(root, 'native-summary.redacted.json');
    fs.writeFileSync(summaryInput, JSON.stringify(summary), { mode: 0o600 });
    redactEvidenceFile(summaryInput, summaryOutput);
    const redactedSummary = fs.readFileSync(summaryOutput, 'utf8');
    assert.match(redactedSummary, new RegExp(trusted));
    assert.match(redactedSummary, new RegExp(debugPackageScan));
    assert.equal(JSON.parse(redactedSummary).toolchain.androidTemplateProvenanceSha256, templateProvenance);
    assert.doesNotMatch(redactedSummary, new RegExp(spoofed));

    for (const nativeAbis of [undefined, null, [], ['x86_64'], ['arm64-v8a', 'x86_64']]) {
      fs.writeFileSync(summaryInput, JSON.stringify({
        ...summary,
        application: { ...summary.application, nativeAbis },
      }), { mode: 0o600 });
      assert.throws(
        () => redactEvidenceFile(summaryInput, summaryOutput),
        /Native summary evidence failed its schema boundary/,
      );
    }

    const databaseInput = path.join(root, 'native-db-verification.json');
    const databaseOutput = path.join(root, 'native-db-verification.redacted.json');
    fs.writeFileSync(databaseInput, JSON.stringify({
      schemaVersion: 2,
      status: 'EXPECTED_HASH_UNPINNED',
      fixture: { schemaVersion: 2, manifestSha256: trusted },
      scenarios: {
        baseline: { attachment: { state: 'AVAILABLE', scannerStatus: 'CLEAN', exifPresent: false, sha256: trusted } },
        multipartConflict: { scenario: 'multipartConflict' }, approval: { scenario: 'approval' },
      },
      spoofedSha256: spoofed,
    }), { mode: 0o600 });
    redactEvidenceFile(databaseInput, databaseOutput);
    const redactedDatabase = fs.readFileSync(databaseOutput, 'utf8');
    assert.match(redactedDatabase, new RegExp(trusted));
    assert.doesNotMatch(redactedDatabase, new RegExp(spoofed));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Android native library inventory redaction requires exact sorted arm64 scan semantics', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-native-libs-'));
  try {
    const first = '1'.repeat(64);
    const second = '2'.repeat(64);
    const value = {
      schemaVersion: 1,
      libraries: [
        {
          path: 'lib/arm64-v8a/libdatastore_shared_counter.so', abi: 'arm64-v8a',
          uncompressedSize: 1_100_000, sha256: first,
        },
        {
          path: 'lib/arm64-v8a/libreact_codegen_safeareacontext.so', abi: 'arm64-v8a',
          uncompressedSize: 2_200_000, sha256: second,
        },
      ],
    };
    const input = path.join(root, 'android-native-libs-sha256.json');
    const output = path.join(root, 'redacted.json');
    fs.writeFileSync(input, JSON.stringify(value), { mode: 0o600 });
    redactEvidenceFile(input, output);
    const redacted = fs.readFileSync(output, 'utf8');
    assert.match(redacted, new RegExp(first));
    assert.match(redacted, new RegExp(second));
    assert.deepEqual(
      JSON.parse(redacted).libraries.map((entry) => entry.path),
      value.libraries.map((entry) => entry.path),
      'strictly validated native library paths must remain bound to the package-derived inventory',
    );

    for (const mutate of [
      (next) => { next.libraries[0].path = 'lib/x86_64/libalpha.so'; },
      (next) => { next.libraries[0].abi = 'x86_64'; },
      (next) => { next.libraries[0].uncompressedSize = 0; },
      (next) => { next.libraries[1].path = next.libraries[0].path; },
      (next) => { next.libraries[0].unexpected = true; },
    ]) {
      const next = globalThis.structuredClone(value);
      mutate(next);
      fs.writeFileSync(input, JSON.stringify(next), { mode: 0o600 });
      assert.throws(
        () => redactEvidenceFile(input, output),
        /native library inventory evidence failed/,
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Android identity redaction preserves exact random AVD semantics and rejects cleanup mismatch', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-android-identity-'));
  try {
    const runNonce = crypto.randomBytes(16).toString('hex');
    const port = 5554 + ((Number.parseInt(runNonce.slice(0, 8), 16) % 16) * 2);
    const serial = `emulator-${port}`;
    const avdName = `neryth_e2e_${runNonce}_phone`;
    const runRoot = `/private/tmp/neryth-mobile-e2e.${runNonce}`;
    const avdHome = `${runRoot}/android-avd`;
    const identity = {
      schemaVersion: 2, runNonce, deviceProfile: 'phone', runRoot, avdName, avdHome,
      avdPath: `${avdHome}/${avdName}.avd`, port, serial,
      sdkRoot: '/opt/homebrew/share/android-commandlinetools',
      adbBinary: '/opt/homebrew/share/android-commandlinetools/platform-tools/adb',
      emulatorBinary: '/opt/homebrew/share/android-commandlinetools/emulator/emulator',
      emulatorPid: 12345, emulatorProcessIdentity: crypto.randomBytes(32).toString('hex'),
      adbServerOwned: false,
    };
    const input = path.join(root, 'android-emulator.json');
    const output = path.join(root, 'identity.redacted.json');
    fs.writeFileSync(input, JSON.stringify(identity), { mode: 0o600 });
    redactEvidenceFile(input, output);
    const observed = JSON.parse(fs.readFileSync(output, 'utf8'));
    for (const key of [
      'runNonce', 'runRoot', 'avdName', 'avdHome', 'avdPath', 'serial',
      'sdkRoot', 'adbBinary', 'emulatorBinary',
    ]) {
      assert.equal(observed[key], identity[key]);
      assert.doesNotMatch(observed[key], /REDACTED/);
    }

    const cleanupInput = path.join(root, 'android-emulator-cleanup.json');
    fs.writeFileSync(cleanupInput, JSON.stringify({
      status: 'DELETED', runNonce, deviceProfile: 'phone', avdName, serial, adbServer: 'PRESERVED',
    }), { mode: 0o600 });
    redactEvidenceFile(cleanupInput, path.join(root, 'cleanup.redacted.json'));
    fs.writeFileSync(cleanupInput, JSON.stringify({
      status: 'ABSENT', runNonce, deviceProfile: 'phone', avdName, serial, adbServer: 'NOT_STARTED',
    }), { mode: 0o600 });
    const absentOutput = path.join(root, 'cleanup-absent.redacted.json');
    redactEvidenceFile(cleanupInput, absentOutput);
    assert.deepEqual(JSON.parse(fs.readFileSync(absentOutput, 'utf8')), {
      status: 'ABSENT', runNonce, deviceProfile: 'phone', avdName, serial, adbServer: 'NOT_STARTED',
    });
    fs.writeFileSync(cleanupInput, JSON.stringify({
      status: 'ABSENT', runNonce,
      deviceProfile: 'phone',
      avdName: `neryth_e2e_${crypto.randomBytes(16).toString('hex')}_phone`,
      serial, adbServer: 'NOT_STARTED',
    }), { mode: 0o600 });
    assert.throws(
      () => redactEvidenceFile(cleanupInput, path.join(root, 'hostile.redacted.json')),
      /cleanup evidence failed/,
    );

    const generatedCleanupInput = path.join(root, 'generated-android-cleanup.json');
    const generatedCleanupOutput = path.join(root, 'generated-cleanup.redacted.json');
    fs.writeFileSync(generatedCleanupInput, JSON.stringify({
      status: 'ABSENT', runNonce, relativePath: 'mobile/android',
    }), { mode: 0o600 });
    redactEvidenceFile(generatedCleanupInput, generatedCleanupOutput);
    assert.deepEqual(JSON.parse(fs.readFileSync(generatedCleanupOutput, 'utf8')), {
      status: 'ABSENT', runNonce, relativePath: 'mobile/android',
    });
    fs.writeFileSync(generatedCleanupInput, JSON.stringify({
      status: 'ABSENT', runNonce, relativePath: 'mobile/ios',
    }), { mode: 0o600 });
    assert.throws(
      () => redactEvidenceFile(generatedCleanupInput, generatedCleanupOutput),
      /cleanup evidence failed/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
