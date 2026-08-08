import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const { mockLogger } = vi.hoisted(() => ({
    mockLogger: {
        debug: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
    },
}));

vi.mock('../../config/logger', () => ({ default: mockLogger }));

import {
    classifyPdfRssReadError,
    extractText,
    parsePdfRssStatus,
    processDocument,
    setPdfExtractionChildSourceForTests,
    setPdfExtractionRssReaderForTests,
} from './documentProcessor';

const metadata = {
    companyId: 'company-1',
    documentId: 'document-1',
    facilityId: 'facility-1',
};

function installPdfPages(contents: string[]): void {
    const pages = contents.map((content, index) => ({ pageNumber: index + 1, content }));
    const extractedContent = contents.filter(Boolean).join('\n\n');
    if (!extractedContent.trim()) {
        setPdfExtractionChildSourceForTests(`
          process.stdin.resume();
          process.stdin.on('end', () => process.stdout.write(JSON.stringify({
            ok: false,
            code: 'EMPTY_DOCUMENT',
            message: 'PDF contains no indexable text',
          })));
        `);
        return;
    }
    setPdfExtractionChildSourceForTests(`
      process.stdin.resume();
      process.stdin.on('end', () => {
        process.stdout.write(JSON.stringify({
          ok: true,
          value: {
            content: ${JSON.stringify(extractedContent)},
            pages: ${JSON.stringify(pages)},
            pageCount: ${pages.length},
          },
        }));
      });
    `);
}

describe('documentProcessor fail-closed PDF contract', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        setPdfExtractionChildSourceForTests();
        setPdfExtractionRssReaderForTests();
    });

    it('rejects parser failures instead of returning an embeddable placeholder', async () => {
        setPdfExtractionChildSourceForTests(`
          process.stdin.resume();
          process.stdin.on('end', () => process.stdout.write(JSON.stringify({
            ok: false,
            code: 'PDF_EXTRACTION_FAILED',
            message: 'Failed to extract PDF text',
          })));
        `);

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

    it('fails when an isolated extractor result omits physical-page provenance', async () => {
        setPdfExtractionChildSourceForTests(`
          process.stdin.resume();
          process.stdin.on('end', () => process.stdout.write(JSON.stringify({
            ok: true,
            value: {
              content: 'parser fallback text without physical provenance',
              pages: [],
              pageCount: 2,
            },
          })));
        `);

        await expect(
            processDocument(Buffer.from('%PDF-no-pagerender'), 'application/pdf', metadata),
        ).rejects.toMatchObject({ code: 'PDF_EXTRACTION_FAILED' });
    });

    it('fails the complete extraction when any pagerender call fails', async () => {
        setPdfExtractionChildSourceForTests(`
          process.stdin.resume();
          process.stdin.on('end', () => process.stdout.write(JSON.stringify({
            ok: false,
            code: 'PDF_EXTRACTION_FAILED',
            message: 'Failed to extract PDF text',
          })));
        `);

        await expect(
            processDocument(Buffer.from('%PDF-partial'), 'application/pdf', metadata),
        ).rejects.toMatchObject({ code: 'PDF_EXTRACTION_FAILED' });
    });

    it('enforces the chunk cap after otherwise valid PDF extraction', async () => {
        const previousChunkLimit = process.env.PDF_EXTRACTION_MAX_CHUNKS;
        process.env.PDF_EXTRACTION_MAX_CHUNKS = '1';
        installPdfPages([`LONG ${'bounded sentence. '.repeat(40)}`]);
        try {
            await expect(processDocument(
                Buffer.from('%PDF-many-chunks'),
                'application/pdf',
                metadata,
                { targetSize: 80, overlap: 0 },
            )).rejects.toMatchObject({ code: 'PDF_LIMIT_EXCEEDED' });
        } finally {
            if (previousChunkLimit === undefined) delete process.env.PDF_EXTRACTION_MAX_CHUNKS;
            else process.env.PDF_EXTRACTION_MAX_CHUNKS = previousChunkLimit;
        }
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

describe('PDF.js security regression contract', () => {
    const backendRoot = path.resolve(__dirname, '../../..');
    const processorSource = fs.readFileSync(
        path.join(__dirname, 'documentProcessor.ts'),
        'utf8',
    );
    const packageJson = JSON.parse(
        fs.readFileSync(path.join(backendRoot, 'package.json'), 'utf8'),
    ) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
    };
    const packageLock = JSON.parse(
        fs.readFileSync(path.join(backendRoot, 'package-lock.json'), 'utf8'),
    ) as {
        packages?: Record<string, { version?: string; dependencies?: Record<string, string> }>;
    };

    it('pins the patched PDF.js build and removes the vulnerable bundled parser', () => {
        expect(packageJson.dependencies?.['pdfjs-dist']).toBe('5.4.296');
        expect(packageJson.dependencies).not.toHaveProperty('pdf-parse');
        expect(packageJson.devDependencies).not.toHaveProperty('@types/pdf-parse');
        expect(packageLock.packages?.['']?.dependencies?.['pdfjs-dist']).toBe('5.4.296');
        expect(packageLock.packages?.['node_modules/pdfjs-dist']?.version).toBe('5.4.296');
        expect(JSON.stringify(packageLock)).not.toContain('node_modules/pdf-parse');
    });

    it('keeps text-only extraction eval-off, fetch-off, worker-contained, and disposable', () => {
        expect(processorSource).toContain("require.resolve('pdfjs-dist/legacy/build/pdf.mjs')");
        expect(processorSource).toContain('await import(pdfJsPath)');
        expect(processorSource).toContain('data: new Uint8Array(input)');
        for (const option of [
            'isEvalSupported: false',
            'useWorkerFetch: false',
            'worker: null',
            'disableAutoFetch: true',
            'disableRange: true',
            'disableStream: true',
            'disableFontFace: true',
            'useSystemFonts: false',
            'useWasm: false',
            'enableXfa: false',
            'isOffscreenCanvasSupported: false',
            'isImageDecoderSupported: false',
            'stopAtErrors: true',
        ]) {
            expect(processorSource).toContain(option);
        }
        expect(processorSource).toContain('await pdfDocument.destroy()');
        expect(processorSource).toContain('await loadingTask.destroy()');
        expect(processorSource).not.toContain('pdf-parse');
    });

    it('only treats a zombie or a missing proc entry as an exited RSS subject', () => {
        expect(parsePdfRssStatus('State:\tZ (zombie)\n')).toBe(0);
        expect(parsePdfRssStatus('State:\tR (running)\n')).toBeNull();
        expect(parsePdfRssStatus('malformed status without state or VmRSS')).toBeNull();
        expect(parsePdfRssStatus('State:\tR (running)\nVmRSS:\t42 kB\n')).toBe(42 * 1024);
        expect(classifyPdfRssReadError({ code: 'ENOENT' })).toBe(0);
        expect(classifyPdfRssReadError({ code: 'EACCES' })).toBeNull();
        expect(classifyPdfRssReadError(new Error('I/O failed'))).toBeNull();
    });
});

describe('production PDF resource boundary', () => {
    const fixturePath = path.resolve(
        __dirname,
        '../../../../docs/marketing/Neryth_Pitch_Deck.pdf',
    );
    const controlledSuccessChild = String.raw`
      const chunks = [];
      process.stdin.on('data', chunk => chunks.push(chunk));
      process.stdin.on('end', () => {
        const content = 'small isolated extraction';
        process.stdout.write(JSON.stringify({
          ok: true,
          value: { content, pages: [{ pageNumber: 1, content }], pageCount: 1 },
        }));
      });
    `;
    const trackedEnvironment = [
        'NODE_ENV',
        'PDF_EXTRACTION_MAX_CHARACTERS',
        'PDF_EXTRACTION_MAX_PAGES',
        'PDF_EXTRACTION_MAX_TEXT_ITEMS',
        'PDF_EXTRACTION_MAX_RSS_MB',
        'PDF_EXTRACTION_TIMEOUT_MS',
        'PDF_EXTRACTION_MAX_VIRTUAL_MEMORY_MB',
    ] as const;
    let previousEnvironment: Partial<Record<typeof trackedEnvironment[number], string>>;

    beforeEach(() => {
        previousEnvironment = {};
        for (const name of trackedEnvironment) {
            if (process.env[name] !== undefined) previousEnvironment[name] = process.env[name];
            delete process.env[name];
        }
        process.env.NODE_ENV = 'production';
    });

    afterEach(() => {
        setPdfExtractionChildSourceForTests();
        setPdfExtractionRssReaderForTests();
        for (const name of trackedEnvironment) {
            const previous = previousEnvironment[name];
            if (previous === undefined) delete process.env[name];
            else process.env[name] = previous;
        }
    });

    it('extracts a normal PDF through the isolated production parser', async () => {
        const result = await processDocument(
            fs.readFileSync(fixturePath),
            'application/pdf',
            metadata,
        );
        expect(result.pageCount).toBe(12);
        expect(result.content.length).toBeGreaterThan(1_000);
        expect(result.chunks.length).toBeGreaterThan(0);
    }, 20_000);

    it('hard-clamps the configurable virtual-address ceiling', async () => {
        process.env.PDF_EXTRACTION_MAX_VIRTUAL_MEMORY_MB = '999999';
        setPdfExtractionChildSourceForTests(String.raw`
          const limits = JSON.parse(process.env.NERYTH_PDF_LIMITS);
          const chunks = [];
          process.stdin.on('data', chunk => chunks.push(chunk));
          process.stdin.on('end', () => {
            const content = String(limits.virtualMemoryMb);
            process.stdout.write(JSON.stringify({
              ok: true,
              value: { content, pages: [{ pageNumber: 1, content }], pageCount: 1 },
            }));
          });
        `);

        const result = await processDocument(
            Buffer.from('%PDF-clamped-virtual-address-limit'),
            'application/pdf',
            metadata,
        );
        expect(result.content).toBe('1536');
    }, 20_000);

    it('terminates extraction when expanded PDF text exceeds the hard-clamped limit', async () => {
        process.env.PDF_EXTRACTION_MAX_CHARACTERS = '128';
        await expect(processDocument(
            fs.readFileSync(fixturePath),
            'application/pdf',
            metadata,
        )).rejects.toMatchObject({ code: 'PDF_LIMIT_EXCEEDED' });
    }, 20_000);

    it.each([
        ['PDF_EXTRACTION_MAX_PAGES', '2'],
        ['PDF_EXTRACTION_MAX_TEXT_ITEMS', '1'],
    ])('terminates the real parser when %s is exceeded', async (name, value) => {
        process.env[name] = value;
        await expect(processDocument(
            fs.readFileSync(fixturePath),
            'application/pdf',
            metadata,
        )).rejects.toMatchObject({ code: 'PDF_LIMIT_EXCEEDED' });
    }, 20_000);

    it('maps an isolated child crash to a secret-free deterministic failure', async () => {
        setPdfExtractionChildSourceForTests(`
          process.stderr.write('DO-NOT-LOG-PDF-SECRET');
          process.exit(23);
        `);

        await expect(processDocument(
            Buffer.from('%PDF-child-crash'),
            'application/pdf',
            metadata,
        )).rejects.toMatchObject({
            code: 'PDF_LIMIT_EXCEEDED',
            message: 'PDF extraction resource boundary terminated',
        });
        const loggedValues = Object.values(mockLogger).flatMap(mock => mock.mock.calls);
        expect(JSON.stringify(loggedValues)).not.toContain(
            'DO-NOT-LOG-PDF-SECRET',
        );
    });

    it('tolerates one transient missing RSS sample while preserving crash classification', async () => {
        let rssSamples = 0;
        setPdfExtractionRssReaderForTests(async pid => {
            rssSamples += 1;
            if (rssSamples === 1) return null;
            process.kill(pid, 'SIGKILL');
            return 0;
        });
        setPdfExtractionChildSourceForTests(`
          process.stdin.resume();
          setInterval(() => {}, 1000);
        `);

        await expect(processDocument(
            Buffer.from('%PDF-transient-rss-gap'),
            'application/pdf',
            metadata,
        )).rejects.toMatchObject({
            code: 'PDF_LIMIT_EXCEEDED',
            message: 'PDF extraction resource boundary terminated',
        });
        expect(rssSamples).toBe(2);
    });

    it('kills a timed-out child and permits the next small extraction', async () => {
        process.env.PDF_EXTRACTION_TIMEOUT_MS = '50';
        setPdfExtractionChildSourceForTests(`
          process.stdin.resume();
          setInterval(() => {}, 1000);
        `);
        await expect(processDocument(
            Buffer.from('%PDF-timeout'),
            'application/pdf',
            metadata,
        )).rejects.toMatchObject({
            code: 'PDF_LIMIT_EXCEEDED',
            message: 'PDF extraction time limit exceeded',
        });

        delete process.env.PDF_EXTRACTION_TIMEOUT_MS;
        setPdfExtractionChildSourceForTests(controlledSuccessChild);
        const next = await processDocument(
            Buffer.from('%PDF-small-after-timeout'),
            'application/pdf',
            metadata,
        );
        expect(next.content).toBe('small isolated extraction');
    });

    it('fails closed when RSS monitoring is unavailable for a live child', async () => {
        process.env.PDF_EXTRACTION_TIMEOUT_MS = '5_000';
        setPdfExtractionRssReaderForTests(async () => null);
        setPdfExtractionChildSourceForTests(`
          process.stdin.resume();
          setInterval(() => {}, 1000);
        `);

        await expect(processDocument(
            Buffer.from('%PDF-unmonitored-child'),
            'application/pdf',
            metadata,
        )).rejects.toMatchObject({
            code: 'PDF_LIMIT_EXCEEDED',
            message: 'PDF extraction RSS monitoring unavailable',
        });
    });

    it('fails closed when the RSS reader rejects for a live child', async () => {
        process.env.PDF_EXTRACTION_TIMEOUT_MS = '5_000';
        setPdfExtractionRssReaderForTests(async () => {
            throw new Error('rss probe failed');
        });
        setPdfExtractionChildSourceForTests(`
          process.stdin.resume();
          setInterval(() => {}, 1000);
        `);

        await expect(processDocument(
            Buffer.from('%PDF-rss-probe-rejected'),
            'application/pdf',
            metadata,
        )).rejects.toMatchObject({
            code: 'PDF_LIMIT_EXCEEDED',
            message: 'PDF extraction RSS monitoring unavailable',
        });
    });

    it('kills an RSS bomb without starving a concurrent or subsequent small job', async () => {
        process.env.PDF_EXTRACTION_MAX_RSS_MB = '64';
        process.env.PDF_EXTRACTION_TIMEOUT_MS = '5_000';
        setPdfExtractionChildSourceForTests(`
          process.stdin.resume();
          const allocations = [];
          setInterval(() => allocations.push(Buffer.alloc(8 * 1024 * 1024, 1)), 5);
        `);
        const bomb = processDocument(
            Buffer.from('%PDF-rss-bomb'),
            'application/pdf',
            metadata,
        );

        setPdfExtractionChildSourceForTests(controlledSuccessChild);
        const concurrentSmall = await processDocument(
            Buffer.from('%PDF-concurrent-small'),
            'application/pdf',
            metadata,
        );
        expect(concurrentSmall.content).toBe('small isolated extraction');
        await expect(bomb).rejects.toMatchObject({
            code: 'PDF_LIMIT_EXCEEDED',
            message: 'PDF extraction RSS limit exceeded',
        });

        const subsequentSmall = await processDocument(
            Buffer.from('%PDF-subsequent-small'),
            'application/pdf',
            metadata,
        );
        expect(subsequentSmall.content).toBe('small isolated extraction');
    }, 10_000);
});
