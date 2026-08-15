#!/usr/bin/env node
'use strict';
const { mainForGate } = require('./adapter-core.cjs');
mainForGate('forward-fix').then((code) => { process.exitCode = code; });
