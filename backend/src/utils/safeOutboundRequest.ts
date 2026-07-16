import net from 'node:net';
import type { LookupFunction } from 'node:net';

import { Agent, fetch } from 'undici';

import { validatePublicUrlEx } from './urlValidator';

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 64 * 1_024;

export interface SafeOutboundResponse {
    readonly ok: boolean;
    readonly status: number;
}

export interface SafePublicPostOptions {
    readonly body: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly timeoutMs?: number;
}

function pinnedLookup(expectedHostname: string, address: string): LookupFunction {
    const family = net.isIP(address);
    if (family !== 4 && family !== 6) throw new Error('Validated outbound address is invalid');

    return (hostname, options, callback) => {
        if (hostname.toLowerCase() !== expectedHostname.toLowerCase()) {
            callback(new Error('Outbound hostname changed after validation'), '', 0);
            return;
        }
        if (typeof options === 'object' && options?.all) {
            callback(null, [{ address, family }]);
            return;
        }
        callback(null, address, family);
    };
}

export async function postToPublicUrl(
    rawUrl: string,
    options: SafePublicPostOptions,
): Promise<SafeOutboundResponse> {
    const target = new URL(rawUrl);
    if (Object.keys(options.headers).some((name) => name.toLowerCase() === 'host')) {
        throw new Error('Outbound Host header override is not allowed');
    }

    const validation = await validatePublicUrlEx(target.toString());
    if (validation.error || !validation.resolvedIps?.length) {
        throw new Error(`URL validation failed: ${validation.error || 'no public address'}`);
    }

    const address = validation.resolvedIps[0];
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) {
        throw new Error('Outbound timeout is outside the allowed range');
    }

    const dispatcher = new Agent({
        connections: 1,
        pipelining: 1,
        connectTimeout: timeoutMs,
        headersTimeout: timeoutMs,
        bodyTimeout: timeoutMs,
        maxResponseSize: MAX_RESPONSE_BYTES,
        connect: {
            lookup: pinnedLookup(target.hostname, address),
        },
    });

    try {
        const response = await fetch(target, {
            body: options.body,
            dispatcher,
            headers: { ...options.headers },
            method: 'POST',
            redirect: 'manual',
            signal: AbortSignal.timeout(timeoutMs),
        });
        await response.body?.cancel();
        if (response.status >= 300 && response.status < 400) {
            throw new Error('Outbound redirect refused');
        }
        return { ok: response.ok, status: response.status };
    } finally {
        await dispatcher.close();
    }
}
