import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi } = vi.hoisted(() => ({
    mockApi: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

vi.mock('../client', () => ({ default: mockApi }));

import { ClassSociety, SurveyStatus, SurveyType, surveysAPI } from './surveys';

describe('surveys API', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        for (const method of Object.values(mockApi)) method.mockResolvedValue({ data: { success: true } });
    });

    it('serializes filters and upcoming parameters without empty values', async () => {
        await surveysAPI.getAll({
            facilityId: 'facility 1', status: SurveyStatus.OVERDUE, search: '', dueDateTo: undefined,
        });
        await surveysAPI.getAll();
        await surveysAPI.getStats('facility-1');
        await surveysAPI.getStats();
        await surveysAPI.getUpcoming('facility-1', 14);
        await surveysAPI.getUpcoming();

        expect(mockApi.get).toHaveBeenCalledWith('/surveys?facilityId=facility+1&status=OVERDUE');
        expect(mockApi.get).toHaveBeenCalledWith('/surveys');
        expect(mockApi.get).toHaveBeenCalledWith('/surveys/stats?facilityId=facility-1');
        expect(mockApi.get).toHaveBeenCalledWith('/surveys/stats');
        expect(mockApi.get).toHaveBeenCalledWith('/surveys/upcoming?facilityId=facility-1&days=14');
        expect(mockApi.get).toHaveBeenCalledWith('/surveys/upcoming');
    });

    it('maps CRUD, status, and finding evidence calls exactly', async () => {
        const create = {
            surveyType: SurveyType.ANNUAL, classSociety: ClassSociety.DNV,
            dueDate: '2026-09-01', facilityId: 'facility-1',
        };
        const update = { notes: 'Ready' };
        const finding = {
            description: 'Valve', severity: 'MAJOR' as const, dueDate: '2026-09-02',
            ownerId: 'user-1', correctiveWorkOrderId: 'wo-1',
        };

        await surveysAPI.getById('survey-1');
        await surveysAPI.create(create);
        await surveysAPI.update('survey-1', update);
        await surveysAPI.updateStatus('survey-1', SurveyStatus.COMPLETED);
        await surveysAPI.createFinding('survey/1', finding);
        await surveysAPI.closeFinding('survey/1', 'finding/1', 'document-1');
        await surveysAPI.delete('survey-1');

        expect(mockApi.get).toHaveBeenCalledWith('/surveys/survey-1');
        expect(mockApi.post).toHaveBeenCalledWith('/surveys', create);
        expect(mockApi.put).toHaveBeenCalledWith('/surveys/survey-1', update);
        expect(mockApi.patch).toHaveBeenCalledWith('/surveys/survey-1/status', { status: 'COMPLETED' });
        expect(mockApi.post).toHaveBeenCalledWith('/surveys/survey%2F1/findings', finding);
        expect(mockApi.post).toHaveBeenCalledWith('/surveys/survey%2F1/findings/finding%2F1/close', {
            closureEvidenceDocumentId: 'document-1',
        });
        expect(mockApi.delete).toHaveBeenCalledWith('/surveys/survey-1');
    });
});
