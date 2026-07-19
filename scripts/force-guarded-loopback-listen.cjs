'use strict';

if (
    process.env.NODE_ENV !== 'development'
    || process.env.ALLOW_AUDIT_FIXTURE !== 'NERYTH_DISPOSABLE_AUDIT'
    || !/^\d+$/.test(process.env.GUARDED_BACKEND_PORT ?? '')
) {
    throw new Error('The guarded loopback preload is restricted to the disposable audit launcher.');
}

const net = require('node:net');
const guardedPort = Number(process.env.GUARDED_BACKEND_PORT);
const originalListen = net.Server.prototype.listen;

net.Server.prototype.listen = function guardedLoopbackListen(...args) {
    if (args[0] === guardedPort && typeof args[1] !== 'string') {
        args.splice(1, 0, '127.0.0.1');
    } else if (args[0] && typeof args[0] === 'object' && args[0].port === guardedPort) {
        args[0] = { ...args[0], host: '127.0.0.1' };
    }
    return originalListen.apply(this, args);
};
