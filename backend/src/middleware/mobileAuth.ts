import { NextFunction, Request, Response } from 'express';
import { mobileAuthService, MobileApiError, type MobileAuthContext } from '../services/mobileAuthService';

const mobileAuthPolicy = Symbol('mobileAuthPolicy');
type MobileAuthPolicy = 'STANDARD' | 'DEVICE_RECOVERY';
type MobileAuthRequest = Request & { [mobileAuthPolicy]?: MobileAuthPolicy };

export function mobileErrorBody(code: string, message: string) {
    return { error: { code, message } };
}

export function getMobileBearerToken(req: Request): string | null {
    const authorization = req.headers.authorization;
    if (!authorization?.startsWith('Bearer ')) return null;
    const token = authorization.slice('Bearer '.length).trim();
    return token || null;
}

async function resolveMobileAuthWithPolicy(
    req: Request,
    policy: MobileAuthPolicy,
): Promise<MobileAuthContext> {
    const token = getMobileBearerToken(req);
    if (!token) throw new MobileApiError(401, 'MOBILE_TOKEN_REQUIRED', 'Mobile access token is required');
    const policyRequest = req as MobileAuthRequest;
    if (req.mobileAuth?.accessToken === token && policyRequest[mobileAuthPolicy] === policy) {
        return req.mobileAuth;
    }
    const auth = policy === 'DEVICE_RECOVERY'
        ? await mobileAuthService.authenticateDeviceRecovery(token)
        : await mobileAuthService.authenticate(token);
    req.mobileAuth = auth;
    policyRequest[mobileAuthPolicy] = policy;
    req.user = {
        id: auth.user.id,
        email: auth.user.email,
        name: auth.user.name,
        role: auth.user.role,
        companyId: auth.user.companyId,
        authzVersion: auth.authzFingerprint,
        rank: auth.user.rank,
    };
    return auth;
}

export async function resolveMobileAuth(req: Request): Promise<MobileAuthContext> {
    return resolveMobileAuthWithPolicy(req, 'STANDARD');
}

export async function resolveMobileDeviceRecoveryAuth(req: Request): Promise<MobileAuthContext> {
    return resolveMobileAuthWithPolicy(req, 'DEVICE_RECOVERY');
}

async function authenticateWithResolver(
    req: Request,
    res: Response,
    next: NextFunction,
    resolver: (request: Request) => Promise<MobileAuthContext>,
): Promise<void> {
    try {
        await resolver(req);
        next();
    } catch (error) {
        if (error instanceof MobileApiError) {
            res.status(error.statusCode).json(mobileErrorBody(error.code, error.message));
            return;
        }
        res.status(500).json(mobileErrorBody('MOBILE_AUTH_UNAVAILABLE', 'Mobile authentication is unavailable'));
    }
}

export async function authenticateMobile(req: Request, res: Response, next: NextFunction): Promise<void> {
    await authenticateWithResolver(req, res, next, resolveMobileAuth);
}

export async function authenticateMobileDeviceRecovery(
    req: Request,
    res: Response,
    next: NextFunction,
): Promise<void> {
    await authenticateWithResolver(req, res, next, resolveMobileDeviceRecoveryAuth);
}

export function requireMobileDomainWrite(req: Request, res: Response, next: NextFunction): void {
    const mode = req.mobileAuth?.accountAccess?.mode;
    if (mode === 'FULL') {
        next();
        return;
    }
    if (mode === 'READ_ONLY') {
        res.status(403).json(mobileErrorBody(
            'MOBILE_ACCOUNT_READ_ONLY',
            'Mobile account is read-only; changes are unavailable',
        ));
        return;
    }
    res.status(403).json(mobileErrorBody(
        'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
        'Mobile account access is restricted',
    ));
}
