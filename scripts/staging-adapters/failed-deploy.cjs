#!/usr/bin/env node
'use strict';
const { mainForGate } = require('./adapter-core.cjs');
mainForGate('failed-deploy').then((code) => { process.exitCode = code; });
