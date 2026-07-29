import { fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    navigate: vi.fn(),
    role: 'MANAGER',
    surveyData: [] as unknown[],
    useQuery: vi.fn(),
}));

vi.mock('@tanstack/react-query', () => ({
    useQuery: mocks.useQuery,
    useMutation: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
    useQueryClient: vi.fn(() => ({ invalidateQueries: vi.fn() })),
}));

vi.mock('react-router-dom', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-router-dom')>()),
    useNavigate: () => mocks.navigate,
}));

vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: { user: { role: string } }) => unknown) =>
        selector({ user: { role: mocks.role } }),
    isManager: (user: { role: string }) => ['SUPER_ADMIN', 'ADMIN', 'MANAGER'].includes(user.role),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('../lib/format', () => ({
    formatDateTime: (value: string) => value,
}));

vi.mock('../components/ConfirmDialog', () => ({
    default: () => null,
}));

vi.mock('framer-motion', () => ({
    motion: {
        div: ({ children, initial: _initial, animate: _animate, transition: _transition, ...props }: React.HTMLAttributes<HTMLDivElement> & {
            initial?: unknown;
            animate?: unknown;
            transition?: unknown;
        }) => <div {...props}>{children}</div>,
    },
}));

import Surveys from './Surveys';

describe('Surveys canonical workflow', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.role = 'MANAGER';
        mocks.surveyData = [];
        mocks.useQuery.mockReturnValue({
            data: { data: mocks.surveyData },
            isLoading: false,
            isError: false,
        });
    });

    it('navigates the list create action exactly to the dedicated route form', () => {
        render(<Surveys />);

        fireEvent.click(screen.getAllByRole('button', { name: 'surveys.create' })[0]);

        expect(mocks.navigate).toHaveBeenCalledTimes(1);
        expect(mocks.navigate).toHaveBeenCalledWith('/surveys/new');
    });

    it('does not expose the canonical create action to a capability-denied user', () => {
        mocks.role = 'VIEWER';

        render(<Surveys />);

        expect(screen.queryByRole('button', { name: 'surveys.create' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'surveys.addFirst' })).not.toBeInTheDocument();
    });

    it('contains no duplicate create/edit modal or mutation path', () => {
        const source = readFileSync('src/pages/Surveys.tsx', 'utf8');

        expect(source).not.toMatch(/\bModal\b|useForm|isModalOpen|openModal/);
        expect(source).not.toMatch(/surveysAPI\.(?:create|update)\s*\(/);
        expect(source).toContain("navigate('/surveys/new')");
        expect(source).toContain('navigate(`/surveys/${survey.id}/edit`)');
    });
});
