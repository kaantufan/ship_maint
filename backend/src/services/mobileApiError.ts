export class MobileApiError extends Error {
    constructor(readonly statusCode: number, readonly code: string, message: string) {
        super(message);
        this.name = 'MobileApiError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}
