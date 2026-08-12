import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import router from './mobile';
import { MOBILE_CHALLENGE_TOKEN_MAX_LENGTH } from '../services/mobileTokenService';

describe('mobile route contract', () => {
    it('exposes only the versioned auth/device, field, sync and attachment route set', () => {
        type RouteLayer = { route?: { methods: Record<string, boolean>; path: string } };
        const routes = (router as unknown as { stack: RouteLayer[] }).stack.filter((entry) => entry.route)
            .map((entry) => `${Object.keys(entry.route!.methods)[0].toUpperCase()} ${entry.route!.path}`);
        expect(routes).toEqual([
            'POST /auth/workspace', 'POST /auth/challenge', 'POST /auth/login', 'POST /auth/refresh', 'POST /auth/logout',
            'GET /me', 'POST /devices', 'DELETE /devices/:deviceId', 'PUT /devices/:deviceId/push-token', 'POST /bootstrap', 'POST /offline-lease/refresh',
            'POST /field/requests', 'GET /field/requests', 'GET /field/requests/:requestId', 'GET /field/my-work',
            'GET /field/assets', 'GET /field/assets/:assetId', 'POST /field/qr/authorize',
            'GET /field/work-orders/:workOrderId', 'POST /field/work-orders/:workOrderId/commands',
            'GET /field/inbox', 'POST /field/sync-operations/:operationId/recovery', 'GET /field/operations',
            'POST /deep-links/authorize',
            'POST /sync/batches', 'GET /sync/batches/:batchId', 'GET /sync/changes',
            'POST /attachments/init', 'POST /attachments/:attachmentId/complete', 'DELETE /attachments/:attachmentId',
        ]);
        const routeIndex = fs.readFileSync(path.resolve(__dirname, 'index.ts'), 'utf8');
        expect(routeIndex).toContain("router.use('/v1/mobile', mobileRoutes)");
        expect(routeIndex).not.toContain("v1.use('/mobile', mobileRoutes)");
    });

    it('uses the token-service ceiling rather than an ad-hoc login bound', () => {
        const source = fs.readFileSync(path.resolve(__dirname, 'mobile.ts'), 'utf8');
        expect(MOBILE_CHALLENGE_TOKEN_MAX_LENGTH).toBeGreaterThan(0);
        expect(source).toContain("requiredString(body, 'challengeToken', MOBILE_CHALLENGE_TOKEN_MAX_LENGTH)");
    });

    it('requires the protocol version to be checked before durable-sync input is accepted', () => {
        const source = fs.readFileSync(path.resolve(__dirname, 'mobile.ts'), 'utf8');
        expect(source).toContain('assertSupportedMobileProtocol(version)');
        expect(source).toContain('assertMatchingMobileProtocol(requestedMobileProtocolVersion(req), parsed.data.protocolVersion)');
        expect(source).toContain("'x-neryth-facility-id'");
    });

    it('keeps field and attachment identifiers fenced at the route boundary', () => {
        const source = fs.readFileSync(path.resolve(__dirname, 'mobile.ts'), 'utf8');
        expect(source).toContain("requiredUuid(req.params.operationId, 'MOBILE_RECOVERY_COMMAND_INVALID'");
        expect(source).toContain('parsed.data.operationId !== operationId');
        expect(source).toContain('requiredAttachmentProtocolVersion(req)');
        expect(source).toContain('parsed.data.attachmentId !== attachmentId');
    });
});
