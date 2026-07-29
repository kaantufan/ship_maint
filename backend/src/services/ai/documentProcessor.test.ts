import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockLogger, mockPdfParse } = vi.hoisted(() => ({
    mockLogger: {
        debug: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
    },
    mockPdfParse: vi.fn(),
}));

vi.mock('../../config/logger', () => ({
    default: mockLogger,
}));

vi.mock('pdf-parse', () => ({
    default: mockPdfParse,
}));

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

function mockPage(pageToken: string, content: string): MockPdfPage {
    return {
        getTextContent: async () => ({
            items: [{
                str: `${pageToken} ${content}`,
                transform: [1, 0, 0, 1, 0, 100],
            }],
        }),
    };
}

describe('documentProcessor fail-closed PDF contract', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('rejects parser failures instead of returning an embeddable placeholder', async () => {
        mockPdfParse.mockRejectedValue(new Error('damaged cross-reference table'));

        await expect(
            extractText(Buffer.from('%PDF-broken'), 'application/pdf'),
        ).rejects.toMatchObject({
            code: 'PDF_EXTRACTION_FAILED',
        });
    });

    it('rejects a PDF with no extracted text instead of producing an empty successful index', async () => {
        mockPdfParse.mockResolvedValue({
            numpages: 2,
            text: '   \n\t  ',
        });

        await expect(
            processDocument(
                Buffer.from('%PDF-empty'),
                'application/pdf',
                {
                    companyId: 'company-1',
                    documentId: 'document-1',
                    facilityId: 'facility-1',
                },
            ),
        ).rejects.toMatchObject({
            code: 'EMPTY_DOCUMENT',
        });
    });

    it('attaches traceable PDF page metadata to every produced chunk', async () => {
        let pagerenderProvided = false;
        let pagerenderCallCount = 0;
        const pages = [
            mockPage(
                'ISOLATION-PAGE-ONE',
                'Before service, isolate the incoming supply and verify zero energy. '.repeat(8),
            ),
            mockPage(
                'RESTART-PAGE-TWO',
                'After inspection, close the guard and follow the controlled restart sequence. '.repeat(8),
            ),
        ];
        mockPdfParse.mockImplementation(async (_content: Buffer, options?: MockPdfOptions) => {
            pagerenderProvided = typeof options?.pagerender === 'function';
            const renderedPages = options?.pagerender
                ? await Promise.all(pages.map((page) => {
                    pagerenderCallCount += 1;
                    return options.pagerender!(page);
                }))
                : pages.map((page, index) => (
                    index === 0
                        ? `ISOLATION-PAGE-ONE ${'isolation procedure '.repeat(20)}`
                        : `RESTART-PAGE-TWO ${'restart sequence '.repeat(20)}`
                ));
            return {
                numpages: pages.length,
                text: renderedPages.join('\n\n'),
            };
        });

        const chunks = await processDocument(
            Buffer.from('%PDF-page-aware'),
            'application/pdf',
            {
                companyId: 'company-1',
                documentId: 'document-1',
                facilityId: 'facility-1',
            },
        );

        expect(pagerenderProvided).toBe(true);
        expect(pagerenderCallCount).toBe(pages.length);
        expect(chunks.length).toBeGreaterThan(0);
        const pageOneChunks = chunks.filter((chunk) => chunk.content.includes('ISOLATION-PAGE-ONE'));
        const pageTwoChunks = chunks.filter((chunk) => chunk.content.includes('RESTART-PAGE-TWO'));

        expect(pageOneChunks.length).toBeGreaterThan(0);
        expect(pageTwoChunks.length).toBeGreaterThan(0);
        expect(pageOneChunks.every((chunk) => (
            chunk.metadata.pageStart === 1 && chunk.metadata.pageEnd === 1
        ))).toBe(true);
        expect(pageTwoChunks.every((chunk) => (
            chunk.metadata.pageStart === 2 && chunk.metadata.pageEnd === 2
        ))).toBe(true);
    });
});
