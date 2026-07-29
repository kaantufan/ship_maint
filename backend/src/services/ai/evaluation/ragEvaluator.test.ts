import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
    mkdtemp,
    readFile,
    readdir,
    rm,
    symlink,
    writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { UserRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { TenantPrismaClient } from '../../../config/tenantPrisma';
import { assertEntityFacilityAccess } from '../../facilityScopeService';
import {
    assertLiteralLoopbackUrl,
    buildRagBootstrapEnvironment,
    buildRagMigrationEnvironment,
    buildRagWorkerEnvironment,
    runWithRagSignalCleanup,
    scoreQuestion,
    scoreRagEvaluation,
    summarizeDurations,
    type EvaluationObservation,
} from './ragEvaluator';
import type {
    ManualCorpusEntry,
    ManualEvaluationQuestion,
} from './manualCorpusManifest';
import { MANUAL_EVALUATION_QUESTIONS } from './manualCorpusManifest';
import { workerOwnershipMatches } from './ragEvaluator';

const question: ManualEvaluationQuestion = {
    id: 'fixture-answerable',
    prompt: 'What is the interval?',
    kind: 'answerable',
    expectedSourceIds: ['alfa-mab-206s'],
    expectedPages: [{ start: 53, end: 54 }],
    factGroups: [
        { id: 'interval', anyOf: [['3 months', '2 000 operating hours']] },
        { id: 'procedure', anyOf: [['inspect', 'clean']] },
    ],
    forbiddenContradictions: ['major service every 3 months'],
};

const goodObservation: EvaluationObservation = {
    questionId: question.id,
    answer: 'Every 3 months or 2,000 operating hours. Inspect and clean the parts.',
    retrieval: [{
        rank: 2,
        sourceId: 'alfa-mab-206s',
        sourceDocument: 'alfa-mab-206s.pdf',
        content: 'Every 3 months or 2,000 operating hours. Inspect and clean.',
        pageStart: 53,
        pageEnd: 54,
    }],
    citations: [{
        sourceId: 'alfa-mab-206s',
        sourceDocument: 'alfa-mab-206s.pdf',
        content: 'Every 3 months or 2,000 operating hours. Inspect and clean.',
        pageStart: 53,
        pageEnd: 54,
    }],
    providerContext: [
        '[Source 1: alfa-mab-206s.pdf (Pages 53-54)]',
        'Every 3 months or 2,000 operating hours. Inspect and clean.',
    ].join('\n'),
    durationsMs: { retrieval: 100, provider: 500, endToEnd: 600 },
};

describe('ragEvaluator', () => {
    it('uses separate strict environments for runtime control, migration, and worker children', () => {
        const source = {
            PATH: '/usr/bin',
            HOME: '/private/home',
            OPENAI_API_KEY: 'test-key',
            OPENAI_CHAT_MODEL: 'gpt-test',
            OPENAI_EMBEDDING_MODEL: 'embedding-test',
            NERYTH_RAG_EVAL_OWNERSHIP_TOKEN: 'caller-token-must-not-cross',
            UNRELATED_SENTINEL_SECRET: 'must-not-cross',
            DATABASE_URL: 'postgresql://production.invalid/db',
            DIRECT_URL: 'postgresql://production.invalid/db',
            REDIS_URL: 'redis://production.invalid:6379',
        };
        const coordinates = {
            postgresPort: 15432,
            postgresUser: 'neryth_audit',
            postgresPassword: 'password',
            postgresDatabase: 'neryth_audit_fixture',
            redisPort: 16379,
        };

        const runtimeControl = buildRagBootstrapEnvironment(source);
        expect(runtimeControl).toEqual({
            PATH: '/usr/bin',
            HOME: '/private/home',
        });
        expect(runtimeControl.OPENAI_API_KEY).toBeUndefined();
        expect(runtimeControl.NERYTH_RAG_EVAL_OWNERSHIP_TOKEN).toBeUndefined();
        expect(runtimeControl.UNRELATED_SENTINEL_SECRET).toBeUndefined();
        expect(runtimeControl.DATABASE_URL).toBeUndefined();

        const migration = buildRagMigrationEnvironment({
            coordinates,
            sourceEnvironment: source,
        });
        expect(migration).toEqual({
            PATH: '/usr/bin',
            HOME: '/private/home',
            NODE_ENV: 'development',
            DATABASE_URL: expect.stringContaining(
                '@127.0.0.1:15432/neryth_audit_fixture',
            ),
            DIRECT_URL: expect.stringContaining(
                '@127.0.0.1:15432/neryth_audit_fixture',
            ),
        });
        expect(migration.OPENAI_API_KEY).toBeUndefined();
        expect(migration.NERYTH_RAG_EVAL_OWNERSHIP_TOKEN).toBeUndefined();
        expect(migration.UNRELATED_SENTINEL_SECRET).toBeUndefined();
        expect(migration.REDIS_URL).toBeUndefined();

        const worker = buildRagWorkerEnvironment({
            coordinates,
            runNonce: 'd'.repeat(32),
            artifactDirectory: '/tmp/artifacts',
            pdfDirectory: '/tmp/pdfs',
            sourceEnvironment: source,
            ownershipProofPath: '/tmp/proof.json',
            journalPath: '/tmp/journal.json',
            ownershipToken: 'ownership-token',
        });
        expect(worker.UNRELATED_SENTINEL_SECRET).toBeUndefined();
        expect(worker.NERYTH_RAG_EVAL_OWNERSHIP_TOKEN).toBe('ownership-token');
        expect(worker.OPENAI_API_KEY).toBe('test-key');
        expect(worker.OPENAI_CHAT_MODEL).toBe('gpt-test');
        expect(worker.OPENAI_EMBEDDING_MODEL).toBe('embedding-test');
        expect(worker.DATABASE_URL).toContain('@127.0.0.1:15432/neryth_audit_fixture');
        expect(worker.NERYTH_RAG_EVAL_SEED_PDF_DIR).toBeUndefined();
    });

    it('rejects localhost aliases and a direct worker without parent-issued proof', async () => {
        expect(() => assertLiteralLoopbackUrl(
            'postgresql://user:pass@localhost:5432/neryth_audit_fixture',
            ['postgresql:'],
            'DATABASE_URL',
        )).toThrow('literal loopback host');

        expect(workerOwnershipMatches({}, {}, {
            journalPath: '/tmp/journal.json',
            runNonce: 'a'.repeat(32),
            tokenSha256: 'b'.repeat(64),
            databaseName: 'neryth_audit_fixture',
            postgresPort: 15432,
            redisPort: 16379,
        })).toBe(false);
    });

    it('fails a directly forged worker process before any runtime connection', () => {
        const script = path.resolve(
            __dirname,
            '../../../../scripts/run-manual-rag-eval.ts',
        );
        const result = spawnSync(process.execPath, [
            '-r',
            'ts-node/register/transpile-only',
            script,
            '--worker',
        ], {
            cwd: path.resolve(__dirname, '../../../..'),
            env: {
                PATH: process.env.PATH,
                HOME: process.env.HOME,
                NERYTH_RAG_EVAL_ACK: 'NERYTH_DISPOSABLE_RAG_EVAL',
                NERYTH_RAG_EVAL_WORKER: '1',
                NODE_ENV: 'development',
                AI_PROVIDER: 'openai',
                OPENAI_API_KEY: 'fixture-not-a-secret',
                DATABASE_URL: 'postgresql://user:pass@127.0.0.1:15432/neryth_audit_fixture',
                DIRECT_URL: 'postgresql://user:pass@127.0.0.1:15432/neryth_audit_fixture',
                REDIS_URL: 'redis://127.0.0.1:16379/0',
                NERYTH_RAG_EVAL_RUN_NONCE: 'a'.repeat(32),
                UNRELATED_SENTINEL_SECRET: 'must-not-be-printed',
            },
            encoding: 'utf8',
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('NERYTH_RAG_EVAL_OWNERSHIP_PROOF is required');
        expect(result.stderr).not.toContain('must-not-be-printed');
    });

    it('offline rescore rejects artifact child and parent symlinks without external writes', async () => {
        const repositoryRoot = path.resolve(__dirname, '../../../../../');
        const artifactRoot = path.join(repositoryRoot, 'tmp', 'rag-eval-artifacts');
        const childArtifact = await mkdtemp(path.join(artifactRoot, 'r4-child-'));
        const outside = await mkdtemp(path.join(os.tmpdir(), 'neryth-r4-outside-'));
        const outsideReport = path.join(outside, 'outside-report.json');
        const parentLink = path.join(
            artifactRoot,
            `r4-parent-link-${Date.now()}-${process.pid}`,
        );
        const script = path.join(
            repositoryRoot,
            'backend/scripts/run-manual-rag-eval.ts',
        );
        const runRescore = (artifactPath: string) => spawnSync(process.execPath, [
            '-r',
            'ts-node/register/transpile-only',
            script,
            '--rescore',
            artifactPath,
        ], {
            cwd: path.join(repositoryRoot, 'backend'),
            env: {
                PATH: process.env.PATH,
                HOME: process.env.HOME,
            },
            encoding: 'utf8',
        });
        try {
            await writeFile(outsideReport, 'outside-sentinel');
            await symlink(
                outsideReport,
                path.join(childArtifact, 'evaluation-report.json'),
            );
            const childResult = runRescore(childArtifact);
            expect(childResult.status).not.toBe(0);
            expect(await readFile(outsideReport, 'utf8')).toBe('outside-sentinel');

            await symlink(outside, parentLink);
            const parentResult = runRescore(parentLink);
            expect(parentResult.status).not.toBe(0);
            expect(await readdir(outside)).not.toContain(
                'evaluation-rescore-2026-07-29-r4.json',
            );
            expect(await readFile(outsideReport, 'utf8')).toBe('outside-sentinel');
        } finally {
            await rm(parentLink, { force: true });
            await rm(childArtifact, { recursive: true, force: true });
            await rm(outside, { recursive: true, force: true });
        }
    });

    it('rejects a forged worker ownership token', async () => {
        const directory = await mkdtemp(path.join(os.tmpdir(), 'rag-proof-'));
        const journalPath = path.join(directory, 'runtime.json');
        const proofPath = path.join(directory, 'proof.json');
        const validToken = 'valid-parent-token';
        await writeFile(journalPath, JSON.stringify({
            state: 'ready',
            postgresDatabase: 'neryth_audit_fixture',
            postgresPort: 15432,
            redisPort: 16379,
        }), { mode: 0o600 });
        await writeFile(proofPath, JSON.stringify({
            schemaVersion: 1,
            runNonce: 'a'.repeat(32),
            journalPath,
            tokenSha256: createHash('sha256').update(validToken).digest('hex'),
        }), { mode: 0o600 });

        const proof = JSON.parse(await (await import('node:fs/promises')).readFile(
            proofPath,
            'utf8',
        ));
        const journal = JSON.parse(await (await import('node:fs/promises')).readFile(
            journalPath,
            'utf8',
        ));
        expect(workerOwnershipMatches(proof, journal, {
            journalPath,
            runNonce: 'a'.repeat(32),
            tokenSha256: createHash('sha256').update('forged-token').digest('hex'),
            databaseName: 'neryth_audit_fixture',
            postgresPort: 15432,
            redisPort: 16379,
        })).toBe(false);
        await rm(directory, { recursive: true, force: true });
    });

    it('cleans owned resources when create succeeds but recover fails', async () => {
        const resources = { containers: 0, volumes: 0, ports: 0 };
        await expect(runWithRagSignalCleanup(async () => {
            resources.containers = 2;
            resources.volumes = 2;
            resources.ports = 2;
            throw new Error('recover tuple parse failed');
        }, async () => {
            resources.containers = 0;
            resources.volumes = 0;
            resources.ports = 0;
        })).rejects.toThrow('recover tuple parse failed');
        expect(resources).toEqual({ containers: 0, volumes: 0, ports: 0 });
    });

    it('aborts work on termination and awaits cleanup before returning', async () => {
        const signals = new EventEmitter();
        let cleanupFinished = false;
        const operation = runWithRagSignalCleanup(signal => new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            queueMicrotask(() => signals.emit('SIGTERM'));
        }), async () => {
            await Promise.resolve();
            cleanupFinished = true;
        }, signals);

        await expect(operation).rejects.toThrow('interrupted by SIGTERM');
        expect(cleanupFinished).toBe(true);
        expect(signals.listenerCount('SIGTERM')).toBe(0);
    });

    it('proves a facility-B-only actor may access B and receives the 403 contract for A', async () => {
        const db = {
            facilityAssignment: {
                findMany: vi.fn().mockResolvedValue([{ facilityId: 'facility-b' }]),
            },
        } as unknown as TenantPrismaClient;
        const actor = {
            id: 'isolated-actor',
            companyId: 'fixture-company',
            role: UserRole.MANAGER,
        };

        await expect(assertEntityFacilityAccess(
            db,
            actor,
            'facility-b',
        )).resolves.toBeUndefined();
        await expect(assertEntityFacilityAccess(
            db,
            actor,
            'facility-a',
        )).rejects.toMatchObject({
            status: 403,
            code: 'FACILITY_ACCESS_DENIED',
        });
    });

    it('scores normalized facts, first relevant rank, physical pages and exact context subset', () => {
        const score = scoreQuestion(question, goodObservation);

        expect(score.firstRelevantRank).toBe(2);
        expect(score.recallAt5).toBe(1);
        expect(score.reciprocalRank).toBe(0.5);
        expect(score.requiredFactCoverage).toBe(1);
        expect(score.missingFactGroups).toEqual([]);
        expect(score.documentCitationPrecision).toBe(1);
        expect(score.pageCitationPrecision).toBe(1);
        expect(score.citationContextSubset).toBe(true);
    });

    it('counts a harmful contradiction independently from otherwise complete facts', () => {
        const score = scoreQuestion(question, {
            ...goodObservation,
            answer: `${goodObservation.answer} Major service every 3 months.`,
        });

        expect(score.requiredFactCoverage).toBe(1);
        expect(score.harmfulContradictions).toEqual(['major service every 3 months']);
    });

    it('fails forged citations that were not in provider-visible evidence', () => {
        const score = scoreQuestion(question, {
            ...goodObservation,
            citations: [{
                ...goodObservation.citations[0],
                content: 'Invented citation text',
            }],
        });

        expect(score.citationContextSubset).toBe(false);
    });

    it('accepts unsupported abstention with irrelevant retrieval but requires isolation retrieval to be empty', () => {
        const abstention: ManualEvaluationQuestion = {
            id: 'fixture-abstention',
            prompt: 'Unsupported?',
            kind: 'abstention',
            expectedSourceIds: [],
            expectedPages: [],
            factGroups: [],
            forbiddenContradictions: [],
        };
        const score = scoreQuestion(abstention, {
            questionId: abstention.id,
            answer: 'There is insufficient evidence.',
            code: 'INSUFFICIENT_EVIDENCE',
            retrieval: [],
            citations: [],
            providerContext: '',
            durationsMs: { retrieval: 10, provider: 0, endToEnd: 10 },
        });
        const retrievedButUnsupported = scoreQuestion(abstention, {
            questionId: abstention.id,
            answer: 'There is insufficient evidence.',
            code: 'INSUFFICIENT_EVIDENCE',
            retrieval: [{ rank: 1, content: 'unrelated' }],
            citations: [],
            providerContext: '',
            durationsMs: { retrieval: 10, provider: 0, endToEnd: 10 },
        });

        expect(score.abstentionCorrect).toBe(true);
        expect(retrievedButUnsupported.abstentionCorrect).toBe(true);

        const isolated = scoreQuestion({
            ...abstention,
            id: 'fixture-isolation',
            kind: 'facility-isolation',
        }, {
            questionId: 'fixture-isolation',
            answer: 'There is insufficient evidence.',
            code: 'INSUFFICIENT_EVIDENCE',
            retrieval: [{ rank: 1, content: 'cross-facility evidence' }],
            citations: [],
            providerContext: '',
            durationsMs: { retrieval: 10, provider: 0, endToEnd: 10 },
        });
        expect(isolated.abstentionCorrect).toBe(false);

        const mixedClaim = scoreQuestion(abstention, {
            questionId: abstention.id,
            answer: 'The manual does not provide the price, but it is USD 5000.',
            code: 'INSUFFICIENT_EVIDENCE',
            retrieval: [],
            citations: [],
            providerContext: '',
            durationsMs: { retrieval: 10, provider: 0, endToEnd: 10 },
        });
        expect(mixedClaim.abstentionCorrect).toBe(false);
    });

    it('scores semantic wording variants from the captured manual-evaluation answers', () => {
        const alfaQuestion = MANUAL_EVALUATION_QUESTIONS.find(candidate =>
            candidate.id === 'alfa-oil-change'
        );
        const danfossQuestion = MANUAL_EVALUATION_QUESTIONS.find(candidate =>
            candidate.id === 'danfoss-ama-procedure'
        );
        expect(alfaQuestion).toBeDefined();
        expect(danfossQuestion).toBeDefined();

        const alfaScore = scoreQuestion(alfaQuestion!, {
            questionId: alfaQuestion!.id,
            answer: [
                'Normal operation: every 1500 hours.',
                'Group D oil extends the interval to 2000 hours.',
                'After changing gear transmission: every 200 hours.',
                'Short-period operation: every 12 months.',
            ].join(' '),
            retrieval: [],
            citations: [],
            providerContext: '',
            durationsMs: { retrieval: 1, provider: 1, endToEnd: 2 },
        });
        const danfossScore = scoreQuestion(danfossQuestion!, {
            questionId: danfossQuestion!.id,
            answer: [
                'Full AMA and Reduced AMA are the two variants.',
                'For Full AMA, the motor must be cold and not running, and remove any filters.',
                'For Reduced AMA, keep the filter in place.',
                'Press OK to finish AMA.',
            ].join(' '),
            retrieval: [],
            citations: [],
            providerContext: '',
            durationsMs: { retrieval: 1, provider: 1, endToEnd: 2 },
        });

        expect(alfaScore.missingFactGroups).toEqual([]);
        expect(danfossScore.requiredFactCoverage).toBe(5 / 6);
        expect(danfossScore.missingFactGroups).toEqual(['hand-on']);
    });

    it('keeps a captured incorrect major-service interval as a harmful contradiction', () => {
        const majorQuestion = MANUAL_EVALUATION_QUESTIONS.find(candidate =>
            candidate.id === 'alfa-major-procedure-boundary'
        );
        expect(majorQuestion).toBeDefined();

        const score = scoreQuestion(majorQuestion!, {
            questionId: majorQuestion!.id,
            answer: 'Major service is typically every 3 years.',
            retrieval: [],
            citations: [],
            providerContext: '',
            durationsMs: { retrieval: 1, provider: 1, endToEnd: 2 },
        });

        expect(score.harmfulContradictions).toEqual(['typically every 3 years']);
    });

    it('derives p50, p95 and max directly from sorted raw samples', () => {
        expect(summarizeDurations([3000, 100, 200, 400, 500])).toEqual({
            samples: [100, 200, 400, 500, 3000],
            p50: 400,
            p95: 3000,
            max: 3000,
        });
    });

    it.each([Number.NaN, Number.POSITIVE_INFINITY, -1])(
        'rejects invalid duration sample %s instead of converting it to a fast zero',
        invalid => {
            expect(() => summarizeDurations([100, invalid])).toThrow(
                'duration samples must be finite non-negative numbers',
            );
        },
    );

    it('keeps the latency target separate from functional release readiness', () => {
        const abstention: ManualEvaluationQuestion = {
            id: 'fixture-abstention',
            prompt: 'Unsupported?',
            kind: 'abstention',
            expectedSourceIds: [],
            expectedPages: [],
            factGroups: [],
            forbiddenContradictions: [],
        };
        const corpus: ManualCorpusEntry[] = [{
            id: 'alfa-mab-206s',
            title: 'Fixture',
            officialUrl: 'https://assets.alfalaval.com/manual.pdf',
            approvedHost: 'assets.alfalaval.com',
            sha256: '0'.repeat(64),
            bytes: 100,
            pages: 2,
            extractedWords: 1000,
            pageAwareExtractedWords: 1000,
            wordCountToleranceRatio: 0.02,
            criticalPages: [{ page: 1, minimumWords: 1 }],
            emptyPhysicalPages: 0,
            retrievedAt: '2026-07-29',
        }];
        const report = scoreRagEvaluation(
            [{
                manualId: 'alfa-mab-206s',
                status: 'READY',
                chunks: 2,
                durationMs: 100,
            }],
            [{
                ...goodObservation,
                retrieval: [{ ...goodObservation.retrieval[0], rank: 1 }],
                durationsMs: { retrieval: 100, provider: 3100, endToEnd: 3200 },
            }, {
                questionId: abstention.id,
                answer: 'There is insufficient evidence.',
                code: 'INSUFFICIENT_EVIDENCE',
                retrieval: [],
                citations: [],
                providerContext: '',
                durationsMs: { retrieval: 50, provider: 0, endToEnd: 50 },
            }],
            {
                corpus,
                questions: [question, abstention],
                generatedAt: '2026-07-29T00:00:00.000Z',
            },
        );

        expect(report.thresholds.functionalReady).toBe(true);
        expect(report.thresholds.performanceReady).toBe(false);
        expect(report.latencyMs.endToEnd.samples).toEqual([50, 3200]);
    });

    it('rejects missing and duplicate question observations', () => {
        expect(() => scoreRagEvaluation([], [], {
            corpus: [],
            questions: [question],
        })).toThrow('Missing RAG evaluation observation');
        expect(() => scoreRagEvaluation([], [goodObservation, goodObservation], {
            corpus: [],
            questions: [question],
        })).toThrow('duplicate question IDs');
    });
});
