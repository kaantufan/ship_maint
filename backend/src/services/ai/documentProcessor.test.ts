import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const { mockLogger, mockPdfParse } = vi.hoisted(() => ({
    mockLogger: {
        debug: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
    },
    mockPdfParse: vi.fn(),
}));

vi.mock('../../config/logger', () => ({ default: mockLogger }));
vi.mock('pdf-parse', () => ({ default: mockPdfParse }));

import { extractText, processDocument } from './documentProcessor';

interface MockPdfTextItem {
    str: string;
    transform: [number, number, number, number, number, number];
}

interface MockPdfPage {
    getTextContent(): Promise<{ items: MockPdfTextItem[] }>;
}

interface MockPdfOptions {
    pagerender?(page: MockPdfPage): Promise<string>;
}

const metadata = {
    companyId: 'company-1',
    documentId: 'document-1',
    facilityId: 'facility-1',
};

function mockPage(content: string): MockPdfPage {
    return {
        getTextContent: async () => ({
            items: content
                ? [{
                    str: content,
                    transform: [1, 0, 0, 1, 0, 100],
                }]
                : [],
        }),
    };
}

function installPdfPages(contents: string[]): void {
    const pages = contents.map(mockPage);
    mockPdfParse.mockImplementation(async (_content: Buffer, options?: MockPdfOptions) => {
        if (!options?.pagerender) throw new Error('pagerender missing');
        const rendered = await Promise.all(pages.map(page => options.pagerender!(page)));
        return {
            numpages: pages.length,
            text: rendered.join('\n\n'),
        };
    });
}

describe('documentProcessor fail-closed PDF contract', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('rejects parser failures instead of returning an embeddable placeholder', async () => {
        mockPdfParse.mockRejectedValue(new Error('damaged cross-reference table'));

        await expect(
            extractText(Buffer.from('%PDF-broken'), 'application/pdf'),
        ).rejects.toMatchObject({ code: 'PDF_EXTRACTION_FAILED' });
        expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain(
            'PDF content extraction unavailable',
        );
    });

    it('rejects a PDF with no extracted text', async () => {
        installPdfPages(['', '   ']);

        await expect(
            processDocument(Buffer.from('%PDF-empty'), 'application/pdf', metadata),
        ).rejects.toMatchObject({ code: 'EMPTY_DOCUMENT' });
    });

    it('preserves physical page numbers across an intermediate blank page', async () => {
        installPdfPages([
            'FIRST-PAGE isolation instructions',
            '',
            'THIRD-PAGE controlled restart instructions',
        ]);

        const result = await processDocument(
            Buffer.from('%PDF-page-aware'),
            'application/pdf',
            metadata,
            { targetSize: 200, overlap: 0 },
        );

        expect(result.pageCount).toBe(3);
        expect(result.pages).toEqual([
            { pageNumber: 1, content: 'FIRST-PAGE isolation instructions' },
            { pageNumber: 2, content: '' },
            { pageNumber: 3, content: 'THIRD-PAGE controlled restart instructions' },
        ]);
        expect(result.chunks.find(chunk => chunk.content.includes('THIRD-PAGE'))?.metadata)
            .toMatchObject({ pageNumber: 3, pageStart: 3, pageEnd: 3 });
    });

    it('marks cross-page overlap with both truthful endpoints', async () => {
        installPdfPages([
            `PAGE-ONE ${'isolation '.repeat(8)}`,
            `PAGE-TWO ${'restart '.repeat(8)}`,
        ]);

        const result = await processDocument(
            Buffer.from('%PDF-overlap'),
            'application/pdf',
            metadata,
            { targetSize: 500, overlap: 24 },
        );

        expect(result.chunks).toHaveLength(2);
        expect(result.chunks[0].metadata).toMatchObject({
            pageNumber: 1,
            pageStart: 1,
            pageEnd: 1,
        });
        expect(result.chunks[1].metadata).toMatchObject({
            pageStart: 1,
            pageEnd: 2,
        });
        expect(result.chunks[1].metadata).not.toHaveProperty('pageNumber');
        expect(result.chunks[1].content).toContain('PAGE-TWO');
    });

    it('keeps every long single-page chunk attributed to that page', async () => {
        installPdfPages([`LONG-PAGE ${'calibration procedure. '.repeat(30)}`]);

        const result = await processDocument(
            Buffer.from('%PDF-long-page'),
            'application/pdf',
            metadata,
            { targetSize: 90, overlap: 12 },
        );

        expect(result.chunks.length).toBeGreaterThan(2);
        expect(result.chunks.every(chunk => (
            chunk.metadata.pageNumber === 1
            && chunk.metadata.pageStart === 1
            && chunk.metadata.pageEnd === 1
        ))).toBe(true);
    });

    it('fails when the parser ignores the required pagerender callback', async () => {
        mockPdfParse.mockResolvedValue({
            numpages: 2,
            text: 'parser fallback text without physical provenance',
        });

        await expect(
            processDocument(Buffer.from('%PDF-no-pagerender'), 'application/pdf', metadata),
        ).rejects.toMatchObject({ code: 'PDF_EXTRACTION_FAILED' });
    });

    it('fails the complete extraction when any pagerender call fails', async () => {
        const goodPage = mockPage('GOOD');
        const badPage: MockPdfPage = {
            getTextContent: async () => {
                throw new Error('page decode failed');
            },
        };
        mockPdfParse.mockImplementation(async (_content: Buffer, options?: MockPdfOptions) => {
            await options?.pagerender?.(goodPage);
            await options?.pagerender?.(badPage);
            return { numpages: 2, text: 'partial text' };
        });

        await expect(
            processDocument(Buffer.from('%PDF-partial'), 'application/pdf', metadata),
        ).rejects.toMatchObject({ code: 'PDF_EXTRACTION_FAILED' });
    });
});

describe('documentProcessor source-level text contract', () => {
    it.each([
        ['text/plain', 'plain source text'],
        ['text/markdown', '# Markdown source'],
    ])('keeps %s chunks free of invented page metadata', async (mimeType, content) => {
        const result = await processDocument(
            Buffer.from(content),
            mimeType,
            metadata,
            { targetSize: 50, overlap: 10 },
        );

        expect(result.pageCount).toBeUndefined();
        expect(result.pages).toBeUndefined();
        expect(result.chunks.length).toBeGreaterThan(0);
        for (const chunk of result.chunks) {
            expect(chunk.metadata).not.toHaveProperty('pageNumber');
            expect(chunk.metadata).not.toHaveProperty('pageStart');
            expect(chunk.metadata).not.toHaveProperty('pageEnd');
        }
    });
});

describe('production PDF resource boundary', () => {
    const fixturePath = path.resolve(
        __dirname,
        '../../../../docs/marketing/Neryth_Pitch_Deck.pdf',
    );

    it('extracts a normal PDF through the isolated production parser', async () => {
        const previousNodeEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        try {
            const result = await processDocument(
                fs.readFileSync(fixturePath),
                'application/pdf',
                metadata,
            );
            expect(result.pageCount).toBe(12);
            expect(result.content.length).toBeGreaterThan(1_000);
            expect(result.chunks.length).toBeGreaterThan(0);
        } finally {
            if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = previousNodeEnv;
        }
    }, 20_000);

    it('terminates extraction when expanded PDF text exceeds the hard-clamped limit', async () => {
        const previousNodeEnv = process.env.NODE_ENV;
        const previousCharacterLimit = process.env.PDF_EXTRACTION_MAX_CHARACTERS;
        process.env.NODE_ENV = 'production';
        process.env.PDF_EXTRACTION_MAX_CHARACTERS = '128';
        try {
            await expect(processDocument(
                fs.readFileSync(fixturePath),
                'application/pdf',
                metadata,
            )).rejects.toMatchObject({ code: 'PDF_LIMIT_EXCEEDED' });
        } finally {
            if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = previousNodeEnv;
            if (previousCharacterLimit === undefined) delete process.env.PDF_EXTRACTION_MAX_CHARACTERS;
            else process.env.PDF_EXTRACTION_MAX_CHARACTERS = previousCharacterLimit;
        }
    }, 20_000);
});
