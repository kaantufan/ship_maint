import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
    systemsGetById: vi.fn(),
    partsGetById: vi.fn(),
}));

vi.mock('../services/api', () => ({
    systemsAPI: { getById: api.systemsGetById },
    partsAPI: { getById: api.partsGetById },
}));

import { parseScanCode, resolveScanPath } from './scanResolver';

const id = '123e4567-e89b-12d3-a456-426614174000';

describe('scanResolver', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        api.systemsGetById.mockResolvedValue({ data: { facilityId: 'facility-1' } });
        api.partsGetById.mockResolvedValue({ data: { system: { facilityId: 'facility-2' } } });
    });

    it('parses full URLs and paths while normalizing entity type', () => {
        expect(parseScanCode(`https://app.neryth.test/scan/SYSTEM/${id}?source=qr`)).toEqual({
            entityType: 'system',
            entityId: id,
        });
        expect(parseScanCode(`/scan/part/${id}`)).toEqual({
            entityType: 'part',
            entityId: id,
        });
    });

    it.each([
        '',
        '/scan/company/123e4567-e89b-12d3-a456-426614174000',
        '/scan/facility/not-a-uuid',
        '/facilities/123e4567-e89b-12d3-a456-426614174000',
    ])('rejects invalid scan payload %j', (raw) => {
        expect(parseScanCode(raw)).toBeNull();
    });

    it('resolves facilities directly and looks up parents for systems and parts', async () => {
        await expect(resolveScanPath('facility', id)).resolves.toBe(
            `/facilities/${id}?scan=facility&scanId=${id}`,
        );
        await expect(resolveScanPath('system', id)).resolves.toBe(
            `/facilities/facility-1?scan=system&scanId=${id}`,
        );
        await expect(resolveScanPath('part', id)).resolves.toBe(
            `/facilities/facility-2?scan=part&scanId=${id}`,
        );
        expect(api.systemsGetById).toHaveBeenCalledWith(id);
        expect(api.partsGetById).toHaveBeenCalledWith(id);
    });

    it('rejects unsupported entity types rather than guessing a route', async () => {
        await expect(resolveScanPath('company' as any, id)).rejects.toThrow(
            'Unsupported scan entity type: company',
        );
    });
});
