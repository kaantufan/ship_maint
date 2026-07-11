import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getFacilities: vi.fn(),
    invalidateQueries: vi.fn(),
    useQuery: vi.fn(),
}));

vi.mock('@tanstack/react-query', () => ({
    useQuery: mocks.useQuery,
    useMutation: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
    useQueryClient: vi.fn(() => ({ invalidateQueries: mocks.invalidateQueries })),
}));

vi.mock('../services/api/facilities', () => ({
    facilitiesAPI: { getAll: mocks.getFacilities },
}));

vi.mock('../services/api/surveys', () => ({
    SurveyType: { ANNUAL: 'ANNUAL' },
    surveysAPI: {
        getAll: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
    },
}));

vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: { user: { role: string } }) => unknown) =>
        selector({ user: { role: 'MANAGER' } }),
    isManager: () => true,
}));

vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Facility', facilities: 'Facilities' }),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

import Surveys from './Surveys';

describe('Surveys facility loading', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getFacilities.mockResolvedValue({ data: [] });
        mocks.useQuery.mockImplementation((options: {
            queryKey: readonly unknown[];
            queryFn: () => unknown;
            enabled?: boolean;
        }) => {
            if (options.queryKey[0] === 'facilities' && options.enabled) void options.queryFn();
            return options.queryKey[0] === 'surveys'
                ? { data: { data: [] }, isLoading: false, isError: false }
                : { data: { data: [] }, isLoading: false, isError: false };
        });
    });

    it('uses the authenticated shared client when the create modal needs facilities', () => {
        render(<Surveys />);

        fireEvent.click(screen.getAllByRole('button', { name: 'surveys.create' })[0]);

        expect(mocks.getFacilities).toHaveBeenCalled();
    });
});
