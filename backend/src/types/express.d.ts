export {};

import type { ActivityContext } from '../services/activityEventService';

declare global {
    namespace Express {
        interface Request {
            adminSessionId?: string;
            /** securityVersion verified by authenticateAdmin for this request. */
            adminSecurityVersion?: number;
            adminAuthLevel?: 'PASSWORD_TOTP' | 'PASSWORD_WEBAUTHN' | 'RECOVERY';
            adminStepUpAt?: Date;
            requestId?: string;
            activityContext?: ActivityContext;
        }
    }
}
