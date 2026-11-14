import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Combobox, TagInput } from './combobox';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

const options = [
    { value: 'a', label: 'Alpha' },
    { value: 'b', label: 'Beta' },
];

describe('Combobox removal controls', () => {
    it('names each selected-value remove button and removes only that value', () => {
        const onChange = vi.fn();
        render(<Combobox options={options} multiple value={['a', 'b']} onChange={onChange} />);

        const remove = screen.getByRole('button', { name: 'common.remove: Alpha' });
        expect(remove).toHaveAttribute('type', 'button');
        expect(screen.getByRole('button', { name: 'common.remove: Beta' })).toBeInTheDocument();

        fireEvent.click(remove);

        expect(onChange).toHaveBeenCalledWith(['b']);
    });

    it('offers a named clear control only for a clearable combobox with a selection', () => {
        const onChange = vi.fn();
        const { rerender } = render(<Combobox options={options} multiple clearable value={['a']} onChange={onChange} />);

        fireEvent.click(screen.getByRole('button', { name: 'common.clear' }));
        expect(onChange).toHaveBeenCalledWith([]);

        rerender(<Combobox options={options} multiple clearable value={[]} onChange={onChange} />);
        expect(screen.queryByRole('button', { name: 'common.clear' })).not.toBeInTheDocument();
    });

    it('clears a single-select value to an empty string', () => {
        const onChange = vi.fn();
        render(<Combobox options={options} clearable value="b" onChange={onChange} />);

        fireEvent.click(screen.getByRole('button', { name: 'common.clear' }));

        expect(onChange).toHaveBeenCalledWith('');
    });
});

describe('TagInput removal controls', () => {
    it('names each tag remove button and removes only that tag', () => {
        const onChange = vi.fn();
        render(<TagInput value={['pump', 'valve']} onChange={onChange} />);

        const remove = screen.getByRole('button', { name: 'common.remove: pump' });
        expect(remove).toHaveAttribute('type', 'button');

        fireEvent.click(remove);

        expect(onChange).toHaveBeenCalledWith(['valve']);
    });
});
