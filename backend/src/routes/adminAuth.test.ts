import jwt from 'jsonwebtoken';
import { describe, expect, it, vi } from 'vitest';
import { AdminAuthLevel } from '@prisma/client';

vi.mock('../config', () => ({
    config: {
        adminJwtSecret: 'admin-jwt-secret-that-is-long-enough-for-tests',
        nodeEnv: 'test',
    },
}));

import { issueAdminAccessToken } from './adminAuth';

describe('adminAuth access tokens', () => {
    it('issues a five-minute admin token with a dedicated contract', () => {
        const token = issueAdminAccessToken({
            id: 'admin-1',
            email: 'admin@example.test',
            role: 'PLATFORM_ADMIN',
            securityVersion: 3,
        }, {
            id: 'session-1',
            authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        });

        const decoded = jwt.verify(token, 'admin-jwt-secret-that-is-long-enough-for-tests', {
            algorithms: ['HS256'],
            issuer: 'neryth-admin',
            audience: 'neryth-admin-api',
        }) as jwt.JwtPayload & Record<string, unknown>;

        expect(decoded).toMatchObject({
            adminId: 'admin-1',
            type: 'admin',
            sid: 'session-1',
            authLevel: 'PASSWORD_WEBAUTHN',
            securityVersion: 3,
            iss: 'neryth-admin',
            aud: 'neryth-admin-api',
        });
        expect((decoded.exp ?? 0) - (decoded.iat ?? 0)).toBe(300);
    });
});
