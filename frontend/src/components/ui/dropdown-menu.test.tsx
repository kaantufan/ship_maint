/**
 * dropdown-menu.test.tsx — Tier 3 UI DropdownMenu smoke tests
 *
 * Verifies:
 *  (1) Menu is closed by default
 *  (2) Clicking trigger opens the menu
 *  (3) Clicking an item fires callback and closes menu
 *  (4) Escape key closes the menu
 *  (5) DropdownMenuCheckboxItem toggles checked state
 *  (6) DropdownMenuSeparator and DropdownMenuLabel render
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
    DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
    DropdownMenuItem, DropdownMenuCheckboxItem, DropdownMenuSeparator,
    DropdownMenuLabel,
} from './dropdown-menu';

afterEach(() => {
    // nothing persistent to clean up
});

// ─────────────────────────────────────────────────────────────────────────────
// Open / close
// ─────────────────────────────────────────────────────────────────────────────

describe('DropdownMenu — open/close', () => {
    it('menu content is hidden by default', () => {
        render(
            <DropdownMenu>
                <DropdownMenuTrigger>Open</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuItem>Item 1</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        );
        expect(screen.queryByText('Item 1')).toBeNull();
    });

    it('clicking trigger shows the menu content', () => {
        render(
            <DropdownMenu>
                <DropdownMenuTrigger>Open</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuItem>Item 1</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        );
        fireEvent.click(screen.getByText('Open'));
        expect(screen.getByText('Item 1')).toBeDefined();
    });

    it('clicking trigger again closes the menu', async () => {
        render(
            <DropdownMenu>
                <DropdownMenuTrigger>Open</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuItem>Item 1</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        );
        const trigger = screen.getByText('Open');
        fireEvent.click(trigger); // open
        fireEvent.click(trigger); // close
        expect(screen.getByRole('menu')).toHaveAttribute('data-closing');
        await waitFor(() => expect(screen.queryByText('Item 1')).toBeNull());
    });

    it('clicking outside closes an open menu', async () => {
        render(
            <div>
                <button>Outside</button>
                <DropdownMenu>
                    <DropdownMenuTrigger>Open</DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <DropdownMenuItem>Item 1</DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
        );

        fireEvent.click(screen.getByText('Open'));
        expect(screen.getByText('Item 1')).toBeVisible();
        fireEvent.mouseDown(screen.getByText('Outside'));
        expect(screen.getByRole('menu')).toHaveAttribute('data-closing');
        await waitFor(() => expect(screen.queryByText('Item 1')).toBeNull());
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Item selection
// ─────────────────────────────────────────────────────────────────────────────

describe('DropdownMenu — item selection', () => {
    it('onSelect is called when item is clicked', () => {
        const onSelect = vi.fn();
        render(
            <DropdownMenu>
                <DropdownMenuTrigger>Open</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuItem onSelect={onSelect}>Action</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        );
        fireEvent.click(screen.getByText('Open'));
        fireEvent.click(screen.getByText('Action'));
        expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it('menu closes after item is clicked', async () => {
        render(
            <DropdownMenu>
                <DropdownMenuTrigger>Open</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuItem>Action</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        );
        fireEvent.click(screen.getByText('Open'));
        fireEvent.click(screen.getByText('Action'));
        expect(screen.getByRole('menu')).toHaveAttribute('data-closing');
        await waitFor(() => expect(screen.queryByText('Action')).toBeNull());
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Keyboard navigation
// ─────────────────────────────────────────────────────────────────────────────

describe('DropdownMenu — keyboard', () => {
    it('Escape key closes the open menu', async () => {
        render(
            <DropdownMenu>
                <DropdownMenuTrigger>Open</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuItem>Item</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        );
        fireEvent.click(screen.getByText('Open'));
        expect(screen.getByText('Item')).toBeDefined();

        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.getByRole('menu')).toHaveAttribute('data-closing');
        await waitFor(() => expect(screen.queryByText('Item')).toBeNull());
    });

    it('moves focus down and up through menu items without leaving the bounds', () => {
        render(
            <DropdownMenu>
                <DropdownMenuTrigger>Open</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuItem>First</DropdownMenuItem>
                    <DropdownMenuItem>Second</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        );
        fireEvent.click(screen.getByText('Open'));
        const first = screen.getByRole('menuitem', { name: 'First' });
        const second = screen.getByRole('menuitem', { name: 'Second' });

        fireEvent.keyDown(document, { key: 'ArrowDown' });
        expect(first).toHaveFocus();
        fireEvent.keyDown(document, { key: 'ArrowDown' });
        expect(second).toHaveFocus();
        fireEvent.keyDown(document, { key: 'ArrowDown' });
        expect(second).toHaveFocus();
        fireEvent.keyDown(document, { key: 'ArrowUp' });
        expect(first).toHaveFocus();
        fireEvent.keyDown(document, { key: 'ArrowUp' });
        expect(first).toHaveFocus();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// DropdownMenuCheckboxItem
// ─────────────────────────────────────────────────────────────────────────────

describe('DropdownMenuCheckboxItem', () => {
    it('calls onCheckedChange with toggled value', () => {
        const onChange = vi.fn();
        render(
            <DropdownMenu>
                <DropdownMenuTrigger>Open</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuCheckboxItem checked={false} onCheckedChange={onChange}>
                        Option
                    </DropdownMenuCheckboxItem>
                </DropdownMenuContent>
            </DropdownMenu>
        );
        fireEvent.click(screen.getByText('Open'));
        fireEvent.click(screen.getByText('Option'));
        expect(onChange).toHaveBeenCalledWith(true);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Decorative elements
// ─────────────────────────────────────────────────────────────────────────────

describe('DropdownMenu — decorative elements', () => {
    it('DropdownMenuSeparator renders when menu is open', () => {
        render(
            <DropdownMenu>
                <DropdownMenuTrigger>Open</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuLabel>My Group</DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem>Item</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        );
        fireEvent.click(screen.getByText('Open'));
        expect(screen.getByText('My Group')).toBeDefined();
        // Separator renders as a div — just check it doesn't throw
    });
});
