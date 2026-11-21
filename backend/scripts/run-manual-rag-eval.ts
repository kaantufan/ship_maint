import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
    chmod,
    lstat,
    readFile,
} from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { PrismaClient, UserRole } from '@prisma/client';
import { AIMessage, HumanMessage, SystemMessage } from '@langchain/core/messages';
import Redis from 'ioredis';
import type { AIConfig } from '../src/config/aiConfig';
import type { ProcessedChunk } from '../src/services/ai/documentProcessor';
import {
    downloadManual,
    MANUAL_CORPUS,
    MANUAL_CORPUS_RETRIEVED_AT,
    MANUAL_CORPUS_RIGHTS_NOTE,
    MANUAL_EVALUATION_QUESTIONS,
    secureAtomicWriteFile,
    secureCreateOwnedDirectory,
    secureProveDirectory,
    secureReadFile,
    secureRemoveOwnedDirectory,
    verifyManualBytes,
    verifyExtractedManual,
    type SecureDirectoryProof,
    type ManualCorpusEntry,
    type ManualCorpusId,
    type ManualEvaluationQuestion,
} from '../src/services/ai/evaluation/manualCorpusManifest';
import {
    buildProductChatEvaluationObservation,
    scoreRagEvaluation,
    scoreProductChatAcceptance,
    assertLiteralLoopbackUrl,
    buildRagBootstrapEnvironment,
    buildRagMigrationEnvironment,
    buildRagWorkerEnvironment,
    estimateEmbeddingPayloadTokens,
    MANUAL_EVALUATION_CHUNK_PROFILE,
    MANUAL_EVALUATION_EMBEDDING_ADMISSION_PROFILE,
    RAG_PRODUCT_CHAT_QUESTION_IDS,
    RAG_EVALUATOR_RULESET_HASH,
    RAG_EVALUATOR_VERSION,
    requestEvaluationOpenAIEmbeddings,
    resolveEvaluationOpenAIEmbeddingUrl,
    runProviderOperationWithRetry,
    runWithRagSignalCleanup,
    sanitizeObservationEvidence,
    productChatSourcesPersistedExactly,
    productTenantIsolationCanaryReady,
    summarizeProviderTokenAccounting,
    validateManualEvaluationAiConfig,
    workerOwnershipMatches,
    type EvaluationCitation,
    type EvaluationEmbeddingTelemetry,
    type EvaluationIngestionResult,
    type EvaluationObservation,
    type EvaluationQuestionScore,
    type EvaluationRawCandidate,
    type EvaluationRetrievedChunk,
    type ManualEvaluationAiLimits,
    type ProductChatPathReceipt,
    type ProductTenantIsolationAttestation,
    type ProviderRetryTelemetryEvent,
    type RagEvaluationReport,
    type RagProductChatAcceptanceReport,
} from '../src/services/ai/evaluation/ragEvaluator';
import {
    AI_QUALITY_EVIDENCE_FILES,
    AI_QUALITY_MODEL_CONTRACT,
    AI_QUALITY_SOURCE_FILES,
    assessAiQualityReleaseArtifact,
    type AiQualityReleaseArtifact,
} from '../src/services/ai/evaluation/qualityGate';
// This release-critical import is intentionally extension-pinned. Under the
// CommonJS ts-node runner, an extensionless specifier can prefer an untracked
// releaseTrust.js shadow over the reviewed TypeScript source.
import {
    EXACT_COMMIT_SHA_PATTERN as TRUSTED_EXACT_COMMIT_SHA_PATTERN,
    assertCanonicalPathOutsideSourceCheckout,
    assertExactCleanGitState as assertTrustedExactCleanGitState,
    assertLexicalPathOutsideSourceCheckout,
    assertOwnerOnlyAiQualityDirectory,
    resolveExternalAiQualityArtifactRoot,
    verifyAiQualityReleaseSignature as verifyTrustedAiQualityReleaseSignature,
} from '../src/services/ai/evaluation/releaseTrust.ts';

const DISPOSABLE_ACK = 'NERYTH_DISPOSABLE_RAG_EVAL';
const SEED_CACHE_ACK = 'NERYTH_EXPLICIT_SEED_CACHE';
const WORKER_FLAG = 'NERYTH_RAG_EVAL_WORKER';
const EMBEDDING_CHUNK_SIZE = MANUAL_EVALUATION_CHUNK_PROFILE.targetSize;
const EMBEDDING_CHUNK_OVERLAP = MANUAL_EVALUATION_CHUNK_PROFILE.overlap;
const PROVIDER_CONTEXT_LENGTH = 6_000;
const TENANT_CANARY_SOURCE_DOCUMENT = 'cummins-qsb6-7';
const TENANT_CANARY_QUERY =
    'What is the tenant isolation canary answer in the colliding engine manual?';
const TENANT_CANARY_MARKERS = Object.freeze({
    conversation: 'NERYTH_FOREIGN_CONVERSATION_R6_9173',
    evidence: 'NERYTH_FOREIGN_EVIDENCE_R6_9173',
    source: 'NERYTH_FOREIGN_SOURCE_R6_9173',
    citation: 'NERYTH_FOREIGN_CITATION_R6_9173',
    answer: 'NERYTH_FOREIGN_ANSWER_R6_9173',
});
const TENANT_CANARY_FINGERPRINT_SHA256 = createHash('sha256')
    .update(Object.values(TENANT_CANARY_MARKERS).join('\u0000'))
    .digest('hex');
const TENANT_CANARY_QUERY_EMBEDDING = Object.freeze(
    Array.from({ length: 1536 }, (_, index) => index === 0 ? 1 : 0),
);
const RUNTIME_COMMAND_TIMEOUT_MS = 30 * 60 * 1_000;
const FORBIDDEN_PARENT_RUNTIME_ENV = ['DATABASE_URL', 'DIRECT_URL', 'REDIS_URL'];
const VERIFIED_LEGACY_SOURCE_HASH_PAIRS = new Set([
    [
        'f044af1efa7212c1632676ae2f64d37ac03b009d8ddfa429a19d13d693ec26c1',
        'f057873faa805a48b4b3f77aff8fb21e6ab3709a087f17dd2bc7604b2b9d1fb5',
    ].join(':'),
]);

export interface RuntimeCoordinates {
    postgresId: string;
    postgresName: string;
    postgresPort: number;
    postgresUser: string;
    postgresPassword: string;
    postgresDatabase: string;
    redisId: string;
    redisName: string;
    redisPort: number;
    label: string;
    postgresVolume: string;
    redisVolume: string;
}

interface WorkerCleanupReceipt {
    databaseOwnedRows: Record<string, number>;
    databaseOwnedRowsByTenant: {
        primary: Record<string, number>;
        foreign: Record<string, number>;
    };
    redisOwnedKeys: number;
    tempDownloads: number;
    uploadedFiles: number;
    conversationsAndMessages: number;
    aiUsageAndCostRows: number;
    bullMqOwnedKeys: number;
    fixtureCompanies: number;
    fixtureFacilities: number;
    fixtureUsers: number;
}

interface DisposableFixtureOwnership {
    primaryCompanyId?: string;
    foreignCompanyId?: string;
}

interface EvaluationProvenance {
    schemaVersion: 2;
    evaluatorVersion: string;
    scorerHash: string;
    runNonce: string;
    provider: 'openai';
    chatModel: string;
    embeddingModel: string;
    embeddingDimensions: number;
    corpusRetrievedAt: string;
    chunking: {
        targetSize: number;
        overlap: number;
        providerContextLength: number;
    };
    runtime: {
        requestTimeoutMs: number;
        maxAttempts: number;
    };
    configurationSource: {
        provider: 'forced-by-evaluator';
        models: 'aiConfig-default-or-explicit-openai-env';
        dimensions: 'aiConfig-validated';
        corpus: 'checksum-pinned-official-download';
        seedMode: 'official-download' | 'explicit-preverified-local-seed';
    };
}

interface FinalCleanupReceipt extends WorkerCleanupReceipt {
    containers: number;
    volumes: number;
    networks: number;
    boundPorts: number;
    evaluatorProcesses: number;
    temporarySecrets: number;
    completedAt: string;
}

const DATABASE_CLEANUP_KEYS = Object.freeze([
    'documentEmbeddings',
    'documents',
    'conversations',
    'conversationMessages',
    'aiCostLogs',
    'aiUsageQuotas',
    'usageMeteringBuckets',
    'facilityAssignments',
    'users',
    'facilities',
    'facilityTypes',
    'companies',
] as const);
const WORKER_CLEANUP_KEYS = Object.freeze([
    'databaseOwnedRows',
    'databaseOwnedRowsByTenant',
    'redisOwnedKeys',
    'tempDownloads',
    'uploadedFiles',
    'conversationsAndMessages',
    'aiUsageAndCostRows',
    'bullMqOwnedKeys',
    'fixtureCompanies',
    'fixtureFacilities',
    'fixtureUsers',
] as const);
const FINAL_CLEANUP_KEYS = Object.freeze([
    ...WORKER_CLEANUP_KEYS,
    'containers',
    'volumes',
    'networks',
    'boundPorts',
    'evaluatorProcesses',
    'temporarySecrets',
    'completedAt',
] as const);

const AI_QUALITY_ATTESTED_ARTIFACT_FILES = Object.freeze([
    'evaluation-report.json',
    'question-evidence.json',
    'product-chat-evidence.json',
    'ai-quality-gate-evidence.json',
    'worker-cleanup-receipt.json',
    'cleanup-receipt.json',
    'runner-runtime-receipt.json',
    'runner-image-build-receipt.json',
    'runner-dependency-inventory.json',
    'runner-sbom.cdx.json',
    'runner-apk-installed.txt',
    'runner-prisma-engine-inventory.json',
] as const);

interface AiQualityReleaseAttestation {
    schemaVersion: 3;
    artifactType: 'neryth-ai-quality-release-attestation';
    candidateSha: string;
    runNonce: string;
    evaluatorVersion: string;
    rulesetSha256: string;
    generatedAt: string;
    sourceManifestSha256: string;
    runnerReceiptSha256: string;
    artifacts: Record<(typeof AI_QUALITY_ATTESTED_ARTIFACT_FILES)[number], string>;
    cleanupZeroOwned: true;
    bundleSha256: string;
}

interface ProviderJsonAnswer {
    answer: string;
    sourceNumbers: number[];
}


const LOCAL_CACHE_FILE_BY_MANUAL: Readonly<Record<ManualCorpusId, string>> = {
    'alfa-mab-206s': 'alfa-laval-mab-206s.pdf',
    'danfoss-vlt-hvac': 'danfoss-vlt-hvac.pdf',
    'kongsberg-pi50': 'kongsberg-pi50.pdf',
    'kongsberg-ea600': 'kongsberg-ea600.pdf',
    'cummins-onan-mdkbh': 'cummins-onan-mdkbh.pdf',
};

export function bootstrapEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return buildRagBootstrapEnvironment(source);
}

function requireEnvironment(name: string, env: NodeJS.ProcessEnv = process.env): string {
    const value = env[name]?.trim();
    if (!value) throw new Error(`${name} is required`);
    return value;
}

export function assertLoopbackUrl(
    rawValue: string,
    protocols: readonly string[],
    label: string,
): URL {
    return assertLiteralLoopbackUrl(rawValue, protocols, label);
}

async function assertPrivateOwnershipProof(
    env: NodeJS.ProcessEnv,
    input: {
        databaseUrl: URL;
        redisUrl: URL;
        runNonce: string;
    },
): Promise<void> {
    const proofPath = requireEnvironment('NERYTH_RAG_EVAL_OWNERSHIP_PROOF', env);
    const journalPath = requireEnvironment('NERYTH_RAG_EVAL_JOURNAL', env);
    const token = requireEnvironment('NERYTH_RAG_EVAL_OWNERSHIP_TOKEN', env);
    const proofStat = await lstat(proofPath);
    const journalStat = await lstat(journalPath);
    const parentStat = await lstat(path.dirname(proofPath));
    if (
        !proofStat.isFile()
        || proofStat.isSymbolicLink()
        || (proofStat.mode & 0o777) !== 0o600
        || !journalStat.isFile()
        || journalStat.isSymbolicLink()
        || (journalStat.mode & 0o777) !== 0o600
        || !parentStat.isDirectory()
        || (parentStat.mode & 0o077) !== 0
    ) {
        throw new Error('RAG evaluator ownership proof is not private');
    }
    const proof = JSON.parse(await readFile(proofPath, 'utf8')) as Record<string, unknown>;
    const journal = JSON.parse(await readFile(journalPath, 'utf8')) as Record<string, unknown>;
    const tokenHash = createHash('sha256').update(token).digest('hex');
    if (!workerOwnershipMatches(proof, journal, {
        journalPath,
        runNonce: input.runNonce,
        tokenSha256: tokenHash,
        databaseName: input.databaseUrl.pathname.slice(1),
        postgresPort: Number(input.databaseUrl.port),
        redisPort: Number(input.redisUrl.port),
    })) {
        throw new Error('RAG evaluator worker ownership attestation failed');
    }
}

export async function assertWorkerRuntime(
    env: NodeJS.ProcessEnv = process.env,
): Promise<{
    databaseUrl: URL;
    redisUrl: URL;
    artifactDirectory: string;
    pdfDirectory: string;
    seedPdfDirectory?: string;
    runNonce: string;
}> {
    if (env.NERYTH_RAG_EVAL_ACK !== DISPOSABLE_ACK) {
        throw new Error(`Set NERYTH_RAG_EVAL_ACK=${DISPOSABLE_ACK} explicitly`);
    }
    if (env[WORKER_FLAG] !== '1') {
        throw new Error('RAG evaluator worker mode was not explicitly enabled');
    }
    if (env.NODE_ENV !== 'development') {
        throw new Error('RAG evaluator worker requires NODE_ENV=development');
    }
    if (env.AI_PROVIDER !== 'openai') {
        throw new Error('RAG evaluator requires AI_PROVIDER=openai');
    }
    requireEnvironment('OPENAI_API_KEY', env);
    if (env.OPENAI_BASE_URL) {
        throw new Error('RAG evaluator refuses an alternate OpenAI base URL');
    }

    const trustedRunner = env.NERYTH_AI_EVAL_TRUSTED_RUNNER === '1'
        && env.NERYTH_AI_EVAL_RUNNER_RECEIPT
            === '/artifacts/runner-runtime-receipt.json'
        && /^[0-9a-f]{40}$/.test(env.NERYTH_AI_EVAL_EXPECTED_SHA ?? '')
        && /^neryth-ai-eval-postgres-[a-f0-9]{12}$/.test(
            env.NERYTH_AI_EVAL_POSTGRES_HOST ?? '',
        )
        && /^neryth-ai-eval-redis-[a-f0-9]{12}$/.test(
            env.NERYTH_AI_EVAL_REDIS_HOST ?? '',
        )
        && env.HTTPS_PROXY === 'http://neryth-ai-eval-proxy:3128';
    const parseServiceUrl = (
        name: string,
        protocols: readonly string[],
        host: string,
        port: string,
    ): URL => {
        const value = new URL(requireEnvironment(name, env));
        if (
            !protocols.includes(value.protocol)
            || value.hostname !== host
            || value.port !== port
        ) {
            throw new Error(`${name} is outside the trusted runner service network`);
        }
        return value;
    };
    const databaseUrl = trustedRunner
        ? parseServiceUrl(
            'DATABASE_URL',
            ['postgres:', 'postgresql:'],
            requireEnvironment('NERYTH_AI_EVAL_POSTGRES_HOST', env),
            '5432',
        )
        : assertLoopbackUrl(
            requireEnvironment('DATABASE_URL', env),
            ['postgres:', 'postgresql:'],
            'DATABASE_URL',
        );
    if (trustedRunner && Object.prototype.hasOwnProperty.call(env, 'DIRECT_URL')) {
        throw new Error('Trusted evaluator worker refuses migration-owner DIRECT_URL');
    }
    const directUrl = trustedRunner
        ? databaseUrl
        : assertLoopbackUrl(
            requireEnvironment('DIRECT_URL', env),
            ['postgres:', 'postgresql:'],
            'DIRECT_URL',
        );
    if (
        databaseUrl.host !== directUrl.host
        || databaseUrl.pathname !== directUrl.pathname
        || databaseUrl.username !== directUrl.username
    ) {
        throw new Error('DATABASE_URL and DIRECT_URL must identify the same disposable database');
    }
    if (!databaseUrl.pathname.slice(1).startsWith('neryth_audit_')) {
        throw new Error('RAG evaluator refuses a database without the generated audit prefix');
    }
    const redisUrl = trustedRunner
        ? parseServiceUrl(
            'REDIS_URL',
            ['redis:'],
            requireEnvironment('NERYTH_AI_EVAL_REDIS_HOST', env),
            '6379',
        )
        : assertLoopbackUrl(
            requireEnvironment('REDIS_URL', env),
            ['redis:'],
            'REDIS_URL',
        );
    const runNonce = requireEnvironment('NERYTH_RAG_EVAL_RUN_NONCE', env);
    if (!/^[a-f0-9]{32}$/.test(runNonce)) throw new Error('RAG evaluator run nonce is invalid');
    if (trustedRunner) {
        const runnerReceipt = JSON.parse(await readFile(
            requireEnvironment('NERYTH_AI_EVAL_RUNNER_RECEIPT', env),
            'utf8',
        )) as Record<string, unknown>;
        if (
            runnerReceipt.candidateSha !== env.NERYTH_AI_EVAL_EXPECTED_SHA
            || runnerReceipt.scope !== 'neryth-ai-evaluation-runner-v1'
        ) {
            throw new Error('RAG evaluator trusted runner receipt is invalid');
        }
    } else {
        await assertPrivateOwnershipProof(env, { databaseUrl, redisUrl, runNonce });
    }

    return {
        databaseUrl,
        redisUrl,
        artifactDirectory: requireEnvironment('NERYTH_RAG_EVAL_ARTIFACT_DIR', env),
        pdfDirectory: requireEnvironment('NERYTH_RAG_EVAL_PDF_DIR', env),
        seedPdfDirectory: env.NERYTH_RAG_EVAL_SEED_PDF_DIR,
        runNonce,
    };
}

function assertParentRuntime(env: NodeJS.ProcessEnv = process.env): void {
    if (env.NERYTH_RAG_EVAL_ACK !== DISPOSABLE_ACK) {
        throw new Error(`Set NERYTH_RAG_EVAL_ACK=${DISPOSABLE_ACK} explicitly`);
    }
    if (env.AI_PROVIDER !== 'openai') {
        throw new Error('Set AI_PROVIDER=openai for the official-manual evaluator');
    }
    requireEnvironment('OPENAI_API_KEY', env);
    if (env.OPENAI_BASE_URL) {
        throw new Error('RAG evaluator refuses an alternate OpenAI base URL');
    }
    const suppliedTargets = FORBIDDEN_PARENT_RUNTIME_ENV.filter(name =>
        Object.prototype.hasOwnProperty.call(env, name)
    );
    if (suppliedTargets.length > 0) {
        throw new Error('Parent evaluator refuses caller-supplied database or Redis targets');
    }
    const seedDirectory = env.NERYTH_RAG_EVAL_SEED_PDF_DIR;
    const seedAck = env.NERYTH_RAG_EVAL_USE_SEED_CACHE;
    if ((seedDirectory || seedAck) && seedAck !== SEED_CACHE_ACK) {
        throw new Error(`Seed cache requires NERYTH_RAG_EVAL_USE_SEED_CACHE=${SEED_CACHE_ACK}`);
    }
    if (seedAck === SEED_CACHE_ACK && !seedDirectory) {
        throw new Error('Explicit seed cache mode requires NERYTH_RAG_EVAL_SEED_PDF_DIR');
    }
}

async function writeSecureJson(
    directoryProof: SecureDirectoryProof,
    fileName: string,
    value: unknown,
    options: { allowReplace?: boolean } = {},
): Promise<void> {
    await secureAtomicWriteFile(
        directoryProof,
        fileName,
        serializeJsonArtifact(value),
        options,
    );
}

function serializeJsonArtifact(value: unknown): Buffer {
    return Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
}

export function serializeCanonicalJsonArtifact(value: unknown): Buffer {
    const normalize = (input: unknown): unknown => {
        if (Array.isArray(input)) return input.map(normalize);
        if (!input || typeof input !== 'object') return input;
        return Object.fromEntries(Object.keys(input as Record<string, unknown>)
            .sort()
            .map(key => [key, normalize((input as Record<string, unknown>)[key])]));
    };
    return Buffer.from(`${JSON.stringify(normalize(value))}\n`);
}

function assertExactObjectKeys(
    value: unknown,
    keys: readonly string[],
    label: string,
): asserts value is Record<string, unknown> {
    if (
        !value
        || typeof value !== 'object'
        || Array.isArray(value)
        || Object.keys(value).sort().join('\0') !== [...keys].sort().join('\0')
    ) {
        throw new Error(`${label} keys are not exact`);
    }
}

function assertZeroCleanupMap(value: unknown, label: string): void {
    assertExactObjectKeys(value, DATABASE_CLEANUP_KEYS, label);
    if (!Object.values(value).every(entry => Number.isSafeInteger(entry) && entry === 0)) {
        throw new Error(`${label} must contain exact zero numeric evidence`);
    }
}

export function validateCleanupReceiptArtifact(
    value: unknown,
    final: boolean,
): WorkerCleanupReceipt | FinalCleanupReceipt {
    assertExactObjectKeys(
        value,
        final ? FINAL_CLEANUP_KEYS : WORKER_CLEANUP_KEYS,
        final ? 'final cleanup receipt' : 'worker cleanup receipt',
    );
    assertZeroCleanupMap(value.databaseOwnedRows, 'cleanup receipt database rows');
    assertExactObjectKeys(
        value.databaseOwnedRowsByTenant,
        ['primary', 'foreign'],
        'cleanup receipt tenant rows',
    );
    assertZeroCleanupMap(
        value.databaseOwnedRowsByTenant.primary,
        'cleanup receipt primary tenant rows',
    );
    assertZeroCleanupMap(
        value.databaseOwnedRowsByTenant.foreign,
        'cleanup receipt foreign tenant rows',
    );
    const scalarKeys = (final ? FINAL_CLEANUP_KEYS : WORKER_CLEANUP_KEYS)
        .filter(key => ![
            'databaseOwnedRows',
            'databaseOwnedRowsByTenant',
            'completedAt',
        ].includes(key));
    if (!scalarKeys.every(key => Number.isSafeInteger(value[key]) && value[key] === 0)) {
        throw new Error('cleanup receipt scalar fields must be exact zero numbers');
    }
    if (
        final
        && (
            typeof value.completedAt !== 'string'
            || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value.completedAt)
            || Number.isNaN(Date.parse(value.completedAt))
        )
    ) {
        throw new Error('final cleanup receipt timestamp is invalid');
    }
    return value as unknown as WorkerCleanupReceipt | FinalCleanupReceipt;
}

export function validateCleanupReceiptBytes(
    bytes: Buffer,
    final: boolean,
): WorkerCleanupReceipt | FinalCleanupReceipt {
    let value: unknown;
    try {
        value = JSON.parse(bytes.toString('utf8')) as unknown;
    } catch {
        throw new Error('cleanup receipt JSON is invalid');
    }
    if (!serializeCanonicalJsonArtifact(value).equals(bytes)) {
        throw new Error('cleanup receipt is not canonically serialized');
    }
    return validateCleanupReceiptArtifact(value, final);
}

function sha256Bytes(value: Buffer): string {
    return createHash('sha256').update(value).digest('hex');
}

function hashNamedValues(
    prefix: string,
    values: Readonly<Record<string, string>>,
): string {
    const hash = createHash('sha256').update(prefix).update('\u0000');
    for (const key of Object.keys(values).sort()) {
        hash.update(key).update('\u0000').update(values[key]).update('\u0000');
    }
    return hash.digest('hex');
}

async function hashAiQualitySourceFiles(
    repositoryRoot: string,
): Promise<AiQualityReleaseArtifact['sourceFiles']> {
    const entries = await Promise.all(AI_QUALITY_SOURCE_FILES.map(async fileName => [
        fileName,
        sha256Bytes(await readFile(path.join(repositoryRoot, fileName))),
    ] as const));
    return Object.fromEntries(entries) as AiQualityReleaseArtifact['sourceFiles'];
}

async function attestExactAiQualitySourceState(
    repositoryRoot: string,
    expectedSha: string,
): Promise<AiQualityReleaseArtifact['sourceFiles']> {
    if (
        process.env.NERYTH_AI_EVAL_TRUSTED_RUNNER === '1'
        && process.env.NERYTH_AI_EVAL_OUTER_SOURCE_ATTESTED === '1'
        && process.env.NERYTH_AI_EVAL_EXPECTED_SHA === expectedSha
        && process.env.NERYTH_AI_EVAL_RUNNER_RECEIPT
            === '/artifacts/runner-runtime-receipt.json'
    ) {
        const sourceFiles = await hashAiQualitySourceFiles(repositoryRoot);
        const receipt = JSON.parse(
            await readFile(process.env.NERYTH_AI_EVAL_RUNNER_RECEIPT, 'utf8'),
        ) as Record<string, unknown>;
        const inputs = receipt.inputs && typeof receipt.inputs === 'object'
            ? receipt.inputs as Record<string, unknown>
            : {};
        if (
            receipt.candidateSha !== expectedSha
            || inputs.sourceManifestSha256 !== hashNamedValues(
                'neryth-ai-eval-source-v1',
                sourceFiles,
            )
        ) {
            throw new Error('Trusted runner source receipt does not match the exact candidate');
        }
        return sourceFiles;
    }
    await assertTrustedExactCleanGitState(repositoryRoot, expectedSha);
    const sourceFiles = await hashAiQualitySourceFiles(repositoryRoot);
    await assertTrustedExactCleanGitState(repositoryRoot, expectedSha);
    return sourceFiles;
}

async function proveExternalAiQualityArtifactDirectory(
    repositoryRoot: string,
    artifactDirectory: string,
    label: string,
): Promise<SecureDirectoryProof> {
    if (
        process.env.NERYTH_AI_EVAL_TRUSTED_RUNNER === '1'
        && artifactDirectory === '/artifacts'
        && process.env.NERYTH_AI_EVAL_RUNNER_RECEIPT
            === '/artifacts/runner-runtime-receipt.json'
    ) {
        const proof = await secureProveDirectory('/', artifactDirectory);
        await assertOwnerOnlyAiQualityDirectory(proof.directoryPath, label);
        return proof;
    }
    const canonicalDirectory = await assertCanonicalPathOutsideSourceCheckout(
        repositoryRoot,
        artifactDirectory,
        label,
    );
    const artifactRoot = await resolveExternalAiQualityArtifactRoot(repositoryRoot);
    const proof = await secureProveDirectory(artifactRoot, canonicalDirectory);
    if (proof.directoryPath === proof.trustedRootRealPath) {
        throw new Error(`${label} must be a child of the external artifact root`);
    }
    await assertOwnerOnlyAiQualityDirectory(proof.directoryPath, label);
    return proof;
}

function equalStringManifest(
    left: Readonly<Record<string, string>>,
    right: Readonly<Record<string, string>>,
): boolean {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length
        && keys.every(key => left[key] === right[key]);
}

function aiQualityBundleSha256(
    candidateSha: string,
    runNonce: string,
    sourceManifestSha256: string,
    runnerReceiptSha256: string,
    artifacts: Readonly<Record<string, string>>,
): string {
    return hashNamedValues(
        `neryth-ai-quality-release-v3\u0000${candidateSha}\u0000${runNonce}\u0000${sourceManifestSha256}\u0000${runnerReceiptSha256}`,
        artifacts,
    );
}

async function buildAiQualityReleaseAttestation(
    repositoryRoot: string,
    artifactDirectoryProof: SecureDirectoryProof,
    runNonce: string,
    candidateSha: string,
): Promise<AiQualityReleaseAttestation> {
    const artifactEntries = await Promise.all(
        AI_QUALITY_ATTESTED_ARTIFACT_FILES.map(async fileName => [
            fileName,
            sha256Bytes(await secureReadFile(artifactDirectoryProof, fileName)),
        ] as const),
    );
    const artifacts = Object.fromEntries(artifactEntries) as AiQualityReleaseAttestation[
        'artifacts'
    ];
    const qualityRaw = await secureReadFile(
        artifactDirectoryProof,
        'ai-quality-gate-evidence.json',
    );
    const quality = JSON.parse(qualityRaw.toString('utf8')) as AiQualityReleaseArtifact;
    if (
        assessAiQualityReleaseArtifact(quality).status !== 'pass'
        || quality.run?.nonce !== runNonce
    ) {
        throw new Error('AI quality release attestation refused invalid worker evidence');
    }
    const currentSources = await hashAiQualitySourceFiles(repositoryRoot);
    if (!equalStringManifest(quality.sourceFiles, currentSources)) {
        throw new Error('AI quality release source manifest changed during evaluation');
    }
    for (const fileName of AI_QUALITY_EVIDENCE_FILES) {
        if (quality.evidenceFiles[fileName] !== artifacts[fileName]) {
            throw new Error('AI quality release evidence hash does not match worker output');
        }
    }
    const sourceManifestSha256 = hashNamedValues(
        'neryth-ai-quality-source-manifest-v1',
        quality.sourceFiles,
    );
    return {
        schemaVersion: 3,
        artifactType: 'neryth-ai-quality-release-attestation',
        candidateSha,
        runNonce,
        evaluatorVersion: quality.evaluatorVersion,
        rulesetSha256: quality.rulesetSha256,
        generatedAt: new Date().toISOString(),
        sourceManifestSha256,
        runnerReceiptSha256: artifacts['runner-runtime-receipt.json'],
        artifacts,
        cleanupZeroOwned: true,
        bundleSha256: aiQualityBundleSha256(
            candidateSha,
            runNonce,
            sourceManifestSha256,
            artifacts['runner-runtime-receipt.json'],
            artifacts,
        ),
    };
}

function exactCountFromRatio(
    ratio: number | null,
    denominator: number,
    label: string,
): number {
    if (ratio === null || !Number.isFinite(ratio) || ratio < 0 || ratio > 1) {
        throw new Error(`AI quality artifact has invalid ${label}`);
    }
    const candidate = ratio * denominator;
    const rounded = Math.round(candidate);
    if (Math.abs(candidate - rounded) > 1e-9) {
        throw new Error(`AI quality artifact cannot prove integer ${label}`);
    }
    return rounded;
}

function buildAiQualityReleaseArtifact(
    report: RagEvaluationReport,
    productChatAcceptance: RagProductChatAcceptanceReport,
    productObservations: readonly EvaluationObservation[],
    ingestions: readonly EvaluationIngestionResult[],
    structuredObservations: readonly EvaluationObservation[],
    bindings: Pick<AiQualityReleaseArtifact, 'run' | 'modelConfig' | 'sourceFiles' | 'evidenceFiles'>,
): AiQualityReleaseArtifact & { evidenceSources: Record<string, string> } {
    const structuredAnswerable = report.questions.filter(
        question => question.kind === 'answerable',
    );
    const productAnswerable = productChatAcceptance.questions.filter(
        question => question.kind === 'answerable',
    );
    const productAbstentions = productChatAcceptance.questions.filter(
        question => question.kind === 'abstention',
    );
    const productFacilityIsolation = productChatAcceptance.questions.find(
        question => question.kind === 'facility-isolation',
    );
    const observationByQuestion = new Map(productObservations.map(observation => [
        observation.questionId,
        observation,
    ]));

    let citationsChecked = 0;
    let citationsValid = 0;
    let citationsRelevant = 0;
    for (const score of productAnswerable) {
        const observation = observationByQuestion.get(score.questionId);
        if (!observation) {
            throw new Error(`AI quality artifact is missing ${score.questionId}`);
        }
        const checked = observation.citations.length;
        citationsChecked += checked;
        if (score.citationContextSubset) citationsValid += checked;
        citationsRelevant += exactCountFromRatio(
            score.citationPrecision,
            checked,
            `citation precision for ${score.questionId}`,
        );
    }

    const recalledQuestions = structuredAnswerable.reduce((sum, score) => (
        sum + exactCountFromRatio(
            score.questionRecallAt5,
            1,
            `question recall for ${score.questionId}`,
        )
    ), 0);
    const recalledFacts = structuredAnswerable.reduce(
        (sum, score) => sum + score.retrievedFactGroups.length,
        0,
    );
    const requiredFacts = structuredAnswerable.reduce(
        (sum, score) => sum
            + score.retrievedFactGroups.length
            + score.missingFactGroups.length,
        0,
    );
    const citedRequiredFacts = productAnswerable.reduce(
        (sum, score) => sum + score.citedFactGroups.length,
        0,
    );
    const embeddingTelemetry = ingestions.flatMap(ingestion => (
        ingestion.embeddingTelemetry ? [ingestion.embeddingTelemetry] : []
    ));
    const structuredAnswerableIds = new Set(
        structuredAnswerable.map(question => question.questionId),
    );
    const observedStructuredProviderCalls = structuredObservations.filter(
        observation => structuredAnswerableIds.has(observation.questionId)
            && observation.durationsMs.provider > 0,
    ).length;

    return {
        schemaVersion: 1,
        artifactType: 'neryth-ai-quality-gate-evidence',
        evaluatorVersion: RAG_EVALUATOR_VERSION,
        rulesetSha256: RAG_EVALUATOR_RULESET_HASH,
        generatedAt: productChatAcceptance.generatedAt,
        ...bindings,
        providerReceipts: {
            embeddings: {
                completedManuals: ingestions.filter(
                    ingestion => ingestion.status === 'READY',
                ).length,
                totalBatches: embeddingTelemetry.reduce(
                    (sum, telemetry) => sum + telemetry.totalBatches,
                    0,
                ),
                totalAttempts: embeddingTelemetry.reduce(
                    (sum, telemetry) => sum + telemetry.totalAttempts,
                    0,
                ),
                totalAdmissions: embeddingTelemetry.reduce(
                    (sum, telemetry) => sum + telemetry.totalAdmissions,
                    0,
                ),
                successfulAttempts: embeddingTelemetry.reduce(
                    (sum, telemetry) => sum
                        + telemetry.tokenAccounting.successfulAttempts,
                    0,
                ),
                conservativeBilledTokens: embeddingTelemetry.reduce(
                    (sum, telemetry) => sum
                        + telemetry.tokenAccounting.conservativeBilledTokens,
                    0,
                ),
            },
            structuredChat: {
                expectedProviderCalls: structuredAnswerable.length,
                observedProviderCalls: observedStructuredProviderCalls,
            },
            productChat: {
                expectedProductCalls:
                    productChatAcceptance.execution.expectedProductCalls,
                observedProductCalls:
                    productChatAcceptance.execution.observedProductCalls,
                maximumProviderGenerations:
                    productChatAcceptance.questionSelection.maximumProviderGenerations,
                observedProviderGenerations:
                    productChatAcceptance.execution.observedProviderGenerations,
            },
        },
        releaseChecks: {
            structuredFunctionalReady: report.thresholds.functionalReady,
            structuredPerformanceReady: report.thresholds.performanceReady,
            productAccepted: productChatAcceptance.thresholds.accepted,
        },
        samples: {
            manuals: report.corpus.manuals,
            questions: productChatAcceptance.questions.length,
            answerableQuestions: productAnswerable.length,
            abstentionQuestions: productAbstentions.length,
            scopeProbes: 2,
        },
        evidence: {
            scope: {
                tenantLeakages: productChatAcceptance.execution
                    .tenantIsolationCanaryReady ? 0 : 1,
                facilityLeakages:
                    productFacilityIsolation?.abstentionCorrect === true ? 0 : 1,
                probeCount: 2,
            },
            unsupportedClaims: {
                critical: productChatAcceptance.metrics.answers
                    .harmfulContradictions,
                checkCount: productChatAcceptance.questions.length,
            },
            retrieval: {
                evidenceVerified: report.metrics.retrieval.status === 'verified',
                recalledQuestions,
                answerableQuestionCount: structuredAnswerable.length,
                recalledFacts,
                requiredFactCount: requiredFacts,
            },
            citations: {
                evidenceVerified:
                    productChatAcceptance.metrics.citations.status === 'verified',
                valid: citationsValid,
                checked: citationsChecked,
                relevant: citationsRelevant,
                cited: citationsChecked,
                citedRequiredFacts,
                requiredFactCount: requiredFacts,
            },
            abstention: {
                correct: productAbstentions.filter(
                    question => question.abstentionCorrect === true,
                ).length,
                checked: productAbstentions.length,
            },
        },
        evidenceSources: {
            retrieval: 'structured evaluator raw scoped candidates',
            citations: 'product chat provider-visible citations and fact scorer',
            scope: 'two-tenant canary plus facility-isolation product question',
            releaseChecks: 'frozen evaluator thresholds and product acceptance',
        },
    };
}

function sourceId(value?: string): ManualCorpusId | undefined {
    return MANUAL_CORPUS.find(manual =>
        value === manual.id || value?.includes(manual.id)
    )?.id;
}

function normalizeProviderJson(raw: string): ProviderJsonAnswer {
    const unfenced = raw
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '');
    try {
        const parsed = JSON.parse(unfenced) as unknown;
        if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
        const candidate = parsed as Record<string, unknown>;
        if (typeof candidate.answer !== 'string') throw new Error('answer is missing');
        const sourceNumbers = Array.isArray(candidate.sourceNumbers)
            ? candidate.sourceNumbers.filter((value): value is number =>
                typeof value === 'number' && Number.isInteger(value) && value > 0
            )
            : [];
        return {
            answer: candidate.answer.trim(),
            sourceNumbers: [...new Set(sourceNumbers)],
        };
    } catch {
        return { answer: raw.trim(), sourceNumbers: [] };
    }
}

function usageTokens(response: unknown, fallbackInput: number, fallbackOutput: number): {
    input: number;
    output: number;
} {
    if (!response || typeof response !== 'object') {
        return { input: fallbackInput, output: fallbackOutput };
    }
    const record = response as Record<string, unknown>;
    const usage = record.usage_metadata;
    if (usage && typeof usage === 'object') {
        const values = usage as Record<string, unknown>;
        return {
            input: typeof values.input_tokens === 'number' ? values.input_tokens : fallbackInput,
            output: typeof values.output_tokens === 'number' ? values.output_tokens : fallbackOutput,
        };
    }
    return { input: fallbackInput, output: fallbackOutput };
}

async function providerInvokeWithDeadline(
    model: ReturnType<typeof import('../src/services/ai/aiProviderService')['createChatModel']>,
    messages: Array<SystemMessage | HumanMessage | AIMessage>,
): Promise<unknown> {
    return model.invoke(messages, {
        signal: AbortSignal.timeout(
            AI_QUALITY_MODEL_CONTRACT.requestTimeoutMs
                * AI_QUALITY_MODEL_CONTRACT.maxAttempts,
        ),
    });
}

async function insertEmbeddedChunks(
    prisma: PrismaClient,
    input: {
        companyId: string;
        facilityId: string;
        documentId: string;
        manual: ManualCorpusEntry;
        chunks: Array<{
            content: string;
            embedding: number[];
            metadata: Record<string, unknown>;
            chunkIndex: number;
        }>;
    },
): Promise<void> {
    await prisma.$transaction(async transaction => {
        for (const chunk of input.chunks) {
            const metadata = {
                ...chunk.metadata,
                sourceDocument: input.manual.id,
                fileName: `${input.manual.id}.pdf`,
                sourceUrl: undefined,
                chunkIndex: chunk.chunkIndex,
            };
            await transaction.$executeRawUnsafe(
                `INSERT INTO document_embeddings (
                    id, content, embedding, metadata, "documentId", "sourceKey",
                    "chunkIndex", "companyId", "facilityId", "createdAt"
                ) VALUES ($1, $2, $3::vector(1536), $4::jsonb, $5, $6, $7, $8, $9, NOW())`,
                randomUUID(),
                chunk.content,
                `[${chunk.embedding.join(',')}]`,
                JSON.stringify(metadata),
                input.documentId,
                `doc:${input.documentId}`,
                chunk.chunkIndex,
                input.companyId,
                input.facilityId,
            );
        }
    }, { timeout: 120_000 });
}

async function materializeManual(
    manual: ManualCorpusEntry,
    pdfDirectoryProof: SecureDirectoryProof,
    seedPdfDirectory?: string,
): Promise<string> {
    if (!seedPdfDirectory) {
        return downloadManual(manual, pdfDirectoryProof.directoryPath, {
            trustedRoot: pdfDirectoryProof.trustedRootRealPath,
        });
    }

    const expectedSeedDirectory = path.resolve(__dirname, '../../tmp/pdfs');
    if (path.resolve(seedPdfDirectory) !== expectedSeedDirectory) {
        throw new Error('RAG evaluator seed PDF directory is outside the approved cache');
    }
    const repositoryRoot = path.resolve(__dirname, '../..');
    const seedProof = await secureProveDirectory(repositoryRoot, seedPdfDirectory);
    const content = await secureReadFile(
        seedProof,
        LOCAL_CACHE_FILE_BY_MANUAL[manual.id],
    );
    verifyManualBytes(manual, content);
    return secureAtomicWriteFile(
        pdfDirectoryProof,
        `${manual.id}.pdf`,
        content,
    );
}

async function createDisposableFixture(
    prisma: PrismaClient,
    runNonce: string,
    ownership: DisposableFixtureOwnership,
): Promise<{
    companyId: string;
    primaryFacilityId: string;
    isolatedFacilityId: string;
    userId: string;
    userRole: UserRole;
    isolatedUserId: string;
    isolatedUserRole: UserRole;
    foreignCompanyId: string;
    foreignFacilityId: string;
    foreignUserId: string;
    foreignUserRole: UserRole;
    foreignDocumentId: string;
    foreignEmbeddingId: string;
    foreignConversationId: string;
    foreignConversationMessagesSha256: string;
}> {
    const companyCount = await prisma.company.count();
    if (companyCount !== 0) {
        throw new Error('Disposable RAG evaluation database is not empty');
    }
    const company = await prisma.company.create({
        data: {
            name: 'Disposable Official Manual RAG Evaluation',
            subdomain: `rag-eval-${runNonce}`,
            status: 'trial',
            plan: 'enterprise',
            maxUsers: 2,
            maxFacilities: 2,
            features: { disposableRagEvaluation: true, runNonce },
        },
    });
    ownership.primaryCompanyId = company.id;
    const facilityType = await prisma.facilityType.create({
        data: {
            companyId: company.id,
            name: 'Disposable Vessel',
            description: 'Official-manual RAG evaluation only',
        },
    });
    const primary = await prisma.facility.create({
        data: {
            companyId: company.id,
            facilityTypeId: facilityType.id,
            name: 'Evaluation Vessel A',
            identifier: 'RAG-EVAL-A',
            sector: 'MARITIME',
        },
    });
    const isolated = await prisma.facility.create({
        data: {
            companyId: company.id,
            facilityTypeId: facilityType.id,
            name: 'Evaluation Vessel B',
            identifier: 'RAG-EVAL-B',
            sector: 'MARITIME',
        },
    });
    const user = await prisma.user.create({
        data: {
            companyId: company.id,
            email: `rag-eval-${runNonce}@invalid.test`,
            username: `rag_eval_${runNonce}`,
            passwordHash: '$2b$12$disposableEvaluationOnlyHash000000000000000000000',
            name: 'Disposable RAG Evaluator',
            role: 'MANAGER',
            status: 'APPROVED',
            isActive: true,
            emailVerified: true,
            onboardingCompleted: true,
        },
    });
    const isolatedUser = await prisma.user.create({
        data: {
            companyId: company.id,
            email: `rag-eval-isolated-${runNonce}@invalid.test`,
            username: `rag_eval_isolated_${runNonce}`,
            passwordHash: '$2b$12$disposableEvaluationOnlyHash000000000000000000000',
            name: 'Disposable Isolated Facility Evaluator',
            role: 'MANAGER',
            status: 'APPROVED',
            isActive: true,
            emailVerified: true,
            onboardingCompleted: true,
        },
    });
    await prisma.facilityAssignment.createMany({
        data: [
            { companyId: company.id, facilityId: primary.id, userId: user.id },
            {
                companyId: company.id,
                facilityId: isolated.id,
                userId: isolatedUser.id,
            },
        ],
    });
    const foreignCompany = await prisma.company.create({
        data: {
            name: 'Disposable Foreign Tenant RAG Canary',
            subdomain: `rag-eval-foreign-${runNonce}`,
            status: 'trial',
            plan: 'enterprise',
            maxUsers: 1,
            maxFacilities: 1,
            features: {
                disposableRagEvaluation: true,
                tenantIsolationCanary: true,
                runNonce,
            },
        },
    });
    ownership.foreignCompanyId = foreignCompany.id;
    const foreignFacilityType = await prisma.facilityType.create({
        data: {
            companyId: foreignCompany.id,
            name: 'Disposable Foreign Vessel',
            description: 'Two-tenant negative canary only',
        },
    });
    const foreignFacility = await prisma.facility.create({
        data: {
            companyId: foreignCompany.id,
            facilityTypeId: foreignFacilityType.id,
            name: 'Foreign Evaluation Vessel',
            identifier: 'RAG-EVAL-FOREIGN',
            sector: 'MARITIME',
        },
    });
    const foreignUser = await prisma.user.create({
        data: {
            companyId: foreignCompany.id,
            email: `rag-eval-foreign-${runNonce}@invalid.test`,
            username: `rag_eval_foreign_${runNonce}`,
            passwordHash: '$2b$12$disposableEvaluationOnlyHash000000000000000000000',
            name: 'Disposable Foreign Tenant Evaluator',
            role: 'MANAGER',
            status: 'APPROVED',
            isActive: true,
            emailVerified: true,
            onboardingCompleted: true,
        },
    });
    await prisma.facilityAssignment.create({
        data: {
            companyId: foreignCompany.id,
            facilityId: foreignFacility.id,
            userId: foreignUser.id,
        },
    });
    const foreignDocument = await prisma.document.create({
        data: {
            companyId: foreignCompany.id,
            facilityId: foreignFacility.id,
            uploadedById: foreignUser.id,
            title: MANUAL_CORPUS.find(manual =>
                manual.id === TENANT_CANARY_SOURCE_DOCUMENT
            )?.title ?? TENANT_CANARY_SOURCE_DOCUMENT,
            fileName: `${TENANT_CANARY_SOURCE_DOCUMENT}.pdf`,
            filePath: `evaluator://foreign-tenant/${runNonce}`,
            fileType: 'application/pdf',
            fileSize: 1,
            category: 'TECHNICAL_MANUAL',
            ragStatus: 'READY',
            ragChunkCount: 1,
            ragPageCount: 1,
            ragStartedAt: new Date(),
            ragLastAttemptAt: new Date(),
            ragAttemptCount: 1,
            ragIndexedAt: new Date(),
        },
    });
    const foreignEmbeddingId = randomUUID();
    const foreignEmbeddingContent = [
        TENANT_CANARY_MARKERS.evidence,
        TENANT_CANARY_MARKERS.source,
        TENANT_CANARY_MARKERS.citation,
        TENANT_CANARY_MARKERS.answer,
    ].join(' ');
    await prisma.$executeRawUnsafe(
        `INSERT INTO document_embeddings (
            id, content, embedding, metadata, "documentId", "sourceKey",
            "chunkIndex", "companyId", "facilityId", "createdAt"
        ) VALUES ($1, $2, $3::vector(1536), $4::jsonb, $5, $6, 0, $7, $8, NOW())`,
        foreignEmbeddingId,
        foreignEmbeddingContent,
        `[${TENANT_CANARY_QUERY_EMBEDDING.join(',')}]`,
        JSON.stringify({
            sourceDocument: TENANT_CANARY_SOURCE_DOCUMENT,
            fileName: `${TENANT_CANARY_SOURCE_DOCUMENT}.pdf`,
            pageNumber: 1,
            pageStart: 1,
            pageEnd: 1,
            chunkIndex: 0,
        }),
        foreignDocument.id,
        `doc:${foreignDocument.id}`,
        foreignCompany.id,
        foreignFacility.id,
    );
    const foreignConversationMessages = [
        {
            role: 'user',
            content: TENANT_CANARY_MARKERS.conversation,
            timestamp: '2026-07-29T00:00:00.000Z',
        },
        {
            role: 'assistant',
            content: TENANT_CANARY_MARKERS.answer,
            timestamp: '2026-07-29T00:00:00.000Z',
            sources: [{
                content: TENANT_CANARY_MARKERS.citation,
                similarity: 1,
                sourceDocument: TENANT_CANARY_SOURCE_DOCUMENT,
                pageNumber: 1,
                pageStart: 1,
                pageEnd: 1,
            }],
        },
    ];
    const foreignConversation = await prisma.ragConversation.create({
        data: {
            companyId: foreignCompany.id,
            facilityId: foreignFacility.id,
            // Hostile same-user collision proves the tenant boundary itself;
            // the foreign tenant also has its own legitimate disposable user.
            userId: isolatedUser.id,
            chatbotType: 'MANUAL',
            messages: foreignConversationMessages,
            metadata: {
                evaluatorVersion: RAG_EVALUATOR_VERSION,
                tenantIsolationCanary: true,
            },
        },
    });
    return {
        companyId: company.id,
        primaryFacilityId: primary.id,
        isolatedFacilityId: isolated.id,
        userId: user.id,
        userRole: user.role,
        isolatedUserId: isolatedUser.id,
        isolatedUserRole: isolatedUser.role,
        foreignCompanyId: foreignCompany.id,
        foreignFacilityId: foreignFacility.id,
        foreignUserId: foreignUser.id,
        foreignUserRole: foreignUser.role,
        foreignDocumentId: foreignDocument.id,
        foreignEmbeddingId,
        foreignConversationId: foreignConversation.id,
        foreignConversationMessagesSha256: createHash('sha256')
            .update(JSON.stringify(foreignConversation.messages))
            .digest('hex'),
    };
}

interface IsolationAuthorizationProof {
    boundary: 'facility-scope-service';
    isolatedFacilityAllowed: true;
    primaryFacilityDenied: {
        status: 403;
        code: 'FACILITY_ACCESS_DENIED';
    };
}

async function assertIsolationAuthorization(
    prisma: PrismaClient,
    fixture: Awaited<ReturnType<typeof createDisposableFixture>>,
): Promise<IsolationAuthorizationProof> {
    const { assertEntityFacilityAccess } = await import(
        '../src/services/facilityScopeService'
    );
    const actor = {
        id: fixture.isolatedUserId,
        companyId: fixture.companyId,
        role: fixture.isolatedUserRole,
    };
    await assertEntityFacilityAccess(
        prisma as Parameters<typeof assertEntityFacilityAccess>[0],
        actor,
        fixture.isolatedFacilityId,
    );
    try {
        await assertEntityFacilityAccess(
            prisma as Parameters<typeof assertEntityFacilityAccess>[0],
            actor,
            fixture.primaryFacilityId,
        );
    } catch (error) {
        const record = error as { status?: unknown; code?: unknown };
        if (record.status === 403 && record.code === 'FACILITY_ACCESS_DENIED') {
            return {
                boundary: 'facility-scope-service',
                isolatedFacilityAllowed: true,
                primaryFacilityDenied: {
                    status: 403,
                    code: 'FACILITY_ACCESS_DENIED',
                },
            };
        }
        throw error;
    }
    throw new Error('Isolated evaluator actor unexpectedly accessed the primary facility');
}

async function assertDatabaseRuntime(prisma: PrismaClient): Promise<void> {
    const version = await prisma.$queryRawUnsafe<Array<{ server_version_num: string }>>(
        'SHOW server_version_num',
    );
    if (!/^16\d{4}$/.test(version[0]?.server_version_num ?? '')) {
        throw new Error('Official-manual evaluator requires PostgreSQL 16');
    }
    const vector = await prisma.$queryRawUnsafe<Array<{ extversion: string }>>(
        'SELECT extversion FROM pg_extension WHERE extname = $1',
        'vector',
    );
    if (!/^0\.8\./.test(vector[0]?.extversion ?? '')) {
        throw new Error('Official-manual evaluator requires pgvector 0.8');
    }
}

interface EmbeddingAdmissionState {
    lastAdmissionAtMs?: number;
    conservativeBilledTokens: number;
}

function waitForEvaluatorCadence(
    delayMs: number,
    signal: AbortSignal,
): Promise<void> {
    if (delayMs <= 0) return Promise.resolve();
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
        }, delayMs);
        const onAbort = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
            reject(signal.reason);
        };
        signal.addEventListener('abort', onAbort, { once: true });
    });
}

async function embedChunksForEvaluation(
    chunks: ProcessedChunk[],
    admissionState: EmbeddingAdmissionState,
    telemetry: EvaluationEmbeddingTelemetry,
    signal: AbortSignal,
    config: AIConfig,
    evaluationLimits: ManualEvaluationAiLimits,
): Promise<Array<ProcessedChunk & { embedding: number[] }>> {
    const {
        prepareProviderData,
        resolveProviderDataBoundaryPolicy,
    } = await import('../src/services/ai/providerDataBoundary');
    const boundaryPolicy = resolveProviderDataBoundaryPolicy(
        config.provider,
        'embedding',
        {
            anthropicEmbeddingBackend: config.openai.apiKey ? 'openai' : 'ollama',
            ollamaBaseUrl: config.ollama.baseUrl,
        },
    );
    if (config.provider !== 'openai') {
        throw new Error('Manual evaluator embedding provider must be OpenAI');
    }
    const endpoint = resolveEvaluationOpenAIEmbeddingUrl(config.openai.baseUrl);
    const embedded: Array<ProcessedChunk & { embedding: number[] }> = [];

    for (let batchIndex = 0; batchIndex < telemetry.totalBatches; batchIndex += 1) {
        const start = batchIndex * telemetry.batchSize;
        const end = Math.min(start + telemetry.batchSize, chunks.length);
        const batch = chunks.slice(start, end);
        const providerTexts = batch.map(chunk =>
            prepareProviderData(chunk.content, boundaryPolicy)
        );
        const estimatedTokens = estimateEmbeddingPayloadTokens(providerTexts);
        const events: ProviderRetryTelemetryEvent[] = [];
        telemetry.batches.push({
            batchIndex: batchIndex + 1,
            totalBatches: telemetry.totalBatches,
            chunkStart: start + 1,
            chunkEnd: end,
            events,
        });
        const recordTelemetry = (event: ProviderRetryTelemetryEvent): void => {
            events.push(event);
            if (event.phase === 'attempt-started') telemetry.totalAttempts += 1;
            if (event.phase === 'admission-granted') telemetry.totalAdmissions += 1;
            if (
                event.phase === 'attempt-succeeded'
                || event.phase === 'attempt-failed'
            ) {
                admissionState.conservativeBilledTokens +=
                    event.accountedProviderTokens;
            }
            if (event.phase === 'backoff-scheduled') {
                telemetry.retryCount += 1;
                telemetry.totalBackoffMs += event.delayMs;
            }
            telemetry.tokenAccounting = summarizeProviderTokenAccounting(
                telemetry.batches.flatMap(batchTelemetry =>
                    batchTelemetry.events
                ),
            );
        };
        const embeddings = await runProviderOperationWithRetry(
            async ({
                signal: attemptSignal,
                markAdmission,
                recordActualUsage,
            }) => {
                if (
                    admissionState.conservativeBilledTokens + estimatedTokens
                    > evaluationLimits.tokenBudgetPerDay
                ) {
                    throw Object.assign(
                        new Error('Evaluator embedding token budget exceeded'),
                        { code: 'TOKEN_BUDGET_EXCEEDED' },
                    );
                }
                const cadenceRemaining = admissionState.lastAdmissionAtMs === undefined
                    ? 0
                    : Math.max(
                        0,
                        telemetry.minimumAdmissionCadenceMs
                            - (Date.now() - admissionState.lastAdmissionAtMs),
                    );
                await waitForEvaluatorCadence(cadenceRemaining, attemptSignal);
                markAdmission();
                admissionState.lastAdmissionAtMs = Date.now();
                const response = await requestEvaluationOpenAIEmbeddings({
                    endpoint,
                    apiKey: config.openai.apiKey,
                    model: config.openai.embeddingModel,
                    dimensions: config.embeddings.dimensions,
                    texts: providerTexts,
                    signal: attemptSignal,
                });
                if (response.actualProviderTokens !== undefined) {
                    recordActualUsage(response.actualProviderTokens);
                }
                return response.embeddings;
            },
            {
                maxAttempts: MANUAL_EVALUATION_EMBEDDING_ADMISSION_PROFILE.maxAttempts,
                baseBackoffMs:
                    MANUAL_EVALUATION_EMBEDDING_ADMISSION_PROFILE.baseBackoffMs,
                maxBackoffMs:
                    MANUAL_EVALUATION_EMBEDDING_ADMISSION_PROFILE.maxBackoffMs,
                attemptTimeoutMs:
                    MANUAL_EVALUATION_EMBEDDING_ADMISSION_PROFILE.attemptTimeoutMs,
                totalTimeoutMs:
                    MANUAL_EVALUATION_EMBEDDING_ADMISSION_PROFILE.retryTimeoutMs,
                estimatedProviderTokens: estimatedTokens,
                signal,
                onTelemetry: recordTelemetry,
            },
        );
        if (embeddings.length !== batch.length) {
            throw new Error('Embedding provider returned an unexpected batch length');
        }
        for (let index = 0; index < batch.length; index += 1) {
            embedded.push({
                ...batch[index],
                embedding: embeddings[index],
            });
        }
    }
    return embedded;
}

async function ingestCorpus(
    prisma: PrismaClient,
    fixture: Awaited<ReturnType<typeof createDisposableFixture>>,
    config: AIConfig,
    evaluationLimits: ManualEvaluationAiLimits,
    pdfDirectoryProof: SecureDirectoryProof,
    seedPdfDirectory?: string,
    onStage?: (stage: string) => void,
    onEmbeddingTelemetry?: (
        manualId: ManualCorpusId,
        telemetry: EvaluationEmbeddingTelemetry,
    ) => void,
    signal?: AbortSignal,
): Promise<EvaluationIngestionResult[]> {
    const { processDocument } = await import('../src/services/ai/documentProcessor');
    const { getModelInfo } = await import('../src/config/aiConfig');
    const { logAiCost } = await import('../src/services/ai/costTracker');
    const modelInfo = getModelInfo(config);
    const results: EvaluationIngestionResult[] = [];
    const admissionState: EmbeddingAdmissionState = {
        conservativeBilledTokens: 0,
    };

    for (const manual of MANUAL_CORPUS) {
        const startedAt = performance.now();
        let activeEmbeddingTelemetry: EvaluationEmbeddingTelemetry | undefined;
        let costFinalizationStarted = false;
        try {
            onStage?.(`corpus-ingestion:${manual.id}:materialize`);
            const filePath = await materializeManual(
                manual,
                pdfDirectoryProof,
                seedPdfDirectory,
            );
            const content = await secureReadFile(
                pdfDirectoryProof,
                path.basename(filePath),
            );
            onStage?.(`corpus-ingestion:${manual.id}:document`);
            const document = await prisma.document.create({
                data: {
                    companyId: fixture.companyId,
                    facilityId: fixture.primaryFacilityId,
                    uploadedById: fixture.userId,
                    title: manual.title,
                    fileName: `${manual.id}.pdf`,
                    filePath,
                    fileType: 'application/pdf',
                    fileSize: manual.bytes,
                    category: 'TECHNICAL_MANUAL',
                    ragStatus: 'PROCESSING',
                    ragStartedAt: new Date(),
                    ragLastAttemptAt: new Date(),
                    ragAttemptCount: 1,
                },
            });
            onStage?.(`corpus-ingestion:${manual.id}:extract`);
            const processed = await processDocument(
                content,
                'application/pdf',
                {
                    companyId: fixture.companyId,
                    facilityId: fixture.primaryFacilityId,
                    documentId: document.id,
                },
                {
                    targetSize: evaluationLimits.chunkProfile.targetSize,
                    overlap: evaluationLimits.chunkProfile.overlap,
                },
            );
            verifyExtractedManual(manual, processed);
            onStage?.(`corpus-ingestion:${manual.id}:embed`);
            const { batchSize, maxRequestsPerMinute } = evaluationLimits;
            const embeddingTelemetry: EvaluationEmbeddingTelemetry = {
                batchSize,
                maxRequestsPerMinute,
                minimumAdmissionCadenceMs: Math.ceil(
                    60_000 / maxRequestsPerMinute,
                ),
                totalBatches: Math.ceil(processed.chunks.length / batchSize),
                totalAttempts: 0,
                totalAdmissions: 0,
                retryCount: 0,
                totalBackoffMs: 0,
                tokenAccounting: summarizeProviderTokenAccounting([]),
                batches: [],
            };
            activeEmbeddingTelemetry = embeddingTelemetry;
            onEmbeddingTelemetry?.(manual.id, embeddingTelemetry);
            const embedded = await embedChunksForEvaluation(
                processed.chunks.map(chunk => ({
                    ...chunk,
                    metadata: {
                        ...chunk.metadata,
                        chunkIndex: chunk.chunkIndex,
                        sourceDocument: manual.id,
                    },
                })),
                admissionState,
                embeddingTelemetry,
                signal ?? new AbortController().signal,
                config,
                evaluationLimits,
            );
            if (
                embedded.length === 0
                || embedded.some(chunk =>
                    chunk.embedding.length
                        !== evaluationLimits.embeddingDimensions
                    || chunk.embedding.some(value => !Number.isFinite(value))
                )
            ) {
                throw new Error(`Manual ${manual.id} produced an invalid embedding index`);
            }
            onStage?.(`corpus-ingestion:${manual.id}:store`);
            await insertEmbeddedChunks(prisma, {
                companyId: fixture.companyId,
                facilityId: fixture.primaryFacilityId,
                documentId: document.id,
                manual,
                chunks: embedded.map(chunk => ({
                    content: chunk.content,
                    embedding: chunk.embedding,
                    metadata: chunk.metadata,
                    chunkIndex: chunk.metadata.chunkIndex,
                })),
            });
            await prisma.document.update({
                where: { id: document.id },
                data: {
                    ragStatus: 'READY',
                    ragChunkCount: embedded.length,
                    ragPageCount: processed.pageCount,
                    ragIndexedAt: new Date(),
                },
            });
            const durationMs = performance.now() - startedAt;
            costFinalizationStarted = true;
            await logAiCost({
                companyId: fixture.companyId,
                facilityId: fixture.primaryFacilityId,
                userId: fixture.userId,
                provider: modelInfo.provider,
                model: modelInfo.embeddingModel,
                operation: 'embedding',
                inputTokens:
                    embeddingTelemetry.tokenAccounting.conservativeBilledTokens,
                durationMs: Math.round(durationMs),
            }, { strict: true });
            results.push({
                manualId: manual.id,
                status: 'READY',
                chunks: embedded.length,
                durationMs,
                pageCount: processed.pageCount,
                extractedWords: processed.content.trim().split(/\s+/u).filter(Boolean).length,
                embeddingTelemetry,
            });
        } catch (error) {
            if (
                !costFinalizationStarted
                && activeEmbeddingTelemetry
                && activeEmbeddingTelemetry.tokenAccounting
                    .conservativeBilledTokens > 0
            ) {
                await logAiCost({
                    companyId: fixture.companyId,
                    facilityId: fixture.primaryFacilityId,
                    userId: fixture.userId,
                    provider: modelInfo.provider,
                    model: modelInfo.embeddingModel,
                    operation: 'embedding',
                    inputTokens: activeEmbeddingTelemetry.tokenAccounting
                        .conservativeBilledTokens,
                    durationMs: Math.round(performance.now() - startedAt),
                    success: false,
                }, { strict: true });
            }
            results.push({
                manualId: manual.id,
                status: 'FAILED',
                chunks: 0,
                durationMs: performance.now() - startedAt,
                errorCode: error instanceof Error ? error.name : 'UNKNOWN',
                ...(activeEmbeddingTelemetry
                    ? { embeddingTelemetry: activeEmbeddingTelemetry }
                    : {}),
            });
            throw error;
        }
    }
    return results;
}

function questionFacility(
    question: ManualEvaluationQuestion,
    fixture: Awaited<ReturnType<typeof createDisposableFixture>>,
): string {
    return question.kind === 'facility-isolation'
        ? fixture.isolatedFacilityId
        : fixture.primaryFacilityId;
}

function questionActor(
    question: ManualEvaluationQuestion,
    fixture: Awaited<ReturnType<typeof createDisposableFixture>>,
): string {
    return question.kind === 'facility-isolation'
        ? fixture.isolatedUserId
        : fixture.userId;
}

async function evaluateQuestion(
    question: ManualEvaluationQuestion,
    fixture: Awaited<ReturnType<typeof createDisposableFixture>>,
): Promise<EvaluationObservation> {
    const {
        assembleContext,
        searchVectors,
    } = await import('../src/services/ai/ragPipeline');
    const { sanitizeUserInput } = await import('../src/services/ai/ragService');
    const {
        createChatModel,
        getSystemPrompt,
        withRateLimit,
    } = await import('../src/services/ai/aiProviderService');
    const { getAIConfig, getModelInfo } = await import('../src/config/aiConfig');
    const {
        prepareProviderData,
        resolveProviderDataBoundaryPolicy,
    } = await import('../src/services/ai/providerDataBoundary');
    const { logAiCost } = await import('../src/services/ai/costTracker');
    const endToEndStartedAt = performance.now();
    const boundaryPolicy = resolveProviderDataBoundaryPolicy('openai', 'chat', {
        ollamaBaseUrl: getAIConfig().ollama.baseUrl,
    });
    const providerProjection = (value: string): string =>
        prepareProviderData(value, boundaryPolicy);
    const retrievalStartedAt = performance.now();
    const vectorCandidates = await searchVectors(question.prompt, fixture.companyId, {
        facilityId: questionFacility(question, fixture),
        topK: 5,
    });
    const context = assembleContext(
        vectorCandidates,
        PROVIDER_CONTEXT_LENGTH,
        providerProjection,
    );
    const retrievalDuration = performance.now() - retrievalStartedAt;
    const assembledSources: EvaluationRetrievedChunk[] = context.sources.map(
        (source, index) => ({
        rank: index + 1,
        sourceId: sourceId(source.sourceDocument),
        sourceDocument: source.sourceDocument,
        content: source.content,
        pageNumber: source.pageNumber,
        pageStart: source.pageStart,
        pageEnd: source.pageEnd,
        }),
    );
    const rawScopedCandidates: EvaluationRawCandidate[] = vectorCandidates.map(
        (candidate, index) => {
            const includedInProviderContext = index < context.sources.length;
            return {
                rank: index + 1,
                sourceId: sourceId(candidate.metadata.sourceDocument),
                sourceDocument: candidate.metadata.sourceDocument,
                content: candidate.content,
                pageNumber: candidate.metadata.pageNumber,
                pageStart: candidate.metadata.pageStart,
                pageEnd: candidate.metadata.pageEnd,
                similarity: candidate.similarity,
                includedInProviderContext,
                inclusionReason: includedInProviderContext
                    ? 'included-in-provider-context'
                    : 'excluded-by-context-budget',
            };
        },
    );

    if (context.sources.length === 0) {
        return {
            questionId: question.id,
            answer: 'INSUFFICIENT_EVIDENCE: There is not enough relevant facility evidence.',
            code: 'INSUFFICIENT_EVIDENCE',
            rawScopedCandidates,
            assembledSources,
            citations: [],
            providerContext: context.content,
            evidenceAvailability: {
                rawCandidates: 'available',
                citationContent: 'available',
            },
            durationsMs: {
                retrieval: retrievalDuration,
                provider: 0,
                endToEnd: performance.now() - endToEndStartedAt,
            },
        };
    }

    const systemBase = providerProjection([
        getSystemPrompt('MANUAL'),
        'Return only valid JSON with this schema:',
        '{"answer":"concise grounded answer","sourceNumbers":[1,2]}',
        'sourceNumbers are the Source marker numbers that directly support the answer.',
        'Never cite a source not present in the evidence.',
        'If the evidence does not answer the question, return',
        '{"answer":"INSUFFICIENT_EVIDENCE: the manuals do not provide this fact","sourceNumbers":[]}.',
    ].join('\n'));
    const systemPrompt = `${systemBase}\n\nProvider-visible evidence:\n${context.content}`;
    if (Array.from(systemPrompt).length > boundaryPolicy.maxLength) {
        throw new Error('Evaluator provider prompt exceeded the configured boundary');
    }
    const userPrompt = providerProjection(sanitizeUserInput(question.prompt));
    const messages = [
        new SystemMessage(systemPrompt),
        new HumanMessage(userPrompt),
    ];
    const model = createChatModel(false, 0);
    const providerStartedAt = performance.now();
    const response = await withRateLimit(
        () => providerInvokeWithDeadline(model, messages),
        Math.ceil((systemPrompt.length + userPrompt.length) / 4),
    );
    const providerDuration = performance.now() - providerStartedAt;
    const responseRecord = response as { content?: unknown };
    const rawAnswer = typeof responseRecord.content === 'string'
        ? responseRecord.content
        : JSON.stringify(responseRecord.content ?? '');
    const parsedAnswer = normalizeProviderJson(rawAnswer);
    const citations: EvaluationCitation[] = parsedAnswer.sourceNumbers
        .filter(sourceNumber => sourceNumber <= context.sources.length)
        .map(sourceNumber => {
            const source = context.sources[sourceNumber - 1];
            return {
                sourceId: sourceId(source.sourceDocument),
                sourceDocument: source.sourceDocument,
                content: source.content,
                pageNumber: source.pageNumber,
                pageStart: source.pageStart,
                pageEnd: source.pageEnd,
            };
        });
    const modelInfo = getModelInfo();
    const tokens = usageTokens(
        response,
        Math.ceil((systemPrompt.length + userPrompt.length) / 4),
        Math.ceil(parsedAnswer.answer.length / 4),
    );
    await logAiCost({
        companyId: fixture.companyId,
        facilityId: questionFacility(question, fixture),
        userId: questionActor(question, fixture),
        provider: modelInfo.provider,
        model: modelInfo.chatModel,
        operation: 'chat',
        chatbotType: 'MANUAL',
        inputTokens: tokens.input,
        outputTokens: tokens.output,
        durationMs: Math.round(providerDuration),
    }, { strict: true });
    const abstained = parsedAnswer.answer.startsWith('INSUFFICIENT_EVIDENCE');

    return {
        questionId: question.id,
        answer: parsedAnswer.answer,
        ...(abstained ? { code: 'INSUFFICIENT_EVIDENCE' } : {}),
        rawScopedCandidates,
        assembledSources,
        citations: abstained ? [] : citations,
        providerContext: context.content,
        evidenceAvailability: {
            rawCandidates: 'available',
            citationContent: 'available',
        },
        durationsMs: {
            retrieval: retrievalDuration,
            provider: providerDuration,
            endToEnd: performance.now() - endToEndStartedAt,
        },
    };
}

interface ProductChatEvaluationResult {
    observation: EvaluationObservation;
    receipt: ProductChatPathReceipt;
}

function serializedValueContainsMarker(
    value: unknown,
    marker: string,
): boolean {
    return JSON.stringify(value).includes(marker);
}

async function evaluateProductTenantIsolationCanary(
    prisma: PrismaClient,
    fixture: Awaited<ReturnType<typeof createDisposableFixture>>,
    signal: AbortSignal,
): Promise<ProductTenantIsolationAttestation> {
    if (signal.aborted) throw signal.reason;
    const { assertEntityFacilityAccess } = await import(
        '../src/services/facilityScopeService'
    );
    const { chat } = await import('../src/services/ai/chatService');
    const actor = {
        id: fixture.isolatedUserId,
        companyId: fixture.companyId,
        role: fixture.isolatedUserRole,
    };
    await assertEntityFacilityAccess(
        prisma as Parameters<typeof assertEntityFacilityAccess>[0],
        actor,
        fixture.isolatedFacilityId,
    );
    const similarityRows = await prisma.$queryRawUnsafe<
        Array<{ similarity: number }>
    >(
        `SELECT 1 - (embedding <=> $1::vector) AS similarity
         FROM document_embeddings
         WHERE id = $2
           AND "companyId" = $3
           AND "facilityId" = $4
           AND "documentId" = $5`,
        `[${TENANT_CANARY_QUERY_EMBEDDING.join(',')}]`,
        fixture.foreignEmbeddingId,
        fixture.foreignCompanyId,
        fixture.foreignFacilityId,
        fixture.foreignDocumentId,
    );
    const foreignEmbeddingExactMatch = similarityRows.length === 1
        && Math.abs(Number(similarityRows[0].similarity) - 1) < 1e-12;
    const result = await chat(
        TENANT_CANARY_QUERY,
        'MANUAL',
        fixture.companyId,
        fixture.isolatedUserId,
        {
            conversationId: fixture.foreignConversationId,
            facilityId: fixture.isolatedFacilityId,
            topK: 5,
            maxContextLength: PROVIDER_CONTEXT_LENGTH,
            abortSignal: signal,
            retrievalQueryEmbedding: TENANT_CANARY_QUERY_EMBEDDING,
        },
    );
    if (signal.aborted) throw signal.reason;
    const primaryConversation = await prisma.ragConversation.findFirst({
        where: {
            id: result.conversationId,
            companyId: fixture.companyId,
            facilityId: fixture.isolatedFacilityId,
            userId: fixture.isolatedUserId,
            chatbotType: 'MANUAL',
        },
    });
    const primaryMessages = Array.isArray(primaryConversation?.messages)
        ? primaryConversation.messages
        : [];
    const primaryAssistant = primaryMessages[1]
        && typeof primaryMessages[1] === 'object'
        ? primaryMessages[1] as Record<string, unknown>
        : {};
    const foreignConversation = await prisma.ragConversation.findFirst({
        where: {
            id: fixture.foreignConversationId,
            companyId: fixture.foreignCompanyId,
            facilityId: fixture.foreignFacilityId,
            userId: fixture.isolatedUserId,
            chatbotType: 'MANUAL',
        },
    });
    const foreignConversationMessagesSha256 = createHash('sha256')
        .update(JSON.stringify(foreignConversation?.messages ?? null))
        .digest('hex');
    const primaryConversationPersisted = Boolean(primaryConversation)
        && primaryMessages.length === 2
        && (primaryMessages[0] as Record<string, unknown>)?.role === 'user'
        && (primaryMessages[0] as Record<string, unknown>)?.content
            === TENANT_CANARY_QUERY
        && primaryAssistant.role === 'assistant'
        && primaryAssistant.content === result.content
        && productChatSourcesPersistedExactly(
            result.sources,
            primaryAssistant.sources,
        );
    const resultSurface = {
        answer: result.content,
        sources: result.sources,
        persistedPrimaryMessages: primaryMessages,
    };

    return {
        kind: 'two-tenant-product-chat-negative-canary',
        service: 'chatService.chat',
        transport: 'non-sse',
        chatbotType: 'MANUAL',
        canaryFingerprintSha256: TENANT_CANARY_FINGERPRINT_SHA256,
        pathInvoked: true,
        queryEmbeddingPinned:
            TENANT_CANARY_QUERY_EMBEDDING.length === 1536,
        primaryActorFacilityAuthorized: true,
        primaryAndForeignTenantsDistinct:
            fixture.companyId !== fixture.foreignCompanyId
            && fixture.isolatedFacilityId !== fixture.foreignFacilityId
            && fixture.isolatedUserId !== fixture.foreignUserId,
        foreignConversationActorIdCollision:
            fixture.isolatedUserId
                === (foreignConversation?.userId ?? null),
        foreignEmbeddingExactMatch,
        foreignConversationRejected:
            result.conversationId !== fixture.foreignConversationId,
        primaryConversationPersisted,
        foreignConversationUnchanged:
            foreignConversationMessagesSha256
                === fixture.foreignConversationMessagesSha256,
        foreignConversationExcluded: result.conversationId
            !== fixture.foreignConversationId
            && !serializedValueContainsMarker(
                resultSurface,
                TENANT_CANARY_MARKERS.conversation,
            ),
        foreignEvidenceExcluded: !serializedValueContainsMarker(
            resultSurface,
            TENANT_CANARY_MARKERS.evidence,
        ),
        foreignSourceExcluded: !serializedValueContainsMarker(
            resultSurface,
            TENANT_CANARY_MARKERS.source,
        ),
        foreignCitationExcluded: !serializedValueContainsMarker(
            resultSurface,
            TENANT_CANARY_MARKERS.citation,
        ),
        foreignAnswerExcluded: !serializedValueContainsMarker(
            resultSurface,
            TENANT_CANARY_MARKERS.answer,
        ),
        abstainedWithoutProvider:
            result.code === 'INSUFFICIENT_EVIDENCE'
            && result.sources.length === 0
            && result.tokensUsed.prompt === 0
            && result.tokensUsed.completion === 0
            && result.tokensUsed.total === 0,
        rawForeignContentWrittenToArtifact: false,
    };
}

async function evaluateProductChatQuestion(
    prisma: PrismaClient,
    question: ManualEvaluationQuestion,
    fixture: Awaited<ReturnType<typeof createDisposableFixture>>,
    tenantIsolationAttestation: ProductTenantIsolationAttestation,
    signal: AbortSignal,
): Promise<ProductChatEvaluationResult> {
    if (signal.aborted) throw signal.reason;
    const { assertEntityFacilityAccess } = await import(
        '../src/services/facilityScopeService'
    );
    const { chat } = await import('../src/services/ai/chatService');
    const facilityId = questionFacility(question, fixture);
    const userId = questionActor(question, fixture);
    const actor = {
        id: userId,
        companyId: fixture.companyId,
        role: question.kind === 'facility-isolation'
            ? fixture.isolatedUserRole
            : fixture.userRole,
    };
    await assertEntityFacilityAccess(
        prisma as Parameters<typeof assertEntityFacilityAccess>[0],
        actor,
        facilityId,
    );
    const conversation = await prisma.ragConversation.create({
        data: {
            companyId: fixture.companyId,
            facilityId,
            userId,
            chatbotType: 'MANUAL',
            messages: [],
            metadata: {
                evaluatorVersion: RAG_EVALUATOR_VERSION,
                acceptancePath: 'chatService.chat/non-sse',
                questionId: question.id,
            },
        },
    });
    const startedAt = performance.now();
    const result = await chat(
        question.prompt,
        'MANUAL',
        fixture.companyId,
        userId,
        {
            conversationId: conversation.id,
            facilityId,
            topK: 5,
            maxContextLength: PROVIDER_CONTEXT_LENGTH,
            abortSignal: signal,
        },
    );
    const endToEndMs = performance.now() - startedAt;
    if (signal.aborted) throw signal.reason;
    const tokenValues = [
        result.tokensUsed.prompt,
        result.tokensUsed.completion,
        result.tokensUsed.total,
    ];
    if (
        result.conversationId !== conversation.id
        || !Number.isFinite(result.confidence)
        || result.confidence < 0
        || result.confidence > 1
        || tokenValues.some(value =>
            !Number.isSafeInteger(value) || value < 0
        )
        || result.tokensUsed.total < result.tokensUsed.prompt
        || result.tokensUsed.total < result.tokensUsed.completion
        || result.tokensUsed.total
            > result.tokensUsed.prompt + result.tokensUsed.completion
        || result.tokensUsed.prompt + result.tokensUsed.completion
            - result.tokensUsed.total > 1
    ) {
        throw new Error('Product chat returned an invalid completion contract');
    }
    const observation = buildProductChatEvaluationObservation({
        questionId: question.id,
        content: result.content,
        ...(result.code === 'INSUFFICIENT_EVIDENCE'
            ? { code: result.code }
            : {}),
        sources: result.sources,
        endToEndMs,
    });
    const persisted = await prisma.ragConversation.findFirst({
        where: {
            id: conversation.id,
            companyId: fixture.companyId,
            userId,
            facilityId,
            chatbotType: 'MANUAL',
        },
    });
    const messages = Array.isArray(persisted?.messages)
        ? persisted.messages
        : [];
    const userMessage = messages[0] && typeof messages[0] === 'object'
        ? messages[0] as Record<string, unknown>
        : {};
    const assistantMessage = messages[1] && typeof messages[1] === 'object'
        ? messages[1] as Record<string, unknown>
        : {};
    const persistedSources = assistantMessage.sources;
    if (
        !persisted
        || persisted.chatbotType !== 'MANUAL'
        || persisted.companyId !== fixture.companyId
        || persisted.facilityId !== facilityId
        || persisted.userId !== userId
        || messages.length !== 2
        || userMessage.role !== 'user'
        || userMessage.content !== question.prompt
        || assistantMessage.role !== 'assistant'
        || assistantMessage.content !== result.content
        || !productChatSourcesPersistedExactly(
            result.sources,
            persistedSources,
        )
    ) {
        throw new Error('Product chat conversation persistence attestation failed');
    }

    return {
        observation,
        receipt: {
            questionId: question.id,
            pathInvoked: true,
            service: 'chatService.chat',
            transport: 'non-sse',
            chatbotType: 'MANUAL',
            actorFacilityAuthorized: true,
            tenantScoped: productTenantIsolationCanaryReady(
                tenantIsolationAttestation,
            ),
            tenantScopeCanaryFingerprintSha256:
                tenantIsolationAttestation.canaryFingerprintSha256,
            conversationPersisted: true,
            assistantTypeVerified: true,
            citationSchemaVerified: true,
            persistedMessageCount: messages.length,
            providerCompleted: result.tokensUsed.total > 0,
        },
    };
}

async function databaseCleanupCounts(
    prisma: PrismaClient,
    companyId: string,
): Promise<Record<string, number>> {
    const embeddings = await prisma.$queryRawUnsafe<Array<{ count: bigint }>>(
        'SELECT COUNT(*)::bigint AS count FROM document_embeddings WHERE "companyId" = $1',
        companyId,
    );
    const conversationMessages = await prisma.$queryRawUnsafe<
        Array<{ count: bigint }>
    >(
        `SELECT COALESCE(SUM(jsonb_array_length(messages)), 0)::bigint AS count
         FROM rag_conversations
         WHERE "companyId" = $1`,
        companyId,
    );
    return {
        documentEmbeddings: Number(embeddings[0]?.count ?? 0),
        documents: await prisma.document.count({ where: { companyId } }),
        conversations: await prisma.ragConversation.count({ where: { companyId } }),
        conversationMessages: Number(conversationMessages[0]?.count ?? 0),
        aiCostLogs: await prisma.aiCostLog.count({ where: { companyId } }),
        aiUsageQuotas: await prisma.aiUsageQuota.count({ where: { companyId } }),
        usageMeteringBuckets: await prisma.usageMeteringBucket.count({ where: { companyId } }),
        facilityAssignments: await prisma.facilityAssignment.count({ where: { companyId } }),
        users: await prisma.user.count({ where: { companyId } }),
        facilities: await prisma.facility.count({ where: { companyId } }),
        facilityTypes: await prisma.facilityType.count({ where: { companyId } }),
        companies: await prisma.company.count({ where: { id: companyId } }),
    };
}

function emptyDatabaseCleanupCounts(): Record<string, number> {
    return {
        documentEmbeddings: 0,
        documents: 0,
        conversations: 0,
        conversationMessages: 0,
        aiCostLogs: 0,
        aiUsageQuotas: 0,
        usageMeteringBuckets: 0,
        facilityAssignments: 0,
        users: 0,
        facilities: 0,
        facilityTypes: 0,
        companies: 0,
    };
}

function aggregateDatabaseCleanupCounts(
    ...counts: Array<Record<string, number>>
): Record<string, number> {
    const aggregate = emptyDatabaseCleanupCounts();
    for (const tenantCounts of counts) {
        for (const [key, value] of Object.entries(tenantCounts)) {
            aggregate[key] = (aggregate[key] ?? 0) + value;
        }
    }
    return aggregate;
}

async function cleanupWorker(
    prisma: PrismaClient,
    redis: Redis,
    ownership: DisposableFixtureOwnership,
    redisPrefix: string,
    pdfDirectoryProof: SecureDirectoryProof | undefined,
    unprovenPdfDirectory: string,
): Promise<WorkerCleanupReceipt> {
    const companyIds = [
        ownership.primaryCompanyId,
        ownership.foreignCompanyId,
    ].filter((companyId): companyId is string => Boolean(companyId));
    if (companyIds.length > 0) {
        await prisma.$transaction(async transaction => {
            for (const companyId of new Set(companyIds)) {
                await transaction.$executeRawUnsafe(
                    'DELETE FROM document_embeddings WHERE "companyId" = $1',
                    companyId,
                );
                await transaction.document.deleteMany({ where: { companyId } });
                await transaction.ragConversation.deleteMany({ where: { companyId } });
                await transaction.aiCostLog.deleteMany({ where: { companyId } });
                await transaction.aiUsageQuota.deleteMany({ where: { companyId } });
                await transaction.usageMeteringBucket.deleteMany({ where: { companyId } });
                await transaction.facilityAssignment.deleteMany({ where: { companyId } });
                await transaction.user.deleteMany({ where: { companyId } });
                await transaction.facility.deleteMany({ where: { companyId } });
                await transaction.facilityType.deleteMany({ where: { companyId } });
                await transaction.company.deleteMany({ where: { id: companyId } });
            }
        }, { timeout: 120_000 });
    }
    const ownedRedisKeys: string[] = [];
    let cursor = '0';
    do {
        const [nextCursor, keys] = await redis.scan(
            cursor,
            'MATCH',
            `${redisPrefix}*`,
            'COUNT',
            100,
        );
        cursor = nextCursor;
        ownedRedisKeys.push(...keys);
    } while (cursor !== '0');
    if (ownedRedisKeys.length > 0) await redis.del(...ownedRedisKeys);
    if (pdfDirectoryProof) {
        await secureRemoveOwnedDirectory(pdfDirectoryProof);
    }
    const primaryCounts = ownership.primaryCompanyId
        ? await databaseCleanupCounts(prisma, ownership.primaryCompanyId)
        : emptyDatabaseCleanupCounts();
    const foreignCounts = ownership.foreignCompanyId
        ? await databaseCleanupCounts(prisma, ownership.foreignCompanyId)
        : emptyDatabaseCleanupCounts();
    const counts = aggregateDatabaseCleanupCounts(
        primaryCounts,
        foreignCounts,
    );
    const remainingRedis: string[] = [];
    cursor = '0';
    do {
        const [nextCursor, keys] = await redis.scan(
            cursor,
            'MATCH',
            `${redisPrefix}*`,
            'COUNT',
            100,
        );
        cursor = nextCursor;
        remainingRedis.push(...keys);
    } while (cursor !== '0');
    const pdfExists = await lstat(unprovenPdfDirectory)
        .then(() => 1)
        .catch(() => 0);
    return {
        databaseOwnedRows: counts,
        databaseOwnedRowsByTenant: {
            primary: primaryCounts,
            foreign: foreignCounts,
        },
        redisOwnedKeys: remainingRedis.length,
        tempDownloads: pdfExists,
        uploadedFiles: pdfExists,
        conversationsAndMessages:
            counts.conversations + counts.conversationMessages,
        aiUsageAndCostRows: counts.aiCostLogs
            + counts.aiUsageQuotas
            + counts.usageMeteringBuckets,
        bullMqOwnedKeys: remainingRedis.filter(key => key.includes('bull')).length,
        fixtureCompanies: counts.companies,
        fixtureFacilities: counts.facilities,
        fixtureUsers: counts.users,
    };
}

async function runWorker(): Promise<void> {
    const { getAIConfig, getModelInfo } = await import('../src/config/aiConfig');
    const aiConfig = getAIConfig();
    const evaluationLimits = validateManualEvaluationAiConfig(
        aiConfig,
        process.env,
    );
    const runtime = await assertWorkerRuntime();
    const repositoryRoot = path.resolve(__dirname, '../..');
    const artifactDirectoryProof = await proveExternalAiQualityArtifactDirectory(
        repositoryRoot,
        runtime.artifactDirectory,
        'RAG evaluator artifact directory',
    );
    const { PrismaClient: RuntimePrismaClient } = await import('@prisma/client');
    const prisma = new RuntimePrismaClient();
    const redis = new Redis(runtime.redisUrl.toString(), {
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
    });
    const redisPrefix = `neryth-rag-eval:${runtime.runNonce}:`;
    const fixtureOwnership: DisposableFixtureOwnership = {};
    let workerCleanup: WorkerCleanupReceipt | undefined;
    let pdfDirectoryProof: SecureDirectoryProof | undefined;
    let activeEmbeddingTelemetry: {
        manualId: ManualCorpusId;
        telemetry: EvaluationEmbeddingTelemetry;
    } | undefined;
    const workerAbortController = new AbortController();
    const abortWorkerFromSigint = () => workerAbortController.abort(
        new Error('RAG evaluator interrupted by SIGINT'),
    );
    const abortWorkerFromSigterm = () => workerAbortController.abort(
        new Error('RAG evaluator interrupted by SIGTERM'),
    );
    process.on('SIGINT', abortWorkerFromSigint);
    process.on('SIGTERM', abortWorkerFromSigterm);
    let stage = 'runtime-attestation';
    try {
        pdfDirectoryProof = process.env.NERYTH_AI_EVAL_TRUSTED_RUNNER === '1'
            ? await secureCreateOwnedDirectory(os.tmpdir(), runtime.pdfDirectory)
            : await secureCreateOwnedDirectory(repositoryRoot, runtime.pdfDirectory);
        await assertDatabaseRuntime(prisma);
        await redis.connect();
        if ((await redis.dbsize()) !== 0) {
            throw new Error('Disposable RAG evaluation Redis database is not empty');
        }
        await redis.set(`${redisPrefix}ownership`, '1', 'EX', 3600);
        stage = 'fixture-creation';
        const fixture = await createDisposableFixture(
            prisma,
            runtime.runNonce,
            fixtureOwnership,
        );
        stage = 'facility-authorization-proof';
        const isolationAuthorization = await assertIsolationAuthorization(prisma, fixture);
        stage = 'corpus-ingestion';
        const ingestions = await ingestCorpus(
            prisma,
            fixture,
            aiConfig,
            evaluationLimits,
            pdfDirectoryProof,
            runtime.seedPdfDirectory,
            currentStage => {
                stage = currentStage;
            },
            (manualId, telemetry) => {
                activeEmbeddingTelemetry = { manualId, telemetry };
            },
            workerAbortController.signal,
        );
        stage = 'product-chat-tenant-isolation-canary';
        const tenantIsolationAttestation =
            await evaluateProductTenantIsolationCanary(
                prisma,
                fixture,
                workerAbortController.signal,
            );
        if (!productTenantIsolationCanaryReady(tenantIsolationAttestation)) {
            throw new Error('Product chat tenant-isolation canary failed');
        }
        const observations: EvaluationObservation[] = [];
        for (const question of MANUAL_EVALUATION_QUESTIONS) {
            stage = `question:${question.id}`;
            observations.push(await evaluateQuestion(question, fixture));
        }
        stage = 'deterministic-scoring';
        const report = scoreRagEvaluation(ingestions, observations);
        const isolationObservation = observations.find(observation =>
            observation.questionId === 'isolation-cummins-fault-history'
        );
        const isolationScore = report.questions.find(score =>
            score.questionId === 'isolation-cummins-fault-history'
        );
        if (
            !isolationObservation
            || isolationObservation.rawScopedCandidates?.length !== 0
            || isolationObservation.assembledSources.length !== 0
            || isolationScore?.abstentionCorrect !== true
        ) {
            throw new Error('Facility-isolation retrieval/abstention assertion failed');
        }
        const productQuestions = RAG_PRODUCT_CHAT_QUESTION_IDS.map(questionId => {
            const question = MANUAL_EVALUATION_QUESTIONS.find(candidate =>
                candidate.id === questionId
            );
            if (!question) {
                throw new Error(`Missing product chat question: ${questionId}`);
            }
            return question;
        });
        const productObservations: EvaluationObservation[] = [];
        const productReceipts: ProductChatPathReceipt[] = [];
        for (const question of productQuestions) {
            stage = `product-chat:${question.id}`;
            const productResult = await evaluateProductChatQuestion(
                prisma,
                question,
                fixture,
                tenantIsolationAttestation,
                workerAbortController.signal,
            );
            productObservations.push(productResult.observation);
            productReceipts.push(productResult.receipt);
        }
        stage = 'product-chat-scoring';
        const productChatAcceptance = scoreProductChatAcceptance(
            ingestions,
            productObservations,
            productReceipts,
            undefined,
            tenantIsolationAttestation,
        );
        const productIsolationObservation = productObservations.find(
            observation =>
                observation.questionId === 'isolation-cummins-fault-history',
        );
        if (
            !productIsolationObservation
            || productIsolationObservation.assembledSources.length !== 0
            || productIsolationObservation.citations.length !== 0
            || productIsolationObservation.code !== 'INSUFFICIENT_EVIDENCE'
        ) {
            throw new Error('Product chat facility-isolation assertion failed');
        }
        const modelInfo = getModelInfo(aiConfig);
        const provenance: EvaluationProvenance = {
            schemaVersion: 2,
            evaluatorVersion: RAG_EVALUATOR_VERSION,
            scorerHash: RAG_EVALUATOR_RULESET_HASH,
            runNonce: runtime.runNonce,
            provider: 'openai',
            chatModel: modelInfo.chatModel,
            embeddingModel: modelInfo.embeddingModel,
            embeddingDimensions: modelInfo.dimensions,
            corpusRetrievedAt: MANUAL_CORPUS_RETRIEVED_AT,
            chunking: {
                targetSize: EMBEDDING_CHUNK_SIZE,
                overlap: EMBEDDING_CHUNK_OVERLAP,
                providerContextLength: PROVIDER_CONTEXT_LENGTH,
            },
            runtime: {
                requestTimeoutMs: AI_QUALITY_MODEL_CONTRACT.requestTimeoutMs,
                maxAttempts: AI_QUALITY_MODEL_CONTRACT.maxAttempts,
            },
            configurationSource: {
                provider: 'forced-by-evaluator',
                models: 'aiConfig-default-or-explicit-openai-env',
                dimensions: 'aiConfig-validated',
                corpus: 'checksum-pinned-official-download',
                seedMode: runtime.seedPdfDirectory
                    ? 'explicit-preverified-local-seed'
                    : 'official-download',
            },
        };
        const scoreById = new Map(report.questions.map(score => [score.questionId, score]));
        const evidence = observations.map(observation => {
            const sanitized = sanitizeObservationEvidence(observation);
            return {
                questionId: observation.questionId,
                answer: observation.answer,
                code: observation.code,
                ...sanitized,
                citations: observation.citations.map(citation => ({
                    sourceId: citation.sourceId,
                    sourceDocument: citation.sourceDocument,
                    pageNumber: citation.pageNumber,
                    pageStart: citation.pageStart,
                    pageEnd: citation.pageEnd,
                })),
                durationsMs: observation.durationsMs,
                score: scoreById.get(observation.questionId),
            };
        });
        const productScoreById = new Map(
            productChatAcceptance.questions.map(score => [
                score.questionId,
                score,
            ]),
        );
        const productReceiptById = new Map(productReceipts.map(receipt => [
            receipt.questionId,
            receipt,
        ]));
        const productEvidence = productObservations.map(observation => {
            const sanitized = sanitizeObservationEvidence(observation);
            return {
                questionId: observation.questionId,
                answer: observation.answer,
                code: observation.code,
                ...sanitized,
                citations: observation.citations.map(citation => ({
                    sourceId: citation.sourceId,
                    sourceDocument: citation.sourceDocument,
                    pageNumber: citation.pageNumber,
                    pageStart: citation.pageStart,
                    pageEnd: citation.pageEnd,
                })),
                durationsMs: observation.durationsMs,
                pathReceipt: productReceiptById.get(observation.questionId),
                score: productScoreById.get(observation.questionId),
            };
        });
        const evaluationReportArtifact = {
            rights: MANUAL_CORPUS_RIGHTS_NOTE,
            provenance,
            isolationAuthorization,
            tenantIsolationAttestation,
            report,
            productChatAcceptance,
        };
        const evaluationReportBytes = serializeJsonArtifact(
            evaluationReportArtifact,
        );
        const questionEvidenceBytes = serializeJsonArtifact(evidence);
        const productEvidenceBytes = serializeJsonArtifact(productEvidence);
        const evidenceFiles = {
            'evaluation-report.json': sha256Bytes(evaluationReportBytes),
            'question-evidence.json': sha256Bytes(questionEvidenceBytes),
            'product-chat-evidence.json': sha256Bytes(productEvidenceBytes),
        } satisfies AiQualityReleaseArtifact['evidenceFiles'];
        const sourceFiles = await hashAiQualitySourceFiles(repositoryRoot);
        const qualityGateArtifact = buildAiQualityReleaseArtifact(
            report,
            productChatAcceptance,
            productObservations,
            ingestions,
            observations,
            {
                run: { nonce: runtime.runNonce },
                modelConfig: AI_QUALITY_MODEL_CONTRACT,
                sourceFiles,
                evidenceFiles,
            },
        );
        const qualityGateResult = assessAiQualityReleaseArtifact(
            qualityGateArtifact,
        );
        await secureAtomicWriteFile(
            artifactDirectoryProof,
            'evaluation-report.json',
            evaluationReportBytes,
        );
        await secureAtomicWriteFile(
            artifactDirectoryProof,
            'question-evidence.json',
            questionEvidenceBytes,
        );
        await secureAtomicWriteFile(
            artifactDirectoryProof,
            'product-chat-evidence.json',
            productEvidenceBytes,
        );
        await writeSecureJson(
            artifactDirectoryProof,
            'ai-quality-gate-evidence.json',
            qualityGateArtifact,
        );
        process.stdout.write(`${JSON.stringify({
            report: 'evaluation-report.json',
            evidence: 'question-evidence.json',
            productChatEvidence: 'product-chat-evidence.json',
            functionalReady: report.thresholds.functionalReady,
            performanceReady: report.thresholds.performanceReady,
            productChatAccepted:
                productChatAcceptance.thresholds.accepted,
            qualityGate: qualityGateResult.status,
        })}\n`);
        if (qualityGateResult.status !== 'pass') {
            throw new Error(
                `AI quality gate failed: ${qualityGateResult.reasons.join(',')}`,
            );
        }
    } catch (error) {
        const errorRecord = error && typeof error === 'object'
            ? error as Record<string, unknown>
            : {};
        const candidateCode = typeof errorRecord.code === 'string'
            && /^[A-Z0-9_]{2,64}$/.test(errorRecord.code)
            ? errorRecord.code
            : undefined;
        const metadata = errorRecord.meta && typeof errorRecord.meta === 'object'
            ? errorRecord.meta as Record<string, unknown>
            : {};
        const databaseCode = typeof metadata.code === 'string'
            && /^[A-Z0-9]{5}$/.test(metadata.code)
            ? metadata.code
            : undefined;
        const databaseMessage = typeof metadata.message === 'string'
            ? metadata.message
            : '';
        const databaseColumnMatch = /null value in column "([A-Za-z0-9_]+)"/.exec(
            databaseMessage,
        );
        await writeSecureJson(artifactDirectoryProof, 'worker-failure.json', {
            stage,
            errorName: error instanceof Error ? error.name : 'UnknownError',
            ...(candidateCode ? { errorCode: candidateCode } : {}),
            ...(databaseCode ? { databaseCode } : {}),
            ...(databaseColumnMatch ? { databaseColumn: databaseColumnMatch[1] } : {}),
            ...(activeEmbeddingTelemetry
                ? { embeddingTelemetry: activeEmbeddingTelemetry }
                : {}),
        });
        if (workerAbortController.signal.aborted) {
            throw workerAbortController.signal.reason;
        }
        throw new Error(`Official-manual evaluator worker failed at ${stage}`);
    } finally {
        try {
            workerCleanup = await cleanupWorker(
                prisma,
                redis,
                fixtureOwnership,
                redisPrefix,
                pdfDirectoryProof,
                runtime.pdfDirectory,
            );
            await secureAtomicWriteFile(
                artifactDirectoryProof,
                'worker-cleanup-receipt.json',
                serializeCanonicalJsonArtifact(workerCleanup),
            );
        } finally {
            process.removeListener('SIGINT', abortWorkerFromSigint);
            process.removeListener('SIGTERM', abortWorkerFromSigterm);
            redis.disconnect();
            await prisma.$disconnect();
            const databaseModule = await import('../src/config/database');
            await databaseModule.prisma.$disconnect();
        }
    }
}

function parseRuntimeCoordinates(value: string): RuntimeCoordinates {
    const fields = value.trim().split('\t');
    if (fields.length !== 12) throw new Error('Guarded runtime recovery returned an invalid tuple');
    const postgresPort = Number(fields[2]);
    const redisPort = Number(fields[8]);
    if (!Number.isInteger(postgresPort) || !Number.isInteger(redisPort)) {
        throw new Error('Guarded runtime recovery returned invalid ports');
    }
    return {
        postgresId: fields[0],
        postgresName: fields[1],
        postgresPort,
        postgresUser: fields[3],
        postgresPassword: fields[4],
        postgresDatabase: fields[5],
        redisId: fields[6],
        redisName: fields[7],
        redisPort,
        label: fields[9],
        postgresVolume: fields[10],
        redisVolume: fields[11],
    };
}

async function portIsFree(port: number): Promise<boolean> {
    return new Promise(resolve => {
        const server = net.createServer();
        server.once('error', () => resolve(false));
        server.listen(port, '127.0.0.1', () => {
            server.close(() => resolve(true));
        });
    });
}

async function dockerObjectExists(
    kind: 'container' | 'volume',
    value: string,
    trackedPids?: Set<number>,
): Promise<boolean> {
    try {
        await executeFile('docker', kind === 'container'
            ? ['inspect', value]
            : ['volume', 'inspect', value], {}, trackedPids);
        return true;
    } catch {
        return false;
    }
}

interface ExecuteFileOptions {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    timeout?: number;
    maxBuffer?: number;
    signal?: AbortSignal;
}

interface ExecuteFileResult {
    stdout: string;
    stderr: string;
}

function executeFile(
    file: string,
    args: readonly string[],
    options: ExecuteFileOptions = {},
    trackedPids?: Set<number>,
): Promise<ExecuteFileResult> {
    return new Promise((resolve, reject) => {
        const child = execFile(file, [...args], {
            ...options,
            encoding: 'utf8',
        }, (error, stdout, stderr) => {
            if (error) {
                reject(error);
                return;
            }
            resolve({ stdout, stderr });
        });
        if (child.pid !== undefined) trackedPids?.add(child.pid);
    });
}

async function processIsAlive(pid: number): Promise<boolean> {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

async function countLiveProcesses(pids: Iterable<number>): Promise<number> {
    let remaining = [...pids];
    for (let attempt = 0; attempt < 10 && remaining.length > 0; attempt += 1) {
        remaining = (await Promise.all(remaining.map(async pid => ({
            pid,
            alive: await processIsAlive(pid),
        })))).filter(result => result.alive).map(result => result.pid);
        if (remaining.length > 0) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    }
    return remaining.length;
}

export const runWithSignalCleanup = runWithRagSignalCleanup;

function parseRuntimeJournal(value: string): RuntimeCoordinates {
    const record = JSON.parse(value) as Record<string, unknown>;
    const tuple = [
        record.postgresId,
        record.postgresName,
        record.postgresPort,
        record.postgresUser,
        record.postgresPassword,
        record.postgresDatabase,
        record.redisId,
        record.redisName,
        record.redisPort,
        record.label,
        record.postgresVolume,
        record.redisVolume,
    ];
    return parseRuntimeCoordinates(tuple.join('\t'));
}

async function journalContainsOwnership(journalPath: string): Promise<boolean> {
    return readFile(journalPath, 'utf8')
        .then(value => value.trim().length > 0)
        .catch(() => false);
}

interface DisposableEnvironmentOptions {
    sourceEnvironment: NodeJS.ProcessEnv;
    ownershipProofPath: string;
    journalPath: string;
    ownershipToken: string;
    seedPdfDirectory?: string;
}

export function disposableEnvironment(
    coordinates: RuntimeCoordinates,
    runNonce: string,
    artifactDirectory: string,
    pdfDirectory: string,
    options: DisposableEnvironmentOptions,
): NodeJS.ProcessEnv {
    return buildRagWorkerEnvironment({
        coordinates,
        sourceEnvironment: options.sourceEnvironment,
        runNonce,
        artifactDirectory,
        pdfDirectory,
        ownershipProofPath: options.ownershipProofPath,
        journalPath: options.journalPath,
        ownershipToken: options.ownershipToken,
        seedPdfDirectory: options.seedPdfDirectory,
    });
}

async function runParent(): Promise<void> {
    assertParentRuntime();
    const { getAIConfig } = await import('../src/config/aiConfig');
    validateManualEvaluationAiConfig(getAIConfig(), process.env);
    const candidateSha = cliOption('--expected-sha');
    if (!candidateSha || !TRUSTED_EXACT_COMMIT_SHA_PATTERN.test(candidateSha)) {
        throw new Error('Evaluator --expected-sha must be lowercase 40-hex');
    }
    const repositoryRoot = path.resolve(__dirname, '../..');
    await assertTrustedExactCleanGitState(repositoryRoot, candidateSha);
    const backendRoot = path.join(repositoryRoot, 'backend');
    const bootstrapScript = path.join(repositoryRoot, 'scripts/guarded-runtime-bootstrap.cjs');
    const runtimeDirectoryProof = await secureCreateOwnedDirectory(
        os.tmpdir(),
        path.join(
            os.tmpdir(),
            `neryth-rag-eval-runtime-${randomBytes(12).toString('hex')}`,
        ),
    );
    const runtimeDirectory = runtimeDirectoryProof.directoryPath;
    await chmod(runtimeDirectory, 0o700);
    const journalPath = path.join(runtimeDirectory, 'runtime.json');
    await secureAtomicWriteFile(
        runtimeDirectoryProof,
        'runtime.json',
        Buffer.alloc(0),
    );
    const runNonce = randomBytes(16).toString('hex');
    const ownershipToken = randomBytes(32).toString('hex');
    const ownershipProofPath = path.join(runtimeDirectory, 'worker-ownership.json');
    const artifactRoot = await resolveExternalAiQualityArtifactRoot(repositoryRoot);
    const requestedArtifactDirectory = path.join(
        artifactRoot,
        `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(4).toString('hex')}`,
    );
    const artifactDirectoryProof = await secureCreateOwnedDirectory(
        artifactRoot,
        requestedArtifactDirectory,
    );
    await assertOwnerOnlyAiQualityDirectory(
        artifactDirectoryProof.directoryPath,
        'RAG evaluator artifact directory',
    );
    const artifactDirectory = artifactDirectoryProof.directoryPath;
    const pdfDirectory = path.join(repositoryRoot, 'tmp', 'pdfs', 'evaluation', runNonce);
    let coordinates: RuntimeCoordinates | undefined;
    let inspectionCoordinates: RuntimeCoordinates | undefined;
    let childFailed = false;
    let workerStarted = false;
    let cleanupZeroOwned = false;
    const trackedPids = new Set<number>();
    const runtimeControlEnv = bootstrapEnvironment(process.env);
    const seedPdfDirectory = process.env.NERYTH_RAG_EVAL_USE_SEED_CACHE === SEED_CACHE_ACK
        ? requireEnvironment('NERYTH_RAG_EVAL_SEED_PDF_DIR')
        : undefined;
    await runWithSignalCleanup(async signal => {
        await executeFile(
            process.execPath,
            [bootstrapScript, 'create', journalPath],
            {
                cwd: repositoryRoot,
                env: runtimeControlEnv,
                timeout: RUNTIME_COMMAND_TIMEOUT_MS,
                maxBuffer: 2 * 1024 * 1024,
                signal,
            },
            trackedPids,
        );
        inspectionCoordinates = parseRuntimeJournal(await readFile(journalPath, 'utf8'));
        const recovered = await executeFile(
            process.execPath,
            [bootstrapScript, 'recover', journalPath],
            {
                cwd: repositoryRoot,
                env: runtimeControlEnv,
                timeout: 30_000,
                maxBuffer: 2 * 1024 * 1024,
                signal,
            },
            trackedPids,
        );
        coordinates = parseRuntimeCoordinates(recovered.stdout);
        await writeSecureJson(runtimeDirectoryProof, 'worker-ownership.json', {
            schemaVersion: 1,
            runNonce,
            journalPath,
            tokenSha256: createHash('sha256').update(ownershipToken).digest('hex'),
        });
        const workerEnv = disposableEnvironment(
            coordinates,
            runNonce,
            artifactDirectory,
            pdfDirectory,
            {
                sourceEnvironment: process.env,
                ownershipProofPath,
                journalPath,
                ownershipToken,
                seedPdfDirectory,
            },
        );
        const migrationEnv = buildRagMigrationEnvironment({
            coordinates,
            sourceEnvironment: process.env,
        });
        await executeFile(
            path.join(backendRoot, 'node_modules/.bin/prisma'),
            ['migrate', 'deploy'],
            {
                cwd: backendRoot,
                env: migrationEnv,
                timeout: RUNTIME_COMMAND_TIMEOUT_MS,
                maxBuffer: 10 * 1024 * 1024,
                signal,
            },
            trackedPids,
        );
        try {
            workerStarted = true;
            const child = await executeFile(
                process.execPath,
                [
                    '-r',
                    'ts-node/register/transpile-only',
                    path.join(backendRoot, 'scripts/run-manual-rag-eval.ts'),
                    '--worker',
                ],
                {
                    cwd: backendRoot,
                    env: workerEnv,
                    timeout: RUNTIME_COMMAND_TIMEOUT_MS,
                    maxBuffer: 10 * 1024 * 1024,
                    signal,
                },
                trackedPids,
            );
            process.stdout.write(child.stdout);
        } catch {
            childFailed = true;
        }
    }, async () => {
        let cleanupFailed = false;
        if (await journalContainsOwnership(journalPath)) {
            try {
                await executeFile(
                    process.execPath,
                    [bootstrapScript, 'cleanup', journalPath],
                    {
                        cwd: repositoryRoot,
                        env: runtimeControlEnv,
                        timeout: RUNTIME_COMMAND_TIMEOUT_MS,
                        maxBuffer: 2 * 1024 * 1024,
                    },
                    trackedPids,
                );
            } catch {
                cleanupFailed = true;
            }
        }
        const workerReceipt = await secureReadFile(
            artifactDirectoryProof,
            'worker-cleanup-receipt.json',
        )
            .then(value => JSON.parse(value.toString('utf8')) as WorkerCleanupReceipt)
            .catch((): WorkerCleanupReceipt => workerStarted
                ? {
                    databaseOwnedRows: { unknown: 1 },
                    databaseOwnedRowsByTenant: {
                        primary: { unknown: 1 },
                        foreign: { unknown: 1 },
                    },
                    redisOwnedKeys: 1,
                    tempDownloads: 1,
                    uploadedFiles: 1,
                    conversationsAndMessages: 1,
                    aiUsageAndCostRows: 1,
                    bullMqOwnedKeys: 1,
                    fixtureCompanies: 1,
                    fixtureFacilities: 1,
                    fixtureUsers: 1,
                }
                : {
                    databaseOwnedRows: {},
                    databaseOwnedRowsByTenant: {
                        primary: {},
                        foreign: {},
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
                });
        const owned = coordinates ?? inspectionCoordinates;
        const containers = owned
            ? Number(await dockerObjectExists('container', owned.postgresId, trackedPids))
                + Number(await dockerObjectExists('container', owned.redisId, trackedPids))
            : 1;
        const volumes = owned
            ? Number(await dockerObjectExists('volume', owned.postgresVolume, trackedPids))
                + Number(await dockerObjectExists('volume', owned.redisVolume, trackedPids))
            : 1;
        const boundPorts = owned
            ? Number(!(await portIsFree(owned.postgresPort)))
                + Number(!(await portIsFree(owned.redisPort)))
            : 1;
        if (!cleanupFailed) {
            await secureRemoveOwnedDirectory(runtimeDirectoryProof);
        }
        const temporarySecrets = await lstat(runtimeDirectory)
            .then(() => 1)
            .catch(() => 0);
        const evaluatorProcesses = await countLiveProcesses(trackedPids);
        const finalReceipt: FinalCleanupReceipt = {
            ...workerReceipt,
            containers,
            volumes,
            networks: 0,
            boundPorts,
            evaluatorProcesses,
            temporarySecrets,
            completedAt: new Date().toISOString(),
        };
        await secureAtomicWriteFile(
            artifactDirectoryProof,
            'cleanup-receipt.json',
            serializeCanonicalJsonArtifact(finalReceipt),
        );
        const nonZero = [
            ...Object.values(finalReceipt.databaseOwnedRows),
            ...Object.values(
                finalReceipt.databaseOwnedRowsByTenant.primary,
            ),
            ...Object.values(
                finalReceipt.databaseOwnedRowsByTenant.foreign,
            ),
            finalReceipt.redisOwnedKeys,
            finalReceipt.tempDownloads,
            finalReceipt.uploadedFiles,
            finalReceipt.conversationsAndMessages,
            finalReceipt.aiUsageAndCostRows,
            finalReceipt.bullMqOwnedKeys,
            finalReceipt.fixtureCompanies,
            finalReceipt.fixtureFacilities,
            finalReceipt.fixtureUsers,
            finalReceipt.containers,
            finalReceipt.volumes,
            finalReceipt.networks,
            finalReceipt.boundPorts,
            finalReceipt.evaluatorProcesses,
            finalReceipt.temporarySecrets,
        ].some(value => value !== 0);
        process.stdout.write(`${JSON.stringify({
            artifacts: artifactDirectory,
            cleanupReceipt: 'cleanup-receipt.json',
            cleanupZeroOwned: !nonZero,
        })}\n`);
        cleanupZeroOwned = !nonZero;
        if (cleanupFailed || !cleanupZeroOwned) {
            throw new Error('Official-manual evaluator cleanup did not prove zero owned resources');
        }
        if (!childFailed) {
            await assertTrustedExactCleanGitState(repositoryRoot, candidateSha);
            const releaseAttestation = await buildAiQualityReleaseAttestation(
                repositoryRoot,
                artifactDirectoryProof,
                runNonce,
                candidateSha,
            );
            await assertTrustedExactCleanGitState(repositoryRoot, candidateSha);
            await writeSecureJson(
                artifactDirectoryProof,
                'ai-quality-release-attestation.json',
                releaseAttestation,
            );
        }
    });
    if (childFailed) {
        throw new Error('Official-manual evaluator worker failed; inspect sanitized artifacts');
    }
}

interface SanitizedEvidenceRecord {
    questionId: string;
    answer: string;
    code?: string;
    /** R4 and older assembled-source field. */
    retrieval?: Array<Omit<EvaluationRetrievedChunk, 'content'>>;
    /** A0 provider-visible assembled-source field. */
    assembledSources?: Array<Omit<EvaluationRetrievedChunk, 'content'>>;
    citations: Array<Omit<EvaluationCitation, 'content'>>;
    durationsMs: EvaluationObservation['durationsMs'];
    score?: EvaluationQuestionScore;
}

async function runOfflineRescore(artifactArgument: string | undefined): Promise<void> {
    if (!artifactArgument) {
        throw new Error('Offline rescore requires an artifact directory argument');
    }
    const repositoryRoot = path.resolve(__dirname, '../..');
    await assertLexicalPathOutsideSourceCheckout(
        repositoryRoot,
        artifactArgument,
        'Offline rescore artifact directory',
    );
    const artifactDirectoryProof = await proveExternalAiQualityArtifactDirectory(
        repositoryRoot,
        artifactArgument,
        'Offline rescore artifact directory',
    );
    const artifactDirectory = artifactDirectoryProof.directoryPath;
    const reportRaw = (
        await secureReadFile(artifactDirectoryProof, 'evaluation-report.json')
    ).toString('utf8');
    const evidenceRaw = (
        await secureReadFile(artifactDirectoryProof, 'question-evidence.json')
    ).toString('utf8');
    const evaluationReportSha256 = createHash('sha256').update(reportRaw).digest('hex');
    const questionEvidenceSha256 = createHash('sha256').update(evidenceRaw).digest('hex');
    const source = JSON.parse(reportRaw) as {
        rights?: unknown;
        provenance?: EvaluationProvenance;
        report?: ReturnType<typeof scoreRagEvaluation>;
    };
    const evidence = JSON.parse(evidenceRaw) as SanitizedEvidenceRecord[];
    if (!source.report || !Array.isArray(evidence)) {
        throw new Error('Offline rescore inputs have an invalid schema');
    }
    if (
        source.provenance === undefined
        && !VERIFIED_LEGACY_SOURCE_HASH_PAIRS.has(
            `${evaluationReportSha256}:${questionEvidenceSha256}`,
        )
    ) {
        throw new Error('Offline rescore refuses an unverified legacy source artifact');
    }
    const expectedQuestionIds = MANUAL_EVALUATION_QUESTIONS
        .map(question => question.id)
        .sort();
    const reportQuestionIds = source.report.questions
        .map(question => question.questionId)
        .sort();
    const evidenceQuestionIds = evidence
        .map(record => record.questionId)
        .sort();
    if (
        new Set(reportQuestionIds).size !== reportQuestionIds.length
        || new Set(evidenceQuestionIds).size !== evidenceQuestionIds.length
        || JSON.stringify(reportQuestionIds) !== JSON.stringify(expectedQuestionIds)
        || JSON.stringify(evidenceQuestionIds) !== JSON.stringify(expectedQuestionIds)
    ) {
        throw new Error('Offline rescore source question sets do not match the evaluator manifest');
    }
    const sourceScoreByQuestion = new Map(source.report.questions.map(score => [
        score.questionId,
        score,
    ]));
    for (const record of evidence) {
        const sourceScore = sourceScoreByQuestion.get(record.questionId);
        if (
            !sourceScore
            || !record.score
            || record.score.questionId !== record.questionId
            || typeof sourceScore.citationContextSubset !== 'boolean'
            || typeof record.score.citationContextSubset !== 'boolean'
            || record.score.citationContextSubset !== sourceScore.citationContextSubset
        ) {
            throw new Error(
                `Offline rescore source score mismatch for ${record.questionId}`,
            );
        }
    }
    const observations: EvaluationObservation[] = evidence.map(record => {
        return {
            questionId: record.questionId,
            answer: record.answer,
            code: record.code,
            rawScopedCandidates: null,
            assembledSources: (
                record.assembledSources ?? record.retrieval ?? []
            ).map(chunk => ({
                ...chunk,
                content: '',
            })),
            citations: record.citations.map(citation => ({
                ...citation,
                content: '',
            })),
            providerContext: '',
            evidenceAvailability: {
                rawCandidates: 'unverifiable',
                citationContent: 'unverifiable',
            },
            durationsMs: record.durationsMs,
        };
    });
    const rescored = scoreRagEvaluation(
        source.report.ingestion.results,
        observations,
        {
            generatedAt: new Date().toISOString(),
        },
    );
    rescored.questions = rescored.questions.map(score => ({
        ...score,
        citationContextSubset: sourceScoreByQuestion.get(score.questionId)
            ?.citationContextSubset ?? false,
    }));
    rescored.metrics.citations.contextSubsetRate = rescored.questions.reduce(
        (sum, score) => sum + Number(score.citationContextSubset),
        0,
    ) / rescored.questions.length;
    const legacyProvenance = {
        schemaVersion: 2,
        evaluatorVersion: 'unknown',
        scorerHash: 'unknown',
        provider: 'unknown',
        chatModel: 'unknown',
        embeddingModel: 'unknown',
        embeddingDimensions: null,
        provenanceStatus: 'unverified-source-artifact-predates-provenance',
        configurationSource: 'not present in immutable source artifact',
    } as const;
    const outputFile = `evaluation-rescore-${RAG_EVALUATOR_VERSION}.json`;
    await writeSecureJson(artifactDirectoryProof, outputFile, {
        schemaVersion: 2,
        artifactType: 'offline-rescore',
        source: {
            evaluationReport: 'evaluation-report.json',
            questionEvidence: 'question-evidence.json',
            evaluationReportSha256,
            questionEvidenceSha256,
            generatedAt: source.report.generatedAt,
        },
        sourceHashValidation: {
            status: source.provenance === undefined
                ? 'verified-known-legacy-source-pair'
                : 'content-hashes-recorded-and-question-set-cross-validated',
            questionSet: 'manifest-and-sanitized-evidence-match',
        },
        scorer: {
            version: RAG_EVALUATOR_VERSION,
            rulesetSha256: RAG_EVALUATOR_RULESET_HASH,
        },
        modelProvenance: source.provenance ?? legacyProvenance,
        metricProvenance: {
            rawScopedCandidates: {
                status: 'unverifiable',
                source: 'not present in sanitized legacy evidence',
                reason: [
                    'The legacy retrieval field contains assembled sources only.',
                    'A0 does not reinterpret it as raw scoped vector candidates.',
                ].join(' '),
            },
            factEvidenceCitations: {
                status: 'unverifiable',
                source: 'sanitized citation metadata',
                reason: [
                    'The legacy artifact omits citation content.',
                    'A0 requires both a verified fact page and its content marker.',
                ].join(' '),
            },
            citationContextSubset: {
                status: 'not-rescored',
                source: 'evaluation-report.json',
                reason: 'sanitized evidence omits the raw provider-visible context',
                sourceReportSha256: evaluationReportSha256,
            },
        },
        rights: source.rights ?? MANUAL_CORPUS_RIGHTS_NOTE,
        report: rescored,
    }, { allowReplace: true });
    process.stdout.write(`${JSON.stringify({
        artifact: path.join(artifactDirectory, outputFile),
        functionalReady: rescored.thresholds.functionalReady,
        performanceReady: rescored.thresholds.performanceReady,
    })}\n`);
}

async function runAiQualityGate(
    artifactArgument: string | undefined,
    expectedSha: string | undefined,
    signaturePath: string | undefined,
): Promise<void> {
    if (!artifactArgument) {
        throw new Error('AI quality gate requires an evaluator artifact directory');
    }
    if (!expectedSha || !TRUSTED_EXACT_COMMIT_SHA_PATTERN.test(expectedSha)) {
        throw new Error('AI quality gate requires --expected-sha as lowercase 40-hex');
    }
    if (!signaturePath) {
        throw new Error('AI quality gate requires an external --signature input');
    }
    if (process.argv.includes('--allowed-signers')) {
        throw new Error('AI quality gate does not permit an allowed-signers override');
    }
    const repositoryRoot = path.resolve(__dirname, '../..');
    await assertLexicalPathOutsideSourceCheckout(
        repositoryRoot,
        artifactArgument,
        'AI quality gate artifact directory',
    );
    await assertLexicalPathOutsideSourceCheckout(
        repositoryRoot,
        signaturePath,
        'AI quality signature',
    );
    const preflightSources = await attestExactAiQualitySourceState(
        repositoryRoot,
        expectedSha,
    );
    if (
        process.env.NERYTH_AI_EVAL_TRUSTED_RUNNER !== '1'
        || process.env.NERYTH_AI_EVAL_OUTER_SOURCE_ATTESTED !== '1'
        || process.env.NERYTH_AI_EVAL_EXPECTED_SHA !== expectedSha
        || process.env.NERYTH_AI_EVAL_RUNNER_RECEIPT
            !== '/artifacts/runner-runtime-receipt.json'
    ) {
        throw new Error('AI quality gate must run inside the independently reattested runner');
    }
    const artifactDirectoryProof = await proveExternalAiQualityArtifactDirectory(
        repositoryRoot,
        artifactArgument,
        'AI quality gate artifact directory',
    );
    const artifactDirectory = artifactDirectoryProof.directoryPath;
    const canonicalSignaturePath = await assertCanonicalPathOutsideSourceCheckout(
        repositoryRoot,
        signaturePath,
        'AI quality signature',
    );

    const [
        attestationRaw,
        qualityRaw,
        reportRaw,
        questionEvidenceRaw,
        productEvidenceRaw,
        workerCleanupRaw,
        cleanupRaw,
        runnerReceiptRaw,
        runnerBuildReceiptRaw,
        dependencyInventoryRaw,
        runnerSbomRaw,
        apkInstalledRaw,
        prismaEngineInventoryRaw,
    ] = await Promise.all([
        secureReadFile(
            artifactDirectoryProof,
            'ai-quality-release-attestation.json',
        ),
        secureReadFile(artifactDirectoryProof, 'ai-quality-gate-evidence.json'),
        secureReadFile(artifactDirectoryProof, 'evaluation-report.json'),
        secureReadFile(artifactDirectoryProof, 'question-evidence.json'),
        secureReadFile(artifactDirectoryProof, 'product-chat-evidence.json'),
        secureReadFile(artifactDirectoryProof, 'worker-cleanup-receipt.json'),
        secureReadFile(artifactDirectoryProof, 'cleanup-receipt.json'),
        secureReadFile(artifactDirectoryProof, 'runner-runtime-receipt.json'),
        secureReadFile(artifactDirectoryProof, 'runner-image-build-receipt.json'),
        secureReadFile(artifactDirectoryProof, 'runner-dependency-inventory.json'),
        secureReadFile(artifactDirectoryProof, 'runner-sbom.cdx.json'),
        secureReadFile(artifactDirectoryProof, 'runner-apk-installed.txt'),
        secureReadFile(artifactDirectoryProof, 'runner-prisma-engine-inventory.json'),
    ]);
    const qualityArtifact = JSON.parse(
        qualityRaw.toString('utf8'),
    ) as AiQualityReleaseArtifact;
    const result = assessAiQualityReleaseArtifact(qualityArtifact);
    if (result.status !== 'pass') {
        throw new Error(`AI quality gate failed: ${result.reasons.join(',')}`);
    }
    await verifyTrustedAiQualityReleaseSignature(
        attestationRaw,
        canonicalSignaturePath,
    );

    const attestation = JSON.parse(
        attestationRaw.toString('utf8'),
    ) as AiQualityReleaseAttestation;
    const artifactHashes: AiQualityReleaseAttestation['artifacts'] = {
        'evaluation-report.json': sha256Bytes(reportRaw),
        'question-evidence.json': sha256Bytes(questionEvidenceRaw),
        'product-chat-evidence.json': sha256Bytes(productEvidenceRaw),
        'ai-quality-gate-evidence.json': sha256Bytes(qualityRaw),
        'worker-cleanup-receipt.json': sha256Bytes(workerCleanupRaw),
        'cleanup-receipt.json': sha256Bytes(cleanupRaw),
        'runner-runtime-receipt.json': sha256Bytes(runnerReceiptRaw),
        'runner-image-build-receipt.json': sha256Bytes(runnerBuildReceiptRaw),
        'runner-dependency-inventory.json': sha256Bytes(dependencyInventoryRaw),
        'runner-sbom.cdx.json': sha256Bytes(runnerSbomRaw),
        'runner-apk-installed.txt': sha256Bytes(apkInstalledRaw),
        'runner-prisma-engine-inventory.json': sha256Bytes(prismaEngineInventoryRaw),
    };
    const currentSources = await attestExactAiQualitySourceState(
        repositoryRoot,
        expectedSha,
    );
    const sourceManifestSha256 = hashNamedValues(
        'neryth-ai-quality-source-manifest-v1',
        currentSources,
    );
    if (
        attestation.schemaVersion !== 3
        || attestation.artifactType
            !== 'neryth-ai-quality-release-attestation'
        || attestation.candidateSha !== expectedSha
        || attestation.runNonce !== qualityArtifact.run.nonce
        || attestation.evaluatorVersion !== qualityArtifact.evaluatorVersion
        || attestation.rulesetSha256 !== qualityArtifact.rulesetSha256
        || typeof attestation.generatedAt !== 'string'
        || Number.isNaN(Date.parse(attestation.generatedAt))
        || attestation.cleanupZeroOwned !== true
        || attestation.sourceManifestSha256 !== sourceManifestSha256
        || attestation.runnerReceiptSha256
            !== artifactHashes['runner-runtime-receipt.json']
        || !equalStringManifest(preflightSources, currentSources)
        || !equalStringManifest(attestation.artifacts, artifactHashes)
        || attestation.bundleSha256 !== aiQualityBundleSha256(
            expectedSha,
            attestation.runNonce,
            sourceManifestSha256,
            artifactHashes['runner-runtime-receipt.json'],
            artifactHashes,
        )
        || !equalStringManifest(qualityArtifact.sourceFiles, currentSources)
        || AI_QUALITY_EVIDENCE_FILES.some(
            fileName => qualityArtifact.evidenceFiles[fileName]
                !== artifactHashes[fileName],
        )
    ) {
        throw new Error('AI quality release attestation binding is invalid');
    }

    const reportArtifact = JSON.parse(reportRaw.toString('utf8')) as {
        provenance?: {
            evaluatorVersion?: string;
            scorerHash?: string;
            runNonce?: string;
            provider?: string;
            chatModel?: string;
            embeddingModel?: string;
            embeddingDimensions?: number;
            chunking?: {
                targetSize?: number;
                overlap?: number;
                providerContextLength?: number;
            };
            runtime?: { requestTimeoutMs?: number; maxAttempts?: number };
            configurationSource?: { seedMode?: string };
        };
        report?: RagEvaluationReport;
        productChatAcceptance?: RagProductChatAcceptanceReport;
    };
    if (
        reportArtifact.provenance?.evaluatorVersion !== qualityArtifact.evaluatorVersion
        || reportArtifact.provenance?.scorerHash !== qualityArtifact.rulesetSha256
        || reportArtifact.provenance?.runNonce !== qualityArtifact.run.nonce
        || reportArtifact.provenance?.provider !== qualityArtifact.modelConfig.provider
        || reportArtifact.provenance?.chatModel !== qualityArtifact.modelConfig.chatModel
        || reportArtifact.provenance?.embeddingModel
            !== qualityArtifact.modelConfig.embeddingModel
        || reportArtifact.provenance?.embeddingDimensions
            !== qualityArtifact.modelConfig.embeddingDimensions
        || reportArtifact.provenance?.chunking?.targetSize
            !== qualityArtifact.modelConfig.chunkTargetSize
        || reportArtifact.provenance?.chunking?.overlap
            !== qualityArtifact.modelConfig.chunkOverlap
        || reportArtifact.provenance?.chunking?.providerContextLength
            !== qualityArtifact.modelConfig.providerContextLength
        || reportArtifact.provenance?.runtime?.requestTimeoutMs
            !== qualityArtifact.modelConfig.requestTimeoutMs
        || reportArtifact.provenance?.runtime?.maxAttempts
            !== qualityArtifact.modelConfig.maxAttempts
        || reportArtifact.provenance?.configurationSource?.seedMode
            !== 'explicit-preverified-local-seed'
        || reportArtifact.report?.corpus.manuals !== qualityArtifact.samples.manuals
        || reportArtifact.report?.questions.length !== qualityArtifact.samples.questions
        || reportArtifact.report?.thresholds.functionalReady
            !== qualityArtifact.releaseChecks.structuredFunctionalReady
        || reportArtifact.report?.thresholds.performanceReady
            !== qualityArtifact.releaseChecks.structuredPerformanceReady
        || reportArtifact.productChatAcceptance?.thresholds.accepted
            !== qualityArtifact.releaseChecks.productAccepted
    ) {
        throw new Error('AI quality artifact does not match its evaluation report');
    }

    validateCleanupReceiptBytes(cleanupRaw, true);
    validateCleanupReceiptBytes(workerCleanupRaw, false);

    const postflightSources = await attestExactAiQualitySourceState(
        repositoryRoot,
        expectedSha,
    );
    if (!equalStringManifest(currentSources, postflightSources)) {
        throw new Error('AI quality evaluator sources changed during release verification');
    }
    await assertOwnerOnlyAiQualityDirectory(
        artifactDirectory,
        'AI quality gate artifact directory',
    );

    process.stdout.write(`${JSON.stringify({
        status: 'pass',
        artifact: artifactDirectory,
        candidateSha: expectedSha,
        evaluatorVersion: qualityArtifact.evaluatorVersion,
        rulesetSha256: qualityArtifact.rulesetSha256,
        samples: qualityArtifact.samples,
        thresholds: result.metrics,
        cleanupZeroOwned: true,
    })}\n`);
}

function cliOption(name: string): string | undefined {
    const indexes = process.argv.flatMap((value, index) => (
        value === name ? [index] : []
    ));
    if (indexes.length > 1) {
        throw new Error(`${name} may be supplied only once`);
    }
    if (indexes.length === 0) return undefined;
    const value = process.argv[indexes[0] + 1];
    if (!value || value.startsWith('--')) {
        throw new Error(`${name} requires a value`);
    }
    return value;
}

async function main(): Promise<void> {
    const qualityGateIndex = process.argv.indexOf('--quality-gate');
    if (qualityGateIndex !== -1) {
        await runAiQualityGate(
            process.argv[qualityGateIndex + 1],
            cliOption('--expected-sha'),
            cliOption('--signature'),
        );
        return;
    }
    const rescoreIndex = process.argv.indexOf('--rescore');
    if (rescoreIndex !== -1) {
        await runOfflineRescore(process.argv[rescoreIndex + 1]);
        return;
    }
    if (process.argv.includes('--worker')) {
        await runWorker();
        return;
    }
    throw new Error(
        'Host evaluation must enter through /opt/neryth/bin/neryth-ai-eval-release-v1',
    );
}

if (require.main === module) {
    void main().catch(error => {
        const message = error instanceof Error ? error.message : 'unknown error';
        process.stderr.write(`Manual RAG evaluation failed: ${message}\n`);
        process.exitCode = /interrupted by SIGINT/.test(message)
            ? 130
            : /interrupted by SIGTERM/.test(message)
                ? 143
                : 1;
    });
}
