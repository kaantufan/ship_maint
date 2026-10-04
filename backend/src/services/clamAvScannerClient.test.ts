import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
    parseClamAvScanResponse,
    parseClamAvVersion,
    scanBufferWithClamAv,
} from './clamAvScannerClient';
import { getMalwareScannerConfig, MALWARE_SCAN_ERROR_CODES } from '../config/malwareScanner';

describe('ClamAV protocol parser', () => {
    const now = new Date('2026-08-14T09:00:00.000Z');

    it('accepts only the exact OK and FOUND terminal grammar', () => {
        expect(parseClamAvScanResponse('stream: OK')).toEqual({ status: 'CLEAN', findingName: null });
        expect(parseClamAvScanResponse('stream: Eicar-Signature FOUND')).toEqual({
            status: 'INFECTED', findingName: 'Eicar-Signature',
        });
        expect(parseClamAvScanResponse('stream: OK FOUND')).toBe(MALWARE_SCAN_ERROR_CODES.PROTOCOL_INVALID);
        expect(parseClamAvScanResponse('stream: Error Access denied')).toBe(MALWARE_SCAN_ERROR_CODES.PROTOCOL_INVALID);
    });

    it('rejects malformed, future and stale signature metadata', () => {
        expect(parseClamAvVersion('not clamav', now)).toBe(MALWARE_SCAN_ERROR_CODES.PROTOCOL_INVALID);
        expect(parseClamAvVersion('ClamAV 1.4.5/28080/Sun Aug 2 2026', now))
            .toBe(MALWARE_SCAN_ERROR_CODES.SIGNATURE_STALE);
        expect(parseClamAvVersion('ClamAV 1.4.5/28081/Fri Aug 14 2026 08:00:00 GMT', now))
            .toEqual(expect.objectContaining({ engineVersion: '1.4.5', signatureVersion: '28081' }));
    });

    it('fails oversized input without opening a socket or leaking transport errors', async () => {
        const socketFactory = () => { throw new Error('secret transport failure'); };
        const config = { ...getMalwareScannerConfig({}), maxBytes: 2 };
        await expect(scanBufferWithClamAv(Buffer.from('three'), config, socketFactory as never, now))
            .resolves.toEqual({ status: 'FAILED', errorCode: MALWARE_SCAN_ERROR_CODES.INPUT_TOO_LARGE });
        await expect(scanBufferWithClamAv(Buffer.from('x'), config, socketFactory as never, now))
            .resolves.toEqual({ status: 'FAILED', errorCode: MALWARE_SCAN_ERROR_CODES.PROCESSING_FAILED });
    });

    it('sends bounded VERSION and INSTREAM frames and accepts only the daemon terminal response', async () => {
        const sockets: Array<EventEmitter & {
            writes: Buffer[]; write: ReturnType<typeof vi.fn>; setTimeout: ReturnType<typeof vi.fn>;
            destroy: ReturnType<typeof vi.fn>;
        }> = [];
        const factory = () => {
            const socket = Object.assign(new EventEmitter(), {
                writes: [] as Buffer[],
                setTimeout: vi.fn(),
                destroy: vi.fn(),
                write: vi.fn((chunk: Buffer) => {
                    socket.writes.push(Buffer.from(chunk));
                    if (socket.writes[0]?.equals(Buffer.from('zVERSION\0'))) {
                        socket.emit('data', Buffer.from('ClamAV 1.4.5/28081/Fri Aug 14 2026 08:00:00 GMT\0'));
                    } else if (chunk.length === 4 && chunk.equals(Buffer.alloc(4))) {
                        socket.emit('data', Buffer.from('stream: OK\0'));
                    }
                    return true;
                }),
            });
            sockets.push(socket);
            queueMicrotask(() => socket.emit('connect'));
            return socket;
        };
        await expect(scanBufferWithClamAv(
            Buffer.from('safe'), getMalwareScannerConfig({}), factory as never, now,
        )).resolves.toMatchObject({ status: 'CLEAN', engineVersion: '1.4.5', signatureVersion: '28081' });
        expect(sockets).toHaveLength(2);
        expect(sockets[1].writes[0]).toEqual(Buffer.from('zINSTREAM\0'));
        expect(sockets[1].writes[1].readUInt32BE(0)).toBe(4);
        expect(sockets[1].writes[2]).toEqual(Buffer.from('safe'));
        expect(sockets[1].writes[3]).toEqual(Buffer.alloc(4));
    });

    it('maps timeout and excessive daemon output to allowlisted failures', async () => {
        const timeoutFactory = () => {
            const socket = Object.assign(new EventEmitter(), {
                write: vi.fn(), setTimeout: vi.fn(), destroy: vi.fn(),
            });
            queueMicrotask(() => {
                socket.emit('connect');
                queueMicrotask(() => socket.emit('timeout'));
            });
            return socket;
        };
        await expect(scanBufferWithClamAv(
            Buffer.from('safe'), getMalwareScannerConfig({}), timeoutFactory as never, now,
        )).resolves.toEqual({ status: 'FAILED', errorCode: MALWARE_SCAN_ERROR_CODES.TIMEOUT });

        const outputFactory = () => {
            const socket = Object.assign(new EventEmitter(), {
                write: vi.fn(() => {
                    socket.emit('data', Buffer.alloc(10));
                    return true;
                }),
                setTimeout: vi.fn(), destroy: vi.fn(),
            });
            queueMicrotask(() => socket.emit('connect'));
            return socket;
        };
        await expect(scanBufferWithClamAv(
            Buffer.from('safe'),
            { ...getMalwareScannerConfig({}), maxOutputBytes: 4 },
            outputFactory as never,
            now,
        )).resolves.toEqual({
            status: 'FAILED', errorCode: MALWARE_SCAN_ERROR_CODES.OUTPUT_TOO_LARGE,
        });
    });

    it('releases the connection deadline after an early socket error', async () => {
        vi.useFakeTimers();
        try {
            const socket = Object.assign(new EventEmitter(), {
                write: vi.fn(), setTimeout: vi.fn(), destroy: vi.fn(),
            });
            const factory = () => {
                queueMicrotask(() => socket.emit('error', new Error('private transport endpoint')));
                return socket;
            };
            await expect(scanBufferWithClamAv(
                Buffer.from('safe'), getMalwareScannerConfig({}), factory as never, now,
            )).resolves.toEqual({ status: 'FAILED', errorCode: MALWARE_SCAN_ERROR_CODES.CONNECT_FAILED });
            expect(socket.destroy).toHaveBeenCalledOnce();
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });
});
