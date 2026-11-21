import fs from 'fs';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JSON_BODY_LIMIT } from '../middleware/sanitize';

// REV-S-03: the inbound webhook HMAC is computed over the exact bytes the sender
// signed. index.ts therefore mounts a raw-body-keeping parser on the two webhook
// paths BEFORE the global parser. Nothing exercised that mount, so deleting or
// moving it kept every test green. These tests pin the source arrangement and
// prove the arrangement itself behaves as the handler needs.

const WEBHOOK_PATHS = ['/api/integrations/webhook/receive', '/api/v1/integrations/webhook/receive'];

const MOUNT_PATTERN = /app\.use\(\s*\[\s*'([^']+)',\s*'([^']+)',?\s*\],\s*express\.json\(\{[\s\S]*?\}\),\s*\);/;
const GLOBAL_PARSER = 'app.use(express.json({ limit: JSON_BODY_LIMIT }))';

/** True when the raw-body mount exists for exactly the webhook paths, in the right slot. */
function rawBodyMountIsCorrect(indexSource: string): boolean {
    const mount = MOUNT_PATTERN.exec(indexSource);
    if (!mount) return false;
    const mobileParser = indexSource.indexOf('app.use(mobileJsonBody);');
    const globalParser = indexSource.indexOf(GLOBAL_PARSER);
    return (
        mount[1] === WEBHOOK_PATHS[0]
        && mount[2] === WEBHOOK_PATHS[1]
        && /limit:\s*JSON_BODY_LIMIT/.test(mount[0])
        && /verify:\s*\(req,\s*_res,\s*buf\)\s*=>[\s\S]*?\.rawBody\s*=\s*buf/.test(mount[0])
        && mobileParser > 0
        && globalParser > mount.index
        && mount.index > mobileParser
    );
}

describe('integration webhook raw-body mount in index.ts (source pin)', () => {
    const indexSource = fs.readFileSync(path.join(__dirname, '../index.ts'), 'utf8');

    it('mounts a verify-based parser on exactly the two webhook paths, after the mobile parser and before the global one', () => {
        expect(rawBodyMountIsCorrect(indexSource)).toBe(true);
        expect(indexSource.match(/webhook\/receive/g)).toHaveLength(2);
        expect(indexSource.match(/rawBody\s*=\s*buf/g)).toHaveLength(1);
    });

    it('fails when the mount is deleted', () => {
        expect(rawBodyMountIsCorrect(indexSource.replace(MOUNT_PATTERN, ''))).toBe(false);
    });

    it('fails when the mount is moved after the global parser', () => {
        const mount = MOUNT_PATTERN.exec(indexSource)![0];
        const moved = indexSource.replace(mount, '').replace(GLOBAL_PARSER + ';', `${GLOBAL_PARSER};\n${mount}`);
        expect(moved).not.toBe(indexSource);
        expect(rawBodyMountIsCorrect(moved)).toBe(false);
    });

    it('fails when one of the two paths is dropped or the raw-body capture is removed', () => {
        expect(rawBodyMountIsCorrect(indexSource.replace("'/api/v1/integrations/webhook/receive'", "'/api/v1/other'"))).toBe(false);
        expect(rawBodyMountIsCorrect(indexSource.replace(/rawBody\s*=\s*buf/, 'ignored = buf'))).toBe(false);
    });
});

describe('two-parser arrangement copied from index.ts (behaviour)', () => {
    let server: Server;
    let baseUrl: string;
    const seen: Array<{ path: string; rawBody: string | undefined; parsed: unknown }> = [];

    beforeAll(async () => {
        const app = express();
        // Copied from index.ts: keep the signed bytes on the webhook paths, then the
        // generic parser, which skips a body that was already parsed.
        app.use(
            WEBHOOK_PATHS,
            express.json({
                limit: JSON_BODY_LIMIT,
                verify: (req, _res, buf) => {
                    (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
                },
            }),
        );
        app.use(express.json({ limit: JSON_BODY_LIMIT }));
        app.post(/.*/, (req, res) => {
            const raw = (req as express.Request & { rawBody?: Buffer }).rawBody;
            seen.push({ path: req.path, rawBody: raw?.toString('utf8'), parsed: req.body });
            res.status(204).end();
        });
        await new Promise<void>((resolve) => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
        await new Promise((resolve) => server.close(resolve));
    });

    const post = (route: string, body: string) => fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
    });

    // Insignificant whitespace, reordered keys and a non-ASCII escape: all differ
    // from JSON.stringify(parsedBody), which is the handler's fallback.
    const SIGNED_BYTES = '{ "title" :  "Réparer",\n\t"facilityId":"f-1" ,"externalId" : "A-1" }\n';

    it.each(WEBHOOK_PATHS)('keeps the exact signed bytes on %s', async (route) => {
        seen.length = 0;
        const response = await post(route, SIGNED_BYTES);

        expect(response.status).toBe(204);
        expect(seen).toHaveLength(1);
        expect(seen[0].rawBody).toBe(SIGNED_BYTES);
        expect(seen[0].rawBody).not.toBe(JSON.stringify(seen[0].parsed));
        expect(seen[0].parsed).toEqual({ title: 'Réparer', facilityId: 'f-1', externalId: 'A-1' });
    });

    it('does not record raw bytes for any other path', async () => {
        seen.length = 0;
        const response = await post('/api/work-orders', SIGNED_BYTES);

        expect(response.status).toBe(204);
        expect(seen).toHaveLength(1);
        expect(seen[0].rawBody).toBeUndefined();
        expect(seen[0].parsed).toEqual({ title: 'Réparer', facilityId: 'f-1', externalId: 'A-1' });
    });

    it('would lose the bytes if the global parser ran first (documents why order matters)', async () => {
        const app = express();
        app.use(express.json({ limit: JSON_BODY_LIMIT }));
        app.use(
            WEBHOOK_PATHS,
            express.json({
                verify: (req, _res, buf) => {
                    (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
                },
            }),
        );
        let raw: Buffer | undefined;
        app.post(/.*/, (req, res) => {
            raw = (req as express.Request & { rawBody?: Buffer }).rawBody;
            res.status(204).end();
        });
        const reversed = await new Promise<Server>((resolve) => {
            const s = app.listen(0, '127.0.0.1', () => resolve(s));
        });
        try {
            const port = (reversed.address() as AddressInfo).port;
            await fetch(`http://127.0.0.1:${port}${WEBHOOK_PATHS[0]}`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: SIGNED_BYTES,
            });
            expect(raw).toBeUndefined();
        } finally {
            await new Promise((resolve) => reversed.close(resolve));
        }
    });
});
