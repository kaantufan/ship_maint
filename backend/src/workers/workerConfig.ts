export type WorkerKind = 'document' | 'documentMalware' | 'email' | 'pdf' | 'prediction';

const CONCURRENCY_ENV: Record<
    WorkerKind,
    { canonical: string; legacy: string; defaultValue: number }
> = {
    document: {
        canonical: 'WORKER_DOCUMENT_CONCURRENCY',
        legacy: 'DOCUMENT_WORKER_CONCURRENCY',
        defaultValue: 3,
    },
    documentMalware: {
        canonical: 'WORKER_DOCUMENT_MALWARE_CONCURRENCY',
        legacy: 'DOCUMENT_MALWARE_WORKER_CONCURRENCY',
        defaultValue: 2,
    },
    email: {
        canonical: 'WORKER_EMAIL_CONCURRENCY',
        legacy: 'EMAIL_WORKER_CONCURRENCY',
        defaultValue: 5,
    },
    pdf: {
        canonical: 'WORKER_PDF_CONCURRENCY',
        legacy: 'PDF_WORKER_CONCURRENCY',
        defaultValue: 2,
    },
    prediction: {
        canonical: 'WORKER_PREDICTION_CONCURRENCY',
        legacy: 'PREDICTION_WORKER_CONCURRENCY',
        defaultValue: 2,
    },
};

function parsePositiveInteger(value: string | undefined): number | undefined {
    if (!value || !/^\d+$/.test(value.trim())) return undefined;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/** Resolve worker concurrency from the production contract with legacy fallback. */
export function getWorkerConcurrency(
    kind: WorkerKind,
    env: NodeJS.ProcessEnv = process.env
): number {
    const definition = CONCURRENCY_ENV[kind];
    return (
        parsePositiveInteger(env[definition.canonical]) ??
        parsePositiveInteger(env[definition.legacy]) ??
        definition.defaultValue
    );
}
