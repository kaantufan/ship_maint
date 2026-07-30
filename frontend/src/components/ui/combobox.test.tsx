import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Combobox, TagInput, type ComboboxOption } from './combobox';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => key,
    }),
}));

const options: ComboboxOption[] = [
    { value: 'alpha', label: 'Alpha' },
    { value: 'bravo', label: 'Bravo' },
    { value: 'blocked', label: 'Blocked', disabled: true },
];

function triggerFor(text: string) {
    return screen.getByRole('combobox', { name: text });
}

describe('Combobox', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('filters case-insensitively, protects disabled options, and selects a single value', async () => {
        const onChange = vi.fn();
        render(
            <Combobox
                options={options}
                onChange={onChange}
                label="Assigned system"
                placeholder="Choose system"
                searchPlaceholder="Filter systems"
            />,
        );

        expect(screen.getByText('Assigned system')).toBeInTheDocument();
        const trigger = triggerFor('Assigned system');
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
        expect(trigger).toHaveAttribute('aria-haspopup', 'listbox');
        fireEvent.keyDown(trigger, { key: 'ArrowDown' });
        expect(trigger).toHaveAttribute('aria-expanded', 'true');
        expect(trigger).toHaveAttribute('aria-controls');
        const search = screen.getByPlaceholderText('Filter systems');
        await waitFor(() => expect(search).toHaveFocus());
        expect(screen.getByRole('option', { name: 'Blocked' })).toBeDisabled();
        fireEvent.click(screen.getByRole('option', { name: 'Blocked' }));
        expect(onChange).not.toHaveBeenCalled();

        fireEvent.change(search, { target: { value: 'BRAV' } });
        expect(screen.getByRole('option', { name: 'Bravo' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Alpha' })).toBeNull();
        fireEvent.click(screen.getByRole('option', { name: 'Bravo' }));
        expect(onChange).toHaveBeenCalledWith('bravo');
        expect(screen.queryByPlaceholderText('Filter systems')).toBeNull();
    });

    it('reports an empty search and closes only for a true outside pointer event', async () => {
        render(<Combobox options={options} placeholder="Choose" searchPlaceholder="Search assets" />);
        fireEvent.click(triggerFor('Choose'));
        const search = screen.getByPlaceholderText('Search assets');
        fireEvent.mouseDown(search);
        expect(screen.getByPlaceholderText('Search assets')).toBeInTheDocument();
        fireEvent.change(search, { target: { value: 'missing' } });
        expect(screen.getByText('common.noData')).toBeInTheDocument();

        fireEvent.mouseDown(document.body);
        await waitFor(() => expect(screen.queryByPlaceholderText('Search assets')).toBeNull());
    });

    it('keeps a disabled trigger closed and safely tolerates a missing change handler', () => {
        const { rerender } = render(
            <Combobox options={options} placeholder="Disabled choice" disabled className="tenant-combobox" />,
        );
        const disabledTrigger = triggerFor('Disabled choice');
        expect(disabledTrigger.parentElement).toHaveClass('tenant-combobox');
        expect(disabledTrigger).toHaveClass('opacity-50', 'cursor-not-allowed');
        expect(disabledTrigger).toHaveAttribute('aria-disabled', 'true');
        expect(disabledTrigger).toHaveAttribute('tabindex', '-1');
        fireEvent.click(disabledTrigger);
        fireEvent.keyDown(disabledTrigger, { key: 'Enter' });
        expect(screen.queryByPlaceholderText('common.search')).toBeNull();

        rerender(<Combobox options={options} placeholder="Enabled choice" />);
        const enabledTrigger = triggerFor('Enabled choice');
        fireEvent.keyDown(enabledTrigger, { key: 'Enter' });
        fireEvent.click(screen.getByRole('option', { name: 'Alpha' }));
        expect(screen.queryByPlaceholderText('common.search')).toBeNull();
    });

    it('adds and removes multiple values without closing the option list', () => {
        const onChange = vi.fn();
        const { container } = render(
            <Combobox
                options={options}
                value={['alpha']}
                onChange={onChange}
                multiple
                clearable
                placeholder="Choose many"
            />,
        );
        const selectedRemove = screen.getByRole('button', { name: 'common.remove Alpha' });
        fireEvent.click(selectedRemove);
        expect(onChange).toHaveBeenCalledWith([]);
        expect(screen.queryByPlaceholderText('common.search')).toBeNull();

        const trigger = triggerFor('Choose many');
        const clear = screen.getByRole('button', { name: 'common.clear' });
        fireEvent.keyDown(clear, { key: 'Enter' });
        expect(screen.queryByPlaceholderText('common.search')).toBeNull();
        fireEvent.click(clear);
        expect(onChange).toHaveBeenLastCalledWith([]);
        expect(screen.queryByPlaceholderText('common.search')).toBeNull();

        fireEvent.keyDown(trigger, { key: ' ' });
        fireEvent.click(screen.getByRole('option', { name: 'Bravo' }));
        expect(onChange).toHaveBeenLastCalledWith(['alpha', 'bravo']);
        expect(screen.getByPlaceholderText('common.search')).toHaveValue('');
        expect(container.querySelector('.rotate-180')).toBeInTheDocument();
    });

    it('clears a selected single value and excludes it from available options', () => {
        const onChange = vi.fn();
        render(
            <Combobox
                options={options}
                value="alpha"
                onChange={onChange}
                clearable
            />,
        );
        const trigger = triggerFor('common.select2');
        fireEvent.click(screen.getByRole('button', { name: 'common.clear' }));
        expect(onChange).toHaveBeenCalledWith('');
        expect(screen.queryByPlaceholderText('common.search')).toBeNull();

        fireEvent.click(trigger);
        expect(screen.queryByRole('option', { name: 'Alpha' })).toBeNull();
        expect(screen.getByRole('option', { name: 'Bravo' })).toBeInTheDocument();
        fireEvent.keyDown(trigger, { key: 'Escape' });
        expect(screen.queryByRole('listbox')).toBeNull();
    });
});

function StatefulTags({
    initial = [],
    suggestions = [],
    maxTags,
}: {
    initial?: string[];
    suggestions?: string[];
    maxTags?: number;
}) {
    const [tags, setTags] = useState(initial);
    return (
        <>
            <output data-testid="tag-value">{tags.join('|')}</output>
            <TagInput
                value={tags}
                onChange={setTags}
                suggestions={suggestions}
                maxTags={maxTags}
                label="Skills"
                placeholder="Add skill"
                name="skills"
            />
        </>
    );
}

describe('TagInput', () => {
    it('adds trimmed unique tags with Enter and removes the last tag with Backspace', () => {
        render(<StatefulTags initial={['Electrical']} />);
        const input = screen.getByLabelText('Skills');
        expect(input).toHaveAttribute('name', 'skills');
        expect(input).toHaveAttribute('placeholder', '');

        fireEvent.change(input, { target: { value: '  Hydraulic  ' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(screen.getByTestId('tag-value')).toHaveTextContent('Electrical|Hydraulic');
        expect(input).toHaveValue('');

        fireEvent.change(input, { target: { value: 'Electrical' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(screen.getByTestId('tag-value')).toHaveTextContent('Electrical|Hydraulic');

        fireEvent.keyDown(input, { key: 'Backspace' });
        expect(screen.getByTestId('tag-value')).toHaveTextContent('Electrical');
    });

    it('removes a chosen tag and hides the input at the maximum tag count', () => {
        const { rerender } = render(
            <StatefulTags key="full" initial={['One', 'Two']} maxTags={2} />,
        );
        expect(screen.queryByRole('textbox')).toBeNull();
        const oneTag = screen.getByText('One').closest('span')!;
        fireEvent.click(within(oneTag).getByRole('button', { name: 'common.remove One' }));
        expect(screen.getByTestId('tag-value')).toHaveTextContent('Two');
        expect(screen.getByLabelText('Skills')).toBeInTheDocument();

        rerender(<StatefulTags key="empty" initial={[]} maxTags={0} />);
        expect(screen.getByPlaceholderText('Add skill')).toBeInTheDocument();
    });

    it('filters suggestions, excludes selected tags, and applies a suggestion once', () => {
        render(
            <StatefulTags
                initial={['Electrical']}
                suggestions={['Electrical', 'Hydraulic', 'Hull']}
            />,
        );
        const input = screen.getByRole('textbox');
        fireEvent.focus(input);
        expect(screen.queryByRole('button', { name: 'Hydraulic' })).toBeNull();

        fireEvent.change(input, { target: { value: 'H' } });
        expect(screen.queryByRole('button', { name: 'Electrical' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Hydraulic' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Hull' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Hydraulic' }));

        expect(screen.getByTestId('tag-value')).toHaveTextContent('Electrical|Hydraulic');
        expect(input).toHaveValue('');
        expect(screen.queryByRole('button', { name: 'Hull' })).toBeNull();
    });

    it('rejects blank input and enforces maxTags inside the add operation', () => {
        const onChange = vi.fn();
        const { rerender } = render(
            <TagInput value={[]} onChange={onChange} maxTags={1} placeholder="Tag" />,
        );
        let input = screen.getByRole('textbox');
        fireEvent.change(input, { target: { value: '   ' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(onChange).not.toHaveBeenCalled();

        rerender(<TagInput value={['Existing']} onChange={onChange} maxTags={1} />);
        expect(screen.queryByRole('textbox')).toBeNull();

        rerender(<TagInput value={[]} onChange={undefined} />);
        input = screen.getByRole('textbox');
        fireEvent.change(input, { target: { value: 'Safe' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(input).toHaveValue('');
    });
});
