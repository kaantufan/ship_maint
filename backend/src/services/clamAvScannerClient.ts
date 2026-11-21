import net from 'node:net';
import {
    getMalwareScannerConfig,
    MALWARE_SCAN_ERROR_CODES,
    type MalwareScanErrorCode,
    type MalwareScannerConfig,
} from '../config/malwareScanner';

export type ClamAvScanResult =
    | {
        status: 'CLEAN' | 'INFECTED';
        engine: 'ClamAV';
        engineVersion: string;
        signatureVersion: string;
        signatureDate: Date;
        findingName: string | null;
    }
    | { status: 'FAILED'; errorCode: MalwareScanErrorCode };

type SocketFactory = (options: net.NetConnectOpts) => net.Socket;

function failed(errorCode: MalwareScanErrorCode): ClamAvScanResult {
    return { status: 'FAILED', errorCode };
}

function command(
    payload: readonly Buffer[],
    config: MalwareScannerConfig,
    timeoutMs: number,
    socketFactory: SocketFactory,
): Promise<string> {
    return new Promise((resolve, reject) => {
        let settled = false;
        let connected = false;
        let output = Buffer.alloc(0);
        const socket = socketFactory({ host: config.host, port: config.port });
        const finish = (error?: MalwareScanErrorCode, value?: string) => {
            if (settled) return;
            settled = true;
            clearTimeout(connectTimer);
            socket.destroy();
            if (error) reject(new Error(error));
            else resolve(value || '');
        };
        const connectTimer = setTimeout(
            () => finish(MALWARE_SCAN_ERROR_CODES.CONNECT_FAILED),
            config.connectTimeoutMs,
        );
        socket.once('connect', () => {
            connected = true;
            clearTimeout(connectTimer);
            socket.setTimeout(timeoutMs);
            for (const chunk of payload) socket.write(chunk);
        });
        socket.on('data', (chunk) => {
            output = Buffer.concat([output, chunk]);
            if (output.length > config.maxOutputBytes) {
                finish(MALWARE_SCAN_ERROR_CODES.OUTPUT_TOO_LARGE);
                return;
            }
            const terminator = output.indexOf(0);
            if (terminator >= 0) finish(undefined, output.subarray(0, terminator).toString('utf8'));
        });
        socket.once('timeout', () => finish(MALWARE_SCAN_ERROR_CODES.TIMEOUT));
        socket.once('error', () => finish(
            connected ? MALWARE_SCAN_ERROR_CODES.PROCESSING_FAILED : MALWARE_SCAN_ERROR_CODES.CONNECT_FAILED,
        ));
        socket.once('end', () => {
            if (!settled && output.length > 0) finish(undefined, output.toString('utf8').trim());
            else if (!settled) finish(MALWARE_SCAN_ERROR_CODES.PROTOCOL_INVALID);
        });
    });
}

export function parseClamAvVersion(
    value: string,
    now = new Date(),
    maxSignatureAgeMs = 72 * 60 * 60 * 1_000,
): { engineVersion: string; signatureVersion: string; signatureDate: Date } | MalwareScanErrorCode {
    const match = /^ClamAV\s+([^/\s]+)\/(\d+)\/(.+)$/.exec(value.trim());
    if (!match) return MALWARE_SCAN_ERROR_CODES.PROTOCOL_INVALID;
    const signatureDate = new Date(match[3]);
    if (!Number.isFinite(signatureDate.getTime())) return MALWARE_SCAN_ERROR_CODES.PROTOCOL_INVALID;
    const age = now.getTime() - signatureDate.getTime();
    if (age < -5 * 60 * 1_000 || age > maxSignatureAgeMs) {
        return MALWARE_SCAN_ERROR_CODES.SIGNATURE_STALE;
    }
    return { engineVersion: match[1], signatureVersion: match[2], signatureDate };
}

export function parseClamAvScanResponse(value: string):
    | { status: 'CLEAN'; findingName: null }
    | { status: 'INFECTED'; findingName: string }
    | MalwareScanErrorCode {
    const clean = /^stream:\s+OK$/.exec(value.trim());
    if (clean) return { status: 'CLEAN', findingName: null };
    const infected = /^stream:\s+([^\r\n\0]{1,256})\s+FOUND$/.exec(value.trim());
    if (infected && !/^(?:OK|ERROR)$/i.test(infected[1])) {
        return { status: 'INFECTED', findingName: infected[1] };
    }
    return MALWARE_SCAN_ERROR_CODES.PROTOCOL_INVALID;
}

export async function scanBufferWithClamAv(
    bytes: Buffer,
    config = getMalwareScannerConfig(),
    socketFactory: SocketFactory = (options) => net.createConnection(options),
    now = new Date(),
): Promise<ClamAvScanResult> {
    if (bytes.length === 0 || bytes.length > config.maxBytes) {
        return failed(MALWARE_SCAN_ERROR_CODES.INPUT_TOO_LARGE);
    }
    try {
        const rawVersion = await command(
            [Buffer.from('zVERSION\0', 'ascii')], config, config.connectTimeoutMs, socketFactory,
        );
        const version = parseClamAvVersion(rawVersion, now, config.maxSignatureAgeMs);
        if (typeof version === 'string') return failed(version);

        const length = Buffer.allocUnsafe(4);
        length.writeUInt32BE(bytes.length, 0);
        const terminal = Buffer.alloc(4);
        const rawScan = await command(
            [Buffer.from('zINSTREAM\0', 'ascii'), length, bytes, terminal],
            config,
            config.scanTimeoutMs,
            socketFactory,
        );
        const scan = parseClamAvScanResponse(rawScan);
        if (typeof scan === 'string') return failed(scan);
        return {
            status: scan.status,
            engine: 'ClamAV',
            engineVersion: version.engineVersion,
            signatureVersion: version.signatureVersion,
            signatureDate: version.signatureDate,
            findingName: scan.findingName,
        };
    } catch (error) {
        const code = error instanceof Error ? error.message : '';
        const allowlisted = Object.values(MALWARE_SCAN_ERROR_CODES).includes(code as MalwareScanErrorCode)
            ? code as MalwareScanErrorCode
            : MALWARE_SCAN_ERROR_CODES.PROCESSING_FAILED;
        return failed(allowlisted);
    }
}
