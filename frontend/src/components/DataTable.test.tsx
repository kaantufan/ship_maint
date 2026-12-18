import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import DataTable from './DataTable';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

const columns = [
    { key: 'name', title: 'Name', sortable: true },
    { key: 'qty', title: 'Quantity' },
];
const data = [
    { id: '1', name: 'Pump', qty: 2 },
    { id: '2', name: 'Valve', qty: 5 },
];

describe('DataTable', () => {
    it('gives every column header column scope and exposes the sort state of sortable ones', () => {
        render(<DataTable columns={columns} data={data} />);

        const headers = screen.getAllByRole('columnheader');
        for (const header of headers) expect(header).toHaveAttribute('scope', 'col');
        expect(headers[0]).toHaveAttribute('aria-sort', 'none');
        expect(headers[1]).not.toHaveAttribute('aria-sort');

        fireEvent.click(headers[0]);
        expect(headers[0]).toHaveAttribute('aria-sort', 'ascending');
        fireEvent.click(headers[0]);
        expect(headers[0]).toHaveAttribute('aria-sort', 'descending');
    });

    it('leaves a server-side sort to the caller: shows the given sort and reports header clicks', () => {
        const onSortChange = vi.fn();
        const { rerender } = render(<DataTable columns={columns} data={data} serverPagination sort={{ key: 'name', dir: 'desc' }} onSortChange={onSortChange} />);
        const header = screen.getAllByRole('columnheader')[0];
        expect(header).toHaveAttribute('aria-sort', 'descending');
        // Rows keep the server order.
        expect(screen.getAllByRole('row')[1]).toHaveTextContent('Pump');
        fireEvent.click(header);
        expect(onSortChange).toHaveBeenLastCalledWith(null);
        rerender(<DataTable columns={columns} data={data} serverPagination sort={{ key: 'name', dir: 'asc' }} onSortChange={onSortChange} />);
        fireEvent.click(header);
        expect(onSortChange).toHaveBeenLastCalledWith({ key: 'name', dir: 'desc' });
        rerender(<DataTable columns={columns} data={data} serverPagination sort={null} onSortChange={onSortChange} />);
        fireEvent.click(header);
        expect(onSortChange).toHaveBeenLastCalledWith({ key: 'name', dir: 'asc' });
    });
});
