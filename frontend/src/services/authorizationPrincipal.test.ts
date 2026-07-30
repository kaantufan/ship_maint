import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockAuthApi } = vi.hoisted(() => ({
    mockAuthApi: {
        me: vi.fn(),
    },
}));

vi.mock('./api', () => ({ authAPI: mockAuthApi }));

import {
    fetchAuthorizationPrincipal,
    normalizeAuthorizationPrincipal,
} from './authorizationPrincipal';

describe('authorization principal boundary', () => {
    beforeEach(() => {
        mockAuthApi.me.mockReset();
    });

    it('rejects a structurally malformed principal', () => {
        expect(normalizeAuthorizationPrincipal({
            id: 42,
            email: 'user@neryth.test',
            name: 'User',
            role: 'ADMIN',
            companyId: 'company-a',
        })).toBeNull();
    });

    it('rejects a structurally valid response without authoritative authorization', async () => {
        const controller = new AbortController();
        mockAuthApi.me.mockResolvedValue({
            data: {
                id: 'user-a',
                email: 'user@neryth.test',
                name: 'User',
                role: 'ADMIN',
                companyId: 'company-a',
            },
        });

        await expect(fetchAuthorizationPrincipal({
            signal: controller.signal,
        })).rejects.toThrow('Invalid authorization principal response');
        expect(mockAuthApi.me).toHaveBeenCalledWith({ signal: controller.signal });
    });
});
