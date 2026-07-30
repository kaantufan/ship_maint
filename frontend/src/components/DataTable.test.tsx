import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DataTable from './DataTable';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) => (
            key === 'table.pagination'
                ? `${options?.from}-${options?.to}/${options?.total} page ${options?.page}/${options?.pages}`
                : key
        ),
    }),
}));

type Row = {
    id?: string;
    name: string | null;
    score: number | null;
};

const columns = [
    { key: 'name', title: 'Name', sortable: true, className: 'name-cell', headerClassName: 'name-head' },
    { key: 'score', title: 'Score', sortable: true },
    {
        key: 'summary',
        title: 'Summary',
        render: (item: Row, index: number) => `${index}:${item.name ?? 'none'}`,
    },
];

function bodyRows() {
    return Array.from(
        screen.getByRole('table').querySelectorAll<HTMLTableRowElement>('tbody tr'),
    );
}

function bodyNames() {
    return bodyRows().map((row) => within(row).getAllByRole('cell')[0].textContent);
}

describe('DataTable', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('renders a stable loading skeleton and localized empty states', () => {
        const { container, rerender } = render(
            <DataTable<Row> columns={columns} data={[]} loading />,
        );
        expect(container.querySelector('.animate-pulse')).toBeInTheDocument();
        expect(container.querySelectorAll('.animate-pulse > .flex')).toHaveLength(5);
        expect(screen.queryByRole('table')).toBeNull();

        rerender(<DataTable<Row> columns={columns} data={[]} />);
        expect(screen.getByText('common.noData')).toBeInTheDocument();
        expect(screen.getByRole('cell')).toHaveAttribute('colspan', '3');

        rerender(<DataTable<Row> columns={columns} data={[]} emptyMessage="Nothing assigned" />);
        expect(screen.getByText('Nothing assigned')).toBeInTheDocument();
    });

    it('sorts strings, nulls, and numbers through mouse and keyboard controls', () => {
        const data: Row[] = [
            { id: 'b', name: 'Bravo', score: 20 },
            { id: 'none-1', name: null, score: null },
            { id: 'a', name: 'Alpha', score: 10 },
            { id: 'none-2', name: null, score: null },
        ];
        render(<DataTable columns={columns} data={data} />);
        const nameHeader = screen.getByRole('columnheader', { name: 'Name' });
        const scoreHeader = screen.getByRole('columnheader', { name: 'Score' });

        expect(nameHeader).toHaveAttribute('aria-sort', 'none');
        fireEvent.click(nameHeader);
        expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');
        expect(bodyNames()).toEqual(['', '', 'Alpha', 'Bravo']);

        fireEvent.click(nameHeader);
        expect(nameHeader).toHaveAttribute('aria-sort', 'descending');
        expect(bodyNames()).toEqual(['Bravo', 'Alpha', '', '']);

        fireEvent.click(nameHeader);
        expect(nameHeader).toHaveAttribute('aria-sort', 'none');
        expect(bodyNames()).toEqual(['Bravo', '', 'Alpha', '']);

        fireEvent.keyDown(scoreHeader, { key: 'Enter' });
        expect(scoreHeader).toHaveAttribute('aria-sort', 'ascending');
        expect(bodyNames()).toEqual(['', '', 'Alpha', 'Bravo']);

        fireEvent.keyDown(scoreHeader, { key: ' ' });
        expect(scoreHeader).toHaveAttribute('aria-sort', 'descending');
        expect(bodyNames()).toEqual(['Bravo', 'Alpha', '', '']);

        fireEvent.keyDown(scoreHeader, { key: 'Escape' });
        expect(scoreHeader).toHaveAttribute('aria-sort', 'descending');
    });

    it('renders custom cells, compact spacing, row interaction, and hover feedback', () => {
        const onRowClick = vi.fn();
        const interactiveColumns = [
            ...columns.slice(0, 2),
            {
                key: 'summary',
                title: 'Summary',
                render: (item: Row, index: number) => (
                    <button type="button">{index}:{item.name ?? 'none'}</button>
                ),
            },
        ];
        const { container } = render(
            <DataTable<Row>
                columns={interactiveColumns}
                data={[
                    { id: '', name: 'Alpha', score: 1 },
                    { name: 'Beta', score: 2 },
                ]}
                compact
                onRowClick={onRowClick}
            />,
        );

        expect(screen.getByText('0:Alpha')).toBeInTheDocument();
        expect(screen.getByText('1:Beta')).toBeInTheDocument();
        expect(screen.getByText('Alpha').closest('td')).toHaveClass('px-4', 'py-2.5', 'name-cell');
        expect(screen.getByRole('columnheader', { name: 'Name' })).toHaveClass('name-head');

        const alphaRow = screen.getByText('Alpha').closest('tr')!;
        expect(alphaRow).toHaveAttribute('role', 'button');
        expect(alphaRow).toHaveAttribute('tabindex', '0');
        expect(alphaRow).toHaveClass('cursor-pointer', 'focus-visible:ring-n-accent');
        fireEvent.mouseEnter(alphaRow);
        expect(alphaRow).toHaveStyle({ background: 'rgb(var(--n-accent) / 0.09)' });
        fireEvent.mouseLeave(alphaRow);
        expect(alphaRow).toHaveStyle({ background: 'transparent' });
        fireEvent.click(alphaRow);
        expect(onRowClick).toHaveBeenCalledWith({ id: '', name: 'Alpha', score: 1 });
        fireEvent.keyDown(alphaRow, { key: 'Enter' });
        fireEvent.keyDown(alphaRow, { key: ' ' });
        expect(onRowClick).toHaveBeenCalledTimes(3);

        fireEvent.keyDown(within(alphaRow).getByRole('button'), { key: 'Enter' });
        fireEvent.keyDown(alphaRow, { key: 'Escape' });
        expect(onRowClick).toHaveBeenCalledTimes(3);

        expect(container.querySelectorAll('tbody tr')).toHaveLength(2);
    });

    it('paginates locally, clamps boundaries, and renders each ellipsis layout', () => {
        const data = Array.from({ length: 20 }, (_, index) => ({
            id: `row-${index + 1}`,
            name: `Row ${index + 1}`,
            score: index + 1,
        }));
        render(<DataTable columns={columns} data={data} pageSize={2} />);

        expect(screen.getByText('1-2/20 page 1/10')).toBeInTheDocument();
        expect(screen.getByText('Row 1')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'common.previous' })).toBeDisabled();
        expect(screen.getAllByText('…')).toHaveLength(1);

        fireEvent.click(screen.getByRole('button', { name: '4' }));
        expect(screen.getByText('7-8/20 page 4/10')).toBeInTheDocument();
        expect(screen.getByText('Row 7')).toBeInTheDocument();
        expect(screen.getAllByText('…')).toHaveLength(2);

        fireEvent.click(screen.getByRole('button', { name: '10' }));
        expect(screen.getByText('19-20/20 page 10/10')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'common.next' })).toBeDisabled();
        expect(screen.getAllByText('…')).toHaveLength(1);

        fireEvent.click(screen.getByRole('button', { name: 'common.previous' }));
        expect(screen.getByText('17-18/20 page 9/10')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'common.next' }));
        expect(screen.getByText('19-20/20 page 10/10')).toBeInTheDocument();
    });

    it('delegates clamped server pagination without sorting the current page', () => {
        const onPageChange = vi.fn();
        render(
            <DataTable<Row>
                columns={columns}
                data={[
                    { id: 'z', name: 'Zulu', score: 2 },
                    { id: 'a', name: 'Alpha', score: 1 },
                ]}
                pageSize={10}
                currentPage={2}
                totalItems={25}
                onPageChange={onPageChange}
                serverPagination
            />,
        );

        fireEvent.click(screen.getByRole('columnheader', { name: 'Name' }));
        expect(bodyNames()).toEqual(['Zulu', 'Alpha']);
        expect(screen.getByText('11-20/25 page 2/3')).toBeInTheDocument();

        const next = screen.getByRole('button', { name: 'common.next' });
        fireEvent.mouseEnter(next);
        fireEvent.mouseLeave(next);
        fireEvent.click(next);
        expect(onPageChange).toHaveBeenCalledWith(3);

        fireEvent.click(screen.getByRole('button', { name: 'common.previous' }));
        expect(onPageChange).toHaveBeenCalledWith(1);
        fireEvent.click(screen.getByRole('button', { name: '3' }));
        expect(onPageChange).toHaveBeenCalledWith(3);
    });

    it('falls back safely when server totals and page callbacks are absent', () => {
        render(
            <DataTable<Row>
                columns={columns}
                data={[{ id: 'one', name: 'Only row', score: 1 }]}
                currentPage={0}
                totalItems={0}
                serverPagination
            />,
        );

        expect(screen.getByText('Only row')).toBeInTheDocument();
        expect(screen.queryByText(/page/)).toBeNull();
    });
});
