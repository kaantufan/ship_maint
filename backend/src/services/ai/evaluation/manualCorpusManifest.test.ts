import {
    mkdir,
    mkdtemp,
    readFile,
    readdir,
    rename,
    symlink,
    writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    downloadManual,
    MANUAL_CORPUS,
    MANUAL_CORPUS_RETRIEVED_AT,
    MANUAL_CORPUS_RIGHTS_NOTE,
    MANUAL_EVALUATION_QUESTIONS,
    revalidateSecureDirectory,
    secureAtomicWriteFile,
    secureCreateOwnedDirectory,
    secureProveDirectory,
    secureReadFile,
    secureRemoveOwnedDirectory,
    sha256Hex,
    verifyExtractedManual,
    verifyManualBytes,
    type ManualCorpusEntry,
} from './manualCorpusManifest';

const temporaryDirectories: string[] = [];

afterEach(async () => {
    const { rm } = await import('node:fs/promises');
    await Promise.all(temporaryDirectories.splice(0).map(directory =>
        rm(directory, { recursive: true, force: true })
    ));
});

describe('manualCorpusManifest', () => {
    it('pins the complete manufacturer corpus and its aggregate physical evidence', () => {
        expect(MANUAL_CORPUS).toHaveLength(5);
        expect(new Set(MANUAL_CORPUS.map(entry => entry.id)).size).toBe(5);
        expect(MANUAL_CORPUS.reduce((sum, entry) => sum + entry.pages, 0)).toBe(1011);
        expect(MANUAL_CORPUS.reduce((sum, entry) => sum + entry.extractedWords, 0)).toBe(245723);
        expect(MANUAL_CORPUS.reduce(
            (sum, entry) => sum + entry.pageAwareExtractedWords,
            0,
        )).toBe(261687);
        expect(MANUAL_CORPUS.reduce(
            (sum, entry) => sum + entry.pages - entry.emptyPhysicalPages,
            0,
        )).toBe(1004);
        for (const entry of MANUAL_CORPUS) {
            const url = new URL(entry.officialUrl);
            expect(url.protocol).toBe('https:');
            expect(url.hostname).toBe(entry.approvedHost);
            expect(entry.retrievedAt).toBe(MANUAL_CORPUS_RETRIEVED_AT);
            expect(entry.sha256).toMatch(/^[a-f0-9]{64}$/);
            expect(entry.bytes).toBeLessThanOrEqual(10 * 1024 * 1024);
            expect(entry.wordCountToleranceRatio).toBe(0.02);
            expect(entry.criticalPages.length).toBeGreaterThanOrEqual(3);
        }
        expect(MANUAL_CORPUS_RIGHTS_NOTE).toContain('not redistribute');
    });

    it('contains the required answerable, disambiguation, abstention and isolation coverage', () => {
        const ids = MANUAL_EVALUATION_QUESTIONS.map(question => question.id);
        expect(new Set(ids).size).toBe(ids.length);
        const answerable = MANUAL_EVALUATION_QUESTIONS.filter(question =>
            question.kind === 'answerable'
        );
        for (const manual of MANUAL_CORPUS) {
            expect(answerable.filter(question =>
                question.expectedSourceIds.includes(manual.id)
            ).length).toBeGreaterThanOrEqual(3);
        }
        expect(answerable.filter(question => question.crossDocument)).toHaveLength(3);
        expect(MANUAL_EVALUATION_QUESTIONS.filter(question =>
            question.kind !== 'answerable'
        )).toHaveLength(3);
        for (const question of answerable) {
            expect(question.factGroups.length).toBeGreaterThan(0);
            expect(
                (question as unknown as { expectedPages?: unknown }).expectedPages,
            ).toBeUndefined();
            const factIds = question.factGroups.map(group => group.id).sort();
            expect(Object.keys(question.requiredEvidencePagesByFact).sort())
                .toEqual(factIds);
            expect(Object.keys(question.acceptableCitationPagesByFact).sort())
                .toEqual(factIds);
            for (const factId of factIds) {
                expect(question.requiredEvidencePagesByFact[factId].length)
                    .toBeGreaterThan(0);
                expect(question.acceptableCitationPagesByFact[factId].length)
                    .toBeGreaterThan(0);
            }
        }
    });

    it('pins exact manufacturer-verified repeat pages per fact without broadening', () => {
        const question = (id: string) => {
            const match = MANUAL_EVALUATION_QUESTIONS.find(candidate =>
                candidate.id === id
            );
            expect(match).toBeDefined();
            return match!;
        };
        const pages = (
            id: string,
            factId: string,
        ) => question(id).requiredEvidencePagesByFact[factId]
            .map(range => range.start);

        expect(pages('alfa-vibration-safety', 'stop-separator'))
            .toEqual([10, 37, 90, 150, 180]);
        expect(pages('alfa-vibration-safety', 'filled-bowl'))
            .toEqual([10, 37, 90, 150, 180]);
        expect(pages('alfa-oil-change', 'normal-oil')).toEqual([52, 57]);
        expect(pages('alfa-oil-change', 'group-d')).toEqual([52, 57]);
        expect(pages('alfa-oil-change', 'short-operation')).toEqual([57, 173]);
        expect(pages('alfa-oil-change', 'new-gear')).toEqual([57, 173]);

        const capacityPages = [52, 54, 56, 58, 60, 62, 64, 67, 68, 70, 72, 74];
        expect(pages('pi50-capacity', 'measurement-capacity'))
            .toEqual(capacityPages);
        expect(pages('pi50-capacity', 'dual-channels'))
            .toEqual(capacityPages);
        expect(pages('pi50-update-rate', 'sensor-match')).toEqual([32, 50]);
        expect(pages('pi50-update-rate', 'normal-setting')).toEqual([32, 50]);
        expect(pages('pi50-channel-identity', 'channels-match'))
            .toEqual([53, 54, 57, 59, 61, 63, 65, 67, 69, 70, 72, 75]);
        expect(pages('pi50-channel-identity', 'channels-unique'))
            .toEqual([53, 54, 57, 59, 61, 63, 65, 67, 69, 70, 72, 75]);
        expect(pages('pi50-channel-identity', 'spread-relationship'))
            .toEqual([60, 62]);

        expect(pages('cummins-fault-history', 'description')).toEqual([32, 33]);
        expect(pages('cummins-fault-history', 'numeric-code')).toEqual([32, 33]);
        expect(pages('cummins-fault-history', 'occurrence-hour')).toEqual([32, 33]);
        expect(pages('cummins-fault-history', 'five-faults')).toEqual([32, 33, 63]);
        expect(pages('danfoss-alarm-14', 'alarm-identity'))
            .toEqual([257, 284, 289]);
        expect(pages('danfoss-alarm-14', 'earth-fault')).toEqual([289]);
        expect(pages('danfoss-alarm-14', 'remove-power')).toEqual([289]);
    });

    it('rejects a cross-host redirect before reading its body', async () => {
        const directory = await mkdtemp(path.join(os.tmpdir(), 'neryth-manual-'));
        temporaryDirectories.push(directory);
        const entry = MANUAL_CORPUS[0];
        const fetchImpl = async () => new Response(null, {
            status: 302,
            headers: { location: 'https://attacker.example/manual.pdf' },
        });

        await expect(downloadManual(entry, directory, {
            trustedRoot: directory,
            fetchImpl: fetchImpl as typeof fetch,
        })).rejects.toThrow('outside its approved HTTPS host');
    });

    it('rejects HTML/login payloads and checksum mismatches without publishing a file', async () => {
        const directory = await mkdtemp(path.join(os.tmpdir(), 'neryth-manual-'));
        temporaryDirectories.push(directory);
        const htmlEntry: ManualCorpusEntry = {
            ...MANUAL_CORPUS[0],
            bytes: 18,
            sha256: '0'.repeat(64),
        };
        const htmlFetch = async () => new Response('<html>login</html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
        });
        await expect(downloadManual(htmlEntry, directory, {
            trustedRoot: directory,
            fetchImpl: htmlFetch as typeof fetch,
        })).rejects.toThrow('unexpected content type');

        const pdf = Buffer.from('%PDF-invalid');
        const checksumEntry: ManualCorpusEntry = {
            ...MANUAL_CORPUS[0],
            bytes: pdf.length,
            sha256: 'f'.repeat(64),
        };
        const pdfFetch = async () => new Response(pdf, {
            status: 200,
            headers: { 'content-type': 'application/pdf' },
        });
        await expect(downloadManual(checksumEntry, directory, {
            trustedRoot: directory,
            fetchImpl: pdfFetch as typeof fetch,
        })).rejects.toThrow('checksum mismatch');
    });

    it('publishes a verified payload atomically and reuses only an identical regular cache file', async () => {
        const directory = await mkdtemp(path.join(os.tmpdir(), 'neryth-manual-'));
        temporaryDirectories.push(directory);
        const pdf = Buffer.from('%PDF-small-fixture');
        const entry: ManualCorpusEntry = {
            ...MANUAL_CORPUS[0],
            bytes: pdf.length,
            sha256: sha256Hex(pdf),
        };
        let requests = 0;
        const fetchImpl = async () => {
            requests += 1;
            return new Response(pdf, {
                status: 200,
                headers: { 'content-type': 'application/pdf' },
            });
        };

        const downloaded = await downloadManual(entry, directory, {
            trustedRoot: directory,
            fetchImpl: fetchImpl as typeof fetch,
        });
        expect(await readFile(downloaded)).toEqual(pdf);
        expect(requests).toBe(1);
        await expect(downloadManual(entry, directory, {
            trustedRoot: directory,
            fetchImpl: fetchImpl as typeof fetch,
        })).resolves.toBe(downloaded);
        expect(requests).toBe(1);
    });

    it('rejects an existing cache symlink even when its target has valid bytes', async () => {
        const directory = await mkdtemp(path.join(os.tmpdir(), 'neryth-manual-'));
        temporaryDirectories.push(directory);
        const pdf = Buffer.from('%PDF-small-fixture');
        const entry: ManualCorpusEntry = {
            ...MANUAL_CORPUS[0],
            bytes: pdf.length,
            sha256: sha256Hex(pdf),
        };
        const target = path.join(directory, 'target.pdf');
        await writeFile(target, pdf);
        await symlink(target, path.join(directory, `${entry.id}.pdf`));

        await expect(downloadManual(entry, directory, {
            trustedRoot: directory,
        })).rejects.toThrow(
            'cache target is not a regular file',
        );
    });

    it('rejects artifact child and parent symlinks without writing outside the trusted root', async () => {
        const trustedRoot = await mkdtemp(path.join(os.tmpdir(), 'neryth-trusted-'));
        const outside = await mkdtemp(path.join(os.tmpdir(), 'neryth-outside-'));
        temporaryDirectories.push(trustedRoot, outside);
        const artifactDirectory = path.join(trustedRoot, 'artifacts', 'run');
        const proof = await secureCreateOwnedDirectory(trustedRoot, artifactDirectory);
        const outsideFile = path.join(outside, 'outside.json');
        await writeFile(outsideFile, 'outside-sentinel');
        await symlink(outsideFile, path.join(artifactDirectory, 'result.json'));

        await expect(secureAtomicWriteFile(
            proof,
            'result.json',
            Buffer.from('must-not-cross'),
        )).rejects.toThrow('symbolic link');
        expect(await readFile(outsideFile, 'utf8')).toBe('outside-sentinel');

        const outsideRun = path.join(outside, 'run');
        await mkdir(outsideRun);
        await symlink(outside, path.join(trustedRoot, 'linked-parent'));
        await expect(secureProveDirectory(
            trustedRoot,
            path.join(trustedRoot, 'linked-parent', 'run'),
        )).rejects.toThrow('symbolic link');
        expect(await readdir(outsideRun)).toEqual([]);

        const pdf = Buffer.from('%PDF-small-fixture');
        const entry: ManualCorpusEntry = {
            ...MANUAL_CORPUS[0],
            bytes: pdf.length,
            sha256: sha256Hex(pdf),
        };
        await expect(downloadManual(
            entry,
            path.join(trustedRoot, 'linked-parent', 'cache'),
            {
                trustedRoot,
                fetchImpl: (async () => new Response(pdf, {
                    status: 200,
                    headers: { 'content-type': 'application/pdf' },
                })) as typeof fetch,
            },
        )).rejects.toThrow('symbolic link');
        expect(await readdir(outside)).not.toContain('cache');

        const writeParent = path.join(trustedRoot, 'write-parent');
        const writeDirectory = path.join(writeParent, 'run');
        const writeProof = await secureCreateOwnedDirectory(
            trustedRoot,
            writeDirectory,
        );
        await rename(writeParent, `${writeParent}-owned`);
        await symlink(outside, writeParent);
        await expect(secureAtomicWriteFile(
            writeProof,
            'escaped.json',
            Buffer.from('must-not-cross'),
        )).rejects.toThrow();
        expect(await readdir(outside)).not.toContain('escaped.json');
    });

    it('refuses owned-directory cleanup after leaf or parent identity swaps', async () => {
        const trustedRoot = await mkdtemp(path.join(os.tmpdir(), 'neryth-trusted-'));
        const outside = await mkdtemp(path.join(os.tmpdir(), 'neryth-outside-'));
        temporaryDirectories.push(trustedRoot, outside);
        const outsideMarker = path.join(outside, 'outside-marker');
        await writeFile(outsideMarker, 'do-not-delete');

        const leafDirectory = path.join(trustedRoot, 'leaf-run');
        const leafProof = await secureCreateOwnedDirectory(trustedRoot, leafDirectory);
        await rename(leafDirectory, `${leafDirectory}-owned`);
        await symlink(outside, leafDirectory);
        await expect(secureRemoveOwnedDirectory(leafProof)).rejects.toThrow();
        expect(await readFile(outsideMarker, 'utf8')).toBe('do-not-delete');

        const parentDirectory = path.join(trustedRoot, 'parent');
        const runDirectory = path.join(parentDirectory, 'run');
        const parentProof = await secureCreateOwnedDirectory(trustedRoot, runDirectory);
        await rename(parentDirectory, `${parentDirectory}-owned`);
        await symlink(outside, parentDirectory);
        await expect(secureRemoveOwnedDirectory(parentProof)).rejects.toThrow();
        expect(await readFile(outsideMarker, 'utf8')).toBe('do-not-delete');

        const ownedDirectory = path.join(trustedRoot, 'owned-with-external-link');
        const ownedProof = await secureCreateOwnedDirectory(
            trustedRoot,
            ownedDirectory,
        );
        await symlink(outside, path.join(ownedDirectory, 'external-link'));
        await secureRemoveOwnedDirectory(ownedProof);
        await expect(readdir(ownedDirectory)).rejects.toThrow();
        expect(await readFile(outsideMarker, 'utf8')).toBe('do-not-delete');
    });

    it('rejects escaped, missing and non-directory secure paths and stale ownership proofs', async () => {
        const trustedRoot = await mkdtemp(path.join(os.tmpdir(), 'neryth-trusted-'));
        const outside = await mkdtemp(path.join(os.tmpdir(), 'neryth-outside-'));
        temporaryDirectories.push(trustedRoot, outside);

        await expect(secureProveDirectory(trustedRoot, outside))
            .rejects.toThrow('outside its trusted root');
        await expect(secureProveDirectory(
            trustedRoot,
            path.join(trustedRoot, 'missing'),
        )).rejects.toThrow('does not exist');

        const regularParent = path.join(trustedRoot, 'regular-parent');
        await writeFile(regularParent, 'not-a-directory');
        await expect(secureProveDirectory(
            trustedRoot,
            path.join(regularParent, 'child'),
        )).rejects.toThrow('not a directory');

        const existingDirectory = path.join(trustedRoot, 'existing');
        await mkdir(existingDirectory);
        const existingProof = await secureProveDirectory(
            trustedRoot,
            existingDirectory,
        );
        expect(existingProof.createdByRun).toBe(false);
        await expect(secureCreateOwnedDirectory(
            trustedRoot,
            existingDirectory,
        )).rejects.toThrow('already existed');
        await expect(secureRemoveOwnedDirectory(existingProof))
            .rejects.toThrow('requires run-created ownership');

        const replaceableDirectory = path.join(trustedRoot, 'replaceable');
        const staleProof = await secureCreateOwnedDirectory(
            trustedRoot,
            replaceableDirectory,
        );
        await rename(replaceableDirectory, `${replaceableDirectory}-original`);
        await mkdir(replaceableDirectory);
        await expect(revalidateSecureDirectory(staleProof))
            .rejects.toThrow('ownership identity changed');
    });

    it('fails closed for invalid child names and every pre-existing output target kind', async () => {
        const trustedRoot = await mkdtemp(path.join(os.tmpdir(), 'neryth-trusted-'));
        temporaryDirectories.push(trustedRoot);
        const artifactDirectory = path.join(trustedRoot, 'artifacts');
        const proof = await secureCreateOwnedDirectory(
            trustedRoot,
            artifactDirectory,
        );

        for (const invalidName of ['', '../escape.json', 'nested/result.json']) {
            await expect(secureAtomicWriteFile(
                proof,
                invalidName,
                Buffer.from('must-not-write'),
            )).rejects.toThrow('direct child');
            await expect(secureReadFile(proof, invalidName))
                .rejects.toThrow('direct child');
        }
        expect(await readdir(trustedRoot)).toEqual(['artifacts']);

        await mkdir(path.join(artifactDirectory, 'directory.json'));
        await expect(secureAtomicWriteFile(
            proof,
            'directory.json',
            Buffer.from('must-not-replace-directory'),
        )).rejects.toThrow('not a regular file');
        await expect(secureReadFile(proof, 'directory.json'))
            .rejects.toThrow('not a regular file');

        const existingFile = path.join(artifactDirectory, 'existing.json');
        await writeFile(existingFile, 'original');
        await expect(secureAtomicWriteFile(
            proof,
            'existing.json',
            Buffer.from('replacement'),
        )).rejects.toThrow('already exists');
        expect(await readFile(existingFile, 'utf8')).toBe('original');

        await expect(secureAtomicWriteFile(
            proof,
            'existing.json',
            Buffer.from('replacement'),
            { allowReplace: true },
        )).resolves.toBe(path.join(proof.directoryPath, 'existing.json'));
        expect(await secureReadFile(proof, 'existing.json'))
            .toEqual(Buffer.from('replacement'));
    });

    it('preserves non-ENOENT filesystem failures instead of treating them as absent', async () => {
        const trustedRoot = await mkdtemp(path.join(os.tmpdir(), 'neryth-trusted-'));
        temporaryDirectories.push(trustedRoot);
        const artifactDirectory = path.join(trustedRoot, 'artifacts');
        const proof = await secureCreateOwnedDirectory(
            trustedRoot,
            artifactDirectory,
        );

        await expect(secureAtomicWriteFile(
            proof,
            'x'.repeat(300),
            Buffer.from('must-not-write'),
        )).rejects.toMatchObject({ code: 'ENAMETOOLONG' });
        expect(await readdir(artifactDirectory)).toEqual([]);
    });

    it('rejects oversized, byte-count-drifted and non-PDF manual payloads', () => {
        const validPdf = Buffer.from('%PDF-small-fixture');
        const baseEntry: ManualCorpusEntry = {
            ...MANUAL_CORPUS[0],
            bytes: validPdf.length,
            sha256: sha256Hex(validPdf),
        };

        expect(() => verifyManualBytes(
            baseEntry,
            Buffer.alloc(10 * 1024 * 1024 + 1),
        )).toThrow('10 MiB');
        expect(() => verifyManualBytes(
            { ...baseEntry, bytes: validPdf.length + 1 },
            validPdf,
        )).toThrow('byte-count mismatch');

        const nonPdf = Buffer.from('plain-text-fixture');
        expect(() => verifyManualBytes(
            {
                ...baseEntry,
                bytes: nonPdf.length,
                sha256: sha256Hex(nonPdf),
            },
            nonPdf,
        )).toThrow('not a PDF payload');
    });

    it('fails closed across HTTP, redirect, timeout and size branches without temp residue', async () => {
        const directory = await mkdtemp(path.join(os.tmpdir(), 'neryth-manual-'));
        temporaryDirectories.push(directory);
        const pdf = Buffer.from('%PDF-small-fixture');
        const entry: ManualCorpusEntry = {
            ...MANUAL_CORPUS[0],
            bytes: pdf.length,
            sha256: sha256Hex(pdf),
        };
        const destination = path.join(directory, `${entry.id}.pdf`);
        const noResidue = async (): Promise<void> => {
            expect(await readdir(directory)).not.toContain(path.basename(destination));
            expect((await readdir(directory)).some(name => name.includes('.tmp-'))).toBe(false);
        };

        await expect(downloadManual(entry, directory, {
            trustedRoot: directory,
            fetchImpl: (async () => new Response(null, { status: 503 })) as typeof fetch,
        })).rejects.toThrow('HTTP 503');
        await noResidue();

        await expect(downloadManual(entry, directory, {
            trustedRoot: directory,
            maxRedirects: 1,
            fetchImpl: (async () => new Response(null, {
                status: 302,
                headers: { location: entry.officialUrl },
            })) as typeof fetch,
        })).rejects.toThrow('redirect limit');
        await noResidue();

        await expect(downloadManual(entry, directory, {
            trustedRoot: directory,
            fetchImpl: (async () => new Response(null, { status: 302 })) as typeof fetch,
        })).rejects.toThrow('omitted Location');
        await noResidue();

        await expect(downloadManual(entry, directory, {
            trustedRoot: directory,
            timeoutMs: 5,
            fetchImpl: ((_: URL, init?: RequestInit) => new Promise((_, reject) => {
                init?.signal?.addEventListener('abort', () => {
                    reject(new DOMException('aborted', 'AbortError'));
                }, { once: true });
            })) as typeof fetch,
        })).rejects.toThrow('timed out');
        await noResidue();

        await expect(downloadManual(entry, directory, {
            trustedRoot: directory,
            fetchImpl: (async () => new Response(pdf, {
                status: 200,
                headers: {
                    'content-type': 'application/pdf',
                    'content-length': String(10 * 1024 * 1024 + 1),
                },
            })) as typeof fetch,
        })).rejects.toThrow('10 MiB');
        await noResidue();

        await expect(downloadManual(entry, directory, {
            trustedRoot: directory,
            fetchImpl: (async () => new Response(
                Buffer.alloc(10 * 1024 * 1024 + 1, 1),
                {
                    status: 200,
                    headers: { 'content-type': 'application/pdf' },
                },
            )) as typeof fetch,
        })).rejects.toThrow('10 MiB');
        await noResidue();
    });

    it('rejects page, word and empty-page extraction drift', () => {
        const entry: ManualCorpusEntry = {
            ...MANUAL_CORPUS[0],
            pages: 2,
            extractedWords: 1000,
            pageAwareExtractedWords: 1000,
            wordCountToleranceRatio: 0.02,
            criticalPages: [{ page: 1, minimumWords: 990 }],
            emptyPhysicalPages: 1,
        };
        expect(() => verifyExtractedManual(entry, {
            pageCount: 2,
            pages: [{ content: Array(501).fill('word').join(' ') }, { content: '' }],
            content: Array(501).fill('word').join(' '),
        })).toThrow('page-aware word-count mismatch');
        expect(() => verifyExtractedManual(entry, {
            pageCount: 1,
            pages: [{ content: 'one two three' }],
            content: 'one two three',
        })).toThrow('physical page-count mismatch');
        expect(() => verifyExtractedManual(entry, {
            pageCount: 2,
            pages: [
                { content: Array(950).fill('word').join(' ') },
                { content: '' },
            ],
            content: Array(1000).fill('word').join(' '),
        })).toThrow('critical page 1');
        expect(() => verifyExtractedManual(entry, {
            pageCount: 2,
            pages: [
                { content: Array(1000).fill('word').join(' ') },
                { content: 'unexpected content' },
            ],
            content: Array(1000).fill('word').join(' '),
        })).toThrow('empty-page count mismatch');
        expect(() => verifyExtractedManual(entry, {
            pageCount: 2,
            pages: [
                { content: Array(1000).fill('word').join(' ') },
                { content: '' },
            ],
            content: Array(1000).fill('word').join(' '),
        })).not.toThrow();
    });

    it('rejects unsafe download option ranges before making a request', async () => {
        const directory = await mkdtemp(path.join(os.tmpdir(), 'neryth-manual-'));
        temporaryDirectories.push(directory);
        const entry = MANUAL_CORPUS[0];
        const fetchImpl = async () => {
            throw new Error('must not fetch');
        };

        await expect(downloadManual(entry, directory, {
            trustedRoot: directory,
            timeoutMs: 0,
            fetchImpl: fetchImpl as typeof fetch,
        })).rejects.toThrow('positive integer');
        await expect(downloadManual(entry, directory, {
            trustedRoot: directory,
            maxRedirects: 6,
            fetchImpl: fetchImpl as typeof fetch,
        })).rejects.toThrow('between zero and five');
        await expect(downloadManual(entry, directory, {
            fetchImpl: fetchImpl as typeof fetch,
        })).rejects.toThrow('explicit trusted root');
    });
});
