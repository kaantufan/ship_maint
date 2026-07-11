import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getUserDetails } = vi.hoisted(() => ({ getUserDetails: vi.fn() }));

vi.mock('@tanstack/react-query', () => ({
    useQuery: vi.fn(({ enabled, queryFn }: { enabled: boolean; queryFn: () => unknown }) => {
        if (enabled) void queryFn();
        return { data: undefined, isLoading: true };
    }),
}));

vi.mock('../../services/adminApi', () => ({
    analyticsAPI: { getUserDetails },
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

import UserDetailModal from './UserDetailModal';

describe('UserDetailModal', () => {
    beforeEach(() => {
        getUserDetails.mockReset();
        getUserDetails.mockResolvedValue(undefined);
    });

    it('loads details through the canonical admin analytics client', () => {
        render(<UserDetailModal userId="user-42" isOpen onClose={vi.fn()} />);

        expect(getUserDetails).toHaveBeenCalledOnce();
        expect(getUserDetails).toHaveBeenCalledWith('user-42');
    });

    it('does not request details while the modal is closed', () => {
        render(<UserDetailModal userId="user-42" isOpen={false} onClose={vi.fn()} />);

        expect(getUserDetails).not.toHaveBeenCalled();
    });
});
