import { describe, expect, it } from 'vitest';
import { getWorkerConcurrency, WorkerKind } from './workerConfig';

const cases: Array<{
    kind: WorkerKind;
    canonical: string;
    legacy: string;
    defaultValue: number;
}> = [
    {
        kind: 'document',
        canonical: 'WORKER_DOCUMENT_CONCURRENCY',
        legacy: 'DOCUMENT_WORKER_CONCURRENCY',
        defaultValue: 3,
    },
    {
        kind: 'documentMalware',
        canonical: 'WORKER_DOCUMENT_MALWARE_CONCURRENCY',
        legacy: 'DOCUMENT_MALWARE_WORKER_CONCURRENCY',
        defaultValue: 2,
    },
    {
        kind: 'email',
        canonical: 'WORKER_EMAIL_CONCURRENCY',
        legacy: 'EMAIL_WORKER_CONCURRENCY',
        defaultValue: 5,
    },
    {
        kind: 'pdf',
        canonical: 'WORKER_PDF_CONCURRENCY',
        legacy: 'PDF_WORKER_CONCURRENCY',
        defaultValue: 2,
    },
    {
        kind: 'prediction',
        canonical: 'WORKER_PREDICTION_CONCURRENCY',
        legacy: 'PREDICTION_WORKER_CONCURRENCY',
        defaultValue: 2,
    },
];

describe('getWorkerConcurrency', () => {
    it.each(cases)('prefers $canonical for the $kind worker', ({ kind, canonical, legacy }) => {
        expect(getWorkerConcurrency(kind, { [canonical]: '7', [legacy]: '4' })).toBe(7);
    });

    it.each(cases)('falls back to $legacy for the $kind worker', ({ kind, legacy }) => {
        expect(getWorkerConcurrency(kind, { [legacy]: '4' })).toBe(4);
    });

    it.each(cases)('uses the safe default for invalid $kind values', ({ kind, canonical, legacy, defaultValue }) => {
        expect(getWorkerConcurrency(kind, { [canonical]: '0', [legacy]: '-2' })).toBe(defaultValue);
        expect(getWorkerConcurrency(kind, { [canonical]: 'NaN', [legacy]: '1.5' })).toBe(defaultValue);
    });
});
