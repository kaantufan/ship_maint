export {};

declare global {
    namespace Express {
        interface Request {
            adminSessionId?: string;
            adminAuthLevel?: 'PASSWORD_TOTP' | 'PASSWORD_WEBAUTHN' | 'RECOVERY';
            adminStepUpAt?: Date;
            requestId?: string;
        }
    }
}
