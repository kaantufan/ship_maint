#!/usr/bin/env node
'use strict';

const { ProxyAgent, setGlobalDispatcher } = require('undici');

const proxyUrl = process.env.HTTPS_PROXY;
if (proxyUrl !== 'http://neryth-ai-eval-proxy:3128') {
  throw new Error('AI evaluator requires the pinned internal CONNECT proxy');
}
if (process.env.OPENAI_BASE_URL) {
  throw new Error('AI evaluator refuses an alternate provider authority');
}

setGlobalDispatcher(new ProxyAgent({ uri: proxyUrl }));
