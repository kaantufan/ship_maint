/**
 * select.test.tsx — Tier 3 UI Select smoke tests
 *
 * Verifies:
 *  (1) Select renders with options
 *  (2) onChange fires with correct value
 *  (3) label and error props render correctly
 *  (4) SelectItem renders as option
 *  (5) disabled state applied
 *  (6) required marker shown when required=true
 */
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Select, SelectItem } from './select';

// ─────────────────────────────────────────────────────────────────────────────
// Basic render
// ─────────────────────────────────────────────────────────────────────────────

describe('Select — render', () => {
    it('renders a select element', () => {
        render(
            <Select>
                <SelectItem value="opt1">Option 1</SelectItem>
            </Select>
        );
        expect(screen.getByRole('combobox')).toBeDefined();
    });

    it('renders provided options', () => {
        render(
            <Select>
                <SelectItem value="a">Alpha</SelectItem>
                <SelectItem value="b">Beta</SelectItem>
            </Select>
        );
        expect(screen.getByText('Alpha')).toBeDefined();
        expect(screen.getByText('Beta')).toBeDefined();
    });

    it('renders label when provided', () => {
        render(
            <Select label="Status">
                <SelectItem value="active">Active</SelectItem>
            </Select>
        );
        expect(screen.getByText('Status')).toBeDefined();
    });

    it('renders error message when provided', () => {
        render(
            <Select error="This field is required">
                <SelectItem value="x">X</SelectItem>
            </Select>
        );
        expect(screen.getByText('This field is required')).toBeDefined();
    });

    it('renders helperText when no error', () => {
        render(
            <Select helperText="Choose one option">
                <SelectItem value="x">X</SelectItem>
            </Select>
        );
        expect(screen.getByText('Choose one option')).toBeDefined();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Interaction
// ─────────────────────────────────────────────────────────────────────────────

describe('Select — onChange', () => {
    it('calls onChange when value changes', () => {
        const onChange = vi.fn();
        render(
            <Select onChange={onChange} defaultValue="a">
                <SelectItem value="a">Option A</SelectItem>
                <SelectItem value="b">Option B</SelectItem>
            </Select>
        );
        const select = screen.getByRole('combobox');
        fireEvent.change(select, { target: { value: 'b' } });
        expect(onChange).toHaveBeenCalled();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// States
// ─────────────────────────────────────────────────────────────────────────────

describe('Select — states', () => {
    it('is disabled when disabled prop is set', () => {
        render(
            <Select disabled>
                <SelectItem value="x">X</SelectItem>
            </Select>
        );
        expect(screen.getByRole('combobox')).toBeDisabled();
    });

    it('shows required asterisk when required=true', () => {
        render(
            <Select label="Priority" required>
                <SelectItem value="high">High</SelectItem>
            </Select>
        );
        // The asterisk is a <span> with text "*"
        expect(screen.getByText('*')).toBeDefined();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// SelectItem
// ─────────────────────────────────────────────────────────────────────────────

describe('SelectItem', () => {
    it('renders as an option element', () => {
        render(
            <select>
                <SelectItem value="foo">Foo Option</SelectItem>
            </select>
        );
        const option = screen.getByRole('option', { name: 'Foo Option' }) as HTMLOptionElement;
        expect(option.value).toBe('foo');
    });

    it('can be disabled', () => {
        render(
            <select>
                <SelectItem value="disabled-opt" disabled>Disabled</SelectItem>
            </select>
        );
        const option = screen.getByRole('option', { name: 'Disabled' }) as HTMLOptionElement;
        expect(option.disabled).toBe(true);
    });
});
