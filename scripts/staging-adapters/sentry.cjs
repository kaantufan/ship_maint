#!/usr/bin/env node
'use strict';
const { mainForGate } = require('./adapter-core.cjs');
mainForGate('sentry').then((code) => { process.exitCode = code; });
