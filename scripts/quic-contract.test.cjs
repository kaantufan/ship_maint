#!/usr/bin/env node

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  assertQuicContract,
  parseCaddyGlobalServers,
  parseProductionFrontendPorts,
} = require('./lib/quic-contract.cjs');

const safeCaddy = `{
    servers {
        protocols h1 h2
    }
}

example.com {
    respond "ok"
}
`;

const h3Caddy = `{
    servers {
        protocols h1 h2 h3
    }
}
`;

const tcpCompose = `services:
  frontend:
    image: neryth-frontend
    ports:
      - "80:80"
      - "443:443"
`;

test('accepts exactly one unqualified h1/h2 server block with TCP-only production ports', () => {
  const result = assertQuicContract({
    caddyfile: safeCaddy,
    productionCompose: tcpCompose,
  });

  assert.deepEqual(result, {
    productionPublishesUdp443: false,
    protocols: ['h1', 'h2'],
  });
});

test('does not treat UDP-looking comments, environment values, or block scalars as frontend ports', () => {
  const deceptiveCompose = `services:
  backend:
    ports:
      - "443:443/udp"
  frontend:
    image: neryth-frontend
    # ports:
    #   - "443:443/udp"
    environment:
      UDP_EXAMPLE: "443:443/udp"
    command: |
      echo 'ports:'
      echo '- "443:443/udp"'
    ports:
      - "443:443"
`;

  assert.equal(
    parseProductionFrontendPorts(deceptiveCompose).publishesUdp443,
    false,
  );
  assert.throws(
    () => assertQuicContract({
      caddyfile: h3Caddy,
      productionCompose: deceptiveCompose,
    }),
    /exactly h1 and h2/,
  );
});

test('detects a real short-form frontend UDP 443 publish without automatically permitting H3', () => {
  const compose = `services:
  frontend:
    ports:
      - "443:443/tcp"
      - "443:443/udp"
      - "[::]:443:443/udp"
`;

  const parsed = parseProductionFrontendPorts(compose);
  assert.equal(parsed.publishesUdp443, true);
  assert.deepEqual(parsed.ports[2], {
    target: 443,
    published: 443,
    protocol: 'udp',
  });
  assert.throws(
    () => assertQuicContract({ caddyfile: h3Caddy, productionCompose: compose }),
    /exactly h1 and h2/,
  );
});

test('detects a real long-form frontend UDP 443 publish', () => {
  const compose = `services:
  frontend:
    ports:
      - target: 443
        published: "443"
        protocol: udp
        mode: host
`;

  const result = parseProductionFrontendPorts(compose);
  assert.equal(result.publishesUdp443, true);
  assert.deepEqual(result.ports[0], {
    target: 443,
    published: 443,
    protocol: 'udp',
  });
});

test('does not count container-only UDP 443 or long-form TCP as host UDP 443', () => {
  const compose = `services:
  frontend:
    ports:
      - "443/udp"
      - target: 443
        published: 443
        protocol: tcp
`;

  assert.equal(parseProductionFrontendPorts(compose).publishesUdp443, false);
});

test('rejects missing or duplicate Compose extraction boundaries', async (t) => {
  const cases = [
    ['missing services', `frontend:\n  ports:\n    - "443:443"\n`],
    ['duplicate services', `services:\n  frontend:\n    ports:\n      - "443:443"\nservices:\n  other:\n    image: other\n`],
    ['missing frontend', `services:\n  backend:\n    ports:\n      - "443:443/udp"\n`],
    ['duplicate frontend', `services:\n  frontend:\n    ports:\n      - "443:443"\n  frontend:\n    ports:\n      - "443:443/udp"\n`],
    ['missing ports', `services:\n  frontend:\n    image: neryth-frontend\n`],
    ['duplicate ports', `services:\n  frontend:\n    ports:\n      - "443:443"\n    ports:\n      - "443:443/udp"\n`],
  ];

  for (const [name, compose] of cases) {
    await t.test(name, () => {
      assert.throws(
        () => parseProductionFrontendPorts(compose),
        /exactly one/,
      );
    });
  }
});

test('rejects unsupported or ambiguous Compose ports constructs', async (t) => {
  const cases = [
    ['inline ports list', `services:\n  frontend:\n    ports: ["443:443/udp"]\n`],
    ['anchor on ports', `services:\n  frontend:\n    ports: &published\n      - "443:443/udp"\n`],
    ['merge key in long form', `services:\n  frontend:\n    ports:\n      - target: 443\n        <<: *defaults\n        published: 443\n        protocol: udp\n`],
    ['duplicate long-form key', `services:\n  frontend:\n    ports:\n      - target: 443\n        published: 443\n        published: 444\n        protocol: udp\n`],
    ['frontend merge key', `services:\n  frontend:\n    <<: *defaults\n    ports:\n      - "443:443"\n`],
    ['port range', `services:\n  frontend:\n    ports:\n      - "443-444:443-444/udp"\n`],
    ['ambiguous indentation', `services:\n frontend:\n   ports:\n     - "443:443/udp"\n`],
  ];

  for (const [name, compose] of cases) {
    await t.test(name, () => {
      assert.throws(() => parseProductionFrontendPorts(compose));
    });
  }
});

test('rejects a listener-specific servers override even when the unqualified block is safe', () => {
  const caddyfile = `{
    servers {
        protocols h1 h2
    }
    servers :443 {
        protocols h1 h2 h3
    }
}
`;

  assert.throws(
    () => parseCaddyGlobalServers(caddyfile),
    /qualified servers blocks are forbidden/,
  );
});

test('rejects missing or duplicate unqualified servers blocks', () => {
  assert.throws(
    () => parseCaddyGlobalServers(`{\n    email ops@example.com\n}\n`),
    /exactly one unqualified servers block/,
  );
  assert.throws(
    () => parseCaddyGlobalServers(`{
    servers {
        protocols h1 h2
    }
    servers {
        protocols h1 h2
    }
}
`),
    /exactly one unqualified servers block/,
  );
});

test('rejects duplicate, missing, or H3 protocols directives', async (t) => {
  const cases = [
    ['missing', `{\n    servers {\n        trusted_proxies_strict\n    }\n}\n`],
    ['duplicate', `{\n    servers {\n        protocols h1 h2\n        protocols h1 h2\n    }\n}\n`],
    ['h3', h3Caddy],
  ];

  for (const [name, caddyfile] of cases) {
    await t.test(name, () => {
      assert.throws(
        () => parseCaddyGlobalServers(caddyfile),
        /exactly one protocols directive|exactly h1 and h2/,
      );
    });
  }
});

test('balanced global-options parsing ignores braces in comments and quoted values', () => {
  const caddyfile = `# misleading close brace }
{
    email "ops+{caddy}@example.com"
    servers {
        # misleading nested brace {
        protocols h1 h2
    }
}

{$APP_DOMAIN:localhost} {
    respond "ok"
}
`;

  assert.deepEqual(parseCaddyGlobalServers(caddyfile).protocols, ['h1', 'h2']);
});

test('rejects unbalanced or trailing duplicate global options blocks', () => {
  assert.throws(
    () => parseCaddyGlobalServers(`{\n    servers {\n        protocols h1 h2\n    }\n`),
    /unbalanced/,
  );
  assert.throws(
    () => parseCaddyGlobalServers(`${safeCaddy}\n{\n    servers { protocols h1 h2 }\n}\n`),
    /global options block/,
  );
  assert.throws(
    () => parseCaddyGlobalServers(`${safeCaddy}\n{ servers { protocols h1 h2 } }\n`),
    /global options block/,
  );
});

test('rejects imports that can inject global options', async (t) => {
  const cases = [
    ['inside global options', `{
    import injected-global-options
    servers {
        protocols h1 h2
    }
}
`],
    ['top-level after global options', `${safeCaddy}
import injected-global-options
`],
    ['top-level before global options', `import injected-global-options
${safeCaddy}
`],
  ];

  for (const [name, caddyfile] of cases) {
    await t.test(name, () => {
      assert.throws(
        () => parseCaddyGlobalServers(caddyfile),
        /import directives cannot inject global options/,
      );
    });
  }
});

test('rejects parse-time environment expansion in structural positions', async (t) => {
  const cases = [
    ['standalone global expansion', `{
    {$GLOBAL_OPTIONS}
    servers {
        protocols h1 h2
    }
}
`],
    ['listener expansion', `{
    servers {$LISTENER} {
        protocols h1 h2
    }
}
`],
    ['protocol expansion', `{
    servers {
        protocols h1 {$EXTRA_PROTOCOL}
    }
}
`],
    ['known variable in wrong context', `{
    servers {$APP_DOMAIN} {
        protocols h1 h2
    }
}
`],
  ];

  for (const [name, caddyfile] of cases) {
    await t.test(name, () => {
      assert.throws(
        () => parseCaddyGlobalServers(caddyfile),
        /parse-time environment expansion is not allowlisted/,
      );
    });
  }
});

test('allows only the current non-structural environment placeholder contexts', () => {
  const caddyfile = String.raw`{
    email {$ACME_EMAIL:admin@example.com}
    servers {
        protocols h1 h2
    }
}

{$APP_DOMAIN:localhost} {
    tls {
        dns {$DNS_PROVIDER:cloudflare} {$DNS_API_TOKEN}
    }
    handle {
        redir https://app.{$APP_DOMAIN}{uri} 301
    }
}

www.{$APP_DOMAIN:localhost} {
    redir https://{$APP_DOMAIN}{uri} 301
}

app.{$APP_DOMAIN:localhost} {
    respond "ok"
}

*.{$APP_DOMAIN:localhost} {
    respond "ok"
}

(cloudflare_origin_only) {
    route {
        @direct_origin not remote_ip \
            173.245.48.0/20 \
            {$SERVER_SWITCH_CANDIDATE_SOURCE_CIDR:127.0.0.1/32}
        abort @direct_origin
        @candidate_without_attestation {
            remote_ip {$SERVER_SWITCH_CANDIDATE_SOURCE_CIDR:127.0.0.1/32}
            not header X-Neryth-Origin-Attestation {$SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION:neryth-candidate-origin-access-disabled}
        }
        abort @candidate_without_attestation
    }
}
`;

  assert.deepEqual(parseCaddyGlobalServers(caddyfile).protocols, ['h1', 'h2']);
});
