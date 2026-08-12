import https from 'node:https';
import net from 'node:net';
import { validatePublicUrlEx } from './urlValidator';

export type OutboundStatusClassification = {
  ok: boolean;
  retryable: boolean;
  code: 'WEBHOOK_DELIVERED' | 'WEBHOOK_REDIRECT_REJECTED' | 'WEBHOOK_RATE_LIMITED' | 'WEBHOOK_REMOTE_4XX' | 'WEBHOOK_REMOTE_5XX' | 'WEBHOOK_REMOTE_STATUS_INVALID';
};

export class SafeOutboundRequestError extends Error {
  constructor(public readonly code: string, public readonly retryable: boolean) {
    super(code);
    this.name = 'SafeOutboundRequestError';
  }
}

function normalizedAddress(value: string): string {
  const lower = value.toLowerCase();
  return lower.startsWith('::ffff:') && net.isIPv4(lower.slice(7)) ? lower.slice(7) : lower;
}

export function selectPinnedAddress(addresses: string[]): string {
  const unique = [...new Set(addresses.map(normalizedAddress))].sort((left, right) => {
    const familyDelta = net.isIPv4(left) ? -1 : net.isIPv4(right) ? 1 : 0;
    return familyDelta || left.localeCompare(right);
  });
  if (unique.length === 0) throw new SafeOutboundRequestError('WEBHOOK_DNS_EMPTY', false);
  return unique[0];
}

export function assertPeerMatches(peer: string | undefined, approvedAddresses: string[]): void {
  const approved = new Set(approvedAddresses.map(normalizedAddress));
  if (!peer || !approved.has(normalizedAddress(peer))) {
    throw new SafeOutboundRequestError('WEBHOOK_PEER_MISMATCH', false);
  }
}

export function classifyOutboundStatus(status: number): OutboundStatusClassification {
  if (status >= 200 && status < 300) return { ok: true, retryable: false, code: 'WEBHOOK_DELIVERED' };
  if (status >= 300 && status < 400) return { ok: false, retryable: false, code: 'WEBHOOK_REDIRECT_REJECTED' };
  if (status === 408 || status === 425 || status === 429) return { ok: false, retryable: true, code: status === 429 ? 'WEBHOOK_RATE_LIMITED' : 'WEBHOOK_REMOTE_4XX' };
  if (status >= 400 && status < 500) return { ok: false, retryable: false, code: 'WEBHOOK_REMOTE_4XX' };
  if (status >= 500 && status < 600) return { ok: false, retryable: true, code: 'WEBHOOK_REMOTE_5XX' };
  return { ok: false, retryable: false, code: 'WEBHOOK_REMOTE_STATUS_INVALID' };
}

export interface SafeOutboundRequestOptions {
  headers?: Record<string, string>;
  body: string;
  totalTimeoutMs?: number;
  inactivityTimeoutMs?: number;
}

export async function postToPublicUrl(url: string, options: SafeOutboundRequestOptions): Promise<{ status: number }> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new SafeOutboundRequestError('WEBHOOK_URL_REJECTED', false);
  }
  const validation = await validatePublicUrlEx(url);
  if (validation.error || !validation.resolvedIps?.length) {
    throw new SafeOutboundRequestError('WEBHOOK_PRIVATE_ADDRESS', false);
  }
  const approvedAddresses = validation.resolvedIps;
  const pinnedAddress = selectPinnedAddress(approvedAddresses);
  const totalTimeoutMs = Math.min(Math.max(options.totalTimeoutMs ?? 10_000, 100), 15_000);
  const inactivityTimeoutMs = Math.min(Math.max(options.inactivityTimeoutMs ?? 3_000, 100), totalTimeoutMs);

  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (error?: Error, value?: { status: number }) => {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimer);
      if (error) reject(error); else resolve(value!);
    };
    const totalTimer = setTimeout(() => {
      request.destroy(new SafeOutboundRequestError('WEBHOOK_TOTAL_TIMEOUT', true));
    }, totalTimeoutMs);
    const hostHeader = parsed.port && parsed.port !== '443' ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
    const request = https.request({
      protocol: 'https:',
      hostname: pinnedAddress,
      port: parsed.port ? Number(parsed.port) : 443,
      path: `${parsed.pathname}${parsed.search}`,
      method: 'POST',
      servername: net.isIP(parsed.hostname) ? undefined : parsed.hostname,
      rejectUnauthorized: true,
      headers: { ...options.headers, Host: hostHeader, 'Content-Length': Buffer.byteLength(options.body).toString() },
    }, (response) => {
      try {
        assertPeerMatches(response.socket.remoteAddress, approvedAddresses);
        const status = response.statusCode ?? 0;
        const classification = classifyOutboundStatus(status);
        response.resume();
        response.destroy();
        if (classification.code === 'WEBHOOK_REDIRECT_REJECTED') {
          settle(new SafeOutboundRequestError(classification.code, false));
          return;
        }
        settle(undefined, { status });
      } catch (error) {
        response.destroy();
        settle(error instanceof Error ? error : new SafeOutboundRequestError('WEBHOOK_REQUEST_FAILED', true));
      }
    });
    request.setTimeout(inactivityTimeoutMs, () => {
      request.destroy(new SafeOutboundRequestError('WEBHOOK_INACTIVITY_TIMEOUT', true));
    });
    request.once('error', (error) => {
      settle(error instanceof SafeOutboundRequestError ? error : new SafeOutboundRequestError('WEBHOOK_NETWORK_ERROR', true));
    });
    request.end(options.body);
  });
}
