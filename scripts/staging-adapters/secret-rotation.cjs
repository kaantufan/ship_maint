#!/usr/bin/env node
'use strict';
const { mainForGate } = require('./adapter-core.cjs');
mainForGate('secret-rotation').then((code) => { process.exitCode = code; });
