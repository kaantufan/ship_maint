import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CustomTable } from './CustomTable';

describe('CustomTable', () => {
    it('renders every column header with column scope for assistive technology', () => {
        render(
            <CustomTable
                data={[{ id: 1, name: 'Pump' }]}
                keyExtractor={(row) => row.id}
                columns={[
                    { header: 'Name', accessor: 'name' },
                    { header: 'Tag', accessor: (row) => `T-${row.id}` },
                ]}
            />,
        );

        const headers = screen.getAllByRole('columnheader');
        expect(headers.map((header) => header.textContent)).toEqual(['Name', 'Tag']);
        for (const header of headers) expect(header).toHaveAttribute('scope', 'col');
        expect(screen.getByText('T-1')).toBeInTheDocument();
    });
});
