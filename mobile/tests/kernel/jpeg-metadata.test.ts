import { inspectSanitizedJpeg } from '@/evidence/jpeg';
import { stripReencodedJpegMetadata } from '@/evidence/jpegMetadata';
import { MAX_EVIDENCE_BYTES } from '@/evidence/types';

const soi = [0xff, 0xd8];
const eoi = [0xff, 0xd9];
const sos = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0];
const ascii = (value: string) => Array.from(new TextEncoder().encode(value));
const segment = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >>> 8, (body.length + 2) & 0xff, ...body];
const jpeg = (...parts: number[][]) => Uint8Array.from([...soi, ...parts.flat(), ...eoi]);
const formatError = { code: 'EVIDENCE_FORMAT_INVALID' };

describe('metadata removal after JPEG pixel normalization', () => {
  it('preserves the same metadata-free bytes, including JFIF, ICC, Adobe and comment segments', () => {
    const bytes = jpeg(segment(0xe0, ascii('JFIF\0')), segment(0xe2, ascii('ICC_PROFILE\0')),
      segment(0xee, ascii('Adobe')), segment(0xfe, ascii('unchanged')), sos, [1, 2, 3]);
    expect(stripReencodedJpegMetadata(bytes)).toBe(bytes);
    expect(inspectSanitizedJpeg(bytes).byteSize).toBe(bytes.byteLength);
  });

  it.each([
    ['EXIF', 0xe1, 'Exif\0\0GPSLatitude'],
    ['XMP', 0xe1, 'http://ns.adobe.com/xap/1.0/'],
    ['extended XMP', 0xe1, 'http://ns.adobe.com/xmp/extension/'],
    ['IPTC', 0xed, 'Photoshop 3.0\0IPTC'],
    ['unrecognized APP1 payload', 0xe1, 'private data'],
  ])('removes the complete %s segment without changing the source or image data', (_name, marker, payload) => {
    const keep = segment(0xe2, ascii('ICC_PROFILE\0'));
    const bytes = jpeg(segment(marker, ascii(payload)), keep, sos, [7, 8, 9]);
    const original = bytes.slice();
    expect(() => inspectSanitizedJpeg(bytes)).toThrow(expect.objectContaining({ code: 'EVIDENCE_METADATA_PRESENT' }));
    const result = stripReencodedJpegMetadata(bytes);
    expect(result).toEqual(jpeg(keep, sos, [7, 8, 9]));
    expect(bytes).toEqual(original);
    expect(inspectSanitizedJpeg(result).byteSize).toBe(result.byteLength);
    expect(result.buffer.byteLength).toBe(result.byteLength);
  });

  it('walks progressive scans and removes metadata between scans and immediately before EOI', () => {
    const frame = segment(0xc2, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
    const tables = segment(0xc4, [0, 0, 0]);
    const firstScan = [1, 0xff, 0x00, 0xe1, 2, 0xff, 0xd0, 3];
    const secondScan = [4, 0xff, 0xd7, 5];
    const bytes = jpeg(frame, sos, firstScan, segment(0xe1, ascii('Exif\0\0')),
      tables, sos, secondScan, segment(0xed, ascii('IPTC')));
    expect(stripReencodedJpegMetadata(bytes)).toEqual(jpeg(frame, sos, firstScan, tables, sos, secondScan));
  });

  it('preserves stuffed marker-like bytes, all restart markers, TEM and marker fill bytes', () => {
    const entropy = [9, 0xff, 0x00, 0xe1, 0, 2, ...Array.from({ length: 8 }, (_, i) => [0xff, 0xd0 + i, i]).flat(), 0xff, 0x01, 6];
    const bytes = jpeg([0xff], segment(0xe0, ascii('JFIF\0')), sos, entropy, [0xff]);
    expect(stripReencodedJpegMetadata(bytes)).toBe(bytes);
  });

  it('does not interpret marker-like bytes inside a retained segment payload', () => {
    const keep = segment(0xe2, [0xff, 0xe1, 0, 2, 0xff, 0xd9]);
    const bytes = jpeg(segment(0xe1, [1, 2]), keep, sos, [3]);
    expect(stripReencodedJpegMetadata(bytes)).toEqual(jpeg(keep, sos, [3]));
  });

  it('leaves forbidden text in entropy untouched so the independent inspection still rejects it', () => {
    const bytes = jpeg(segment(0xe1, [1]), sos, ascii('GPSLatitude'));
    const sanitized = stripReencodedJpegMetadata(bytes);
    expect(() => inspectSanitizedJpeg(sanitized)).toThrow(expect.objectContaining({ code: 'EVIDENCE_METADATA_PRESENT' }));
  });

  it.each([
    ['missing SOI', Uint8Array.from([0, 0, ...sos, ...eoi])],
    ['missing scan', jpeg(segment(0xe0, []))],
    ['zero segment length', jpeg([0xff, 0xe1, 0, 0], sos)],
    ['one-byte segment length', jpeg([0xff, 0xed, 0, 1], sos)],
    ['truncated length', Uint8Array.from([...soi, 0xff, 0xe1, 0])],
    ['oversized declared segment', jpeg([0xff, 0xe1, 0xff, 0xff], sos)],
    ['truncated scan header', jpeg([0xff, 0xda, 0, 30])],
    ['truncated metadata after a scan', jpeg(sos, [1], [0xff, 0xed, 0, 30])],
    ['missing EOI', Uint8Array.from([...soi, ...sos, 1, 2])],
    ['truncated entropy marker', Uint8Array.from([...soi, ...sos, 1, 0xff])],
    ['stuffed EOI is not an end marker', Uint8Array.from([...soi, ...sos, 0xff, 0x00, 0xd9])],
    ['trailing bytes', Uint8Array.from([...jpeg(sos, [1]), 0])],
    ['nested image', jpeg(sos, soi)],
    ['data outside a scan', jpeg([7], sos)],
    ['stuffed byte outside a scan', jpeg([0xff, 0x00], sos)],
    ['restart outside a scan', jpeg([0xff, 0xd0], sos)],
    ['ambiguous stuffed fill', jpeg(sos, [0xff, 0xff, 0x00])],
    ['reserved marker', jpeg([0xff, 0x02, 0, 2], sos)],
  ])('rejects %s without returning partially sanitized bytes', (_name, bytes) => {
    expect(() => stripReencodedJpegMetadata(bytes)).toThrow(expect.objectContaining(formatError));
  });

  it('rejects an oversized input before parsing or allocating an output', () => {
    expect(() => stripReencodedJpegMetadata(new Uint8Array(MAX_EVIDENCE_BYTES + 1)))
      .toThrow(expect.objectContaining({ code: 'EVIDENCE_OVERSIZE' }));
  });
});
