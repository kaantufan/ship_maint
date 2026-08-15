#!/usr/bin/env node
'use strict';
const { mainForGate } = require('./adapter-core.cjs');
mainForGate('backup-restore').then((code) => { process.exitCode = code; });
