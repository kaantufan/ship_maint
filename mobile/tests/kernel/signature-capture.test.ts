import { decodeSignaturePngBase64, persistCanonicalSignatureBytes } from '@/evidence/signature';
import { MAX_EVIDENCE_BYTES } from '@/evidence/types';
import type { EvidenceDiagnostic } from '@/evidence/diagnostics';

function png(bitDepth = 8): Uint8Array {
  const crc32 = (bytes: Uint8Array) => {
    let crc = 0xffffffff;
    for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const bytes = new Uint8Array(data.length + 12);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, data.length); bytes.set(new TextEncoder().encode(type), 4); bytes.set(data, 8);
    view.setUint32(data.length + 8, crc32(bytes.slice(4, data.length + 8)));
    return bytes;
  };
  const header = new Uint8Array(13); const view = new DataView(header.buffer);
  view.setUint32(0, 1); view.setUint32(4, 1); header.set([bitDepth, 6, 0, 0, 0], 8);
  return Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, ...chunk('IHDR', header),
    ...chunk('tEXt', new TextEncoder().encode('Author\0Synthetic')), ...chunk('IDAT', Uint8Array.from([0x78, 0x9c, 0x63, 0, 0, 0, 2, 0, 1])), ...chunk('IEND', new Uint8Array())]);
}

it.each([1, 2, 3, 4, 5, 6, 100])('decodes canonical base64 length %i without native/web globals', (size) => {
  const bytes = Buffer.from(Array.from({ length: size }, (_, index) => index % 256));
  expect(Buffer.from(decodeSignaturePngBase64(bytes.toString('base64')))).toEqual(bytes);
});
it.each(['', 'AA=', 'AB==', 'AAB=', 'AA!A', 'AA\nA', 'A===', '====', 'AA==AAAA'])('rejects malformed or noncanonical base64 %p', (input) => {
  expect(() => decodeSignaturePngBase64(input)).toThrow(expect.objectContaining({ code: 'EVIDENCE_FORMAT_INVALID' }));
});
it('rejects encoded input above the evidence cap before decoded plaintext allocation', () => {
  expect(() => decodeSignaturePngBase64('A'.repeat(Math.ceil(MAX_EVIDENCE_BYTES / 3) * 4 + 4)))
    .toThrow(expect.objectContaining({ code: 'EVIDENCE_OVERSIZE' }));
});
function destination(bytes: Uint8Array) {
  let stored: Uint8Array | null = null;
  const events: EvidenceDiagnostic[] = [];
  const input = { renderedBytes: bytes, destinationUri: '/owned/signature.png', isOwnedUri: (uri: string) => uri.startsWith('/owned/'),
    writeDestination: jest.fn(async (_uri: string, output: Uint8Array) => { stored = new Uint8Array(output); }),
    verifyDestination: jest.fn(async (_uri: string, count: number) => stored?.length === count),
    deleteDestination: jest.fn(async () => { stored = null; }), diagnostic: (event: EvidenceDiagnostic) => { events.push(event); } };
  return { input, events, stored: () => stored };
}
it('strips ancillary metadata and writes only canonical 8-bit PNG to owned destination', async () => {
  const fixture = destination(png());
  await expect(persistCanonicalSignatureBytes(fixture.input)).resolves.toBe('/owned/signature.png');
  expect(Buffer.from(fixture.stored()!).includes(Buffer.from('Synthetic'))).toBe(false);
  expect(fixture.stored()![24]).toBe(8);
  expect(fixture.input.deleteDestination).not.toHaveBeenCalled();
});
it('rejects observed native RGBA16 bytes and cleans owned destination instead of weakening PNG policy', async () => {
  const fixture = destination(png(16));
  await expect(persistCanonicalSignatureBytes(fixture.input)).rejects.toMatchObject({ code: 'EVIDENCE_FORMAT_INVALID' });
  expect(fixture.input.writeDestination).not.toHaveBeenCalled(); expect(fixture.input.deleteDestination).toHaveBeenCalledTimes(1);
  expect(fixture.events).toContainEqual({ stage: 'INSPECT', status: 'FAIL', code: 'EVIDENCE_FORMAT_INVALID' });
});
it('discards partial write plaintext and suppresses arbitrary native causes', async () => {
  const fixture = destination(png()); fixture.input.writeDestination.mockRejectedValue(new Error('synthetic-private-write'));
  await expect(persistCanonicalSignatureBytes(fixture.input)).rejects.toMatchObject({ code: 'EVIDENCE_PERSISTENCE_FAILED' });
  expect(fixture.input.deleteDestination).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(fixture.events)).not.toContain('synthetic-private-write');
});
it('never writes or deletes outside owned capture authority', async () => {
  const fixture = destination(png()); fixture.input.destinationUri = '/foreign/signature.png';
  await expect(persistCanonicalSignatureBytes(fixture.input)).rejects.toMatchObject({ code: 'EVIDENCE_PERSISTENCE_FAILED' });
  expect(fixture.input.writeDestination).not.toHaveBeenCalled(); expect(fixture.input.deleteDestination).not.toHaveBeenCalled();
});
