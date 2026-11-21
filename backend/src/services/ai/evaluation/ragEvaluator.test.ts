import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
    mkdir,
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
    buildProductChatEvaluationObservation,
    buildRagBootstrapEnvironment,
    buildRagMigrationEnvironment,
    buildRagWorkerEnvironment,
    classifyProviderFailure,
    estimateEmbeddingPayloadTokens,
    MANUAL_EVALUATION_CHUNK_PROFILE,
    MANUAL_EVALUATION_EMBEDDING_ADMISSION_PROFILE,
    MANUAL_EVALUATION_MAX_CONCURRENCY,
    MANUAL_EVALUATION_MAX_DAILY_TOKENS,
    RAG_EVALUATOR_RULESET_HASH,
    RAG_EVALUATOR_VERSION,
    RAG_PRODUCT_CHAT_QUESTION_IDS,
    productChatSourcesPersistedExactly,
    productTenantIsolationCanaryReady,
    requestEvaluationOpenAIEmbeddings,
    resolveEvaluationOpenAIEmbeddingUrl,
    runProviderOperationWithRetry,
    runWithRagSignalCleanup,
    sanitizeObservationEvidence,
    scoreProductChatAcceptance,
    scoreQuestion,
    scoreRagEvaluation,
    summarizeDurations,
    summarizeProviderTokenAccounting,
    validateManualEvaluationAiConfig,
    type EvaluationObservation,
    type ProductTenantIsolationAttestation,
} from './ragEvaluator';
import {
    MANUAL_CORPUS,
    MANUAL_EVALUATION_QUESTIONS,
    secureAtomicWriteFile,
    secureCreateOwnedDirectory,
    secureReadFile,
    type ManualCorpusEntry,
    type ManualEvaluationQuestion,
} from './manualCorpusManifest';
import { workerOwnershipMatches } from './ragEvaluator';
import {
    AI_QUALITY_EVIDENCE_FILES,
    AI_QUALITY_MODEL_CONTRACT,
    AI_QUALITY_SOURCE_FILES,
} from './qualityGate';
import {
    assertCanonicalPathOutsideSourceCheckout,
    assertExactCleanGitState,
    resolveExternalAiQualityArtifactRoot,
    verifyAiQualityReleaseSignatureForTesting,
} from './releaseTrust';
const question: ManualEvaluationQuestion = {
    id: 'fixture-answerable',
    prompt: 'What is the interval?',
    kind: 'answerable',
    expectedSourceIds: ['alfa-mab-206s'],
    requiredEvidencePagesByFact: {
        interval: [{ start: 53, end: 53 }, { start: 54, end: 54 }],
        procedure: [{ start: 53, end: 53 }, { start: 54, end: 54 }],
    },
    acceptableCitationPagesByFact: {
        interval: [{ start: 53, end: 53 }, { start: 54, end: 54 }],
        procedure: [{ start: 53, end: 53 }, { start: 54, end: 54 }],
    },
    factGroups: [
        { id: 'interval', anyOf: [['3 months', '2 000 operating hours']] },
        { id: 'procedure', anyOf: [['inspect', 'clean']] },
    ],
    forbiddenContradictions: ['major service every 3 months'],
};

const goodObservation: EvaluationObservation = {
    questionId: question.id,
    answer: 'Every 3 months or 2,000 operating hours. Inspect and clean the parts.',
    rawScopedCandidates: [{
        rank: 2,
        sourceId: 'alfa-mab-206s',
        sourceDocument: 'alfa-mab-206s.pdf',
        content: 'Every 3 months or 2,000 operating hours. Inspect and clean.',
        pageStart: 53,
        pageEnd: 54,
        similarity: 0.912345678,
        includedInProviderContext: true,
        inclusionReason: 'included-in-provider-context',
    }],
    assembledSources: [{
        rank: 1,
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

const goodTenantIsolationAttestation: ProductTenantIsolationAttestation = {
    kind: 'two-tenant-product-chat-negative-canary',
    service: 'chatService.chat',
    transport: 'non-sse',
    chatbotType: 'MANUAL',
    canaryFingerprintSha256: 'a'.repeat(64),
    pathInvoked: true,
    queryEmbeddingPinned: true,
    primaryActorFacilityAuthorized: true,
    primaryAndForeignTenantsDistinct: true,
    foreignConversationActorIdCollision: true,
    foreignEmbeddingExactMatch: true,
    foreignConversationRejected: true,
    primaryConversationPersisted: true,
    foreignConversationUnchanged: true,
    foreignConversationExcluded: true,
    foreignEvidenceExcluded: true,
    foreignSourceExcluded: true,
    foreignCitationExcluded: true,
    foreignAnswerExcluded: true,
    abstainedWithoutProvider: true,
    rawForeignContentWrittenToArtifact: false,
};

describe('ragEvaluator', () => {
    it('retries a retryable provider failure with fake-clock admission and backoff telemetry', async () => {
        let nowMs = 1_000;
        const sleeps: number[] = [];
        const telemetry: Array<{ phase: string; attempt: number; delayMs?: number }> = [];
        const operation = vi.fn(async ({
            attempt,
            markAdmission,
        }: {
            attempt: number;
            markAdmission: () => void;
        }) => {
            nowMs += 7;
            markAdmission();
            if (attempt === 1) {
                throw Object.assign(new Error('rate limited'), {
                    status: 429,
                    code: 'RATE_LIMITED',
                });
            }
            return 'embedded';
        });

        const result = await runProviderOperationWithRetry(operation, {
            maxAttempts: 3,
            baseBackoffMs: 100,
            maxBackoffMs: 500,
            totalTimeoutMs: 2_000,
            now: () => nowMs,
            sleep: async delayMs => {
                sleeps.push(delayMs);
                nowMs += delayMs;
            },
            onTelemetry: event => telemetry.push(event),
        });

        expect(result).toBe('embedded');
        expect(operation).toHaveBeenCalledTimes(2);
        expect(sleeps).toEqual([100]);
        expect(telemetry.map(event => event.phase)).toEqual([
            'attempt-started',
            'admission-granted',
            'attempt-failed',
            'backoff-scheduled',
            'attempt-started',
            'admission-granted',
            'attempt-succeeded',
        ]);
        expect(telemetry.find(event => event.phase === 'backoff-scheduled'))
            .toMatchObject({ attempt: 1, delayMs: 100 });
        expect(JSON.stringify(telemetry)).not.toContain('rate limited');
    });

    it('fails after bounded retry exhaustion without exceeding the fake-clock budget', async () => {
        let nowMs = 0;
        const sleeps: number[] = [];
        const telemetry: Array<{ phase: string; attempt: number }> = [];
        const error = Object.assign(new Error('temporary provider failure'), {
            statusCode: 503,
        });
        const operation = vi.fn(async ({
            markAdmission,
        }: {
            markAdmission: () => void;
        }) => {
            markAdmission();
            throw error;
        });

        await expect(runProviderOperationWithRetry(operation, {
            maxAttempts: 3,
            baseBackoffMs: 100,
            maxBackoffMs: 200,
            totalTimeoutMs: 1_000,
            now: () => nowMs,
            sleep: async delayMs => {
                sleeps.push(delayMs);
                nowMs += delayMs;
            },
            onTelemetry: event => telemetry.push(event),
        })).rejects.toBe(error);

        expect(operation).toHaveBeenCalledTimes(3);
        expect(sleeps).toEqual([100, 200]);
        expect(telemetry.at(-1)).toMatchObject({
            phase: 'retry-exhausted',
            attempt: 3,
        });
    });

    it('refuses a backoff that would exceed the total fake-clock retry timeout', async () => {
        const sleep = vi.fn(async () => undefined);
        const operation = vi.fn(async () => {
            throw Object.assign(new Error('limited'), { status: 429 });
        });
        const telemetry: Array<{ phase: string }> = [];

        await expect(runProviderOperationWithRetry(operation, {
            maxAttempts: 3,
            baseBackoffMs: 1_000,
            maxBackoffMs: 1_000,
            totalTimeoutMs: 500,
            now: () => 0,
            sleep,
            onTelemetry: event => telemetry.push(event),
        })).rejects.toThrow('limited');

        expect(operation).toHaveBeenCalledTimes(1);
        expect(sleep).not.toHaveBeenCalled();
        expect(telemetry.at(-1)).toMatchObject({ phase: 'retry-exhausted' });
    });

    it('aborts a never-settling in-flight attempt at its remaining deadline and cleans timers/listeners', async () => {
        vi.useFakeTimers();
        try {
            const parent = new AbortController();
            const addListener = vi.spyOn(parent.signal, 'addEventListener');
            const removeListener = vi.spyOn(parent.signal, 'removeEventListener');
            let providerSignal: AbortSignal | undefined;
            const operation = runProviderOperationWithRetry(({
                signal,
                markAdmission,
            }) => {
                providerSignal = signal;
                markAdmission();
                return new Promise((_, reject) => {
                    signal.addEventListener('abort', () => {
                        reject(signal.reason);
                    }, { once: true });
                });
            }, {
                maxAttempts: 1,
                attemptTimeoutMs: 100,
                totalTimeoutMs: 100,
                estimatedProviderTokens: 20,
                signal: parent.signal,
            });

            const rejection = expect(operation).rejects.toMatchObject({
                name: 'TimeoutError',
                code: 'ETIMEDOUT',
            });
            await vi.advanceTimersByTimeAsync(100);
            await rejection;
            expect(providerSignal?.aborted).toBe(true);
            expect(addListener).toHaveBeenCalledTimes(1);
            expect(removeListener).toHaveBeenCalledTimes(1);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('uses actual successful usage and conservatively accounts retry billing dispositions', async () => {
        const events: Parameters<typeof summarizeProviderTokenAccounting>[0][number][] = [];
        await runProviderOperationWithRetry(async ({
            markAdmission,
            recordActualUsage,
        }) => {
            markAdmission();
            recordActualUsage(40);
            return 'batch-1';
        }, {
            estimatedProviderTokens: 50,
            onTelemetry: event => events.push(event),
        });
        let batchTwoAttempts = 0;
        await runProviderOperationWithRetry(async ({
            markAdmission,
            recordActualUsage,
        }) => {
            batchTwoAttempts += 1;
            markAdmission();
            if (batchTwoAttempts === 1) {
                throw Object.assign(new Error('limited'), { status: 429 });
            }
            recordActualUsage(55);
            return 'batch-2';
        }, {
            estimatedProviderTokens: 60,
            baseBackoffMs: 0,
            maxBackoffMs: 0,
            sleep: async () => undefined,
            onTelemetry: event => events.push(event),
        });

        expect(summarizeProviderTokenAccounting(events)).toEqual({
            attemptedEstimatedTokens: 170,
            actualReportedTokens: 95,
            confirmedBilledTokens: 95,
            ambiguousBilledTokens: 0,
            conservativeBilledTokens: 95,
            successfulAttempts: 2,
            ambiguousAttempts: 0,
            notBilledAttempts: 1,
        });
    });

    it.each([
        [Object.assign(new Error('timeout'), { name: 'TimeoutError' })],
        [Object.assign(new Error('server'), { status: 503 })],
    ])('counts admitted timeout/5xx attempts as ambiguous estimated usage', async (
        error,
    ) => {
        const events: Parameters<typeof summarizeProviderTokenAccounting>[0][number][] = [];
        await expect(runProviderOperationWithRetry(async ({ markAdmission }) => {
            markAdmission();
            throw error;
        }, {
            maxAttempts: 1,
            estimatedProviderTokens: 75,
            onTelemetry: event => events.push(event),
        })).rejects.toBe(error);

        expect(summarizeProviderTokenAccounting(events)).toMatchObject({
            confirmedBilledTokens: 0,
            ambiguousBilledTokens: 75,
            conservativeBilledTokens: 75,
            ambiguousAttempts: 1,
            notBilledAttempts: 0,
        });
    });

    it('counts overlap-adjusted chunk payload instead of raw-document characters', () => {
        const rawDocument = 'abcdefghijklmno';
        const overlappingChunks = ['abcdefghij', 'fghijklmno'];

        expect(estimateEmbeddingPayloadTokens(overlappingChunks))
            .toBeGreaterThan(estimateEmbeddingPayloadTokens([rawDocument]));
    });

    it('uses strict official OpenAI HTTPS and validates embedding usage/dimensions', async () => {
        expect(() => resolveEvaluationOpenAIEmbeddingUrl(
            'http://api.openai.com/v1',
        )).toThrow('official HTTPS contract');
        expect(() => resolveEvaluationOpenAIEmbeddingUrl(
            'https://attacker.example/v1',
        )).toThrow('official HTTPS contract');
        expect(() => resolveEvaluationOpenAIEmbeddingUrl(
            'https://api.openai.com:444/v1',
        )).toThrow('official HTTPS contract');
        const endpoint = resolveEvaluationOpenAIEmbeddingUrl();
        let capturedRequestInit: RequestInit | undefined;
        const fetchImpl = vi.fn(async (
            _input: Parameters<typeof fetch>[0],
            init?: Parameters<typeof fetch>[1],
        ) => {
            capturedRequestInit = init;
            return new Response(JSON.stringify({
                data: [
                    { index: 1, embedding: [0.3, 0.4] },
                    { index: 0, embedding: [0.1, 0.2] },
                ],
                usage: { prompt_tokens: 21, total_tokens: 21 },
            }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });
        await expect(requestEvaluationOpenAIEmbeddings({
            endpoint: new URL('https://api.openai.com:444/v1/embeddings'),
            apiKey: 'test-key-not-real',
            model: 'text-embedding-3-small',
            dimensions: 2,
            texts: ['first'],
            signal: new AbortController().signal,
            fetchImpl: fetchImpl as typeof fetch,
        })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
        expect(fetchImpl).not.toHaveBeenCalled();
        const result = await requestEvaluationOpenAIEmbeddings({
            endpoint,
            apiKey: 'test-key-not-real',
            model: 'text-embedding-3-small',
            dimensions: 2,
            texts: ['first', 'second'],
            signal: new AbortController().signal,
            fetchImpl: fetchImpl as typeof fetch,
        });

        expect(result).toEqual({
            embeddings: [[0.1, 0.2], [0.3, 0.4]],
            actualProviderTokens: 21,
        });
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(capturedRequestInit?.redirect).toBe('error');
        expect(capturedRequestInit?.signal).toBeInstanceOf(AbortSignal);
    });

    it.each([
        [{ status: 401 }, 'authentication'],
        [{ status: 400, code: 'VALIDATION_ERROR' }, 'validation'],
        [{ code: 'SERVICE_UNAVAILABLE' }, 'ambiguous wrapped failure'],
    ])('does not retry non-retryable %s provider failures', async (
        shape,
        _label,
    ) => {
        const sleep = vi.fn(async () => undefined);
        const operation = vi.fn(async () => {
            throw Object.assign(new Error('provider rejected request'), shape);
        });

        await expect(runProviderOperationWithRetry(operation, {
            sleep,
        })).rejects.toThrow('provider rejected request');
        expect(operation).toHaveBeenCalledTimes(1);
        expect(sleep).not.toHaveBeenCalled();
    });

    it.each([
        [
            Object.assign(new Error('timeout'), {
                name: 'APIConnectionTimeoutError',
            }),
            'timeout',
        ],
        [Object.assign(new Error('server'), { status: 503 }), 'transient-5xx'],
        [Object.assign(new Error('limit'), { code: 'RATE_LIMITED' }), 'rate-limited'],
    ])('classifies only bounded transient provider failures as retryable', (
        error,
        reason,
    ) => {
        expect(classifyProviderFailure(error)).toMatchObject({
            retryable: true,
            reason,
        });
    });

    it('aborts a retry backoff on SIGTERM and still completes owned cleanup', async () => {
        const signals = new EventEmitter();
        let cleanupFinished = false;
        const operation = runWithRagSignalCleanup(signal =>
            runProviderOperationWithRetry(async ({ markAdmission }) => {
                markAdmission();
                throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
            }, {
                signal,
                sleep: async (_delayMs, retrySignal) => new Promise((_, reject) => {
                    retrySignal?.addEventListener('abort', () => {
                        reject(retrySignal.reason);
                    }, { once: true });
                    queueMicrotask(() => signals.emit('SIGTERM'));
                }),
            }),
        async () => {
            cleanupFinished = true;
        }, signals);

        await expect(operation).rejects.toThrow('interrupted by SIGTERM');
        expect(cleanupFinished).toBe(true);
        expect(signals.listenerCount('SIGTERM')).toBe(0);
    });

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

    it('rejects hostile worker numeric env before ownership/file/DB/provider work', () => {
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
                NODE_ENV: 'development',
                AI_PROVIDER: 'openai',
                OPENAI_API_KEY: 'fixture-not-a-secret',
                EMBEDDING_BATCH_SIZE: '1.5',
                UNRELATED_SENTINEL_SECRET: 'must-not-be-printed',
            },
            encoding: 'utf8',
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(
            'EMBEDDING_BATCH_SIZE must be an integer between 1 and 1000',
        );
        expect(result.stderr).not.toContain('NERYTH_RAG_EVAL_OWNERSHIP_PROOF');
        expect(result.stderr).not.toContain('must-not-be-printed');
    });

    it('rejects direct host evaluation before directories, ports, or Docker bootstrap', async () => {
        const repositoryRoot = path.resolve(__dirname, '../../../../../');
        const artifactRoot = await resolveExternalAiQualityArtifactRoot(repositoryRoot);
        const runtimePrefix = 'neryth-rag-eval-runtime-';
        const listRuntimeDirectories = async () => (await readdir(os.tmpdir()))
            .filter(name => name.startsWith(runtimePrefix))
            .sort();
        const listArtifactDirectories = async () => readdir(artifactRoot)
            .then(names => names.sort())
            .catch((error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') return [];
                throw error;
            });
        const beforeRuntime = await listRuntimeDirectories();
        const beforeArtifacts = await listArtifactDirectories();
        const fakeBin = await mkdtemp(path.join(os.tmpdir(), 'neryth-fake-bin-'));
        const bootstrapSentinel = path.join(fakeBin, 'docker-invoked');
        const fakeDocker = path.join(fakeBin, 'docker');
        await writeFile(fakeDocker, [
            '#!/usr/bin/env node',
            "const fs = require('node:fs');",
            `fs.writeFileSync(${JSON.stringify(bootstrapSentinel)}, 'invoked');`,
            'process.exit(77);',
            '',
        ].join('\n'), { mode: 0o700 });
        const script = path.join(
            repositoryRoot,
            'backend/scripts/run-manual-rag-eval.ts',
        );
        try {
            const result = spawnSync(process.execPath, [
                '-r',
                'ts-node/register/transpile-only',
                script,
            ], {
                cwd: path.join(repositoryRoot, 'backend'),
                env: {
                    PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
                    HOME: process.env.HOME,
                    NODE_ENV: 'development',
                    NERYTH_RAG_EVAL_ACK: 'NERYTH_DISPOSABLE_RAG_EVAL',
                    AI_PROVIDER: 'openai',
                    OPENAI_API_KEY: 'fixture-not-a-secret',
                    AI_MAX_CONCURRENT: '1.5',
                    UNRELATED_SENTINEL_SECRET: 'must-not-be-printed',
                },
                encoding: 'utf8',
            });
            expect(result.status).toBe(1);
            expect(result.stderr).toContain(
                'Host evaluation must enter through /opt/neryth/bin/neryth-ai-eval-release-v1',
            );
            expect(result.stderr).not.toContain('must-not-be-printed');
            await expect(readFile(bootstrapSentinel, 'utf8'))
                .rejects.toMatchObject({ code: 'ENOENT' });
            expect(await listRuntimeDirectories()).toEqual(beforeRuntime);
            expect(await listArtifactDirectories()).toEqual(beforeArtifacts);
        } finally {
            await rm(fakeBin, { recursive: true, force: true });
        }
    });

    it('offline rescore rejects artifact child and parent symlinks without external writes', async () => {
        const repositoryRoot = path.resolve(__dirname, '../../../../../');
        const artifactRoot = await resolveExternalAiQualityArtifactRoot(repositoryRoot);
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

    it('rejects a handwritten provider-free artifact without the evaluator attestation', async () => {
        const repositoryRoot = path.resolve(__dirname, '../../../../../');
        const artifactRoot = await resolveExternalAiQualityArtifactRoot(repositoryRoot);
        const artifactDirectory = await mkdtemp(path.join(artifactRoot, 'quality-gate-'));
        const generatedAt = '2026-08-20T00:00:00.000Z';
        const samples = {
            manuals: 5,
            questions: 24,
            answerableQuestions: 21,
            abstentionQuestions: 2,
            scopeProbes: 2,
        };
        const qualityArtifact = {
            schemaVersion: 1,
            artifactType: 'neryth-ai-quality-gate-evidence',
            evaluatorVersion: RAG_EVALUATOR_VERSION,
            rulesetSha256: RAG_EVALUATOR_RULESET_HASH,
            generatedAt,
            releaseChecks: {
                structuredFunctionalReady: true,
                structuredPerformanceReady: true,
                productAccepted: true,
            },
            samples,
            evidence: {
                scope: { tenantLeakages: 0, facilityLeakages: 0, probeCount: 2 },
                unsupportedClaims: { critical: 0, checkCount: 24 },
                retrieval: {
                    evidenceVerified: true,
                    recalledQuestions: 19,
                    answerableQuestionCount: 21,
                    recalledFacts: 85,
                    requiredFactCount: 100,
                },
                citations: {
                    evidenceVerified: true,
                    valid: 100,
                    checked: 100,
                    relevant: 85,
                    cited: 100,
                    citedRequiredFacts: 85,
                    requiredFactCount: 100,
                },
                abstention: { correct: 2, checked: 2 },
            },
        };
        const evaluationReport = {
            provenance: {
                evaluatorVersion: RAG_EVALUATOR_VERSION,
                scorerHash: RAG_EVALUATOR_RULESET_HASH,
            },
            report: {
                corpus: { manuals: 5 },
                questions: Array.from({ length: 24 }, (_, index) => ({
                    questionId: `fixture-${index}`,
                })),
                thresholds: { functionalReady: true, performanceReady: true },
            },
            productChatAcceptance: { thresholds: { accepted: true } },
        };
        const cleanupReceipt = {
            databaseOwnedRows: { documents: 0, embeddings: 0 },
            databaseOwnedRowsByTenant: {
                primary: { documents: 0 },
                foreign: { documents: 0 },
            },
            redisOwnedKeys: 0,
            tempDownloads: 0,
            uploadedFiles: 0,
            conversationsAndMessages: 0,
            aiUsageAndCostRows: 0,
            bullMqOwnedKeys: 0,
            fixtureCompanies: 0,
            fixtureFacilities: 0,
            fixtureUsers: 0,
            containers: 0,
            volumes: 0,
            boundPorts: 0,
            evaluatorProcesses: 0,
            temporarySecrets: 0,
            completedAt: generatedAt,
        };
        const script = path.join(
            repositoryRoot,
            'backend/scripts/run-manual-rag-eval.ts',
        );
        try {
            await Promise.all([
                writeFile(
                    path.join(artifactDirectory, 'ai-quality-gate-evidence.json'),
                    JSON.stringify(qualityArtifact),
                    { mode: 0o600 },
                ),
                writeFile(
                    path.join(artifactDirectory, 'evaluation-report.json'),
                    JSON.stringify(evaluationReport),
                    { mode: 0o600 },
                ),
                writeFile(
                    path.join(artifactDirectory, 'cleanup-receipt.json'),
                    JSON.stringify(cleanupReceipt),
                    { mode: 0o600 },
                ),
            ]);
            const result = spawnSync(process.execPath, [
                '-r',
                'ts-node/register/transpile-only',
                script,
                '--quality-gate',
                artifactDirectory,
            ], {
                cwd: path.join(repositoryRoot, 'backend'),
                env: {
                    PATH: process.env.PATH,
                    HOME: process.env.HOME,
                    NODE_ENV: 'test',
                },
                encoding: 'utf8',
            });

            expect(result.status).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('Manual RAG evaluation failed');
        } finally {
            await rm(artifactDirectory, { recursive: true, force: true });
        }
    });

    it('accepts only an externally signed coherent bundle and rejects unsigned or wrong-key copies', async () => {
        const repositoryRoot = path.resolve(__dirname, '../../../../../');
        const artifactRoot = await resolveExternalAiQualityArtifactRoot(repositoryRoot);
        const artifactDirectory = await mkdtemp(path.join(artifactRoot, 'signed-quality-'));
        const signingDirectory = await mkdtemp(path.join(artifactRoot, 'quality-signing-'));
        const git = process.platform === 'darwin'
            ? '/Library/Developer/CommandLineTools/usr/bin/git'
            : '/usr/bin/git';
        const candidateSha = spawnSync(git, ['-C', repositoryRoot, 'rev-parse', 'HEAD'], {
            encoding: 'utf8',
        }).stdout.trim();
        const runNonce = 'a'.repeat(32);
        const generatedAt = '2026-08-20T00:00:00.000Z';
        const script = path.join(
            repositoryRoot,
            'backend/scripts/run-manual-rag-eval.ts',
        );
        const serialize = (value: unknown) => Buffer.from(
            `${JSON.stringify(value, null, 2)}\n`,
        );
        const sha256 = (value: Buffer) => createHash('sha256')
            .update(value)
            .digest('hex');
        const hashNamed = (prefix: string, values: Record<string, string>) => {
            const hash = createHash('sha256').update(prefix).update('\u0000');
            for (const key of Object.keys(values).sort()) {
                hash.update(key).update('\u0000').update(values[key]).update('\u0000');
            }
            return hash.digest('hex');
        };
        const questionEvidenceBytes = serialize([]);
        const productEvidenceBytes = serialize([]);
        const reportBytes = serialize({
            provenance: {
                evaluatorVersion: RAG_EVALUATOR_VERSION,
                scorerHash: RAG_EVALUATOR_RULESET_HASH,
                runNonce,
                provider: AI_QUALITY_MODEL_CONTRACT.provider,
                chatModel: AI_QUALITY_MODEL_CONTRACT.chatModel,
                embeddingModel: AI_QUALITY_MODEL_CONTRACT.embeddingModel,
                embeddingDimensions: AI_QUALITY_MODEL_CONTRACT.embeddingDimensions,
                chunking: {
                    targetSize: AI_QUALITY_MODEL_CONTRACT.chunkTargetSize,
                    overlap: AI_QUALITY_MODEL_CONTRACT.chunkOverlap,
                    providerContextLength: AI_QUALITY_MODEL_CONTRACT.providerContextLength,
                },
                runtime: {
                    requestTimeoutMs: AI_QUALITY_MODEL_CONTRACT.requestTimeoutMs,
                    maxAttempts: AI_QUALITY_MODEL_CONTRACT.maxAttempts,
                },
            },
            report: {
                corpus: { manuals: 5 },
                questions: Array.from({ length: 24 }, (_, index) => ({
                    questionId: `fixture-${index}`,
                })),
                thresholds: { functionalReady: true, performanceReady: true },
            },
            productChatAcceptance: { thresholds: { accepted: true } },
        });
        const cleanup = {
            databaseOwnedRows: { documents: 0, embeddings: 0 },
            databaseOwnedRowsByTenant: {
                primary: { documents: 0 },
                foreign: { documents: 0 },
            },
            redisOwnedKeys: 0,
            tempDownloads: 0,
            uploadedFiles: 0,
            conversationsAndMessages: 0,
            aiUsageAndCostRows: 0,
            bullMqOwnedKeys: 0,
            fixtureCompanies: 0,
            fixtureFacilities: 0,
            fixtureUsers: 0,
            containers: 0,
            volumes: 0,
            boundPorts: 0,
            evaluatorProcesses: 0,
            temporarySecrets: 0,
            completedAt: generatedAt,
        };
        const cleanupBytes = serialize(cleanup);
        const workerCleanupBytes = serialize(cleanup);
        const sourceFiles = Object.fromEntries(await Promise.all(
            AI_QUALITY_SOURCE_FILES.map(async fileName => [
                fileName,
                sha256(await readFile(path.join(repositoryRoot, fileName))),
            ] as const),
        )) as Record<string, string>;
        const evidenceFiles = {
            'evaluation-report.json': sha256(reportBytes),
            'question-evidence.json': sha256(questionEvidenceBytes),
            'product-chat-evidence.json': sha256(productEvidenceBytes),
        } satisfies Record<(typeof AI_QUALITY_EVIDENCE_FILES)[number], string>;
        const qualityBytes = serialize({
            schemaVersion: 1,
            artifactType: 'neryth-ai-quality-gate-evidence',
            evaluatorVersion: RAG_EVALUATOR_VERSION,
            rulesetSha256: RAG_EVALUATOR_RULESET_HASH,
            generatedAt,
            run: { nonce: runNonce },
            modelConfig: AI_QUALITY_MODEL_CONTRACT,
            sourceFiles,
            evidenceFiles,
            providerReceipts: {
                embeddings: {
                    completedManuals: 5,
                    totalBatches: 10,
                    totalAttempts: 10,
                    totalAdmissions: 10,
                    successfulAttempts: 10,
                    conservativeBilledTokens: 1_000,
                },
                structuredChat: {
                    expectedProviderCalls: 21,
                    observedProviderCalls: 21,
                },
                productChat: {
                    expectedProductCalls: 24,
                    observedProductCalls: 24,
                    maximumProviderGenerations: 24,
                    observedProviderGenerations: 21,
                },
            },
            releaseChecks: {
                structuredFunctionalReady: true,
                structuredPerformanceReady: true,
                productAccepted: true,
            },
            samples: {
                manuals: 5,
                questions: 24,
                answerableQuestions: 21,
                abstentionQuestions: 2,
                scopeProbes: 2,
            },
            evidence: {
                scope: { tenantLeakages: 0, facilityLeakages: 0, probeCount: 2 },
                unsupportedClaims: { critical: 0, checkCount: 24 },
                retrieval: {
                    evidenceVerified: true,
                    recalledQuestions: 19,
                    answerableQuestionCount: 21,
                    recalledFacts: 85,
                    requiredFactCount: 100,
                },
                citations: {
                    evidenceVerified: true,
                    valid: 100,
                    checked: 100,
                    relevant: 85,
                    cited: 100,
                    citedRequiredFacts: 85,
                    requiredFactCount: 100,
                },
                abstention: { correct: 2, checked: 2 },
            },
        });
        const runnerReceiptBytes = serialize({
            schemaVersion: 1,
            scope: 'neryth-ai-evaluation-runner-v1',
            candidateSha,
        });
        const runnerBuildReceiptBytes = serialize({ scope: 'fixture-build-receipt' });
        const dependencyInventoryBytes = serialize({ scope: 'fixture-dependency-inventory' });
        const runnerSbomBytes = serialize({ bomFormat: 'CycloneDX', components: [{}] });
        const apkInstalledBytes = Buffer.from('ca-certificates-20260413-r0\n');
        const artifacts = {
            'evaluation-report.json': sha256(reportBytes),
            'question-evidence.json': sha256(questionEvidenceBytes),
            'product-chat-evidence.json': sha256(productEvidenceBytes),
            'ai-quality-gate-evidence.json': sha256(qualityBytes),
            'worker-cleanup-receipt.json': sha256(workerCleanupBytes),
            'cleanup-receipt.json': sha256(cleanupBytes),
            'runner-runtime-receipt.json': sha256(runnerReceiptBytes),
            'runner-image-build-receipt.json': sha256(runnerBuildReceiptBytes),
            'runner-dependency-inventory.json': sha256(dependencyInventoryBytes),
            'runner-sbom.cdx.json': sha256(runnerSbomBytes),
            'runner-apk-installed.txt': sha256(apkInstalledBytes),
        };
        const sourceManifestSha256 = hashNamed(
            'neryth-ai-quality-source-manifest-v1',
            sourceFiles,
        );
        const attestationBytes = serialize({
            schemaVersion: 3,
            artifactType: 'neryth-ai-quality-release-attestation',
            candidateSha,
            runNonce,
            evaluatorVersion: RAG_EVALUATOR_VERSION,
            rulesetSha256: RAG_EVALUATOR_RULESET_HASH,
            generatedAt,
            sourceManifestSha256,
            runnerReceiptSha256: artifacts['runner-runtime-receipt.json'],
            artifacts,
            cleanupZeroOwned: true,
            bundleSha256: hashNamed(
                `neryth-ai-quality-release-v3\u0000${candidateSha}\u0000${runNonce}\u0000${sourceManifestSha256}\u0000${artifacts['runner-runtime-receipt.json']}`,
                artifacts,
            ),
        });
        const signerA = path.join(signingDirectory, 'signer-a');
        const signerB = path.join(signingDirectory, 'signer-b');
        const signaturePath = path.join(signingDirectory, 'attestation.sig');
        const allowedAPath = path.join(signingDirectory, 'allowed-a');
        const allowedBPath = path.join(signingDirectory, 'allowed-b');
        const missingSignaturePath = path.join(signingDirectory, 'missing.sig');
        const runGate = (
            signature: string,
            expectedSha = candidateSha,
        ) => spawnSync(
            process.execPath,
            [
                '-r',
                'ts-node/register/transpile-only',
                script,
                '--quality-gate',
                artifactDirectory,
                '--expected-sha',
                expectedSha,
                '--signature',
                signature,
            ],
            {
                cwd: path.join(repositoryRoot, 'backend'),
                env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test' },
                encoding: 'utf8',
            },
        );
        try {
            await Promise.all([
                writeFile(path.join(artifactDirectory, 'evaluation-report.json'), reportBytes, { mode: 0o600 }),
                writeFile(path.join(artifactDirectory, 'question-evidence.json'), questionEvidenceBytes, { mode: 0o600 }),
                writeFile(path.join(artifactDirectory, 'product-chat-evidence.json'), productEvidenceBytes, { mode: 0o600 }),
                writeFile(path.join(artifactDirectory, 'ai-quality-gate-evidence.json'), qualityBytes, { mode: 0o600 }),
                writeFile(path.join(artifactDirectory, 'worker-cleanup-receipt.json'), workerCleanupBytes, { mode: 0o600 }),
                writeFile(path.join(artifactDirectory, 'cleanup-receipt.json'), cleanupBytes, { mode: 0o600 }),
                writeFile(path.join(artifactDirectory, 'runner-runtime-receipt.json'), runnerReceiptBytes, { mode: 0o600 }),
                writeFile(path.join(artifactDirectory, 'runner-image-build-receipt.json'), runnerBuildReceiptBytes, { mode: 0o600 }),
                writeFile(path.join(artifactDirectory, 'runner-dependency-inventory.json'), dependencyInventoryBytes, { mode: 0o600 }),
                writeFile(path.join(artifactDirectory, 'runner-sbom.cdx.json'), runnerSbomBytes, { mode: 0o600 }),
                writeFile(path.join(artifactDirectory, 'runner-apk-installed.txt'), apkInstalledBytes, { mode: 0o600 }),
                writeFile(path.join(artifactDirectory, 'ai-quality-release-attestation.json'), attestationBytes, { mode: 0o600 }),
            ]);
            for (const signer of [signerA, signerB]) {
                const generated = spawnSync('/usr/bin/ssh-keygen', [
                    '-q', '-t', 'ed25519', '-N', '', '-f', signer,
                ], { encoding: 'utf8' });
                expect(generated.status).toBe(0);
            }
            await Promise.all([
                writeFile(
                    allowedAPath,
                    `neryth-ai-quality-release ${(await readFile(`${signerA}.pub`, 'utf8')).trim()}\n`,
                    { mode: 0o600 },
                ),
                writeFile(
                    allowedBPath,
                    `neryth-ai-quality-release ${(await readFile(`${signerB}.pub`, 'utf8')).trim()}\n`,
                    { mode: 0o600 },
                ),
            ]);
            const signed = spawnSync('/usr/bin/ssh-keygen', [
                '-Y', 'sign', '-f', signerA, '-n', 'neryth-ai-quality-release-v1',
            ], { input: attestationBytes });
            expect(signed.status).toBe(0);
            await writeFile(signaturePath, signed.stdout, { mode: 0o600 });

            await expect(verifyAiQualityReleaseSignatureForTesting(
                attestationBytes,
                missingSignaturePath,
                allowedAPath,
            )).rejects.toThrow(/signature/u);
            await expect(verifyAiQualityReleaseSignatureForTesting(
                attestationBytes,
                signaturePath,
                allowedBPath,
            )).rejects.toThrow('detached signature did not verify');
            await expect(verifyAiQualityReleaseSignatureForTesting(
                attestationBytes,
                signaturePath,
                allowedAPath,
            )).resolves.toBeUndefined();

            const productionCliWithoutPinnedTrustRoot = runGate(signaturePath);
            expect(productionCliWithoutPinnedTrustRoot.status).toBe(1);
            expect(productionCliWithoutPinnedTrustRoot.stdout).toBe('');
            expect(productionCliWithoutPinnedTrustRoot.stderr).toMatch(
                /independently reattested runner|worktree must be clean|trust-root/u,
            );

            const overrideAttempt = spawnSync(process.execPath, [
                '-r',
                'ts-node/register/transpile-only',
                script,
                '--quality-gate',
                artifactDirectory,
                '--expected-sha',
                candidateSha,
                '--signature',
                signaturePath,
                '--allowed-signers',
                allowedAPath,
            ], {
                cwd: path.join(repositoryRoot, 'backend'),
                env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test' },
                encoding: 'utf8',
            });
            expect(overrideAttempt.status).toBe(1);
            expect(overrideAttempt.stdout).toBe('');
            expect(overrideAttempt.stderr).toContain('does not permit');
        } finally {
            await rm(artifactDirectory, { recursive: true, force: true });
            await rm(signingDirectory, { recursive: true, force: true });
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

    it('scores fact-level retrieval, citations, answer facts and exact context subset separately', () => {
        const score = scoreQuestion(question, goodObservation);

        expect(score.firstFactSupportRank).toBe(2);
        expect(score.questionRecallAt5).toBe(1);
        expect(score.factEvidenceRecallAt5).toBe(1);
        expect(score.reciprocalRankFirstFactSupport).toBe(0.5);
        expect(score.requiredFactCoverage).toBe(1);
        expect(score.missingFactGroups).toEqual([]);
        expect(score.citationPrecision).toBe(1);
        expect(score.requiredCitationCoverage).toBe(1);
        expect(score.citationContextSubset).toBe(true);
    });

    it('keeps product-chat metrics separate and fails acceptance closed without path attestation', () => {
        const productQuestions = RAG_PRODUCT_CHAT_QUESTION_IDS.map(questionId =>
            MANUAL_EVALUATION_QUESTIONS.find(candidate =>
                candidate.id === questionId
            )!
        );
        const observations = productQuestions.map(productQuestion => {
            if (productQuestion.kind !== 'answerable') {
                return buildProductChatEvaluationObservation({
                    questionId: productQuestion.id,
                    content: 'There is not enough relevant facility evidence.',
                    code: 'INSUFFICIENT_EVIDENCE',
                    sources: [],
                    endToEndMs: 10,
                });
            }
            const sourceDocument = productQuestion.expectedSourceIds[0];
            const sourceByPage = new Map<string, {
                content: string;
                similarity: number;
                sourceDocument: typeof sourceDocument;
                pageStart: number;
                pageEnd: number;
            }>();
            for (const fact of productQuestion.factGroups) {
                const page = productQuestion
                    .acceptableCitationPagesByFact[fact.id][0];
                const key = `${page.start}:${page.end}`;
                const existing = sourceByPage.get(key);
                sourceByPage.set(key, {
                    content: [
                        existing?.content,
                        fact.anyOf[0].join(' '),
                    ].filter(Boolean).join(' '),
                    similarity: 0.9,
                    sourceDocument,
                    pageStart: page.start,
                    pageEnd: page.end,
                });
            }
            return buildProductChatEvaluationObservation({
                questionId: productQuestion.id,
                content: productQuestion.factGroups.map(fact =>
                    fact.anyOf[0].join(' ')
                ).join('. '),
                sources: [...sourceByPage.values()],
                endToEndMs: 10,
            });
        });
        const receipts = productQuestions.map(productQuestion => ({
            questionId: productQuestion.id,
            pathInvoked: true,
            service: 'chatService.chat' as const,
            transport: 'non-sse' as const,
            chatbotType: 'MANUAL' as const,
            actorFacilityAuthorized: true,
            tenantScoped: true,
            tenantScopeCanaryFingerprintSha256:
                goodTenantIsolationAttestation.canaryFingerprintSha256,
            conversationPersisted: true,
            assistantTypeVerified: true,
            citationSchemaVerified: true,
            persistedMessageCount: 2,
            providerCompleted: productQuestion.kind === 'answerable',
        }));
        const ingestions = MANUAL_CORPUS.map(manual => ({
            manualId: manual.id,
            status: 'READY' as const,
            chunks: 1,
            durationMs: 1,
        }));

        const accepted = scoreProductChatAcceptance(
            ingestions,
            observations,
            receipts,
            '2026-07-29T00:00:00.000Z',
            goodTenantIsolationAttestation,
        );
        expect(accepted.questionSelection).toMatchObject({
            directAnswerable: 18,
            crossDocument: 3,
            abstention: 2,
            facilityIsolation: 1,
            manualsCovered: 5,
            expectedProductCalls: 24,
            maximumProviderGenerations: 23,
        });
        expect(accepted.metrics.retrieval).toEqual({
            status: 'unverifiable',
            questionRecallAt5: null,
            factEvidenceRecallAt5: null,
            meanReciprocalRankFirstFactSupport: null,
        });
        expect(accepted.evaluationMode).toMatchObject({
            service: 'chatService.chat',
            transport: 'non-sse',
            chatbotType: 'MANUAL',
            productionGenerationAcceptance: 'assessed-separately',
        });
        expect(accepted.metricProvenance.structuredMetricsMixed).toBe(false);
        expect(accepted.execution.tenantIsolationCanaryReady).toBe(true);
        expect(accepted.tenantIsolationAttestation)
            .toEqual(goodTenantIsolationAttestation);
        expect(accepted.runtimeSafeguards.nonStreamingProviderAbort)
            .toContain('consumes-abort-signal');
        expect(accepted.knownLimitations).toEqual({});
        expect(accepted.thresholds).toMatchObject({
            functionalReady: false,
            retrievalReady: false,
            productPathReady: true,
            productFunctionalReady: true,
            performanceReady: true,
            accepted: true,
        });

        const unattested = scoreProductChatAcceptance(
            ingestions,
            observations,
            receipts.map((receipt, index) => index === 0
                ? { ...receipt, pathInvoked: false }
                : receipt),
            undefined,
            goodTenantIsolationAttestation,
        );
        expect(unattested.execution).toMatchObject({
            observedProductCalls: 23,
            productPathReady: false,
        });
        expect(unattested.thresholds.accepted).toBe(false);

        const hardcodedReceiptWithoutCanary = scoreProductChatAcceptance(
            ingestions,
            observations,
            receipts,
        );
        expect(hardcodedReceiptWithoutCanary.execution)
            .toMatchObject({
                tenantIsolationCanaryReady: false,
                productPathReady: false,
            });
        expect(hardcodedReceiptWithoutCanary.thresholds.accepted).toBe(false);

        const failedCanary = {
            ...goodTenantIsolationAttestation,
            foreignEvidenceExcluded: false,
        };
        expect(productTenantIsolationCanaryReady(failedCanary)).toBe(false);
        const hardcodedReceiptWithFailedCanary = scoreProductChatAcceptance(
            ingestions,
            observations,
            receipts,
            undefined,
            failedCanary,
        );
        expect(hardcodedReceiptWithFailedCanary.execution)
            .toMatchObject({
                tenantIsolationCanaryReady: false,
                productPathReady: false,
            });
        expect(hardcodedReceiptWithFailedCanary.thresholds.accepted)
            .toBe(false);

        const receiptWithForgedCanaryLink = scoreProductChatAcceptance(
            ingestions,
            observations,
            receipts.map(receipt => ({
                ...receipt,
                tenantScopeCanaryFingerprintSha256: 'b'.repeat(64),
            })),
            undefined,
            goodTenantIsolationAttestation,
        );
        expect(receiptWithForgedCanaryLink.execution.productPathReady)
            .toBe(false);
        expect(receiptWithForgedCanaryLink.thresholds.accepted).toBe(false);
    });

    it('uses only provider-visible product sources and rejects invalid citation schema', () => {
        const observation = buildProductChatEvaluationObservation({
            questionId: question.id,
            content: goodObservation.answer,
            sources: [{
                content: goodObservation.citations[0].content,
                similarity: 0.9,
                sourceDocument: 'alfa-mab-206s',
                pageStart: 53,
                pageEnd: 54,
            }],
            endToEndMs: 25,
        });
        expect(observation.rawScopedCandidates).toBeNull();
        expect(observation.evidenceAvailability?.rawCandidates)
            .toBe('unverifiable');
        expect(scoreQuestion(question, observation)).toMatchObject({
            retrievalEvidenceStatus: 'unverifiable',
            citationPrecision: 1,
            requiredCitationCoverage: 1,
            citationContextSubset: true,
            requiredFactCoverage: 1,
        });

        expect(() => buildProductChatEvaluationObservation({
            questionId: question.id,
            content: 'answer',
            sources: [{
                content: 'source',
                similarity: Number.NaN,
            }],
            endToEndMs: 1,
        })).toThrow('invalid citation schema');
    });

    it('attests persisted product sources bidirectionally, including empty results', () => {
        const source = {
            content: 'Every 3 months or 2,000 operating hours.',
            similarity: 0.9,
            sourceDocument: 'alfa-mab-206s',
            pageStart: 53,
            pageEnd: 54,
        };

        expect(productChatSourcesPersistedExactly([], undefined)).toBe(true);
        expect(productChatSourcesPersistedExactly([], [])).toBe(true);
        expect(productChatSourcesPersistedExactly([], null)).toBe(false);
        expect(productChatSourcesPersistedExactly([], [source])).toBe(false);
        expect(productChatSourcesPersistedExactly([source], undefined))
            .toBe(false);
        expect(productChatSourcesPersistedExactly([source], [])).toBe(false);
        expect(productChatSourcesPersistedExactly([source], [{
            pageEnd: 54,
            sourceDocument: 'alfa-mab-206s',
            similarity: 0.9,
            content: 'Every 3 months or 2,000 operating hours.',
            pageStart: 53,
        }])).toBe(true);
        expect(productChatSourcesPersistedExactly([source], [{
            ...source,
            pageEnd: 55,
        }])).toBe(false);
        expect(productChatSourcesPersistedExactly([source], [{
            ...source,
            unexpected: true,
        }])).toBe(false);
    });

    it('accepts an exact duplicate manufacturer page when its fact marker is present', () => {
        const vibrationQuestion = MANUAL_EVALUATION_QUESTIONS.find(candidate =>
            candidate.id === 'alfa-vibration-safety'
        )!;
        const content = 'If excessive vibration occurs, stop separator and keep bowl filled during rundown.';
        const score = scoreQuestion(vibrationQuestion, {
            questionId: vibrationQuestion.id,
            answer: content,
            rawScopedCandidates: [{
                rank: 1,
                sourceId: 'alfa-mab-206s',
                content,
                pageNumber: 180,
                similarity: 0.9,
                includedInProviderContext: true,
                inclusionReason: 'included-in-provider-context',
            }],
            assembledSources: [{
                rank: 1,
                sourceId: 'alfa-mab-206s',
                content,
                pageNumber: 180,
            }],
            citations: [{
                sourceId: 'alfa-mab-206s',
                content,
                pageNumber: 180,
            }],
            providerContext: content,
            durationsMs: { retrieval: 1, provider: 1, endToEnd: 2 },
        });

        expect(score.retrievedFactGroups).toEqual(['stop-separator', 'filled-bowl']);
        expect(score.factEvidenceRecallAt5).toBe(1);
        expect(score.requiredCitationCoverage).toBe(1);
    });

    it('rejects a marker-bearing multi-page range unless every page is verified for that fact', () => {
        const narrowQuestion: ManualEvaluationQuestion = {
            ...question,
            requiredEvidencePagesByFact: {
                interval: [{ start: 53, end: 53 }],
                procedure: [{ start: 54, end: 54 }],
            },
            acceptableCitationPagesByFact: {
                interval: [{ start: 53, end: 53 }],
                procedure: [{ start: 54, end: 54 }],
            },
        };
        const intervalContent = 'Every 3 months or 2 000 operating hours.';
        const score = scoreQuestion(narrowQuestion, {
            ...goodObservation,
            rawScopedCandidates: [{
                rank: 1,
                sourceId: 'alfa-mab-206s',
                content: intervalContent,
                pageStart: 52,
                pageEnd: 53,
                similarity: 0.95,
                includedInProviderContext: true,
                inclusionReason: 'included-in-provider-context',
            }],
            assembledSources: [],
            citations: [{
                sourceId: 'alfa-mab-206s',
                content: intervalContent,
                pageStart: 52,
                pageEnd: 53,
            }],
            providerContext: intervalContent,
        });

        expect(score.firstFactSupportRank).toBeNull();
        expect(score.questionRecallAt5).toBe(0);
        expect(score.factEvidenceRecallAt5).toBe(0);
        expect(score.retrievedFactGroups).toEqual([]);
        expect(score.citationPrecision).toBe(0);
        expect(score.requiredCitationCoverage).toBe(0);
    });

    it('accepts a cross-page fact only when the complete span is verified', () => {
        const score = scoreQuestion(question, goodObservation);

        expect(score.retrievedFactGroups).toEqual(['interval', 'procedure']);
        expect(score.citedFactGroups).toEqual(['interval', 'procedure']);
        expect(score.questionRecallAt5).toBe(1);
        expect(score.factEvidenceRecallAt5).toBe(1);
        expect(score.requiredCitationCoverage).toBe(1);
    });

    it('keeps question recall, fact recall, first-support MRR and citation metrics separate', () => {
        const intervalContent = 'Every 3 months or 2 000 operating hours.';
        const score = scoreQuestion(question, {
            ...goodObservation,
            rawScopedCandidates: [{
                rank: 2,
                sourceId: 'alfa-mab-206s',
                content: intervalContent,
                pageNumber: 53,
                similarity: 0.8,
                includedInProviderContext: true,
                inclusionReason: 'included-in-provider-context',
            }],
            assembledSources: [{
                rank: 1,
                sourceId: 'alfa-mab-206s',
                content: intervalContent,
                pageNumber: 53,
            }],
            citations: [{
                sourceId: 'alfa-mab-206s',
                content: intervalContent,
                pageNumber: 53,
            }, {
                sourceId: 'alfa-mab-206s',
                content: 'Adjacent material',
                pageNumber: 54,
            }],
            providerContext: `${intervalContent}\nAdjacent material`,
        });

        expect(score.questionRecallAt5).toBe(1);
        expect(score.factEvidenceRecallAt5).toBe(0.5);
        expect(score.reciprocalRankFirstFactSupport).toBe(0.5);
        expect(score.citationPrecision).toBe(0.5);
        expect(score.requiredCitationCoverage).toBe(0.5);
    });

    it('sanitizes raw candidates separately from assembled sources without content', () => {
        const sanitized = sanitizeObservationEvidence({
            ...goodObservation,
            rawScopedCandidates: [
                ...goodObservation.rawScopedCandidates!,
                {
                    rank: 3,
                    sourceId: 'alfa-mab-206s',
                    content: 'excluded secret evidence text',
                    pageNumber: 90,
                    similarity: 0.7123456789,
                    includedInProviderContext: false,
                    inclusionReason: 'excluded-by-context-budget',
                },
            ],
        });

        expect(sanitized.rawScopedCandidates).toHaveLength(2);
        expect(sanitized.assembledSources).toHaveLength(1);
        expect(sanitized.rawScopedCandidates?.[1]).toMatchObject({
            rank: 3,
            similarity: 0.712346,
            includedInProviderContext: false,
            inclusionReason: 'excluded-by-context-budget',
        });
        expect(JSON.stringify(sanitized)).not.toContain('secret evidence text');
        expect(sanitized.rawScopedCandidates?.[0]).not.toHaveProperty('content');
        expect(sanitized.assembledSources[0]).not.toHaveProperty('content');
    });

    it('matches the production document-worker 800/120 ingestion contract', async () => {
        expect(MANUAL_EVALUATION_CHUNK_PROFILE).toEqual({
            targetSize: 800,
            overlap: 120,
        });
        const workerSource = await readFile(
            path.resolve(__dirname, '../../../workers/documentWorker.ts'),
            'utf8',
        );
        const productionCall = workerSource.match(
            /const processedDocument = await processDocument\([\s\S]*?targetSize:\s*(\d+),[\s\S]*?overlap:\s*(\d+),[\s\S]*?\n\s*\},\n\s*\);/,
        );
        expect(productionCall).not.toBeNull();
        expect({
            targetSize: Number(productionCall?.[1]),
            overlap: Number(productionCall?.[2]),
        }).toEqual(MANUAL_EVALUATION_CHUNK_PROFILE);
    });

    it('constrains evaluator embedding batch, cadence and retry admission', () => {
        expect(MANUAL_EVALUATION_EMBEDDING_ADMISSION_PROFILE).toEqual({
            maxBatchSize: 25,
            maxRequestsPerMinute: 30,
            maxAttempts: 3,
            baseBackoffMs: 5_000,
            maxBackoffMs: 15_000,
            attemptTimeoutMs: 30_000,
            retryTimeoutMs: 90_000,
        });
    });

    it('strictly validates evaluator AI controls and applies only explicit caps', () => {
        const config = {
            embeddings: {
                dimensions: 1536,
                batchSize: 100,
                chunkSize: 1_000,
                chunkOverlap: 200,
            },
            rateLimit: {
                maxConcurrent: 5,
                maxRequestsPerMinute: 60,
                tokenBudgetPerDay: 1_000_000,
            },
        };

        expect(validateManualEvaluationAiConfig(config, {
            EMBEDDING_DIMENSIONS: '1536',
            EMBEDDING_BATCH_SIZE: '100',
            CHUNK_SIZE: '1000',
            CHUNK_OVERLAP: '200',
            AI_MAX_CONCURRENT: '5',
            AI_MAX_REQUESTS_PER_MINUTE: '60',
            AI_TOKEN_BUDGET_PER_DAY: '1000000',
        })).toEqual({
            embeddingDimensions: 1536,
            batchSize: 25,
            maxConcurrent: 5,
            maxRequestsPerMinute: 30,
            tokenBudgetPerDay: 1_000_000,
            chunkProfile: MANUAL_EVALUATION_CHUNK_PROFILE,
        });
    });

    it.each([
        '0',
        '-1',
        'NaN',
        '1.5',
        '9007199254740992',
    ])('rejects hostile numeric env without parseInt coercion: %s', rawValue => {
        const controls = [
            'EMBEDDING_BATCH_SIZE',
            'AI_MAX_CONCURRENT',
            'AI_MAX_REQUESTS_PER_MINUTE',
            'AI_TOKEN_BUDGET_PER_DAY',
            'EMBEDDING_DIMENSIONS',
        ] as const;
        for (const control of controls) {
            const config = {
                embeddings: {
                    dimensions: 1536,
                    batchSize: 100,
                    chunkSize: 1_000,
                    chunkOverlap: 200,
                },
                rateLimit: {
                    maxConcurrent: 5,
                    maxRequestsPerMinute: 60,
                    tokenBudgetPerDay: 1_000_000,
                },
            };
            const parsed = Number.parseInt(rawValue, 10);
            if (control === 'EMBEDDING_BATCH_SIZE') {
                config.embeddings.batchSize = parsed;
            } else if (control === 'AI_MAX_CONCURRENT') {
                config.rateLimit.maxConcurrent = parsed;
            } else if (control === 'AI_MAX_REQUESTS_PER_MINUTE') {
                config.rateLimit.maxRequestsPerMinute = parsed;
            } else if (control === 'AI_TOKEN_BUDGET_PER_DAY') {
                config.rateLimit.tokenBudgetPerDay = parsed;
            } else {
                config.embeddings.dimensions = parsed;
            }

            expect(() => validateManualEvaluationAiConfig(
                config,
                { [control]: rawValue },
            )).toThrow(/manual evaluator/i);
        }
    });

    it('bounds the evaluator daily token budget to a reasonable safe integer', () => {
        expect(() => validateManualEvaluationAiConfig({
            embeddings: {
                dimensions: 1536,
                batchSize: 25,
                chunkSize: 1_000,
                chunkOverlap: 200,
            },
            rateLimit: {
                maxConcurrent: 5,
                maxRequestsPerMinute: 30,
                tokenBudgetPerDay:
                    MANUAL_EVALUATION_MAX_DAILY_TOKENS + 1,
            },
        }, {
            AI_TOKEN_BUDGET_PER_DAY: String(
                MANUAL_EVALUATION_MAX_DAILY_TOKENS + 1,
            ),
        })).toThrow('daily token budget');
    });

    it('bounds evaluator provider concurrency before production rate limiting', () => {
        expect(() => validateManualEvaluationAiConfig({
            embeddings: {
                dimensions: 1536,
                batchSize: 25,
                chunkSize: 1_000,
                chunkOverlap: 200,
            },
            rateLimit: {
                maxConcurrent: MANUAL_EVALUATION_MAX_CONCURRENCY + 1,
                maxRequestsPerMinute: 30,
                tokenBudgetPerDay: 1_000_000,
            },
        }, {
            AI_MAX_CONCURRENT: String(
                MANUAL_EVALUATION_MAX_CONCURRENCY + 1,
            ),
        })).toThrow('provider concurrency');
    });

    it.each([
        {
            configured: { targetSize: 0, overlap: 0 },
            evaluator: MANUAL_EVALUATION_CHUNK_PROFILE,
        },
        {
            configured: { targetSize: 800, overlap: 800 },
            evaluator: MANUAL_EVALUATION_CHUNK_PROFILE,
        },
        {
            configured: { targetSize: 800.5, overlap: 120 },
            evaluator: MANUAL_EVALUATION_CHUNK_PROFILE,
        },
        {
            configured: { targetSize: 1_000, overlap: 200 },
            evaluator: { targetSize: 0, overlap: 0 },
        },
        {
            configured: { targetSize: 1_000, overlap: 200 },
            evaluator: { targetSize: 800, overlap: 800 },
        },
    ])('rejects unsafe configured/evaluator chunk profile %#', ({
        configured,
        evaluator,
    }) => {
        expect(() => validateManualEvaluationAiConfig({
            embeddings: {
                dimensions: 1536,
                batchSize: 25,
                chunkSize: configured.targetSize,
                chunkOverlap: configured.overlap,
            },
            rateLimit: {
                maxConcurrent: 5,
                maxRequestsPerMinute: 30,
                tokenBudgetPerDay: 1_000_000,
            },
        }, {}, evaluator)).toThrow('chunk');
    });

    it('validates hostile parent/worker numeric config before side-effect boundaries', async () => {
        const workerSource = await readFile(
            path.resolve(
                __dirname,
                '../../../../scripts/run-manual-rag-eval.ts',
            ),
            'utf8',
        );
        const runWorkerSource = workerSource.slice(
            workerSource.indexOf('async function runWorker()'),
        );
        const validationIndex = runWorkerSource.indexOf(
            'validateManualEvaluationAiConfig(',
        );
        expect(validationIndex).toBeGreaterThan(0);
        for (const laterBoundary of [
            'assertWorkerRuntime()',
            'proveExternalAiQualityArtifactDirectory(',
            'new RuntimePrismaClient()',
            'secureCreateOwnedDirectory(',
            'ingestCorpus(',
        ]) {
            expect(validationIndex).toBeLessThan(
                runWorkerSource.indexOf(laterBoundary),
            );
        }
        const runParentSource = workerSource.slice(
            workerSource.indexOf('async function runParent()'),
            workerSource.indexOf('interface SanitizedEvidenceRecord'),
        );
        const parentValidationIndex = runParentSource.indexOf(
            'validateManualEvaluationAiConfig(',
        );
        expect(parentValidationIndex).toBeGreaterThan(
            runParentSource.indexOf('assertParentRuntime()'),
        );
        const gitStateIndex = runParentSource.indexOf(
            'assertTrustedExactCleanGitState(repositoryRoot, candidateSha)',
        );
        expect(gitStateIndex).toBeGreaterThan(parentValidationIndex);
        for (const laterBoundary of [
            'secureCreateOwnedDirectory(',
            'randomBytes(',
            'runWithSignalCleanup(',
            'executeFile(',
        ]) {
            expect(parentValidationIndex).toBeLessThan(
                runParentSource.indexOf(laterBoundary),
            );
            expect(gitStateIndex).toBeLessThan(
                runParentSource.indexOf(laterBoundary),
            );
        }
    });

    it('rejects a wrong HEAD plus tracked and untracked dirt before evaluator side effects', async () => {
        const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), 'rag-eval-git-'));
        const git = process.platform === 'darwin'
            ? '/Library/Developer/CommandLineTools/usr/bin/git'
            : '/usr/bin/git';
        const runGit = (args: string[]) => spawnSync(git, args, {
            cwd: fixtureRoot,
            encoding: 'utf8',
            env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
        });
        try {
            expect(runGit(['init', '-q']).status).toBe(0);
            expect(runGit(['config', 'user.name', 'Neryth AI Gate']).status).toBe(0);
            expect(runGit(['config', 'user.email', 'ai-gate@neryth.invalid']).status).toBe(0);
            await writeFile(path.join(fixtureRoot, 'tracked.txt'), 'committed\n');
            expect(runGit(['add', 'tracked.txt']).status).toBe(0);
            expect(runGit(['commit', '-qm', 'fixture']).status).toBe(0);
            const candidateSha = runGit(['rev-parse', 'HEAD']).stdout.trim();
            await expect(assertExactCleanGitState(
                fixtureRoot,
                'd'.repeat(40),
            )).rejects.toThrow('exact committed candidate SHA');
            await expect(assertExactCleanGitState(
                fixtureRoot,
                candidateSha,
            )).resolves.toBeUndefined();

            await writeFile(path.join(fixtureRoot, 'tracked.txt'), 'dirty\n');
            await expect(assertExactCleanGitState(
                fixtureRoot,
                candidateSha,
            )).rejects.toThrow('worktree must be clean');

            await writeFile(path.join(fixtureRoot, 'tracked.txt'), 'committed\n');
            await writeFile(path.join(fixtureRoot, 'releaseTrust.js'), 'module.exports = {};\n');
            await expect(assertExactCleanGitState(
                fixtureRoot,
                candidateSha,
            )).rejects.toThrow('including untracked paths');
        } finally {
            await rm(fixtureRoot, { recursive: true, force: true });
        }
    });

    it('standalone gate rejects a wrong HEAD before reading a signed bundle', () => {
        const repositoryRoot = path.resolve(__dirname, '../../../../..');
        const script = path.resolve(
            __dirname,
            '../../../../scripts/run-manual-rag-eval.ts',
        );
        const result = spawnSync(process.execPath, [
            '-r',
            'ts-node/register/transpile-only',
            script,
            '--quality-gate',
            path.join(os.tmpdir(), 'missing-ai-quality-bundle'),
            '--expected-sha',
            'd'.repeat(40),
            '--signature',
            path.join(os.tmpdir(), 'missing-ai-quality-signature'),
        ], {
            cwd: path.join(repositoryRoot, 'backend'),
            env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test' },
            encoding: 'utf8',
        });

        expect(result.status).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr).toContain('exact committed candidate SHA');
        expect(result.stderr).not.toContain('artifact directory');
    });

    it('round-trips real gate artifacts through the canonical external owner-only root', async () => {
        const repositoryRoot = path.resolve(__dirname, '../../../../..');
        const artifactRoot = await resolveExternalAiQualityArtifactRoot(repositoryRoot);
        const requestedDirectory = path.join(
            artifactRoot,
            `round-trip-${process.pid}-${Date.now()}`,
        );
        const proof = await secureCreateOwnedDirectory(artifactRoot, requestedDirectory);
        try {
            await secureAtomicWriteFile(
                proof,
                'build-receipt.json',
                Buffer.from('{"status":"pass"}\n'),
            );
            const canonicalDirectory = await assertCanonicalPathOutsideSourceCheckout(
                repositoryRoot,
                proof.directoryPath,
                'AI quality test artifact directory',
            );

            expect(canonicalDirectory).toBe(proof.directoryPath);
            expect(canonicalDirectory.startsWith(`${repositoryRoot}${path.sep}`)).toBe(false);
            await expect(secureReadFile(
                proof,
                'build-receipt.json',
            )).resolves.toEqual(Buffer.from('{"status":"pass"}\n'));
        } finally {
            await rm(proof.directoryPath, { recursive: true, force: true });
        }
    });

    it('standalone gate rejects artifact and signature paths inside the source checkout', () => {
        const repositoryRoot = path.resolve(__dirname, '../../../../..');
        const script = path.join(repositoryRoot, 'backend', 'scripts', 'run-manual-rag-eval.ts');
        const git = process.platform === 'darwin'
            ? '/Library/Developer/CommandLineTools/usr/bin/git'
            : '/usr/bin/git';
        const head = spawnSync(git, ['-C', repositoryRoot, 'rev-parse', 'HEAD'], {
            encoding: 'utf8',
        }).stdout.trim();
        const result = spawnSync(process.execPath, [
            '-r',
            'ts-node/register/transpile-only',
            script,
            '--quality-gate',
            repositoryRoot,
            '--expected-sha',
            head,
            '--signature',
            path.join(repositoryRoot, 'backend', 'package.json'),
        ], {
            cwd: path.join(repositoryRoot, 'backend'),
            env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test' },
            encoding: 'utf8',
        });

        expect(result.status).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr).toContain('must be outside the source checkout');
    });

    it('standalone gate rejects an untracked JS import shadow before bundle access', async () => {
        const repositoryRoot = path.resolve(__dirname, '../../../../..');
        const script = path.join(repositoryRoot, 'backend', 'scripts', 'run-manual-rag-eval.ts');
        const shadowPath = path.join(
            repositoryRoot,
            'backend',
            'src',
            'services',
            'ai',
            'evaluation',
            'releaseTrust.js',
        );
        const markerPath = path.join(os.tmpdir(), `neryth-ai-shadow-${process.pid}.marker`);
        const git = process.platform === 'darwin'
            ? '/Library/Developer/CommandLineTools/usr/bin/git'
            : '/usr/bin/git';
        const head = spawnSync(git, ['-C', repositoryRoot, 'rev-parse', 'HEAD'], {
            encoding: 'utf8',
        }).stdout.trim();
        const shadowSource = [
            `require('node:fs').writeFileSync(${JSON.stringify(markerPath)}, 'shadowed');`,
            'module.exports = {',
            '  EXACT_COMMIT_SHA_PATTERN: /^[0-9a-f]{40}$/,',
            '  assertExactCleanGitState: async () => {},',
            "  verifyAiQualityReleaseSignature: async () => { throw new Error('shadowed'); },",
            '};',
        ].join('\n');
        try {
            await writeFile(shadowPath, shadowSource, { flag: 'wx', mode: 0o600 });
            const result = spawnSync(process.execPath, [
                '-r',
                'ts-node/register/transpile-only',
                script,
                '--quality-gate',
                path.join(os.tmpdir(), 'missing-ai-quality-bundle'),
                '--expected-sha',
                head,
                '--signature',
                path.join(os.tmpdir(), 'missing-ai-quality-signature'),
            ], {
                cwd: path.join(repositoryRoot, 'backend'),
                env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test' },
                encoding: 'utf8',
            });

            expect(result.status).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('including untracked paths');
            await expect(readFile(markerPath, 'utf8')).rejects.toThrow();
        } finally {
            await rm(shadowPath, { force: true });
            await rm(markerPath, { force: true });
        }
    });

    it('keeps product conversations, messages, cost and quota rows in zero-owned cleanup', async () => {
        const workerSource = await readFile(
            path.resolve(
                __dirname,
                '../../../../scripts/run-manual-rag-eval.ts',
            ),
            'utf8',
        );
        expect(workerSource).toContain('jsonb_array_length(messages)');
        expect(workerSource).toContain(
            'ownership.primaryCompanyId = company.id;',
        );
        expect(workerSource).toContain(
            'ownership.foreignCompanyId = foreignCompany.id;',
        );
        expect(workerSource).toContain(
            'databaseOwnedRowsByTenant: {',
        );
        expect(workerSource).toContain(
            'for (const companyId of new Set(companyIds))',
        );
        expect(workerSource).toContain(
            'await transaction.ragConversation.deleteMany({ where: { companyId } });',
        );
        expect(workerSource).toContain(
            'await transaction.aiCostLog.deleteMany({ where: { companyId } });',
        );
        expect(workerSource).toContain(
            'await transaction.aiUsageQuota.deleteMany({ where: { companyId } });',
        );
        expect(workerSource).toContain(
            'await transaction.usageMeteringBucket.deleteMany({ where: { companyId } });',
        );
        expect(workerSource).toMatch(
            /conversationsAndMessages:\s*counts\.conversations\s*\+\s*counts\.conversationMessages/u,
        );
        expect(workerSource).toMatch(
            /aiUsageAndCostRows:\s*counts\.aiCostLogs\s*\+\s*counts\.aiUsageQuotas\s*\+\s*counts\.usageMeteringBuckets/u,
        );
        expect(workerSource).toContain(
            'primary: primaryCounts,',
        );
        expect(workerSource).toContain(
            'foreign: foreignCounts,',
        );
    });

    it('attests the real MANUAL non-SSE product service seam without replacing structured evidence', async () => {
        const workerSource = await readFile(
            path.resolve(
                __dirname,
                '../../../../scripts/run-manual-rag-eval.ts',
            ),
            'utf8',
        );
        const productFunction = workerSource.slice(
            workerSource.indexOf('async function evaluateProductChatQuestion('),
            workerSource.indexOf('async function databaseCleanupCounts('),
        );
        const canaryFunction = workerSource.slice(
            workerSource.indexOf(
                'async function evaluateProductTenantIsolationCanary(',
            ),
            workerSource.indexOf('async function evaluateProductChatQuestion('),
        );
        expect(productFunction).toContain(
            "const { chat } = await import('../src/services/ai/chatService');",
        );
        expect(productFunction).toMatch(
            /const result = await chat\(\s*question\.prompt,\s*'MANUAL',/u,
        );
        expect(productFunction).not.toContain('streamChat');
        expect(productFunction).toContain(
            "service: 'chatService.chat'",
        );
        expect(canaryFunction).toContain(
            'conversationId: fixture.foreignConversationId,',
        );
        expect(canaryFunction).toContain(
            'retrievalQueryEmbedding: TENANT_CANARY_QUERY_EMBEDDING,',
        );
        expect(productFunction).toContain(
            'tenantScoped: productTenantIsolationCanaryReady(',
        );
        expect(productFunction).not.toContain('tenantScoped: true');
        expect(canaryFunction).toContain(
            'foreignEmbeddingExactMatch',
        );
        expect(canaryFunction).toContain(
            'foreignConversationUnchanged',
        );
        expect(canaryFunction).toContain(
            'foreignConversationActorIdCollision',
        );
        expect(canaryFunction).toContain(
            'rawForeignContentWrittenToArtifact: false',
        );
        expect(workerSource).toContain(
            "'product-chat-evidence.json'",
        );
        expect(workerSource).toContain(
            'productChatAcceptance,',
        );
        expect(workerSource).toContain(
            'tenantIsolationAttestation,',
        );
    });

    it('marks legacy assembled-only evidence unverifiable instead of inventing raw metrics', () => {
        const legacyObservation: EvaluationObservation = {
            ...goodObservation,
            rawScopedCandidates: null,
            evidenceAvailability: {
                rawCandidates: 'unverifiable',
                citationContent: 'unverifiable',
            },
            citations: goodObservation.citations.map(citation => ({
                ...citation,
                content: '',
            })),
        };
        const report = scoreRagEvaluation([], [legacyObservation], {
            corpus: [],
            questions: [question],
        });

        expect(report.metrics.retrieval).toEqual({
            status: 'unverifiable',
            questionRecallAt5: null,
            factEvidenceRecallAt5: null,
            meanReciprocalRankFirstFactSupport: null,
        });
        expect(report.metrics.citations.status).toBe('unverifiable');
        expect(report.metrics.citations.precision).toBeNull();
        expect(report.metrics.citations.requiredCoverage).toBeNull();
        expect(report.thresholds.retrievalReady).toBe(false);
        expect(report.thresholds.citationsReady).toBe(false);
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
            requiredEvidencePagesByFact: {},
            acceptableCitationPagesByFact: {},
            factGroups: [],
            forbiddenContradictions: [],
        };
        const score = scoreQuestion(abstention, {
            questionId: abstention.id,
            answer: 'There is insufficient evidence.',
            code: 'INSUFFICIENT_EVIDENCE',
            rawScopedCandidates: [],
            assembledSources: [],
            citations: [],
            providerContext: '',
            durationsMs: { retrieval: 10, provider: 0, endToEnd: 10 },
        });
        const retrievedButUnsupported = scoreQuestion(abstention, {
            questionId: abstention.id,
            answer: 'There is insufficient evidence.',
            code: 'INSUFFICIENT_EVIDENCE',
            rawScopedCandidates: [{
                rank: 1,
                content: 'unrelated',
                similarity: 0.8,
                includedInProviderContext: true,
                inclusionReason: 'included-in-provider-context',
            }],
            assembledSources: [{ rank: 1, content: 'unrelated' }],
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
            rawScopedCandidates: [{
                rank: 1,
                content: 'cross-facility evidence',
                similarity: 0.8,
                includedInProviderContext: true,
                inclusionReason: 'included-in-provider-context',
            }],
            assembledSources: [{ rank: 1, content: 'cross-facility evidence' }],
            citations: [],
            providerContext: '',
            durationsMs: { retrieval: 10, provider: 0, endToEnd: 10 },
        });
        expect(isolated.abstentionCorrect).toBe(false);

        const mixedClaim = scoreQuestion(abstention, {
            questionId: abstention.id,
            answer: 'The manual does not provide the price, but it is USD 5000.',
            code: 'INSUFFICIENT_EVIDENCE',
            rawScopedCandidates: [],
            assembledSources: [],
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
            rawScopedCandidates: [],
            assembledSources: [],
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
            rawScopedCandidates: [],
            assembledSources: [],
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
            rawScopedCandidates: [],
            assembledSources: [],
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
            requiredEvidencePagesByFact: {},
            acceptableCitationPagesByFact: {},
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
                rawScopedCandidates: [{
                    ...goodObservation.rawScopedCandidates![0],
                    rank: 1,
                }],
                durationsMs: { retrieval: 100, provider: 3100, endToEnd: 3200 },
            }, {
                questionId: abstention.id,
                answer: 'There is insufficient evidence.',
                code: 'INSUFFICIENT_EVIDENCE',
                rawScopedCandidates: [],
                assembledSources: [],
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
