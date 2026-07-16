import path from 'node:path';

interface UploadFileDescriptor {
    readonly buffer: Buffer;
    readonly mimetype: string;
    readonly originalname: string;
}

const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const COMPOUND_FILE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ZIP_CENTRAL_DIRECTORY_MAGIC = 0x02014b50;
const ZIP_END_OF_CENTRAL_DIRECTORY_MAGIC = 0x06054b50;
const MAX_ZIP_ENTRIES = 2_000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 100 * 1_024 * 1_024;
const MAX_ZIP_EXPANSION_RATIO = 200;

function startsWith(buffer: Buffer, signature: Buffer): boolean {
    return buffer.length >= signature.length && buffer.subarray(0, signature.length).equals(signature);
}

function isJpeg(buffer: Buffer): boolean {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}

function isGif(buffer: Buffer): boolean {
    if (buffer.length < 6) return false;
    const signature = buffer.subarray(0, 6).toString('ascii');
    return signature === 'GIF87a' || signature === 'GIF89a';
}

function isWebp(buffer: Buffer): boolean {
    return buffer.length >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP';
}

function isZip(buffer: Buffer): boolean {
    return buffer.length >= 4 &&
        buffer[0] === 0x50 &&
        buffer[1] === 0x4b &&
        [0x03, 0x05, 0x07].includes(buffer[2]) &&
        [0x04, 0x06, 0x08].includes(buffer[3]);
}

interface ZipDirectory {
    readonly names: ReadonlySet<string>;
    readonly totalCompressedBytes: number;
    readonly totalUncompressedBytes: number;
}

function readZipDirectory(buffer: Buffer): ZipDirectory | null {
    // EOCD must be within the final 65,557 bytes (maximum ZIP comment + record).
    const searchStart = Math.max(0, buffer.length - 65_557);
    let eocdOffset = -1;
    for (let offset = buffer.length - 22; offset >= searchStart; offset -= 1) {
        if (buffer.readUInt32LE(offset) === ZIP_END_OF_CENTRAL_DIRECTORY_MAGIC) {
            eocdOffset = offset;
            break;
        }
    }
    if (eocdOffset < 0 || eocdOffset + 22 > buffer.length) return null;

    const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
    const directoryDisk = buffer.readUInt16LE(eocdOffset + 6);
    const entriesOnDisk = buffer.readUInt16LE(eocdOffset + 8);
    const entryCount = buffer.readUInt16LE(eocdOffset + 10);
    const directorySize = buffer.readUInt32LE(eocdOffset + 12);
    const directoryOffset = buffer.readUInt32LE(eocdOffset + 16);
    const commentLength = buffer.readUInt16LE(eocdOffset + 20);

    // Multi-disk and ZIP64 archives are deliberately unsupported by the upload gate.
    if (diskNumber !== 0 || directoryDisk !== 0 || entriesOnDisk !== entryCount) return null;
    if (entryCount === 0 || entryCount > MAX_ZIP_ENTRIES) return null;
    if (eocdOffset + 22 + commentLength !== buffer.length) return null;
    if (directoryOffset + directorySize > eocdOffset) return null;

    const names = new Set<string>();
    let totalCompressedBytes = 0;
    let totalUncompressedBytes = 0;
    let offset = directoryOffset;

    for (let index = 0; index < entryCount; index += 1) {
        if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== ZIP_CENTRAL_DIRECTORY_MAGIC) {
            return null;
        }
        const compressedBytes = buffer.readUInt32LE(offset + 20);
        const uncompressedBytes = buffer.readUInt32LE(offset + 24);
        const nameLength = buffer.readUInt16LE(offset + 28);
        const extraLength = buffer.readUInt16LE(offset + 30);
        const entryCommentLength = buffer.readUInt16LE(offset + 32);
        const nextOffset = offset + 46 + nameLength + extraLength + entryCommentLength;
        if (nameLength === 0 || nextOffset > buffer.length || nextOffset > eocdOffset) return null;

        const rawName = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
        const normalizedName = rawName.replace(/\\/g, '/');
        if (
            normalizedName.includes('\0') ||
            normalizedName.startsWith('/') ||
            /^[a-z]:\//i.test(normalizedName) ||
            normalizedName.split('/').includes('..')
        ) {
            return null;
        }

        names.add(normalizedName);
        totalCompressedBytes += compressedBytes;
        totalUncompressedBytes += uncompressedBytes;
        if (!Number.isSafeInteger(totalCompressedBytes) || !Number.isSafeInteger(totalUncompressedBytes)) return null;
        if (totalUncompressedBytes > MAX_ZIP_UNCOMPRESSED_BYTES) return null;
        offset = nextOffset;
    }

    if (offset !== directoryOffset + directorySize) return null;
    if (
        totalCompressedBytes > 0 &&
        totalUncompressedBytes / totalCompressedBytes > MAX_ZIP_EXPANSION_RATIO
    ) {
        return null;
    }
    return { names, totalCompressedBytes, totalUncompressedBytes };
}

function isOoxml(buffer: Buffer, requiredPart: string): boolean {
    if (!isZip(buffer)) return false;
    const directory = readZipDirectory(buffer);
    return directory !== null &&
        directory.names.has('[Content_Types].xml') &&
        directory.names.has('_rels/.rels') &&
        directory.names.has(requiredPart);
}

function isUtf8Text(buffer: Buffer): boolean {
    if (buffer.length === 0 || buffer.includes(0)) return false;
    try {
        const value = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
        return [...value].every((character) => {
            const code = character.charCodeAt(0);
            return code >= 32 || code === 9 || code === 10 || code === 13;
        });
    } catch {
        return false;
    }
}

function isSvg(buffer: Buffer): boolean {
    if (!isUtf8Text(buffer)) return false;
    const value = new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^\uFEFF/u, '').trimStart();
    if (value.startsWith('<svg')) return true;
    if (!value.startsWith('<?xml')) return false;
    const declarationEnd = value.indexOf('?>');
    return declarationEnd >= 0 && value.slice(declarationEnd + 2).trimStart().startsWith('<svg');
}

function isIco(buffer: Buffer): boolean {
    return buffer.length >= 6 &&
        buffer[0] === 0x00 &&
        buffer[1] === 0x00 &&
        buffer[2] === 0x01 &&
        buffer[3] === 0x00 &&
        buffer.readUInt16LE(4) > 0;
}

export function hasExpectedUploadContent(file: UploadFileDescriptor): boolean {
    const extension = path.extname(file.originalname).toLowerCase();
    const mimetype = file.mimetype.toLowerCase().split(';', 1)[0].trim();

    switch (mimetype) {
        case 'application/pdf':
            return extension === '.pdf' && startsWith(file.buffer, PDF_MAGIC);
        case 'image/jpeg':
            return ['.jpg', '.jpeg'].includes(extension) && isJpeg(file.buffer);
        case 'image/png':
            return extension === '.png' && startsWith(file.buffer, PNG_MAGIC);
        case 'image/gif':
            return extension === '.gif' && isGif(file.buffer);
        case 'image/webp':
            return extension === '.webp' && isWebp(file.buffer);
        case 'image/svg+xml':
            return extension === '.svg' && isSvg(file.buffer);
        case 'image/x-icon':
        case 'image/vnd.microsoft.icon':
            return extension === '.ico' && isIco(file.buffer);
        case 'application/msword':
            return extension === '.doc' && startsWith(file.buffer, COMPOUND_FILE_MAGIC);
        case 'application/vnd.ms-excel':
            return extension === '.xls' && startsWith(file.buffer, COMPOUND_FILE_MAGIC);
        case 'application/vnd.ms-powerpoint':
            return extension === '.ppt' && startsWith(file.buffer, COMPOUND_FILE_MAGIC);
        case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
            return extension === '.docx' && isOoxml(file.buffer, 'word/document.xml');
        case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
            return extension === '.xlsx' && isOoxml(file.buffer, 'xl/workbook.xml');
        case 'application/vnd.openxmlformats-officedocument.presentationml.presentation':
            return extension === '.pptx' && isOoxml(file.buffer, 'ppt/presentation.xml');
        case 'text/plain':
        case 'text/markdown':
            return ['.txt', '.md'].includes(extension) && isUtf8Text(file.buffer);
        default:
            return false;
    }
}
