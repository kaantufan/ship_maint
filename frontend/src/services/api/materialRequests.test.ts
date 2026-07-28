import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi } = vi.hoisted(() => ({
    mockApi: {
        get: vi.fn(),
        post: vi.fn(),
    },
}));

vi.mock('../client', () => ({ default: mockApi }));

import { materialRequestsAPI } from './materialRequests';

describe('material-request lifecycle wire contract', () => {
    beforeEach(() => {
        Object.values(mockApi).forEach((request) => {
            request.mockReset();
            request.mockResolvedValue({ data: { success: true, data: {} } });
        });
    });

    it.each([
        ['reopen', materialRequestsAPI.reopen, '/material-requests/request-1/reopen', 'mr-reopen-key'],
        ['cancel', materialRequestsAPI.cancel, '/material-requests/request-1/cancel', 'mr-cancel-key'],
    ] as const)('sends %s with CAS version and a stable idempotency key', async (_name, mutation, path, key) => {
        await mutation('request-1', 7, key);

        expect(mockApi.post).toHaveBeenCalledWith(path, { expectedVersion: 7 }, {
            headers: { 'Idempotency-Key': key },
        });
    });
});
