#!/usr/bin/env node
'use strict';
const { mainForGate } = require('./adapter-core.cjs');
mainForGate('cloudflare-waf').then((code) => { process.exitCode = code; });
