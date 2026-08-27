/** Bounded provider signal for client-controlled multipart ETag/range conflicts. */
export class MobileMultipartCompletionConflictError extends Error {
    constructor() {
        super('Attachment multipart completion did not match the allocated manifest');
        this.name = 'MobileMultipartCompletionConflictError';
    }
}
