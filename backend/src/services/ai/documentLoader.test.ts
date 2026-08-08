import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';

// ============================================
// Hoisted mocks
// ============================================
const { mockLogger, mockFs, mockPath, mockExtractPdfDocument, mockMammoth } = vi.hoisted(() => {
    const mockLogger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    };

    const mockFs = {
        stat: vi.fn(),
        readFile: vi.fn(),
        open: vi.fn(),
    };

    const mockPath = {
        extname: vi.fn(),
        basename: vi.fn(),
    };

    const mockExtractPdfDocument = vi.fn();
    const mockMammoth = {
        extractRawText: vi.fn(),
    };

    return {
        mockLogger,
        mockFs,
        mockPath,
        mockExtractPdfDocument,
        mockMammoth,
    };
});

// ============================================
// Module mocks
// ============================================
vi.mock('fs/promises', () => mockFs);

vi.mock('path', () => mockPath);

vi.mock('./documentProcessor', () => ({
    extractPdfDocument: mockExtractPdfDocument,
}));

vi.mock('mammoth', () => mockMammoth);

vi.mock('../../config/logger', () => ({
    default: mockLogger,
}));

// ============================================
// Import service after mocks
// ============================================
import {
    loadDocument,
    loadDocumentsBatch,
    streamDocumentContent,
    getDocumentMetadata,
    detectDocumentType,
    normalizeContent,
    isSupportedFileType,
    DocumentLoaderError,
    DocumentType,
} from './documentLoader';

describe('Document Loader Service', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.resetAllMocks();
    });

    // ==========================================
    // Document Type Detection Tests
    // ==========================================
    describe('detectDocumentType', () => {
        it('should detect PDF from extension', () => {
            mockPath.extname.mockReturnValue('.pdf');
            const type = detectDocumentType('/path/to/file.pdf');
            expect(type).toBe('pdf');
        });

        it('should detect TXT from extension', () => {
            mockPath.extname.mockReturnValue('.txt');
            const type = detectDocumentType('/path/to/file.txt');
            expect(type).toBe('txt');
        });

        it('should detect DOCX from extension', () => {
            mockPath.extname.mockReturnValue('.docx');
            const type = detectDocumentType('/path/to/file.docx');
            expect(type).toBe('docx');
        });

        it('should detect DOC as DOCX', () => {
            mockPath.extname.mockReturnValue('.doc');
            const type = detectDocumentType('/path/to/file.doc');
            expect(type).toBe('docx');
        });

        it('should detect type from MIME type', () => {
            const type = detectDocumentType('/path/to/file', 'application/pdf');
            expect(type).toBe('pdf');
        });

        it('should return unknown for unsupported extension', () => {
            mockPath.extname.mockReturnValue('.xyz');
            const type = detectDocumentType('/path/to/file.xyz');
            expect(type).toBe('unknown');
        });
    });

    // ==========================================
    // Document Loading Tests
    // ==========================================
    describe('loadDocument', () => {
        it('should load PDF document', async () => {
            const mockStats = {
                isFile: () => true,
                size: 1024,
                mtime: new Date(),
                birthtime: new Date(),
            };
            mockFs.stat.mockResolvedValue(mockStats);
            mockPath.extname.mockReturnValue('.pdf');
            mockPath.basename.mockReturnValue('test.pdf');

            mockExtractPdfDocument.mockResolvedValue({
                content: 'PDF content here',
                pages: [],
                pageCount: 5,
                title: 'Test PDF',
                author: 'Test Author',
            });

            mockFs.readFile.mockResolvedValue(Buffer.from('pdf-buffer'));

            const result = await loadDocument('/path/to/test.pdf');

            expect(result.content).toBe('PDF content here');
            expect(result.metadata.fileType).toBe('pdf');
            expect(result.metadata.filename).toBe('test.pdf');
            expect(result.metadata.pageCount).toBe(5);
            expect(result.metadata.title).toBe('Test PDF');
            expect(result.metadata.author).toBe('Test Author');
            expect(mockExtractPdfDocument).toHaveBeenCalledWith(Buffer.from('pdf-buffer'));
        });

        it('should load TXT document', async () => {
            const mockStats = {
                isFile: () => true,
                size: 512,
                mtime: new Date(),
                birthtime: new Date(),
            };
            mockFs.stat.mockResolvedValue(mockStats);
            mockPath.extname.mockReturnValue('.txt');
            mockPath.basename.mockReturnValue('test.txt');

            mockFs.readFile.mockResolvedValue('Text file content');

            const result = await loadDocument('/path/to/test.txt');

            expect(result.content).toBe('Text file content');
            expect(result.metadata.fileType).toBe('txt');
        });

        it('should load DOCX document', async () => {
            const mockStats = {
                isFile: () => true,
                size: 2048,
                mtime: new Date(),
                birthtime: new Date(),
            };
            mockFs.stat.mockResolvedValue(mockStats);
            mockPath.extname.mockReturnValue('.docx');
            mockPath.basename.mockReturnValue('test.docx');

            mockMammoth.extractRawText.mockResolvedValue({ value: 'DOCX content here' });

            const result = await loadDocument('/path/to/test.docx');

            expect(result.content).toBe('DOCX content here');
            expect(result.metadata.fileType).toBe('docx');
        });

        it('should throw error for non-existent file', async () => {
            mockFs.stat.mockRejectedValue(new Error('ENOENT'));
            mockPath.extname.mockReturnValue('.pdf');

            await expect(loadDocument('/path/to/nonexistent.pdf')).rejects.toThrow(
                DocumentLoaderError
            );
        });

        it('should throw error for directory path', async () => {
            const mockStats = {
                isFile: () => false,
            };
            mockFs.stat.mockResolvedValue(mockStats);
            mockPath.extname.mockReturnValue('');

            await expect(loadDocument('/path/to/directory')).rejects.toThrow(
                DocumentLoaderError
            );
        });

        it('should throw error for empty file', async () => {
            const mockStats = {
                isFile: () => true,
                size: 0,
            };
            mockFs.stat.mockResolvedValue(mockStats);
            mockPath.extname.mockReturnValue('.pdf');

            await expect(loadDocument('/path/to/empty.pdf')).rejects.toThrow(
                DocumentLoaderError
            );
        });

        it('should throw error for file too large', async () => {
            const mockStats = {
                isFile: () => true,
                size: 100 * 1024 * 1024, // 100MB
            };
            mockFs.stat.mockResolvedValue(mockStats);
            mockPath.extname.mockReturnValue('.pdf');

            await expect(loadDocument('/path/to/large.pdf')).rejects.toThrow(
                DocumentLoaderError
            );
        });

        it('should reject a PDF above 10MB before reading or extracting it', async () => {
            mockFs.stat.mockResolvedValue({
                isFile: () => true,
                size: (10 * 1024 * 1024) + 1,
            });
            mockPath.extname.mockReturnValue('.pdf');

            await expect(loadDocument('/path/to/oversized.pdf')).rejects.toMatchObject({
                code: 'BUSINESS_RULE',
            });
            expect(mockFs.stat).toHaveBeenCalledTimes(1);
            expect(mockFs.readFile).not.toHaveBeenCalled();
            expect(mockExtractPdfDocument).not.toHaveBeenCalled();
        });

        it('should keep non-PDF files above 10MB eligible under the 50MB cap', async () => {
            mockFs.stat.mockResolvedValue({
                isFile: () => true,
                size: 20 * 1024 * 1024,
                mtime: new Date(),
                birthtime: new Date(),
            });
            mockPath.extname.mockReturnValue('.txt');
            mockPath.basename.mockReturnValue('large.txt');
            mockFs.readFile.mockResolvedValue('bounded text content');

            const result = await loadDocument('/path/to/large.txt');

            expect(result.content).toBe('bounded text content');
            expect(result.metadata.fileSize).toBe(20 * 1024 * 1024);
            expect(mockExtractPdfDocument).not.toHaveBeenCalled();
        });

        it('should throw error for unsupported file type', async () => {
            const mockStats = {
                isFile: () => true,
                size: 1024,
            };
            mockFs.stat.mockResolvedValue(mockStats);
            mockPath.extname.mockReturnValue('.xyz');

            await expect(loadDocument('/path/to/file.xyz')).rejects.toThrow(
                DocumentLoaderError
            );
        });
    });

    // ==========================================
    // Batch Loading Tests
    // ==========================================
    describe('loadDocumentsBatch', () => {
        it('should load multiple documents', async () => {
            const mockStats = {
                isFile: () => true,
                size: 1024,
                mtime: new Date(),
                birthtime: new Date(),
            };
            mockFs.stat.mockResolvedValue(mockStats);
            mockPath.extname.mockReturnValue('.txt');
            mockPath.basename.mockReturnValue('test.txt');
            mockFs.readFile.mockResolvedValue('Content');

            const results = await loadDocumentsBatch(['/path/to/file1.txt', '/path/to/file2.txt']);

            expect(results).toHaveLength(2);
            expect(results[0]).not.toBeNull();
            expect(results[1]).not.toBeNull();
        });

        it('should return null for failed loads', async () => {
            const mockStats = {
                isFile: () => true,
                size: 1024,
            };
            mockFs.stat.mockResolvedValue(mockStats);
            mockPath.extname.mockReturnValue('.txt');
            mockPath.basename.mockReturnValue('test.txt');

            // First succeeds, second fails
            mockFs.readFile
                .mockResolvedValueOnce('Content 1')
                .mockRejectedValueOnce(new Error('Read error'));

            const results = await loadDocumentsBatch(['/path/to/file1.txt', '/path/to/file2.txt']);

            expect(results[0]).not.toBeNull();
            expect(results[1]).toBeNull();
        });
    });

    // ==========================================
    // Content Normalization Tests
    // ==========================================
    describe('normalizeContent', () => {
        it('should remove null bytes', () => {
            const content = 'Hello\x00World';
            const normalized = normalizeContent(content);
            expect(normalized).toBe('HelloWorld');
        });

        it('should normalize line endings', () => {
            const content = 'Line1\r\nLine2\rLine3';
            const normalized = normalizeContent(content);
            expect(normalized).toBe('Line1\nLine2\nLine3');
        });

        it('should remove excessive blank lines', () => {
            const content = 'Line1\n\n\n\nLine2';
            const normalized = normalizeContent(content);
            expect(normalized).toBe('Line1\n\nLine2');
        });

        it('should remove excessive spaces', () => {
            const content = 'Too    many    spaces';
            const normalized = normalizeContent(content);
            expect(normalized).toBe('Too many spaces');
        });

        it('should trim whitespace', () => {
            const content = '  \n  Content  \n  ';
            const normalized = normalizeContent(content);
            expect(normalized).toBe('Content');
        });

        it('should return empty string for empty input', () => {
            expect(normalizeContent('')).toBe('');
        });
    });

    // ==========================================
    // Metadata Tests
    // ==========================================
    describe('getDocumentMetadata', () => {
        it('should return document metadata', async () => {
            const mockStats = {
                isFile: () => true,
                size: 2048,
                mtime: new Date('2024-01-15'),
                birthtime: new Date('2024-01-01'),
            };
            mockFs.stat.mockResolvedValue(mockStats);
            mockPath.basename.mockReturnValue('document.pdf');
            mockPath.extname.mockReturnValue('.pdf');

            const metadata = await getDocumentMetadata('/path/to/document.pdf');

            expect(metadata.filename).toBe('document.pdf');
            expect(metadata.fileType).toBe('pdf');
            expect(metadata.fileSize).toBe(2048);
            expect(metadata.modifiedAt).toEqual(new Date('2024-01-15'));
            expect(metadata.createdAt).toEqual(new Date('2024-01-01'));
        });
    });

    // ==========================================
    // File Type Support Tests
    // ==========================================
    describe('isSupportedFileType', () => {
        it('should return true for supported extensions', () => {
            mockPath.extname.mockReturnValue('.pdf');
            expect(isSupportedFileType('/path/to/file.pdf')).toBe(true);

            mockPath.extname.mockReturnValue('.txt');
            expect(isSupportedFileType('/path/to/file.txt')).toBe(true);

            mockPath.extname.mockReturnValue('.docx');
            expect(isSupportedFileType('/path/to/file.docx')).toBe(true);
        });

        it('should return false for unsupported extensions', () => {
            mockPath.extname.mockReturnValue('.xyz');
            expect(isSupportedFileType('/path/to/file.xyz')).toBe(false);
        });

        it('should support MIME type detection', () => {
            expect(isSupportedFileType('/path/to/file', 'application/pdf')).toBe(true);
            expect(isSupportedFileType('/path/to/file', 'text/plain')).toBe(true);
            expect(isSupportedFileType('/path/to/file', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(true);
        });
    });

    // ==========================================
    // Error Handling Tests
    // ==========================================
    describe('DocumentLoaderError', () => {
        it('should create error with correct properties', () => {
            const error = new DocumentLoaderError('Test error', '/path/to/file.pdf', 'ERROR_CODE');

            expect(error.message).toBe('Test error');
            expect(error.filePath).toBe('/path/to/file.pdf');
            expect(error.code).toBe('ERROR_CODE');
            expect(error.name).toBe('DocumentLoaderError');
        });

        it('should create error with default code', () => {
            const error = new DocumentLoaderError('Test error', '/path/to/file.pdf');

            expect(error.message).toBe('Test error');
            expect(error.filePath).toBe('/path/to/file.pdf');
            expect(error.code).toBe('VALIDATION_ERROR');
        });
    });
});
