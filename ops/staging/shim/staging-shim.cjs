'use strict';
// Staging-only preload (node --require). Two narrow patches, nothing else; refuses to run without STAGING_SHIM=1.
//
// 1) Turnstile. The production code insists on a real siteverify round trip whose answer must carry
//    hostname=staging.neryth.com and the exact action. Cloudflare's public TEST keys cannot satisfy that
//    (the test secret answers with a dummy hostname and empty action), and the real widget cannot be bound to
//    staging.neryth.com without access to the Cloudflare zone. So: the documented dummy token produced by the
//    test site key (1x00000000000000000000AA) is accepted locally; any other token still goes through the
//    real verifier (which will fail closed in staging).
// 2) MX lookup for *.test. The e-mail deliverability gate drops recipients whose domain has no MX/A record.
//    Test users live at @staging.neryth.test (RFC 6761, never resolvable), so resolveMx() answers with the
//    capture server for names ending in .test and defers to real DNS for everything else.
if (process.env.STAGING_SHIM !== '1') return;

const Module = require('module');
const dnsPromises = require('node:dns/promises');

const DUMMY_TURNSTILE_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';
const mailHost = process.env.STAGING_MAIL_HOST || 'mailcatch';

const realResolveMx = dnsPromises.resolveMx.bind(dnsPromises);
dnsPromises.resolveMx = async function stagingResolveMx(domain, ...rest) {
  if (typeof domain === 'string' && /\.test$/i.test(domain)) return [{ exchange: mailHost, priority: 10 }];
  return realResolveMx(domain, ...rest);
};

const realLoad = Module._load;
Module._load = function stagingLoad(request, parent, isMain) {
  const loaded = realLoad.apply(this, arguments);
  if (loaded && typeof loaded.verifyTurnstile === 'function' && !loaded.__stagingPatched
      && /turnstileService/.test(String(request))) {
    const real = loaded.verifyTurnstile;
    try {
      loaded.verifyTurnstile = async function stagingVerifyTurnstile(token, ...rest) {
        if (token === DUMMY_TURNSTILE_TOKEN) return { success: true };
        return real.call(this, token, ...rest);
      };
      Object.defineProperty(loaded, '__stagingPatched', { value: true });
      process.stderr.write('[staging-shim] turnstile dummy-token patch active\n');
    } catch (error) {
      process.stderr.write('[staging-shim] turnstile patch FAILED: ' + (error && error.message) + '\n');
    }
  }
  return loaded;
};
