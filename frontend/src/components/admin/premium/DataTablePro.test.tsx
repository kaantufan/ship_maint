import { fireEvent, render, screen } from '@testing-library/react';
import type { ColumnDef } from '@tanstack/react-table';
import { describe, expect, it, vi } from 'vitest';
import DataTablePro from './DataTablePro';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

type Row = { id: number; name: string };
const columns: ColumnDef<Row>[] = [{ accessorKey: 'name', header: 'Name' }];
const rows: Row[] = Array.from({ length: 5 }, (_, index) => ({ id: index, name: `Row ${index + 1}` }));

describe('DataTablePro', () => {
    it('uses column-scoped headers', () => {
        render(<DataTablePro data={rows} columns={columns} />);

        expect(screen.getByRole('columnheader', { name: /Name/ })).toHaveAttribute('scope', 'col');
    });

    it('names its pager controls and moves between pages with them', () => {
        render(<DataTablePro data={rows} columns={columns} pageSize={2} />);

        const first = screen.getByRole('button', { name: 'common.firstPage' });
        const previous = screen.getByRole('button', { name: 'common.previous' });
        const next = screen.getByRole('button', { name: 'common.next' });
        const last = screen.getByRole('button', { name: 'common.lastPage' });
        for (const control of [first, previous, next, last]) expect(control).toHaveAttribute('type', 'button');
        expect(first).toBeDisabled();
        expect(screen.getByText('Row 1')).toBeInTheDocument();
        expect(screen.queryByText('Row 3')).not.toBeInTheDocument();

        fireEvent.click(next);
        expect(screen.getByText('Row 3')).toBeInTheDocument();
        expect(first).toBeEnabled();

        fireEvent.click(last);
        expect(screen.getByText('Row 5')).toBeInTheDocument();
        expect(next).toBeDisabled();

        fireEvent.click(previous);
        expect(screen.getByText('Row 3')).toBeInTheDocument();

        fireEvent.click(first);
        expect(screen.getByText('Row 1')).toBeInTheDocument();
    });
});
