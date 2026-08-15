#!/usr/bin/env node
'use strict';
const { mainForGate } = require('./adapter-core.cjs');
mainForGate('provider-outage').then((code) => { process.exitCode = code; });
