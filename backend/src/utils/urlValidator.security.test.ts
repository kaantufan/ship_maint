import { describe, expect, it } from 'vitest';

import { validatePublicUrlEx } from './urlValidator';

describe('public URL credential safety', () => {
    it('rejects embedded URL credentials before DNS resolution', async () => {
        await expect(validatePublicUrlEx('https://user:password@public.example/callback')).resolves.toEqual({
            error: 'URL credentials are not allowed',
        });
    });
});
