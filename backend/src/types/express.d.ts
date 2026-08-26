export {};

import type { ActivityContext } from '../services/activityEventService';
import type { MobileAuthContext } from '../services/mobileAuthService';

declare global {
    namespace Express {
        interface Request {
            adminSessionId?: string;
            adminAuthLevel?: 'PASSWORD' | 'PASSWORD_TOTP' | 'PASSWORD_WEBAUTHN' | 'RECOVERY';
            adminStepUpAt?: Date;
            requestId?: string;
            activityContext?: ActivityContext;
            mobileAuth?: MobileAuthContext;
        }
    }
}
