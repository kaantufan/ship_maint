import { NextFunction, Request, Response } from 'express';
import { mobileAuthService, MobileApiError, type MobileAuthContext } from '../services/mobileAuthService';

export function mobileErrorBody(code: string, message: string) {
    return { error: { code, message } };
}

export function getMobileBearerToken(req: Request): string | null {
    const authorization = req.headers.authorization;
    if (!authorization?.startsWith('Bearer ')) return null;
    const token = authorization.slice('Bearer '.length).trim();
    return token || null;
}

export async function resolveMobileAuth(req: Request): Promise<MobileAuthContext> {
    const token = getMobileBearerToken(req);
    if (!token) throw new MobileApiError(401, 'MOBILE_TOKEN_REQUIRED', 'Mobile access token is required');
    if (req.mobileAuth?.accessToken === token) return req.mobileAuth;
    const auth = await mobileAuthService.authenticate(token);
    req.mobileAuth = auth;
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

export async function authenticateMobile(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        await resolveMobileAuth(req);
        next();
    } catch (error) {
        if (error instanceof MobileApiError) {
            res.status(error.statusCode).json(mobileErrorBody(error.code, error.message));
            return;
        }
        res.status(500).json(mobileErrorBody('MOBILE_AUTH_UNAVAILABLE', 'Mobile authentication is unavailable'));
    }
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
