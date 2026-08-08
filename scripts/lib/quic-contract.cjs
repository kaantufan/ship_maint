'use strict';

class QuicContractError extends Error {
  constructor(message) {
    super(message);
    this.name = 'QuicContractError';
  }
}

const fail = (message) => {
  throw new QuicContractError(message);
};

function stripYamlComment(line) {
  let quote = null;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') quote = null;
    } else if (quote === "'") {
      if (character === "'" && line[index + 1] === "'") index += 1;
      else if (character === "'") quote = null;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '#' && (index === 0 || /\s/.test(line[index - 1]))) {
      return line.slice(0, index);
    }
  }
  if (quote) fail('Production Compose contains an unterminated quoted scalar');
  return line;
}

function yamlLines(source) {
  if (typeof source !== 'string' || !source) fail('Production Compose must be non-empty text');
  if (source.includes('\t')) fail('Production Compose tabs make indentation ambiguous');
  const lines = [];
  let blockScalarIndent = null;
  for (const [index, raw] of source.replace(/\r\n?/g, '\n').split('\n').entries()) {
    if (!raw.trim()) continue;
    const indent = raw.match(/^ */)[0].length;
    if (blockScalarIndent !== null) {
      if (indent > blockScalarIndent) continue;
      blockScalarIndent = null;
    }
    const visible = stripYamlComment(raw).trimEnd();
    if (!visible.trim()) continue;
    const content = visible.slice(indent);
    lines.push({ content, indent, line: index + 1 });
    if (/:\s*[|>](?:[1-9][+-]?|[+-][1-9]?|[+-])?\s*$/.test(content)) {
      blockScalarIndent = indent;
    }
  }
  if (lines.some((line) => line.indent % 2)) {
    fail('Production Compose uses unsupported or ambiguous indentation');
  }
  return lines;
}

const mapping = (content) => {
  const match = content.match(/^([A-Za-z0-9_.-]+|<<):(?:[ ]*(.*))?$/);
  return match ? { key: match[1], value: match[2] || '' } : null;
};

function exactlyOne(lines, start, end, indent, key, label) {
  const found = [];
  for (let index = start; index < end; index += 1) {
    if (lines[index].indent !== indent) continue;
    const entry = mapping(lines[index].content);
    if (!entry) fail(`${label} has an unsupported direct entry at line ${lines[index].line}`);
    if (entry.key === '<<') fail(`${label} contains an unsupported YAML merge key`);
    if (entry.key === key) found.push({ ...entry, index });
  }
  if (found.length !== 1) fail(`${label} must contain exactly one ${key} mapping`);
  if (found[0].value) fail(`${label}.${key} must use an indented mapping or sequence`);
  return found[0];
}

function blockEnd(lines, start, limit, maxIndent) {
  for (let index = start + 1; index < limit; index += 1) {
    if (lines[index].indent <= maxIndent) return index;
  }
  return limit;
}

function scalar(value, label) {
  const input = value.trim();
  if (!input) fail(`${label} must not be empty`);
  if (input.startsWith('"')) {
    if (!input.endsWith('"')) fail(`${label} has an unterminated quote`);
    try {
      return JSON.parse(input);
    } catch {
      fail(`${label} has an unsupported quoted value`);
    }
  }
  if (input.startsWith("'")) {
    if (!input.endsWith("'")) fail(`${label} has an unterminated quote`);
    return input.slice(1, -1).replace(/''/g, "'");
  }
  if (/[\s{}&*!,$]/.test(input) || input.includes('${')) {
    fail(`${label} has an unsupported or ambiguous value`);
  }
  return input;
}

function portNumber(value, label) {
  const parsed = scalar(value, label);
  if (!/^\d+$/.test(parsed)) fail(`${label} must be one literal port number`);
  const number = Number(parsed);
  if (number < 1 || number > 65535) fail(`${label} is outside the valid range`);
  return number;
}

function protocol(value, label) {
  const parsed = scalar(value, label).toLowerCase();
  if (parsed !== 'tcp' && parsed !== 'udp') fail(`${label} must be tcp or udp`);
  return parsed;
}

function shortPort(value, line) {
  const parsed = scalar(value, `frontend ports line ${line}`);
  if (/\s/.test(parsed)) fail(`frontend ports line ${line} contains whitespace`);
  const slash = parsed.lastIndexOf('/');
  const address = slash < 0 ? parsed : parsed.slice(0, slash);
  const transport = slash < 0 ? 'tcp' : protocol(parsed.slice(slash + 1), `protocol at line ${line}`);
  let fields;
  if (address.startsWith('[')) {
    const close = address.indexOf(']');
    if (close < 0 || address[close + 1] !== ':') fail(`invalid bracketed host at line ${line}`);
    fields = [address.slice(0, close + 1), ...address.slice(close + 2).split(':')];
  } else {
    fields = address.split(':');
  }
  if (fields.length < 1 || fields.length > 3 || fields.some((field) => !field)) {
    fail(`unsupported short port syntax at line ${line}`);
  }
  return {
    target: portNumber(fields.at(-1), `target port at line ${line}`),
    published: fields.length < 2 ? null : portNumber(fields.at(-2), `published port at line ${line}`),
    protocol: transport,
  };
}

const longKeys = new Set([
  'app_protocol', 'host_ip', 'mode', 'name', 'protocol', 'published', 'target',
]);

function longPort(entries, line) {
  const values = new Map();
  for (const entry of entries) {
    if (!longKeys.has(entry.key)) fail(`unsupported long-form key ${entry.key} at line ${line}`);
    if (values.has(entry.key)) fail(`duplicate long-form key ${entry.key} at line ${line}`);
    values.set(entry.key, entry.value);
  }
  if (!values.has('target') || !values.has('published')) {
    fail(`long-form port at line ${line} requires target and published`);
  }
  for (const key of ['app_protocol', 'host_ip', 'mode', 'name']) {
    if (values.has(key)) scalar(values.get(key), `${key} at line ${line}`);
  }
  return {
    target: portNumber(values.get('target'), `target port at line ${line}`),
    published: portNumber(values.get('published'), `published port at line ${line}`),
    protocol: values.has('protocol') ? protocol(values.get('protocol'), `protocol at line ${line}`) : 'tcp',
  };
}

function parseProductionFrontendPorts(source) {
  const lines = yamlLines(source);
  const services = exactlyOne(lines, 0, lines.length, 0, 'services', 'Production Compose');
  const servicesEnd = blockEnd(lines, services.index, lines.length, 0);
  const frontend = exactlyOne(
    lines, services.index + 1, servicesEnd, 2, 'frontend', 'Production Compose services',
  );
  const frontendEnd = blockEnd(lines, frontend.index, servicesEnd, 2);
  const ports = exactlyOne(
    lines, frontend.index + 1, frontendEnd, 4, 'ports', 'Production Compose services.frontend',
  );
  const portsEnd = blockEnd(lines, ports.index, frontendEnd, 4);
  const normalized = [];

  for (let index = ports.index + 1; index < portsEnd;) {
    const item = lines[index];
    if (item.indent !== 6 || !item.content.startsWith('- ')) {
      fail(`unsupported frontend ports structure at line ${item.line}`);
    }
    const value = item.content.slice(2).trim();
    const first = mapping(value);
    if (!first || !longKeys.has(first.key)) {
      if (index + 1 < portsEnd && lines[index + 1].indent > 6) {
        fail(`short port at line ${item.line} has nested content`);
      }
      normalized.push(shortPort(value, item.line));
      index += 1;
      continue;
    }
    const entries = [first];
    index += 1;
    while (index < portsEnd && lines[index].indent > 6) {
      const nested = lines[index];
      if (nested.indent !== 8) fail(`ambiguous long-form indentation at line ${nested.line}`);
      const entry = mapping(nested.content);
      if (!entry) fail(`unsupported long-form entry at line ${nested.line}`);
      entries.push(entry);
      index += 1;
    }
    normalized.push(longPort(entries, item.line));
  }
  if (!normalized.length) fail('Production Compose frontend ports must not be empty');
  return {
    ports: normalized,
    publishesUdp443: normalized.some(
      (item) => item.target === 443 && item.published === 443 && item.protocol === 'udp',
    ),
  };
}

function maskCaddy(source, maskQuoted = true) {
  const output = [...source];
  let comment = false;
  let escaped = false;
  let quote = null;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (comment) {
      if (character === '\n') comment = false;
      else output[index] = ' ';
    } else if (quote) {
      if (maskQuoted) output[index] = character === '\n' ? '\n' : ' ';
      if (quote === '"' && escaped) escaped = false;
      else if (quote === '"' && character === '\\') escaped = true;
      else if (character === quote) quote = null;
    } else if (character === '#') {
      comment = true;
      output[index] = ' ';
    } else if (character === '"' || character === "'" || character === '`') {
      quote = character;
      if (maskQuoted) output[index] = ' ';
    }
  }
  if (quote) fail('Caddyfile contains an unterminated quoted value');
  return output.join('');
}

function closingBrace(masked, opening, label) {
  let depth = 0;
  for (let index = opening; index < masked.length; index += 1) {
    if (masked[index] === '{') depth += 1;
    else if (masked[index] === '}') depth -= 1;
    if (!depth) return index;
    if (depth < 0) break;
  }
  fail(`${label} has unbalanced braces`);
}

function caddyLines(raw, masked, offset = 0, initialDepth = 1) {
  const output = [];
  const rawLines = raw.split('\n');
  const maskedLines = masked.split('\n');
  let cursor = 0;
  let depth = initialDepth;
  for (let index = 0; index < rawLines.length; index += 1) {
    output.push({
      depth,
      masked: maskedLines[index],
      offset: offset + cursor,
      raw: rawLines[index],
    });
    for (const character of maskedLines[index]) {
      if (character === '{') depth += 1;
      else if (character === '}') depth -= 1;
    }
    cursor += rawLines[index].length + 1;
  }
  return output;
}

function validateCaddyPreprocessors(source, masked, globalStart, globalEnd) {
  const visible = maskCaddy(source, false);
  const lines = caddyLines(visible, masked, 0, 0);
  const candidateOriginContext = /\(cloudflare_origin_only\) \{[\s\S]*?route \{[\s\S]*?@direct_origin not remote_ip[\s\S]*?\\\n\s*\{\$SERVER_SWITCH_CANDIDATE_SOURCE_CIDR:127\.0\.0\.1\/32\}\s*\n\s*abort @direct_origin[\s\S]*?@candidate_without_attestation \{[\s\S]*?remote_ip \{\$SERVER_SWITCH_CANDIDATE_SOURCE_CIDR:127\.0\.0\.1\/32\}[\s\S]*?not header X-Neryth-Origin-Attestation \{\$SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION:neryth-candidate-origin-access-disabled\}[\s\S]*?abort @candidate_without_attestation[\s\S]*?\}/.test(visible);
  if (lines.some((line) => line.depth === 0 && /^import(?:\s|$)/.test(line.masked.trim()))) {
    fail('Caddy import directives cannot inject global options');
  }

  const globalVisible = visible.slice(globalStart + 1, globalEnd);
  const globalMasked = masked.slice(globalStart + 1, globalEnd);
  if (caddyLines(globalVisible, globalMasked).some(
    (line) => /^import(?:\s|$)/.test(line.masked.trim()),
  )) {
    fail('Caddy import directives cannot inject global options');
  }

  for (const line of lines) {
    const directive = line.raw.trim();
    if (!directive.includes('{$')) continue;
    const insideGlobal = line.offset > globalStart && line.offset < globalEnd;
    const allowed =
      (
        insideGlobal &&
        line.depth === 1 &&
        /^email \{\$ACME_EMAIL:admin@example\.com\}$/.test(directive)
      ) ||
      (
        !insideGlobal &&
        line.depth === 0 &&
        /^(?:\{\$APP_DOMAIN:localhost\}|(?:www|app|\*)\.\{\$APP_DOMAIN:localhost\}) \{$/.test(directive)
      ) ||
      (
        !insideGlobal &&
        line.depth === 2 &&
        /^dns \{\$DNS_PROVIDER:cloudflare\} \{\$DNS_API_TOKEN\}$/.test(directive)
      ) ||
      (
        !insideGlobal &&
        (line.depth === 1 || line.depth === 2) &&
        /^redir https:\/\/(?:app\.)?\{\$APP_DOMAIN\}\{uri\} 301$/.test(directive)
      ) ||
      (
        candidateOriginContext &&
        !insideGlobal &&
        (
          (line.depth === 2 && /^\{\$SERVER_SWITCH_CANDIDATE_SOURCE_CIDR:127\.0\.0\.1\/32\}$/.test(directive)) ||
          (line.depth === 3 && /^remote_ip \{\$SERVER_SWITCH_CANDIDATE_SOURCE_CIDR:127\.0\.0\.1\/32\}$/.test(directive)) ||
          (line.depth === 3 && /^not header X-Neryth-Origin-Attestation \{\$SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION:neryth-candidate-origin-access-disabled\}$/.test(directive))
        )
      );
    if (!allowed) {
      fail('Caddy parse-time environment expansion is not allowlisted in this structural context');
    }
  }
}

function serverProtocols(raw, masked) {
  const directives = [];
  for (const line of caddyLines(raw, masked)) {
    const directive = line.masked.trim();
    if (!/^protocols\b/.test(directive)) continue;
    if (line.depth !== 1) fail('Caddy servers block contains nested protocols');
    const match = directive.match(/^protocols\s+([A-Za-z0-9]+(?:\s+[A-Za-z0-9]+)*)$/);
    if (!match) fail('Caddy protocols directive is unparseable');
    directives.push(match[1].split(/\s+/));
  }
  if (directives.length !== 1) fail('Caddy servers block must contain exactly one protocols directive');
  if (directives[0].join(' ') !== 'h1 h2') fail('Caddy servers protocols must be exactly h1 and h2');
  return directives[0];
}

function parseCaddyGlobalServers(source) {
  if (typeof source !== 'string' || !source) fail('Caddyfile must be non-empty text');
  const masked = maskCaddy(source);
  if (caddyLines(source, masked, 0, 0).some(
    (line) => line.depth === 0 && /^import(?:\s|$)/.test(line.masked.trim()),
  )) {
    fail('Caddy import directives cannot inject global options');
  }
  const start = masked.search(/\S/);
  if (start < 0 || masked[start] !== '{') fail('Caddyfile must begin with a global options block');
  const end = closingBrace(masked, start, 'Caddy global options block');
  validateCaddyPreprocessors(source, masked, start, end);
  if (/^[ \t]*\{(?:[ \t]|\n|$)/m.test(masked.slice(end + 1))) {
    fail('Caddyfile must contain exactly one global options block');
  }
  const rawBody = source.slice(start + 1, end);
  const maskedBody = masked.slice(start + 1, end);
  if (maskedBody.includes('<<')) fail('Caddy global options heredocs are unsupported');
  const servers = [];

  for (const line of caddyLines(rawBody, maskedBody, start + 1)) {
    const directive = line.masked.trim();
    if (!/^servers\b/.test(directive)) continue;
    if (line.depth !== 1) fail('Caddy servers blocks must be direct global options');
    const match = directive.match(/^servers(?:\s+([^\s{]+))?\s*\{$/);
    if (!match) fail('Caddy servers directive is unparseable');
    const opening = line.offset + line.masked.lastIndexOf('{');
    const closing = closingBrace(masked, opening, 'Caddy servers block');
    servers.push({
      qualifier: match[1] || null,
      raw: source.slice(opening + 1, closing),
      masked: masked.slice(opening + 1, closing),
    });
  }
  if (servers.some((server) => server.qualifier)) {
    fail('Caddy qualified servers blocks are forbidden until a coordinated QUIC contract update');
  }
  if (servers.length !== 1) {
    fail('Caddy global options must contain exactly one unqualified servers block');
  }
  const protocols = serverProtocols(servers[0].raw, servers[0].masked);
  return {
    protocols,
    servers: [{ qualifier: servers[0].qualifier }],
  };
}

function assertQuicContract({ caddyfile, productionCompose }) {
  const compose = parseProductionFrontendPorts(productionCompose);
  const caddy = parseCaddyGlobalServers(caddyfile);
  return {
    productionPublishesUdp443: compose.publishesUdp443,
    protocols: caddy.protocols,
  };
}

module.exports = {
  QuicContractError,
  assertQuicContract,
  parseCaddyGlobalServers,
  parseProductionFrontendPorts,
};
