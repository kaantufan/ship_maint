#!/usr/bin/env node
'use strict';
const { mainForGate } = require('./adapter-core.cjs');
mainForGate('redis-outage').then((code) => { process.exitCode = code; });
